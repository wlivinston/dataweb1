import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { incomeTaxCents, type TaxInput, type W2 } from '../tax/federalEstimate'
import { FEDERAL_YEARS } from '../tax/federalTables'
import { type EicAnswers } from '../tax/earnedIncomeCredit'
import { buildReturn, emptyFilingDetails, routingValid, ssnProblem, type DependentDetails, type FilingDetails, type FormId } from '../tax/form1040'
import { type DividendStatement, type InterestStatement } from '../tax/investmentIncome'
import { type TipsOvertimeAnswers } from '../tax/tipsOvertime'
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
    // Schedule B: each payer's amount is on the payer's own row.
    const text = map.text as Record<string, string>
    for (const key of Object.keys(text).filter(k => /^(int|div)\d+$/.test(k))) {
      const amount = boxes.get(text[key.replace(/(\d+)$/, 'Amount$1')])!
      expect([key, amount.rect[1]]).toEqual([key, boxes.get(text[key])!.rect[1]])
    }
    // Schedule 1-A 2026: each employer's boxes are on one row, in the row and column order printed.
    for (const [group, line] of [[['tipName', 'tipEin', 'tipW2', 'tipForm4137', 'tipAmount'], '4'], [['otName', 'otEin', 'otAmount'], '16']] as const) {
      for (let n = 1; n <= 5 && text[`${group[0]}1`]; n++) {
        const row = group.map(key => boxes.get(text[`${key}${n}`])!)
        expect(new Set(row.map(b => b.rect[1])).size).toBe(1)
        expect(row.map(b => b.rect[0])).toEqual(row.map(b => b.rect[0]).sort((a, b) => a - b))
        const label = words.find(w => w.page === row[0].page && w.right <= row[0].rect[0] + 3 && Math.abs(w.y - row[0].rect[1]) < 7)
        expect(label?.str).toBe(`${line}${'abcde'[n - 1]}`)
      }
    }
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
  kind: 'child', firstName: `Kid${n}`, lastName: 'Mensah', ssn: `40${n}-22-333${n}`, relationship: 'Son', livedWithYou: true, birthYear: '2015', student: false, disabled: false, months: '12', ...over,
})
const details = (over: Partial<FilingDetails> = {}): FilingDetails => ({
  ...emptyFilingDetails(),
  you: { firstName: 'Ama', lastName: 'Mensah', ssn: '123-45-6789', occupation: 'Teacher' },
  spouse: { firstName: 'Kofi', lastName: 'Mensah', ssn: '234-56-7890', occupation: 'Nurse' },
  street: '12 Main St', city: 'Bowie', state: 'md', zip: '20715', digitalAssets: 'no', mainHomeInUs: true,
  workAuthorised: { you: 'yes', spouse: 'yes' },
  eicDeniedBefore: 'no',
  foreignAccount: 'no', foreignTrust: 'no', otherBoxes: 'no', underParentsRate: 'no',
  confirmations: { onlyW2Income: true, spouseNotItemizing: true, heldShares: true },
  ...over,
})
/** Every EIC question answered so that it can be claimed. */
const eic = (qualifyingChildren: number, over: Partial<EicAnswers> = {}): EicAnswers => ({
  qualifyingChildren, validSsns: 'yes', residentAllYear: 'yes', anothersQualifyingChild: 'no', age25to64: 'yes', mainHomeInUs: 'yes', ...over,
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


const int = (payer: string, interest: number, over: Partial<InterestStatement> = {}): InterestStatement => ({ payer, interest, treasury: 0, federalWithheld: 0, taxExempt: 0, ...over })
const div = (payer: string, ordinary: number, qualified: number, over: Partial<DividendStatement> = {}): DividendStatement => ({ payer, ordinary, qualified, capitalGain: 0, federalWithheld: 0, exemptInterest: 0, ...over })

const CLAIM: TipsOvertimeAnswers = { validSsn: 'yes', listedOccupation: 'yes', voluntary: 'yes', allReported: 'yes', flsa: 'yes' }
/** A W-2 with tips and overtime, as the 2026 form needs it. */
const job = (n: number, wages: number, tips: number, overtime: number, owner: 'taxpayer' | 'spouse' = 'taxpayer'): W2 =>
  ({ ...w2(wages, 0, owner), employer: `Diner ${n}`, ein: `12-345678${n}`, qualifiedTips: tips, qualifiedOvertime: overtime })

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
  //   taxable 0; child credit 2,200 unused; min(2,200, 1,700, 15% x 17,500 = 2,625) = 1,700
  //   earned income credit: 20,000 is between 12,730 and 23,350, so the maximum, 4,328
  //   payments 300 + 4,328 + 1,700 = 6,328, all refunded
  it('2025 one child: earned income credit, Schedule EIC, and Schedule 8812 Part II', () => {
    const r = built(input({ filingStatus: 'head_of_household', qualifyingChildren: 1, eic: eic(1), w2s: [w2(20_000, 300)] }), details({ dependents: [child(1)] }))
    expect(r.forms.map(f => f.id)).toEqual(['f1040', 'f1040sei', 'f1040s8'])
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '15': 0, '16': 0, '24': 0, '27a': 4_328, '28': 1_700, '32': 6_028, '33': 6_328, '34': 6_328 })
    expect(formOf(r, 'f1040s8')!.lines).toMatchObject({ '14': 0, '16a': 2_200, '16b': 1_700, '17': 1_700, '18a': 20_000, '19': 17_500, '20': 2_625, '27': 1_700 })
    expect(formOf(r, 'f1040s8')!.lines['21']).toBeUndefined()
    expect(formOf(r, 'f1040s8')!.checks).toEqual(['line12Yes', 'line19Yes', 'line16bNo'])
    expect(formOf(r, 'f1040sei')!.text).toMatchObject({ name1: 'Kid1 Mensah', ssn1: '401-22-3331', year11: '2', year12: '0', year13: '1', year14: '5', rel1: 'Son', months1: '12' })
    // Under 19: lines 4a and 4b are skipped.
    expect(formOf(r, 'f1040sei')!.checks).toEqual([])
  })

  // 2025 joint, wages 40,000, withheld 1,000; a child under 17 and a student of 20.
  //   taxable 8,500; row midpoint 8,525 x 10% = 852.50 -> 853
  //   child credits 2,200 + 500 = 2,700; 853 used; refundable min(1,847, 1,700, 5,625) = 1,700
  //   EIC, 2 children, row midpoint 40,025: 7,152 - 21.06% x 9,555 = 5,139.72 -> 5,140
  //   payments 1,000 + 5,140 + 1,700 = 7,840, all refunded
  it('2025 a student over 18 counts for the earned income credit', () => {
    const student = child(2, { kind: 'other', birthYear: '2005', student: true, months: '7' })
    const r = built(input({ filingStatus: 'married_joint', spouse: { age65OrOlder: false, blind: false }, qualifyingChildren: 1, otherDependents: 1, eic: eic(2), w2s: [w2(40_000, 1_000)] }), details({ dependents: [child(1), student] }))
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '16': 853, '19': 853, '24': 0, '27a': 5_140, '28': 1_700, '33': 7_840, '34': 7_840 })
    expect(formOf(r, 'f1040')!.checks).toContain('depStudent2')
    expect(formOf(r, 'f1040sei')!.checks).toEqual(['studentYes2'])
    expect(formOf(r, 'f1040sei')!.text).toMatchObject({ months2: '7', year24: '5' })
  })

  // Schedule 8812 Part II-B, 2025, three children.
  //   wages 12,000, EIC claimed: 45% x 12,025 = 5,411.25 -> 5,411
  //     line 20 = 15% x 9,500 = 1,425; line 21 = 744 + 174 = 918; line 24 = 5,411; line 25 = 0; line 27 = 1,425
  //   wages 4,000, not entitled to the EIC:
  //     line 20 = 15% x 1,500 = 225; line 21 = 248 + 58 = 306; line 25 = 306; line 27 = 306
  it('2025 three children: Schedule 8812 Part II-B', () => {
    const kids = details({ dependents: [child(1), child(2), child(3)] })
    const three = (wages: number, answers: EicAnswers) => built(input({ filingStatus: 'head_of_household', qualifyingChildren: 3, eic: answers, w2s: [w2(wages, 0)] }), kids)
    const withEic = three(12_000, eic(3))
    expect(formOf(withEic, 'f1040')!.lines).toMatchObject({ '27a': 5_411, '28': 1_425 })
    expect(formOf(withEic, 'f1040s8')!.lines).toMatchObject({ '20': 1_425, '21': 918, '23': 918, '24': 5_411, '25': 0, '26': 1_425, '27': 1_425 })
    const without = three(4_000, eic(3, { anothersQualifyingChild: 'yes' }))
    expect(formOf(without, 'f1040')!.lines['27a']).toBeUndefined()
    expect(formOf(without, 'f1040')!.checks).toContain('noEic')
    expect(formOf(without, 'f1040s8')!.lines).toMatchObject({ '20': 225, '21': 306, '24': 0, '25': 306, '26': 306, '27': 306 })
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

  // 2025 single, wages 60,000, withheld 6,000. Interest 1,200.50 and 700.50:
  //   Schedule B lists 1,201 and 701, so line 2 is 1,902 (the cents add to 1,901).
  //   Dividends 2,000, 1,500 qualified; capital gain 300; tax-exempt 40; withheld 50.
  //   AGI 64,202; taxable 48,452. Of the 1,800 taxed separately, 48,350 - 46,652 = 1,698
  //   is at 0% and 102 at 15% = 15.30 -> 15. Ordinary 46,652: row midpoint 46,675 ->
  //   1,192.50 + 12% x 34,750 = 5,362.50 -> 5,363. Tax 5,378; refund 6,050 - 5,378 = 672
  it('2025 interest and dividends: Schedule B and the lines of Form 1040', () => {
    const r = built(input({ w2s: [w2(60_000, 6_000)], interest: [int('Bank A', 1_200.5), int('Bank B', 600.5, { treasury: 100, taxExempt: 40 })], dividends: [div('Fund', 2_000, 1_500, { capitalGain: 300, federalWithheld: 50 })] }), details())
    expect(r.forms.map(f => f.id)).toEqual(['f1040', 'f1040sb'])
    expect(formOf(r, 'f1040')!.lines).toEqual({
      '1a': 60_000, '1z': 60_000, '2a': 40, '2b': 1_902, '3a': 1_500, '3b': 2_000, '7a': 300, '9': 64_202, '11a': 64_202, '11b': 64_202, '12e': 15_750, '14': 15_750, '15': 48_452,
      '16': 5_378, '18': 5_378, '22': 5_378, '24': 5_378, '25a': 6_000, '25b': 50, '25d': 6_050, '33': 6_050, '34': 672, '35a': 672,
    })
    expect(formOf(r, 'f1040')!.checks).toContain('noScheduleD')
    expect(formOf(r, 'f1040sb')).toMatchObject({ lines: { '2': 1_902, '4': 1_902, '6': 2_000 }, checks: ['foreignNo', 'trustNo'] })
    expect(formOf(r, 'f1040sb')!.text).toMatchObject({ int1: 'Bank A', intAmount1: '1,201', int2: 'Bank B', intAmount2: '701', div1: 'Fund', divAmount1: '2,000' })
  })

  it('leaves Schedule B out up to $1,500, and adds it for a foreign account alone', () => {
    const at = (interest: number) => built(input({ w2s: [w2(60_000, 6_000)], interest: [int('Bank', interest)] }), details()).forms.map(f => f.id)
    expect(at(1_500)).toEqual(['f1040'])
    expect(at(1_500.01)).toEqual(['f1040', 'f1040sb'])
    // Without Schedule B the cents are added first: 0.40 + 0.40 = 0.80 -> 1.
    expect(formOf(built(input({ w2s: [w2(60_000, 6_000)], interest: [int('A', 0.4), int('B', 0.4)] }), details()), 'f1040')!.lines['2b']).toBe(1)
    const abroad = built(input({ w2s: [w2(60_000, 6_000)] }), details({ foreignAccount: 'yes', fbarRequired: 'yes', foreignCountries: 'Ghana' }))
    expect(formOf(abroad, 'f1040sb')).toMatchObject({ lines: {}, checks: ['foreignYes', 'trustNo', 'fbarYes'], text: { country: 'Ghana' } })
    expect(formOf(built(input({ w2s: [w2(60_000, 6_000)] }), details({ foreignAccount: 'yes', fbarRequired: 'no' })), 'f1040sb')!.checks).toContain('fbarNo')
  })

  // 2025 joint, wages 270,000 (Additional Medicare 180), qualified dividends 10,000:
  //   30,000 over 250,000, dividends less, 3.8% x 10,000 = 380. Schedule 2: 180 + 380 = 560.
  //   Taxable 248,500; ordinary 238,500 -> 2,385 + 8,772 + 24,145 + 7,632 = 42,934; + 1,500 = 44,434.
  // 2026 single, wages 190,000, interest 30,000: 3.8% x 20,000 = 760.
  //   Taxable 203,900 -> 1,240 + 4,560 + 12,166 + 23,058 + 680 = 41,704; owed 42,464 - 40,000.
  it('Form 8960 and Schedule 2, on each year\'s line numbers', () => {
    const y25 = built(input({ filingStatus: 'married_joint', spouse: { age65OrOlder: false, blind: false }, w2s: [w2(150_000, 20_000), w2(120_000, 15_000, 'spouse')], dividends: [div('Fund', 10_000, 10_000)] }), details())
    expect(y25.forms.map(f => f.id)).toEqual(['f1040', 'f1040s2', 'f1040sb', 'f8959', 'f8960'])
    expect(formOf(y25, 'f1040s2')!.lines).toEqual({ '11': 180, '12': 380, '21': 560 })
    expect(formOf(y25, 'f1040')!.lines).toMatchObject({ '16': 44_434, '23': 560, '24': 44_994, '37': 9_994 })
    expect(formOf(y25, 'f8960')!.lines).toEqual({ '2': 10_000, '8': 10_000, '12': 10_000, '13': 280_000, '14': 250_000, '15': 30_000, '16': 10_000, '17': 380 })
    const y26 = built(input({ year: 2026, w2s: [w2(190_000, 40_000)], interest: [int('Bank', 30_000)] }), details())
    expect(formOf(y26, 'f1040s2')!.lines).toEqual({ '6': 760, '15': 760, '21': 760 })
    expect(formOf(y26, 'f1040')!.lines).toMatchObject({ '16': 41_704, '23': 760, '24a': 42_464, '37': 2_464 })
    expect(formOf(y26, 'f8960')!.lines).toMatchObject({ '1': 30_000, '15': 20_000, '16': 20_000, '17': 760 })
  })

  // 2025 head of household, one child, wages 20,000, interest 5,000, withheld 300:
  //   taxable 1,375 -> row midpoint 1,387.50 -> 139, covered by the child credit;
  //   refundable min(2,061, 1,700, 15% x 17,500); credit 4,060 (AGI 25,000); payments 6,060
  it('Schedule 8812 has all income on line 1 but only wages as earned income', () => {
    const r = built(input({ filingStatus: 'head_of_household', qualifyingChildren: 1, eic: eic(1), w2s: [w2(20_000, 300)], interest: [int('Bank', 5_000)] }), details({ dependents: [child(1)] }))
    expect(formOf(r, 'f1040s8')!.lines).toMatchObject({ '1': 25_000, '3': 25_000, '13': 139, '14': 139, '16a': 2_061, '18a': 20_000, '19': 17_500, '27': 1_700 })
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '16': 139, '24': 0, '27a': 4_060, '28': 1_700, '33': 6_060, '34': 6_060 })
  })

  // Schedule 1-A, 2025, age 65, wages 70,000 + interest 10,000: 6% x 5,000 = 300.
  it('Schedule 1-A starts from all income', () => {
    const r = built(input({ taxpayer: { age65OrOlder: true, blind: false }, w2s: [w2(70_000, 9_000)], interest: [int('Bank', 10_000)] }), details())
    expect(formOf(r, 'f1040s1a')!.lines).toMatchObject({ '1': 80_000, '3': 80_000, '31': 80_000, '33': 5_000, '34': 300, '38': 5_700 })
  })

  // 2025 single, wages 50,000, withheld 0, tips 18,000, overtime 5,000: tax 1,128 (taxTipsOvertime.test.ts).
  it('2025 tips and overtime from one employer: Schedule 1-A Parts II and III', () => {
    const r = built(input({ w2s: [job(1, 50_000, 18_000, 5_000)], tipsOvertime: CLAIM }), details())
    expect(r.forms.map(f => f.id)).toEqual(['f1040', 'f1040s1a'])
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '11b': 50_000, '12e': 15_750, '13b': 23_000, '14': 38_750, '15': 11_250, '16': 1_128 })
    expect(formOf(r, 'f1040s1a')!.lines).toEqual({
      '1': 50_000, '3': 50_000, '4a': 18_000, '4b': 0, '4c': 18_000, '6': 18_000, '7': 18_000, '8': 50_000, '9': 150_000, '13': 18_000,
      '14a': 5_000, '14c': 5_000, '15': 5_000, '16': 50_000, '17': 150_000, '21': 5_000, '38': 23_000,
    })
  })

  // 2025 single, 65, two jobs of 80,500 (income 161,000): 11 full thousands over 150,000 -> 1,100 off each.
  //   tips 14,000 + 14,000 = 28,000, capped 25,000 -> 23,900; overtime 6,000 -> 4,900
  //   senior 6,000 - 6% x 86,000 = 840; total 29,640. More than one employer: 4a and 4b are -0-.
  it('2025 two employers, over the income limit, with the senior deduction', () => {
    const r = built(input({ taxpayer: { age65OrOlder: true, blind: false }, w2s: [job(1, 80_500, 14_000, 6_000), job(2, 80_500, 14_000, 0)], tipsOvertime: CLAIM }), details())
    expect(formOf(r, 'f1040s1a')!.lines).toMatchObject({
      '4a': 0, '4b': 0, '4c': 28_000, '6': 28_000, '7': 25_000, '10': 11_000, '11': 11, '12': 1_100, '13': 23_900,
      '14c': 6_000, '15': 6_000, '18': 11_000, '19': 11, '20': 1_100, '21': 4_900, '36a': 840, '37': 840, '38': 29_640,
    })
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '13b': 29_640, '14': 17_750 + 29_640 })
  })

  // 2026 joint: rows are whole dollars and line 5 adds the rows: 1,001 + 2,001 = 3,002 (the cents add to 3,001).
  it('2026 lists each employer, from the W-2 codes', () => {
    const r = built(input({ year: 2026, filingStatus: 'married_joint', spouse: { age65OrOlder: false, blind: false }, w2s: [job(1, 60_000, 1_000.5, 0), { ...job(2, 60_000, 2_000.5, 900, 'spouse'), ein: '987654321' }], tipsOvertime: CLAIM }), details())
    const form = formOf(r, 'f1040s1a')!
    expect(form.lines).toEqual({
      '1': 120_000, '3': 120_000, '5': 3_002, '8': 3_002, '9': 3_002, '10': 120_000, '11': 300_000, '15': 3_002,
      '17': 900, '20': 900, '21': 900, '22': 120_000, '23': 300_000, '27': 900, '44': 3_902,
    })
    expect(form.text).toMatchObject({ tipName1: 'Diner 1', tipEin1: '12-3456781', tipW21: '1,001', tipForm41371: '0', tipAmount1: '1,001', tipName2: 'Diner 2', tipEin2: '98-7654321', otName1: 'Diner 2', otEin1: '98-7654321', otAmount1: '900' })
    expect(form.text.otName2).toBeUndefined()
    expect(formOf(r, 'f1040')!.lines).toMatchObject({ '13a': 3_902, '14': 36_102, '15': 83_898 })
  })

  // The amount carried to another form, read from the forms' own words.
  it.each([
    [2025, 'f8959', 'Schedule 2 (Form 1040), line 11', '18'],
    [2026, 'f8959', 'Schedule 2 (Form 1040), line 17b', '12'],
    [2025, 'f1040s1a', 'Form 1040 or 1040-SR, line 13b', '38'],
    [2026, 'f1040s1a', '1040-NR, line 13a', '44'],
    [2025, 'f1040sb', 'Form 1040 or 1040-SR, line 2b', '4'],
    [2026, 'f1040sb', 'Form 1040 or 1040-SR, line 2b', '4'],
    [2025, 'f1040sb', 'Form 1040 or 1040-SR, line 3b', '6'],
    [2026, 'f1040sb', 'Form 1040 or 1040-SR, line 3b', '6'],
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
        const r = built(input({ year, eic: eic(0, { age25to64: year === 2025 ? 'yes' : 'no' }), w2s: [w2(wages, wages * 0.11), w2(wages / 3, 500.55)], interest: [int('A', wages / 97), int('B', wages / 71)], dividends: [div('C', wages / 50, wages / 90, { capitalGain: wages / 83, federalWithheld: 7.77 })] }), details())
        const l = formOf(r, 'f1040')!.lines
        expect(l['9']).toBe(l['1z'] + l['2b'] + l['3b'] + l['7a'])
        const sb = formOf(r, 'f1040sb')
        if (sb) expect(Number(sb.text.intAmount1.replace(/,/g, '')) + Number(sb.text.intAmount2.replace(/,/g, ''))).toBe(l['2b'])
        const s2 = formOf(r, 'f1040s2')
        expect(s2?.lines['21'] ?? 0).toBe((formOf(r, 'f8959')?.lines['7'] ?? 0) + (formOf(r, 'f8960')?.lines['17'] ?? 0))
        expect(l['15']).toBe(Math.max(0, l['11b'] - l['14']))
        expect(l[year === 2025 ? '24' : '24a']).toBe(l['22'] + (l['23'] ?? 0))
        expect(l['33']).toBe(l['25a'] + l['25b'] + (l['25c'] ?? 0) + (l['27a'] ?? 0) + (l['31'] ?? 0))
        expect((l['34'] ?? 0) - (l['37'] ?? 0)).toBe(l['33'] - l[year === 2025 ? '24' : '24a'])
      }
    }
  })
})

