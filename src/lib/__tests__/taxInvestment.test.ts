import { describe, expect, it } from 'vitest'
import { estimateFederalTax, incomeTaxCents, type TaxInput, type W2 } from '../tax/federalEstimate'
import { FEDERAL_YEARS, type FilingStatus } from '../tax/federalTables'
import { minimumTaxCents, preferredTaxCents, type DividendStatement, type InterestStatement } from '../tax/investmentIncome'
import { eicForIncome, type EicAnswers } from '../tax/earnedIncomeCredit'
import { statementsFrom, unreadable1099Boxes, type Form1099Draft } from '../tax/investmentDrafts'
import { seededRandom } from './fixtures'

const w2 = (wages: number, withheld = 0): W2 => ({
  owner: 'taxpayer', wages, federalWithheld: withheld, socialSecurityWages: Math.min(wages, 176_100), socialSecurityWithheld: Math.round(Math.min(wages, 176_100) * 6.2) / 100,
  medicareWages: wages, medicareWithheld: Math.round(wages * 1.45 + Math.max(0, wages - 200_000) * 0.9) / 100,
})
const int = (interest: number, over: Partial<InterestStatement> = {}): InterestStatement => ({ payer: 'Bank', interest, treasury: 0, federalWithheld: 0, taxExempt: 0, ...over })
const div = (ordinary: number, qualified = 0, over: Partial<DividendStatement> = {}): DividendStatement => ({ payer: 'Fund', ordinary, qualified, capitalGain: 0, federalWithheld: 0, exemptInterest: 0, ...over })
const input = (over: Partial<TaxInput>): TaxInput => ({
  year: 2025, filingStatus: 'single', taxpayer: { age65OrOlder: false, blind: false }, qualifyingChildren: 0, otherDependents: 0, canBeClaimedAsDependent: false, w2s: [], ...over,
})
const run = (over: Partial<TaxInput>) => {
  const e = estimateFederalTax(input(over))
  if (!e.ok) throw new Error(e.refusal)
  return e
}
const refusal = (over: Partial<TaxInput>) => { const e = estimateFederalTax(input(over)); return e.ok ? '' : e.refusal }
const STATUSES: FilingStatus[] = ['single', 'married_joint', 'married_separate', 'head_of_household', 'surviving_spouse']
const eic = (qualifyingChildren: number): EicAnswers => ({ qualifyingChildren, validSsns: 'yes', residentAllYear: 'yes', anothersQualifyingChild: 'no', age25to64: 'yes', mainHomeInUs: 'yes' })

