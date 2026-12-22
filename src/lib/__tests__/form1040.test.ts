import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { incomeTaxCents, type TaxInput, type W2 } from '../tax/federalEstimate'
import { FEDERAL_YEARS } from '../tax/federalTables'
import { buildReturn, emptyFilingDetails, routingValid, ssnProblem, type DependentDetails, type FilingDetails, type FormId } from '../tax/form1040'
import { fillReturn } from '../tax/formPdf'
import formFields from '../tax/formFields.json'
import irsTable from './fixtures/irsTaxTable.json'

const official = (year: number, id: string) => new Uint8Array(readFileSync(`public/forms/${year}/${id}.pdf`))
const open = (data: Uint8Array) => pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise
type Item = { str: string; x: number; y: number; right: number; page: number }
const textOf = async (data: Uint8Array): Promise<Item[]> => {
  const doc = await open(data)
  const items: Item[] = []
  for (let page = 1; page <= doc.numPages; page++) {
    for (const raw of (await (await doc.getPage(page)).getTextContent()).items) {
      const item = raw as { str: string; transform: number[]; width: number }
      if (item.str?.trim()) items.push({ str: item.str.trim(), x: item.transform[4], y: item.transform[5], right: item.transform[4] + item.width, page })
    }
  }
  return items
}

describe('the income tax calculation against the official IRS Tax Table', () => {
  // Publication 1040, every row from $15 to $100,000, all four filing columns.
  it.each([2025, 2026])('%s: every printed cell', (year) => {
    const b = FEDERAL_YEARS[year].brackets
    const columns = [b.single, b.married_joint, b.married_separate, b.head_of_household]
    const rows = (irsTable as Record<string, number[][]>)[year]
    expect(rows.length).toBeGreaterThan(2000)
    const wrong = rows.flatMap(([from, ...printed]) =>
      printed.map((tax, c) => [from, c, tax, incomeTaxCents(from * 100, columns[c]).taxCents / 100]).filter(([, , a, mine]) => a !== mine)
    )
    expect(wrong).toEqual([])
  })
})

describe('the field map matches the official forms', () => {
  const cases = Object.entries(formFields).flatMap(([year, forms]) => Object.entries(forms).map(([id, map]): [string, string, typeof map] => [year, id, map]))
  it.each(cases)('%s %s: each amount goes in the box beside its printed line number', async (year, id, map) => {
    const data = official(Number(year), id)
    // A replaced PDF must come with a new map.
    expect(createHash('sha256').update(data).digest('hex')).toBe(map.sha256)
    const words = await textOf(data.slice())
    const doc = await open(data.slice())
    const boxes = new Map<string, { rect: number[]; page: number }>()
    for (let page = 1; page <= doc.numPages; page++) {
      for (const a of await (await doc.getPage(page)).getAnnotations()) if (a.fieldName) boxes.set(a.fieldName, { rect: a.rect, page })
    }
    for (const name of [...Object.values(map.text), ...Object.values(map.checks)] as string[]) expect(boxes.has(name) ? 'found' : name).toBe('found')
    for (const [line, name] of Object.entries(map.lines as Record<string, string>)) {
      const box = boxes.get(name)!
      const beside = words
        .filter(w => w.page === box.page && w.right <= box.rect[0] + 3 && box.rect[0] - w.right < 24 && Math.abs(w.y - box.rect[1]) < 7)
        .sort((a, b) => b.right - a.right)[0]
      expect([line, beside?.str]).toEqual([line, line])
    }
  })
})

// --- Whole returns, worked by hand ----------------------------------------