describe('the filled PDF', () => {
  /** What is printed inside each box of one form, which starts at `first` in the PDF. */
  const printedIn = async (words: Item[], form: Awaited<ReturnType<typeof open>>, first: number) => {
    const inside = new Map<string, string>()
    for (let page = 1; page <= form.numPages; page++) {
      for (const a of await (await form.getPage(page)).getAnnotations()) {
        if (!a.fieldName) continue
        const [x1, y1, x2, y2] = a.rect
        inside.set(a.fieldName, words
          .filter(w => w.page === first + page - 1 && w.x >= x1 - 1 && w.x < x2 && w.y >= y1 - 1 && w.y < y2)
          .sort((p, q) => p.x - q.x).map(w => w.str).join('').replace(/\s/g, ''))
      }
    }
    return inside
  }

  const FULL = (year: number) => input({
    year, w2s: [w2(210_000, 40_000)],
    interest: Array.from({ length: 14 }, (_, i) => int(`Interest Bank ${i + 1}`, 111 * (i + 1), { taxExempt: 5, federalWithheld: 2 })),
    dividends: Array.from({ length: 15 }, (_, i) => div(`Dividend Fund ${i + 1}`, 97 * (i + 1), 50, { capitalGain: 12 })),
  })
  const SENIOR = input({ filingStatus: 'married_joint', taxpayer: { age65OrOlder: true, blind: false }, spouse: { age65OrOlder: true, blind: true }, otherDependents: 1, w2s: [w2(150_000, 20_000), w2(120_000, 15_000, 'spouse')] })
  it.each<[string, TaxInput, FilingDetails, FormId[]]>([
    ['2025 joint', JOINT, JOINT_DETAILS, ['f1040', 'f1040s8']],
    ['2025 seniors', SENIOR, details({ dependents: [child(1, { kind: 'other' })] }), ['f1040', 'f1040s2', 'f1040s8', 'f8959']],
    ['2025 earned income credit, a disabled adult child', input({ filingStatus: 'head_of_household', qualifyingChildren: 3, otherDependents: 1, eic: eic(4), w2s: [w2(12_000, 0)] }),
      details({ dependents: [child(1, { disabled: true }), child(2), child(3), child(4, { kind: 'other', birthYear: '1990', disabled: true })], marriedLivingApart: true }), ['f1040', 'f1040sei', 'f1040s8']],
    ['2026 single, two employers', input({ year: 2026, w2s: [w2(150_000, 30_000), w2(100_000, 20_000)] }), details(), ['f1040', 'f1040s2', 'f1040s3', 'f8959']],
    ['2026 not claiming the credit', input({ year: 2026, eic: eic(0, { mainHomeInUs: 'no' }), w2s: [w2(15_000, 100)] }), details(), ['f1040']],
    ['2025 investment income, every row of Schedule B', FULL(2025), details({ foreignAccount: 'yes', fbarRequired: 'yes', foreignCountries: 'Ghana, Nigeria' }), ['f1040', 'f1040s2', 'f1040sb', 'f8959', 'f8960']],
    ['2026 investment income, every row of Schedule B', FULL(2026), details({ foreignAccount: 'yes', fbarRequired: 'no' }), ['f1040', 'f1040s2', 'f1040sb', 'f8959', 'f8960']],
    ['2025 tips, overtime and age, over the income limit', input({ taxpayer: { age65OrOlder: true, blind: false }, w2s: [job(1, 80_500, 14_000, 6_000), job(2, 80_500, 14_000, 0)], tipsOvertime: CLAIM }), details(), ['f1040', 'f1040s1a']],
    ['2026 tips and overtime, every employer row', input({ year: 2026, w2s: [1, 2, 3, 4, 5].map(n => job(n, 31_500, 1_111 * n, 222 * n)), tipsOvertime: CLAIM }), details(), ['f1040', 'f1040s1a']],
    ['2025 no foreign account', input({ w2s: [w2(60_000, 6_000)], interest: [int('Bank', 2_000)] }), details(), ['f1040', 'f1040sb']],
  ])('%s: on every form, each value is inside its own box and unused boxes are empty', async (_, i, d, ids) => {
    const r = built(i, d)
    expect(r.forms.map(f => f.id)).toEqual(ids)
    const pdf = await fillReturn(r, async (year, id) => official(year, id))
    const words = await textOf(pdf.slice())
    let first = 1
    for (const form of r.forms) {
      const blank = await open(official(r.year, form.id))
      const inside = await printedIn(words, blank, first)
      first += blank.numPages
      const map = (formFields as unknown as Record<string, Record<string, Record<'lines' | 'text' | 'checks', Record<string, string>>>>)[r.year][form.id]
      const wrong: unknown[] = []
      const check = (key: string, name: string, expected: string) => { if (inside.get(name) !== expected) wrong.push([form.id, key, inside.get(name), expected]) }
      for (const [line, name] of Object.entries(map.lines)) check(line, name, form.lines[line] === undefined ? '' : form.lines[line].toLocaleString('en-US'))
      for (const [key, name] of Object.entries(map.text)) check(key, name, (form.text[key] ?? '').replace(/\s/g, ''))
      for (const [key, name] of Object.entries(map.checks)) check(key, name, form.checks.includes(key) ? 'X' : '')
      expect(wrong).toEqual([])
    }
    expect((await open(pdf)).numPages).toBe(first - 1)
  }, 30_000)
})