describe('interest and dividends, worked by hand', () => {
  // 2025 single, wages 60,000; interest 900 + Treasury 100; dividends 2,000, 1,500 of them qualified;
  // capital gain 300; tax-exempt interest 40 + 10; withheld 6,000 + 20 + 30.
  //   AGI 63,300 (tax-exempt left out); taxable 47,550, all of it under 48,350,
  //   so the 1,800 of qualified dividends and gain is taxed at 0%.
  //   ordinary 45,750: row midpoint 45,775 -> 1,192.50 + 12% x 33,850 = 5,254.50 -> 5,255
  it('adds each box to its own line and taxes the preferred part at 0%', () => {
    const e = run({ w2s: [w2(60_000, 6_000)], interest: [int(900, { treasury: 100, taxExempt: 40, federalWithheld: 20 })], dividends: [div(2_000, 1_500, { capitalGain: 300, exemptInterest: 10, federalWithheld: 30 })] })
    expect(e.detail).toMatchObject({ interest: 1_000, dividends: 2_000, qualifiedDividends: 1_500, capitalGains: 300, taxExemptInterest: 50, agi: 63_300, taxable: 47_550, tax: 5_255, withheldOn1099s: 50, netInvestmentTax: 0 })
    expect(e.refundOrOwed).toBe(6_050 - 5_255)
  })

  // 2025 single, wages 500,000, qualified dividends 100,000. Taxable 584,250.
  //   ordinary 484,250: 1,192.50 + 4,386 + 12,072.50 + 22,548 + 17,032 + 35% x 233,725 (81,803.75) = 139,034.75
  //   15% up to 533,400: 49,150 -> 7,372.50; 20% on the other 50,850 -> 10,170. Tax 156,577.25
  //   investment tax: smaller of 100,000 and 400,000 -> 3,800
  it('taxes dividends across the 15% and 20% bands, with net investment income tax', () => {
    const e = run({ w2s: [w2(500_000)], dividends: [div(100_000, 100_000)] })
    expect(e.detail).toMatchObject({ tax: 156_577.25, netInvestmentTax: 3_800, overInvestmentThreshold: 400_000 })
  })

  // 2026 single, wages 190,000 and interest 30,000: income is 20,000 over the
  // 200,000 threshold, less than the interest, so 3.8% x 20,000 = 760.
  it('charges the investment tax on the smaller of the two amounts', () => {
    expect(run({ year: 2026, w2s: [w2(190_000)], interest: [int(30_000)] }).detail.netInvestmentTax).toBe(760)
    expect(run({ year: 2026, w2s: [w2(250_000)], interest: [int(100)] }).detail.netInvestmentTax).toBe(3.8)
    expect(run({ w2s: [w2(250_000)], interest: [int(0, { taxExempt: 9_000 })] }).detail.netInvestmentTax).toBe(0)
  })

  // Form 8960 line 14: a surviving spouse has 250,000, although Form 8959 gives 200,000.
  it('uses the Form 8960 threshold for each status', () => {
    const e = run({ filingStatus: 'surviving_spouse', w2s: [w2(230_000)], interest: [int(5_000)] })
    expect(e.detail).toMatchObject({ netInvestmentTax: 0, additionalMedicare: 270 })
    expect(run({ filingStatus: 'married_separate', w2s: [w2(124_000)], interest: [int(5_000)] }).detail.netInvestmentTax).toBe(152)
  })

  // Senior deduction 2025, age 65, wages 70,000 + interest 10,000: 5,000 over 75,000 -> 6,000 - 300.
  it('counts investment income in the senior deduction phase-out', () => {
    expect(run({ taxpayer: { age65OrOlder: true, blind: false }, w2s: [w2(70_000)], interest: [int(10_000)] }).detail.seniorTotal).toBe(5_700)
  })

  // Child credit, single 2025: 199,000 + 1,500 is 500 over 200,000 -> one step of $50.
  it('counts investment income in the child credit phase-out, but not as earned income', () => {
    expect(run({ w2s: [w2(199_000)], interest: [int(1_500)], qualifyingChildren: 1 }).detail.childCreditAfterPhaseOut).toBe(2_150)
    // 15% x (10,000 - 2,500) = 1,125; the 1,500 of interest does not raise it.
    expect(run({ w2s: [w2(10_000)], interest: [int(1_500)], qualifyingChildren: 1 }).detail.refundable).toBe(1_125)
  })
})

/** The Qualified Dividends and Capital Gain Tax Worksheet, line by line as printed. */
const worksheet = (l1: number, l4: number, zeroTop: number, fifteenTop: number, tax: (n: number) => number) => {
  const l5 = Math.max(0, l1 - l4), l7 = Math.min(l1, zeroTop), l8 = Math.min(l5, l7), l9 = l7 - l8, l10 = Math.min(l1, l4), l12 = l10 - l9
  const l14 = Math.min(l1, fifteenTop), l15 = l5 + l9, l16 = Math.max(0, l14 - l15), l17 = Math.min(l12, l16), l18 = l17 * 0.15, l19 = l9 + l17, l21 = (l10 - l19) * 0.2
  return Math.min(l18 + l21 + tax(l5), tax(l1))
}
/** Form 6251, line by line as printed (Schedule D lines blank). */
const form6251 = (agi: number, l15: number, preferred: number, regular: number, year: number, status: FilingStatus) => {
  const joint = status === 'married_joint' || status === 'surviving_spouse', separate = status === 'married_separate', head = status === 'head_of_household'
  const is25 = year === 2025
  const [full, start, gone] = is25
    ? joint ? [137_000, 1_252_700, 1_800_700] : separate ? [68_500, 626_350, 900_350] : [88_100, 626_350, 978_750]
    : joint ? [140_200, 1_000_000, 1_280_400] : separate ? [70_100, 500_000, 640_200] : [90_100, 500_000, 680_200]
  const rate = is25 ? 0.25 : 0.5
  let l4 = agi
  if (separate && l4 > gone) l4 += Math.min(full, (l4 - gone) * rate)
  const l5 = l4 >= gone ? 0 : l4 <= start ? full : full - (l4 - start) * rate
  const l6 = Math.max(0, l4 - l5)
  const [low, less] = is25 ? (separate ? [119_550, 2_391] : [239_100, 4_782]) : separate ? [122_250, 2_445] : [244_500, 4_890]
  const flat = (n: number) => (n <= low ? n * 0.26 : n * 0.28 - less)
  const l16 = Math.min(l6, preferred), l18 = flat(l6 - l16)
  const l19 = is25 ? (joint ? 96_700 : head ? 64_750 : 48_350) : joint ? 98_900 : head ? 66_200 : 49_450
  const l20 = Math.max(0, l15 - preferred), l21 = Math.max(0, l19 - l20), l22 = Math.min(l6, preferred), l23 = Math.min(l21, l22), l24 = l22 - l23
  const l25 = is25 ? (joint ? 600_050 : separate ? 300_000 : head ? 566_700 : 533_400) : joint ? 613_700 : separate ? 306_850 : head ? 579_600 : 545_500
  const l29 = Math.max(0, l25 - (l21 + l20)), l30 = Math.min(l24, l29), l33 = l22 - (l23 + l30)
  return Math.max(0, Math.min(l18 + l30 * 0.15 + l33 * 0.2, flat(l6)) - regular)
}