const w2 = (wages: number, withheld: number, owner: 'taxpayer' | 'spouse' = 'taxpayer'): W2 => ({
  owner, wages, federalWithheld: withheld, socialSecurityWages: wages, socialSecurityWithheld: Math.round(wages * 6.2) / 100,
  medicareWages: wages, medicareWithheld: Math.round(wages * 1.45) / 100,
})
const input = (over: Partial<TaxInput>): TaxInput => ({
  year: 2025, filingStatus: 'single', taxpayer: { age65OrOlder: false, blind: false },
  qualifyingChildren: 0, otherDependents: 0, canBeClaimedAsDependent: false, w2s: [], ...over,
})
const child = (n: number, over: Partial<DependentDetails> = {}): DependentDetails => ({
  kind: 'child', firstName: `Kid${n}`, lastName: 'Mensah', ssn: `40${n}-22-333${n}`, relationship: 'Son', livedWithYou: true, ...over,
})
const details = (over: Partial<FilingDetails> = {}): FilingDetails => ({
  ...emptyFilingDetails(),
  you: { firstName: 'Ama', lastName: 'Mensah', ssn: '123-45-6789', occupation: 'Teacher' },
  spouse: { firstName: 'Kofi', lastName: 'Mensah', ssn: '234-56-7890', occupation: 'Nurse' },
  street: '12 Main St', city: 'Bowie', state: 'md', zip: '20715', digitalAssets: 'no', mainHomeInUs: true,
  workAuthorised: { you: 'yes', spouse: 'yes' },
  confirmations: { onlyW2Income: true, eicChecked: true, spouseNotItemizing: true },
  ...over,
})
const built = (i: TaxInput, d: FilingDetails) => {
  const r = buildReturn(i, d)
  if (!r.ok) throw new Error(r.problems.join(' | '))
  return r
}
const problems = (i: TaxInput, d: FilingDetails) => {
  const r = buildReturn(i, d)
  return r.ok ? '' : r.problems.join(' | ')
}
const formOf = (r: ReturnType<typeof built>, id: FormId) => r.forms.find(f => f.id === id)


const JOINT = input({ filingStatus: 'married_joint', spouse: { age65OrOlder: false, blind: false }, qualifyingChildren: 2, w2s: [w2(70_000.4, 4_000.5), w2(30_000.3, 1_500.2, 'spouse')] })
const JOINT_DETAILS = details({ dependents: [child(1), child(2, { relationship: 'Daughter' })], directDeposit: { routing: '021000021', account: '12345678', type: 'checking' } })