describe('what it refuses, with the reason', () => {
  const ONE = input({ w2s: [w2(60_000, 6_000)] })
  const EARNER = input({ w2s: [w2(60_000, 6_000)], interest: [int('Bank', 2_701)] })
  it.each<[string, TaxInput, FilingDetails, string]>([
    ['a missing name', ONE, details({ you: { firstName: '', lastName: 'M', ssn: '123-45-6789', occupation: '' } }), 'first and last name'],
    ['a short SSN', ONE, details({ you: { firstName: 'A', lastName: 'M', ssn: '123-45-678', occupation: '' } }), '9 digits'],
    ['an ITIN', ONE, details({ you: { firstName: 'A', lastName: 'M', ssn: '912-45-6789', occupation: '' } }), 'ITIN'],
    ['the same SSN twice', JOINT, details({ dependents: [child(1), child(2, { ssn: '401-22-3331' })] }), 'same Social Security number'],
    ['children not described', JOINT, details(), 'enter the details of each'],
    ['a child living elsewhere', JOINT, details({ dependents: [child(1), child(2, { livedWithYou: false })] }), 'Form 8332'],
    ['digital assets', ONE, details({ digitalAssets: 'yes' }), 'digital asset'],
    ['the digital question unanswered', ONE, details({ digitalAssets: '' }), 'Answer the digital assets'],
    ['other income not ruled out', ONE, details({ confirmations: { onlyW2Income: false, spouseNotItemizing: true, heldShares: true } }), 'all your income'],
    ['the earned income credit questions unanswered', input({ w2s: [w2(15_000, 100)] }), details(), 'Answer its questions'],
    ['a married head of household with no qualifying child', input({ filingStatus: 'head_of_household', otherDependents: 1, eic: eic(0), w2s: [w2(15_000, 100)] }), details({ dependents: [child(1, { kind: 'other', birthYear: '1950' })], marriedLivingApart: true }), 'needs a qualifying child'],
    ['the 2026 earned income credit without a child (Schedule 3-A not final)', input({ year: 2026, eic: eic(0), w2s: [w2(15_000, 100)] }), details(), 'Schedule 3-A'],
    ['a credit denied before', input({ eic: eic(0), w2s: [w2(15_000, 100)] }), details({ eicDeniedBefore: 'yes' }), 'Form 8862'],
    ['a child count the details do not support', input({ filingStatus: 'head_of_household', otherDependents: 1, eic: eic(1), w2s: [w2(15_000, 100)] }), details({ dependents: [child(1, { kind: 'other', birthYear: '1990' })] }), 'the details fit 0'],
    ['no year of birth for Schedule EIC', input({ filingStatus: 'head_of_household', qualifyingChildren: 1, eic: eic(1), w2s: [w2(15_000, 100)] }), details({ dependents: [child(1, { birthYear: '' })] }), 'year of birth'],
    ['a child of 17 counted as under 17', input({ filingStatus: 'head_of_household', qualifyingChildren: 1, eic: eic(1), w2s: [w2(15_000, 100)] }), details({ dependents: [child(1, { birthYear: '2008' })] }), 'not under 17'],
    ['someone not resident all year', input({ eic: eic(0, { residentAllYear: 'no' }), w2s: [w2(15_000, 100)] }), details(), '1040-NR'],
    ['foreign accounts not answered', ONE, details({ foreignAccount: '' }), 'foreign accounts'],
    ['a foreign trust', ONE, details({ foreignTrust: 'yes' }), 'Form 3520'],
    ['the FBAR question unanswered', ONE, details({ foreignAccount: 'yes' }), 'FinCEN Form 114'],
    ['an FBAR with no country', ONE, details({ foreignAccount: 'yes', fbarRequired: 'yes' }), 'country or countries'],
    ['more countries than fit', ONE, details({ foreignAccount: 'yes', fbarRequired: 'yes', foreignCountries: 'Ghana, Nigeria, Kenya, South Africa, United Kingdom' }), 'too long'],
    ['other 1099 boxes not answered', EARNER, details({ otherBoxes: '' }), 'does not cover'],
    ['other 1099 boxes with amounts', EARNER, details({ otherBoxes: 'yes' }), 'Schedule D'],
    ['a payer with no name on Schedule B', input({ w2s: [w2(60_000, 6_000)], interest: [int(' ', 1_600)] }), details(), 'payer'],
    ['too many payers', input({ w2s: [w2(60_000, 6_000)], interest: Array.from({ length: 15 }, () => int('Bank', 200)) }), details(), 'has room for 14'],
    ['shares not held long enough', input({ w2s: [w2(60_000, 6_000)], dividends: [div('Fund', 100, 100)] }), details({ confirmations: { onlyW2Income: true, spouseNotItemizing: true, heldShares: false } }), 'long enough'],
    ['the parents\' rate not answered', EARNER, details({ underParentsRate: '' }), 'age and support'],
    ['the parents\' rate applying', EARNER, details({ underParentsRate: 'yes' }), 'Form 8615'],
    ['tips with the questions unanswered', input({ w2s: [job(1, 60_000, 5_000, 0)] }), details(), 'questions about your tips'],
    ['overtime with the questions unanswered', input({ w2s: [job(1, 60_000, 0, 5_000)] }), details(), 'questions about your overtime'],
    ['2026 tips with no employer name', input({ year: 2026, w2s: [{ ...job(1, 60_000, 5_000, 0), employer: '' }], tipsOvertime: CLAIM }), details(), 'employer\'s name'],
    ['2026 overtime with a short EIN', input({ year: 2026, w2s: [{ ...job(1, 60_000, 0, 5_000), ein: '12-345678' }], tipsOvertime: CLAIM }), details(), 'box b'],
    ['2026 tips from six employers', input({ year: 2026, w2s: [1, 2, 3, 4, 5, 6].map(n => job(n, 10_000, 100, 0)), tipsOvertime: CLAIM }), details(), 'room for five'],
    ['a separate return whose spouse may itemize', input({ filingStatus: 'married_separate', w2s: [w2(60_000, 6_000)] }), details({ confirmations: { onlyW2Income: true, spouseNotItemizing: false, heldShares: true } }), 'itemizing'],
    ['head of household with nobody named', input({ filingStatus: 'head_of_household', w2s: [w2(80_000, 6_000)] }), details(), 'qualifying child'],
    ['the 2026 refundable credits (Schedule 3-A not final)', input({ year: 2026, filingStatus: 'head_of_household', qualifyingChildren: 1, eic: eic(1), w2s: [w2(20_000, 300)] }), details({ dependents: [child(1)] }), 'Schedule 3-A'],
    ['three children on a separate return', input({ filingStatus: 'married_separate', qualifyingChildren: 3, w2s: [w2(12_000, 0)] }), details({ dependents: [child(1), child(2), child(3)] }), 'separate returns'],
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