describe('against the IRS worksheets, line by line', () => {
  it('the tax on dividends and the minimum tax agree on 20,000 random returns', () => {
    const random = seededRandom(7)
    const wrong: unknown[] = []
    let owed = 0
    for (let i = 0; i < 20_000; i++) {
      const year = random() < 0.5 ? 2025 : 2026
      const status = STATUSES[Math.floor(random() * 5)]
      const table = FEDERAL_YEARS[year]
      const key = status === 'surviving_spouse' ? 'married_joint' : status
      const scale = [30_000, 120_000, 700_000, 3_000_000][i % 4]
      const agi = Math.round(random() * scale), preferred = Math.round(agi * random()), taxable = Math.max(0, agi - table.standardDeduction[key])
      const tax = (n: number) => incomeTaxCents(Math.round(n * 100), table.brackets[key]).taxCents / 100
      const regular = worksheet(taxable, preferred, table.capitalGains.zeroUpTo[key], table.capitalGains.fifteenUpTo[key], tax)
      const mine = preferredTaxCents(taxable * 100, preferred * 100, table, status, c => incomeTaxCents(c, table.brackets[key]).taxCents, c => c).tax / 100
      const amt = form6251(agi, taxable, preferred, regular, year, status)
      const mineAmt = minimumTaxCents({ agi: agi * 100, tipsAndOvertime: 0, taxable: taxable * 100, preferred: preferred * 100, regularTax: Math.round(regular * 100), table, status }) / 100
      if (amt > 0) owed++
      if (Math.abs(regular - mine) > 0.011 || Math.abs(amt - mineAmt) > 0.011) wrong.push([year, status, agi, preferred, regular, mine, amt, mineAmt])
    }
    expect(wrong.slice(0, 5)).toEqual([])
    expect(owed).toBeGreaterThan(100)
  })

  // The example printed in the Form 6251 instructions: a separate return with
  // line 4 of 920,350 enters 925,350. No exemption is left: 28% x 925,350 - 2,391.
  it('adds back the separate-return amount as the instructions show', () => {
    expect(minimumTaxCents({ agi: 92_035_000, tipsAndOvertime: 0, taxable: 0, preferred: 0, regularTax: 0, table: FEDERAL_YEARS[2025], status: 'married_separate' })).toBe(25_670_700)
  })
})