describe('whole returns, worked by hand', () => {
  // 2025 joint, two children. Cents are added first, then the total is rounded:
  //   wages 70,000.40 + 30,000.30 = 100,000.70 -> 100,001
  //   withheld 4,000.50 + 1,500.20 = 5,500.70 -> 5,501
  //   taxable 100,001 - 31,500 = 68,501; table row 68,500-68,550 -> 7,746
  //   child tax credit 4,400; total tax 3,346; refund 5,501 - 3,346 = 2,155
  it('2025 joint with two children: Form 1040 and Schedule 8812', () => {
    const r = built(JOINT, JOINT_DETAILS)
    expect(r.forms.map(f => f.id)).toEqual(['f1040', 'f1040s8'])
    expect(formOf(r, 'f1040')!.lines).toEqual({
      '1a': 100_001, '1z': 100_001, '9': 100_001, '11a': 100_001, '11b': 100_001, '12e': 31_500, '14': 31_500, '15': 68_501,
      '16': 7_746, '18': 7_746, '19': 4_400, '21': 4_400, '22': 3_346, '24': 3_346, '25a': 5_501, '25d': 5_501, '33': 5_501, '34': 2_155, '35a': 2_155,
    })
    expect(formOf(r, 'f1040s8')!.lines).toMatchObject({ '4': 2, '5': 4_400, '8': 4_400, '9': 400_000, '10': 0, '12': 4_400, '13': 7_746, '14': 4_400 })
    expect(formOf(r, 'f1040s8')!.lines['27']).toBeUndefined()
  })

  // 2025 head of household, one child, wages 20,000, withheld 300:
  //   taxable 0; credit 2,200 unused; min(2,200, 1,700, 15% x 17,500 = 2,625) = 1,700
  //   payments 300 + 1,700 = 2,000, all refunded
  it('2025 refundable child credit: Schedule 8812 Part II', () => {
    const r = built(input({ filingStatus: 'head_of_household', qualifyingChildren: 1, w2s: [w2(20_000, 300)] }), details({ dependents: [child(1)] }))
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '15': 0, '16': 0, '24': 0, '28': 1_700, '32': 1_700, '33': 2_000, '34': 2_000 })
    expect(formOf(r, 'f1040s8')!.lines).toMatchObject({ '14': 0, '16a': 2_200, '16b': 1_700, '17': 1_700, '18a': 20_000, '19': 17_500, '20': 2_625, '27': 1_700 })
    expect(formOf(r, 'f1040s8')!.checks).toEqual(['line12Yes', 'line19Yes', 'line16bNo'])
  })

  // 2026 single, two employers (case D of taxFederal.test.ts):
  //   tax 51,304 + Additional Medicare 450 = 51,754
  //   withheld 50,000 + excess Social Security 4,061 = 54,061; refund 2,307
  it('2026 two employers: Schedules 2 and 3 and Form 8959, on the 2026 line numbers', () => {
    const r = built(input({ year: 2026, w2s: [w2(150_000, 30_000), w2(100_000, 20_000)] }), details())
    expect(r.forms.map(f => f.id)).toEqual(['f1040', 'f1040s2', 'f1040s3', 'f8959'])
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '16': 51_304, '23': 450, '24a': 51_754, '24c': 51_754, '31': 4_061, '32a': 4_061, '32c': 4_061, '33': 54_061, '34': 2_307 })
    expect(formOf(r, 'f1040s2')!.lines).toEqual({ '17b': 450, '17d': 450, '20': 450, '21': 450 })
    expect(formOf(r, 'f1040s3')!.lines).toEqual({ '11': 4_061, '15': 4_061 })
    expect(formOf(r, 'f8959')!.lines).toMatchObject({ '1': 250_000, '5': 200_000, '6': 50_000, '7': 450, '19': 3_625, '21': 3_625, '24': 0 })
  })

  // 2025 single, 65, wages 90,000, withheld 9,000 (case E): senior deduction
  // 6,000 - 6% x 15,000 = 5,100; tax 9,693; owed 693
  it('2025 age 65: Schedule 1-A, and an amount owed', () => {
    const r = built(input({ taxpayer: { age65OrOlder: true, blind: false }, w2s: [w2(90_000, 9_000)] }), details())
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '12e': 17_750, '13b': 5_100, '14': 22_850, '15': 67_150, '16': 9_693, '37': 693 })
    expect(formOf(r, 'f1040')!.checks).toContain('you65')
    expect(formOf(r, 'f1040s1a')!.lines).toEqual({ '1': 90_000, '3': 90_000, '31': 90_000, '32': 75_000, '33': 15_000, '34': 900, '35': 5_100, '36a': 5_100, '37': 5_100, '38': 5_100 })
  })

  // 2025 joint, 150,000 + 120,000: Medicare wages 270,000, over 250,000 by
  // 20,000 x 0.9% = 180. 2025 numbering: Form 8959 line 18 -> Schedule 2 line 11.
  it('2025 Additional Medicare Tax uses the 2025 line numbers', () => {
    const r = built(input({ filingStatus: 'married_joint', spouse: { age65OrOlder: false, blind: false }, w2s: [w2(150_000, 20_000), w2(120_000, 15_000, 'spouse')] }), details())
    expect(formOf(r, 'f8959')!.lines).toEqual({ '1': 270_000, '4': 270_000, '5': 250_000, '6': 20_000, '7': 180, '18': 180, '19': 3_915, '20': 270_000, '21': 3_915, '22': 0, '24': 0 })
    expect(formOf(r, 'f1040s2')!.lines).toEqual({ '11': 180, '21': 180 })
  })

  // The amount carried to another form, read from the forms' own words.
  it.each([
    [2025, 'f8959', 'Schedule 2 (Form 1040), line 11', '18'],
    [2026, 'f8959', 'Schedule 2 (Form 1040), line 17b', '12'],
    [2025, 'f1040s1a', 'Form 1040 or 1040-SR, line 13b', '38'],
    [2026, 'f1040s1a', '1040-NR, line 13a', '44'],
    [2025, 'f1040s3', '1040-NR, line 31', '15'],
    [2026, 'f1040s3', '1040-NR, line 31', '15'],
  ])('%s %s says to carry "%s" from line %s, and that line is mapped', async (year, id, phrase, line) => {
    const words = await textOf(official(year, id))
    const all = words.map(w => w.str).join(' ').replace(/\s+/g, ' ').replace(/ \)/g, ')')
    const at = all.indexOf(phrase)
    expect(at).toBeGreaterThan(0)
    // The nearest preceding "NN  Total/Add ..." is the line it is carried from.
    const starts = [...all.slice(0, at).matchAll(/(?:^| )(\d{1,2}) (?=[A-Z(])/g)].map(m => m[1])
    expect(starts.at(-1)).toBe(line)
    expect((formFields as unknown as Record<string, Record<string, { lines: Record<string, string> }>>)[year][id].lines[line]).toBeTruthy()
  })

  it('the arithmetic printed on the 1040 always adds up', () => {
    for (let wages = 1_000.37; wages < 420_000; wages += 7_313.41) {
      for (const year of [2025, 2026]) {
        const r = built(input({ year, w2s: [w2(wages, wages * 0.11), w2(wages / 3, 500.55)] }), details())
        const l = formOf(r, 'f1040')!.lines
        expect(l['15']).toBe(Math.max(0, l['11b'] - l['14']))
        expect(l[year === 2025 ? '24' : '24a']).toBe(l['22'] + (l['23'] ?? 0))
        expect(l['33']).toBe(l['25a'] + (l['25c'] ?? 0) + (l['31'] ?? 0))
        expect((l['34'] ?? 0) - (l['37'] ?? 0)).toBe(l['33'] - l[year === 2025 ? '24' : '24a'])
      }
    }
  })
})