describe('the alternative minimum tax', () => {
  // 2025 single, wages 30,000, qualified dividends 900,000: exemption 88,100 - 25% x 303,650 = 12,187.50.
  // 26% x 17,812.50 = 4,631.25 against ordinary tax of 1,475 on 14,250: 3,156.25 more is due.
  it('refuses a return that would owe it', () => {
    expect(refusal({ w2s: [w2(30_000)], dividends: [div(900_000, 900_000)] })).toContain('alternative minimum tax')
    // The dividends are taxed the same in both, so only the ordinary part differs:
    // 34,100 at 0%, 485,050 at 15% and 380,850 at 20% is 148,927.50.
    expect(minimumTaxCents({ agi: 93_000_000, tipsAndOvertime: 0, taxable: 91_425_000, preferred: 90_000_000, regularTax: 147_500 + 14_892_750, table: FEDERAL_YEARS[2025], status: 'single' })).toBe(315_625)
  })

  it('never blocks a return with wages alone, whatever the income', () => {
    const blocked: unknown[] = []
    for (const year of [2025, 2026]) for (const filingStatus of STATUSES) for (const age65OrOlder of [false, true]) {
      for (let wages = 5_000; wages < 6_000_000; wages *= 1.03) if (refusal({ year, filingStatus, taxpayer: { age65OrOlder, blind: age65OrOlder }, w2s: [w2(wages)] })) blocked.push([year, filingStatus, wages])
    }
    expect(blocked).toEqual([])
  })
})

describe('the earned income credit with investment income', () => {
  const table = FEDERAL_YEARS[2025].earnedIncomeCredit
  it('takes the smaller of the two table lookups once income reaches the phase-out', () => {
    // One child, wages 20,000 (4,328). AGI 25,000: 4,328 - 15.98% x 1,675 = 4,060.34.
    expect(eicForIncome(20_000, 25_000, 1, false, table)).toBe(4_060)
    // AGI 23,349 is below the 23,350 start, so only wages count.
    expect(eicForIncome(20_000, 23_349, 1, false, table)).toBe(4_328)
    // No child, wages 1,000: 7.65% x 1,025 = 78.41. AGI 12,000 gives 542, the larger.
    expect(eicForIncome(1_000, 12_000, 0, false, table)).toBe(78)
    // One child, joint: the start is 30,470.
    expect(eicForIncome(20_000, 25_000, 1, true, table)).toBe(4_328)
  })

  it('stops at the investment income limit, with tax-exempt interest counted', () => {
    const at = (year: number, interest: InterestStatement[], dividends: DividendStatement[] = []) =>
      run({ year, filingStatus: 'head_of_household', qualifyingChildren: 1, eic: eic(1), w2s: [w2(20_000)], interest, dividends })
    expect(at(2025, [int(11_950)]).detail.eic).toBeGreaterThan(0)
    for (const over of [at(2025, [int(11_950.01)]), at(2025, [int(5_000, { taxExempt: 7_000 })]), at(2025, [], [div(6_000, 0, { capitalGain: 6_000 })]), at(2026, [int(12_201)])]) {
      expect(over.detail).toMatchObject({ eic: 0, mayQualifyForEic: false })
      expect(over.notes.join()).toContain('over $1')
    }
    expect(at(2026, [int(12_200)]).detail.eic).toBeGreaterThan(0)
  })
})

describe('what is typed on the page', () => {
  const draft = (kind: Form1099Draft['kind'], boxes: Record<string, string>, payer = ' First Bank '): Form1099Draft => ({ id: 1, kind, payer, boxes })
  it('reads amounts, skips empty cards and reports what is not an amount', () => {
    expect(statementsFrom([draft('interest', { interest: '$1,200.50', treasury: '7', taxExempt: '3' }), draft('dividends', {}), draft('dividends', { ordinary: '10', qualified: '4', capitalGain: '5', federalWithheld: '1', exemptInterest: '2' })])).toEqual({
      interest: [{ payer: 'First Bank', interest: 1_200.5, treasury: 7, federalWithheld: 0, taxExempt: 3 }],
      dividends: [{ payer: 'First Bank', ordinary: 10, qualified: 4, capitalGain: 5, federalWithheld: 1, exemptInterest: 2 }],
    })
    expect(unreadable1099Boxes([draft('interest', { interest: '12oo', treasury: '5' })])).toEqual(['1099-INT (First Bank) box 1'])
  })
  it('refuses impossible boxes', () => {
    expect(refusal({ w2s: [w2(50_000)], dividends: [div(100, 100.01)] })).toContain('box 1b')
    expect(refusal({ w2s: [w2(50_000)], interest: [int(-5)] })).toContain('zero or more')
    expect(refusal({ w2s: [w2(50_000)], dividends: [div(Number.NaN)] })).toContain('zero or more')
  })
})