describe('the filled PDF', () => {
  /** What is printed inside each filled box, for the 1040 at the front of the PDF. */
  const printedIn = async (r: ReturnType<typeof built>, pdf: Uint8Array) => {
    const words = await textOf(pdf.slice())
    const form = await open(official(r.year, 'f1040'))
    const inside = new Map<string, string>()
    for (let page = 1; page <= form.numPages; page++) {
      for (const a of await (await form.getPage(page)).getAnnotations()) {
        if (!a.fieldName) continue
        const [x1, y1, x2, y2] = a.rect
        inside.set(a.fieldName, words
          .filter(w => w.page === page && w.x >= x1 - 1 && w.x < x2 && w.y >= y1 - 1 && w.y < y2)
          .sort((p, q) => p.x - q.x).map(w => w.str).join('').replace(/\s/g, ''))
      }
    }
    return inside
  }

  it.each([
    ['2025 joint', JOINT, JOINT_DETAILS, 4],
    ['2026 single, two employers', input({ year: 2026, w2s: [w2(150_000, 30_000), w2(100_000, 20_000)] }), details(), 6],
  ])('%s: every value is printed inside its own box, and nothing anywhere else', async (_, i, d, pages) => {
    const r = built(i, d)
    const pdf = await fillReturn(r, async (year, id) => official(year, id))
    const inside = await printedIn(r, pdf)
    const map = (formFields as unknown as Record<string, Record<string, Record<'lines' | 'text' | 'checks', Record<string, string>>>>)[r.year].f1040
    const form = formOf(r, 'f1040')!
    for (const [line, name] of Object.entries(map.lines)) {
      expect([line, inside.get(name)]).toEqual([line, form.lines[line] === undefined ? '' : form.lines[line].toLocaleString('en-US')])
    }
    for (const [key, name] of Object.entries(map.text)) {
      expect([key, inside.get(name)]).toEqual([key, (form.text[key] ?? '').replace(/\s/g, '')])
    }
    for (const [key, name] of Object.entries(map.checks)) {
      expect([key, inside.get(name)]).toEqual([key, form.checks.includes(key) ? 'X' : ''])
    }
    expect((await open(pdf)).numPages).toBe(pages)
  }, 30_000)
})

describe('what it refuses, with the reason', () => {
  const ONE = input({ w2s: [w2(60_000, 6_000)] })
  it.each<[string, TaxInput, FilingDetails, string]>([
    ['a missing name', ONE, details({ you: { firstName: '', lastName: 'M', ssn: '123-45-6789', occupation: '' } }), 'first and last name'],
    ['a short SSN', ONE, details({ you: { firstName: 'A', lastName: 'M', ssn: '123-45-678', occupation: '' } }), '9 digits'],
    ['an ITIN', ONE, details({ you: { firstName: 'A', lastName: 'M', ssn: '912-45-6789', occupation: '' } }), 'ITIN'],
    ['the same SSN twice', JOINT, details({ dependents: [child(1), child(2, { ssn: '401-22-3331' })] }), 'same Social Security number'],
    ['children not described', JOINT, details(), 'enter the details of each'],
    ['a child living elsewhere', JOINT, details({ dependents: [child(1), child(2, { livedWithYou: false })] }), 'Form 8332'],
    ['digital assets', ONE, details({ digitalAssets: 'yes' }), 'digital asset'],
    ['the digital question unanswered', ONE, details({ digitalAssets: '' }), 'Answer the digital assets'],
    ['other income not ruled out', ONE, details({ confirmations: { onlyW2Income: false, eicChecked: true, spouseNotItemizing: true } }), 'all your income'],
    ['possible EIC not checked', input({ w2s: [w2(15_000, 100)] }), details({ confirmations: { onlyW2Income: true, eicChecked: false, spouseNotItemizing: true } }), 'earned income credit'],
    ['a separate return whose spouse may itemize', input({ filingStatus: 'married_separate', w2s: [w2(60_000, 6_000)] }), details({ confirmations: { onlyW2Income: true, eicChecked: true, spouseNotItemizing: false } }), 'itemizing'],
    ['head of household with nobody named', input({ filingStatus: 'head_of_household', w2s: [w2(80_000, 6_000)] }), details(), 'qualifying child'],
    ['the 2026 refundable credit (Schedule 3-A not final)', input({ year: 2026, filingStatus: 'head_of_household', qualifyingChildren: 1, w2s: [w2(20_000, 300)] }), details({ dependents: [child(1)] }), 'Schedule 3-A'],
    ['three children needing Part II-B', input({ filingStatus: 'head_of_household', qualifyingChildren: 3, w2s: [w2(12_000, 0)] }), details({ dependents: [child(1), child(2), child(3)] }), 'Part II-B'],
    ['a mistyped routing number', ONE, details({ directDeposit: { routing: '021000022', account: '1', type: 'checking' } }), 'routing number'],
    ['letters the form cannot print', ONE, details({ you: { firstName: 'Ɛsi', lastName: 'M', ssn: '123-45-6789', occupation: '' } }), 'cannot print'],
    ['the 2026 work question unanswered', input({ year: 2026, w2s: [w2(60_000, 6_000)] }), details({ workAuthorised: { you: '', spouse: '' } }), 'work authorization'],
  ])('%s', (_, i, d, reason) => {
    expect(problems(i, d)).toContain(reason)
  })

  it('checks SSNs and routing numbers', () => {
    expect(ssnProblem('123-45-6789')).toBeNull()
    for (const bad of ['000-45-6789', '666-45-6789', '123-00-6789', '123-45-0000', 'abc']) expect(ssnProblem(bad)).not.toBeNull()
    expect(routingValid('021000021')).toBe(true)
    expect(routingValid('000000000')).toBe(false)
  })
})
