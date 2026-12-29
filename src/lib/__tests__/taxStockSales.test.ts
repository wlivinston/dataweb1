import { describe, expect, it } from 'vitest'
import { estimateFederalTax, type TaxInput, type W2 } from '../tax/federalEstimate'
import type { FilingStatus } from '../tax/federalTables'
import { carryoverToNextYear, scheduleD, termFromDates, type CapitalInput, type Sale } from '../tax/stockSales'
import { capitalFrom, emptySale, emptyStockSales, unreadableSales, type SaleDraft } from '../tax/stockSalesDrafts'
import { seededRandom } from './fixtures'

const w2 = (wages: number, withheld = 0): W2 => ({
  owner: 'taxpayer', wages, federalWithheld: withheld, socialSecurityWages: Math.min(wages, 176_100), socialSecurityWithheld: Math.round(Math.min(wages, 176_100) * 6.2) / 100,
  medicareWages: wages, medicareWithheld: Math.round(wages * 1.45 + Math.max(0, wages - 200_000) * 0.9) / 100,
})
const sale = (over: Partial<Sale> = {}): Sale => ({
  kind: 'sale', description: 'XYZ', term: 'short', reporting: 'basis', acquired: '2025-01-15', sold: '2025-06-20', proceeds: 0, cost: 0, correctCost: null, washLoss: 0, federalWithheld: 0, ...over,
})
const long = (over: Partial<Sale> = {}) => sale({ term: 'long', acquired: '2020-01-15', ...over })
const capital = (sales: Sale[], over: Partial<CapitalInput> = {}): CapitalInput => ({ sales, carryover: { short: 0, long: 0 }, special: 'no', otherWash: 'no', ...over })
const input = (over: Partial<TaxInput>): TaxInput => ({
  year: 2025, filingStatus: 'single', taxpayer: { age65OrOlder: false, blind: false }, qualifyingChildren: 0, otherDependents: 0, canBeClaimedAsDependent: false, w2s: [], ...over,
})
const run = (over: Partial<TaxInput>) => {
  const e = estimateFederalTax(input(over))
  if (!e.ok) throw new Error(e.refusal)
  return e
}
const refusal = (c: CapitalInput, over: Partial<TaxInput> = {}) => { const e = estimateFederalTax(input({ w2s: [w2(60_000)], capital: c, ...over })); return e.ok ? '' : e.refusal }

describe('stock sales, worked by hand', () => {
  // 2025 single, wages 60,000. Short-term gain 2,000 is ordinary income: taxable 62,000 - 15,750 = 46,250.
  //   row midpoint 46,275: 1,192.50 + 12% x 34,350 = 5,314.50 -> 5,315
  it('a short-term gain is taxed like pay', () => {
    expect(run({ w2s: [w2(60_000)], capital: capital([sale({ proceeds: 5_000, cost: 3_000 })]) }).detail).toMatchObject({ capitalGains: 2_000, agi: 62_000, tax: 5_315 })
  })

  // The same gain held longer sits under 48,350 and is taxed at 0%: tax on 44,250 alone,
  //   row midpoint 44,275: 1,192.50 + 12% x 32,350 = 5,074.50 -> 5,075
  it('a long-term gain gets the lower rates', () => {
    expect(run({ w2s: [w2(60_000)], capital: capital([long({ proceeds: 5_000, cost: 3_000 })]) }).detail).toMatchObject({ capitalGains: 2_000, agi: 62_000, tax: 5_075 })
  })

  // Long gain 5,000, short loss 2,000: net 3,000, and only that gets the lower rate. Taxable 47,250; ordinary 44,250 -> 5,075.
  // Long gain 1,000, short gain 2,000: only the 1,000 does. Ordinary 46,250 -> 5,315; the 1,000 is still under 48,350.
  it('only the long-term part left after losses gets the lower rates', () => {
    expect(run({ w2s: [w2(60_000)], capital: capital([long({ proceeds: 5_000 }), sale({ cost: 2_000 })]) }).detail).toMatchObject({ capitalGains: 3_000, tax: 5_075 })
    expect(run({ w2s: [w2(60_000)], capital: capital([long({ proceeds: 1_000 }), sale({ proceeds: 2_000 })]) }).detail).toMatchObject({ capitalGains: 3_000, tax: 5_315 })
  })

  // Loss 10,000: 3,000 lowers income (1,500 on a separate return), the rest carries over.
  it('limits a loss, by filing status', () => {
    const losing = capital([long({ cost: 10_000 })])
    const single = run({ w2s: [w2(60_000)], capital: losing })
    expect(single.detail).toMatchObject({ capitalGains: -3_000, agi: 57_000, investmentIncome: 0, carryover: { short: 0, long: 7_000 } })
    expect(single.notes.join()).toContain('$7,000 long-term')
    expect(run({ filingStatus: 'married_joint', w2s: [w2(60_000)], capital: losing }).detail.capitalGains).toBe(-3_000)
    expect(run({ filingStatus: 'married_separate', w2s: [w2(60_000)], capital: losing }).detail).toMatchObject({ capitalGains: -1_500, carryover: { short: 0, long: 8_500 } })
  })

  // Wages 5,000 less 15,750 is -10,750 before the loss, so nothing of the loss was used: all 4,000 carries over.
  // Wages 17,000: 17,000 - 3,000 - 15,750 = -1,750, so 1,250 was used and 2,750 carries over.
  it('a loss that found no income to set off is kept for next year', () => {
    expect(run({ w2s: [w2(5_000)], capital: capital([sale({ cost: 4_000 })]) }).detail.carryover).toEqual({ short: 4_000, long: 0 })
    expect(run({ w2s: [w2(17_000)], capital: capital([sale({ cost: 4_000 })]) }).detail.carryover).toEqual({ short: 2_750, long: 0 })
  })

  // Last year's 2,500 short and 1,000 long against 6,000 of long gain: 2,500 left.
  it('counts losses carried over from last year', () => {
    expect(run({ w2s: [w2(60_000)], capital: capital([long({ proceeds: 6_000 })], { carryover: { short: 2_500, long: 1_000 } }) }).detail.capitalGains).toBe(2_500)
    expect(run({ w2s: [w2(60_000)], capital: capital([], { carryover: { short: 0, long: 1_000 } }) }).detail).toMatchObject({ capitalGains: -1_000, scheduleD: { long: -100_000 } })
  })

  // A wash sale: loss 1,000, 400 of it not allowed -> 600. A cost of 0 on employer shares put right to 4,800: gain 200, not 5,000.
  it('wash sales and corrected costs change the gain', () => {
    expect(run({ w2s: [w2(60_000)], capital: capital([sale({ proceeds: 2_000, cost: 3_000, washLoss: 400 })]) }).detail.capitalGains).toBe(-600)
    for (const reporting of ['basis', 'noBasis'] as const) expect(run({ w2s: [w2(60_000)], capital: capital([sale({ reporting, proceeds: 5_000, cost: 0, correctCost: 4_800 })]) }).detail.capitalGains).toBe(200)
  })

  it('counts tax withheld on the 1099-B', () => {
    expect(run({ w2s: [w2(60_000, 6_000)], capital: capital([sale({ proceeds: 100, cost: 100, federalWithheld: 24 })]) }).detail.withheldOn1099s).toBe(24)
  })

  // 2025 single, wages 210,000, interest 9,000, loss 3,000 used: net investment income 6,000 -> 228.
  // With interest of 1,000 the loss leaves nothing: 0, never a negative tax.
  it('a loss lowers net investment income, not below zero', () => {
    const over = (interest: number) => run({ w2s: [w2(210_000)], interest: [{ payer: 'B', interest, treasury: 0, federalWithheld: 0, taxExempt: 0 }], capital: capital([sale({ cost: 9_000 })]) }).detail.netInvestmentTax
    expect(over(9_000)).toBe(228)
    expect(over(1_000)).toBe(0)
  })

  // The EIC limit for 2025 is 11,950 of investment income; a loss does not make room under it.
  it('a loss does not hide interest from the earned income credit limit', () => {
    const eic = { qualifyingChildren: 1, validSsns: 'yes', residentAllYear: 'yes', anothersQualifyingChild: 'no', age25to64: 'yes', mainHomeInUs: 'yes' } as const
    const with12 = (interest: number) => run({ filingStatus: 'head_of_household', qualifyingChildren: 1, w2s: [w2(15_000)], eic, interest: [{ payer: 'B', interest, treasury: 0, federalWithheld: 0, taxExempt: 0 }], capital: capital([sale({ cost: 9_000 })]) }).detail.eic
    expect(with12(12_000)).toBe(0)
    expect(with12(11_000)).toBeGreaterThan(0)
  })
})

describe('how long it was held', () => {
  it('long-term is more than a year, counted from the day after buying', () => {
    expect(termFromDates('2024-06-20', '2025-06-20')).toBe('short')
    expect(termFromDates('2024-06-20', '2025-06-21')).toBe('long')
    // Bought 28 February 2024: the count starts on the 29th, and there is no 29 February 2025.
    expect(termFromDates('2024-02-28', '2025-02-28')).toBe('short')
    expect(termFromDates('2024-02-28', '2025-03-01')).toBe('long')
    expect(termFromDates('2024-02-29', '2025-02-28')).toBe('short')
    expect(termFromDates('2024-02-29', '2025-03-01')).toBe('long')
    expect(termFromDates('2024-12-31', '2025-12-31')).toBe('short')
    expect(termFromDates('INHERITED', '2025-01-02')).toBe('long')
    expect(termFromDates('VARIOUS', '2025-01-02')).toBeNull()
    expect(termFromDates('2024-02-30', '2025-06-20')).toBeNull()
  })
  it('points out a choice that the dates contradict', () => {
    expect(run({ w2s: [w2(60_000)], capital: capital([long({ description: 'ABC', acquired: '2025-02-01', proceeds: 5 })]) }).notes.join()).toContain('ABC: by its dates this was held for a year or less')
    expect(run({ w2s: [w2(60_000)], capital: capital([long({ proceeds: 5 })]) }).notes.join()).not.toContain('by its dates')
  })
})

/** Schedule D and the Capital Loss Carryover Worksheet, line by line as printed, in whole dollars. */
const printed = (c: CapitalInput, distributions: number, status: FilingStatus) => {
  const r = (n: number) => Math.round(Number((n).toFixed(4)))
  const is = (term: string, reporting: string) => c.sales.filter(s => s.term === term && s.reporting === reporting)
  const plain = (s: Sale) => s.correctCost === null && s.washLoss === 0
  const line1a = (term: string) => { const l = is(term, 'basis').filter(plain); return r(l.reduce((t, s) => t + s.proceeds, 0)) - r(l.reduce((t, s) => t + (s.cost ?? 0), 0)) }
  const listed = (term: string, reporting: string) => is(term, reporting).filter(s => reporting !== 'basis' || !plain(s))
    .map(s => r(s.proceeds) - r(s.correctCost ?? s.cost ?? 0) + r(s.washLoss)).reduce((a, b) => a + b, 0)
  const l7 = line1a('short') + listed('short', 'basis') + listed('short', 'noBasis') + listed('short', 'none') - r(c.carryover.short)
  const l15 = line1a('long') + listed('long', 'basis') + listed('long', 'noBasis') + listed('long', 'none') + distributions - r(c.carryover.long)
  const l16 = l7 + l15
  const l21 = l16 < 0 ? Math.min(-l16, status === 'married_separate' ? 1_500 : 3_000) : 0
  return { l7, l15, l16, l7a: l16 >= 0 ? l16 : -l21, preferred: l15 <= 0 || l16 <= 0 ? 0 : l15 < l16 ? l15 : l16 }
}
const worksheet = (income: number, l7: number, l15: number, l7a: number) => {
  const w1 = income, w2 = l7a < 0 ? -l7a : 0, w3 = Math.max(0, w1 + w2), w4 = Math.min(w2, w3)
  let w8 = 0, w13 = 0
  const w5 = l7 < 0 ? -l7 : 0
  if (l7 < 0) { const w6 = l15 > 0 ? l15 : 0, w7 = w4 + w6; w8 = Math.max(0, w5 - w7) }
  if (l15 < 0) { const w9 = -l15, w10 = l7 > 0 ? l7 : 0, w11 = Math.max(0, w4 - w5), w12 = w10 + w11; w13 = Math.max(0, w9 - w12) }
  return { short: w8, long: w13 }
}

describe('against the printed Schedule D, line by line', () => {
  it('agrees on 5,000 random sets of sales, and nothing is lost between years', () => {
    const random = seededRandom(21)
    const cents = (max: number) => Math.round(random() * max * 100) / 100
    const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)]
    const wrong: unknown[] = []
    let losses = 0
    for (let i = 0; i < 5_000; i++) {
      const status = pick(['single', 'married_joint', 'married_separate'] as const)
      const c = capital(Array.from({ length: Math.floor(random() * 7) }, () => {
        const s = sale({ term: pick(['short', 'long'] as const), reporting: pick(['basis', 'noBasis', 'none'] as const), proceeds: cents(9_000), cost: cents(9_000) })
        const extra = random()
        if (extra < 0.2 && s.cost! > s.proceeds) s.washLoss = Math.round((s.cost! - s.proceeds) * random() * 100) / 100
        else if (extra < 0.4 && s.reporting !== 'none') s.correctCost = cents(9_000)
        return s
      }), { carryover: { short: pick([0, cents(4_000)]), long: pick([0, cents(4_000)]) } })
      const distributions = pick([0, Math.round(cents(2_000))])
      const mine = scheduleD(c, distributions * 100, status, n => Math.round(n / 100) * 100)
      const paper = printed(c, distributions, status)
      if (paper.l16 < 0) losses++
      const got = { l7: mine.short / 100, l15: mine.long / 100, l16: mine.net / 100, l7a: mine.line7a / 100, preferred: mine.preferred / 100 }
      const income = Math.round((random() - 0.4) * 20_000)
      const left = carryoverToNextYear(mine, income * 100)
      const sheet = worksheet(income, paper.l7, paper.l15, paper.l7a)
      const used = Math.min(-Math.min(0, paper.l7a), Math.max(0, income - Math.min(0, paper.l7a)))
      const kept = paper.l16 < 0 ? -paper.l16 - used : 0
      const same = (Object.keys(got) as Array<keyof typeof got>).every(k => got[k] === paper[k])
      if (!same || left.short !== sheet.short * 100 || left.long !== sheet.long * 100 || sheet.short + sheet.long !== kept) wrong.push([c, got, paper, left, sheet, kept])
    }
    expect(wrong.slice(0, 2)).toEqual([])
    expect(losses).toBeGreaterThan(1_000)
  })
})

describe('what it refuses, with the reason', () => {
  const gain = sale({ proceeds: 10, cost: 5 }), loss = sale({ proceeds: 5, cost: 10 })
  it.each<[string, CapitalInput, string]>([
    ['the special question unanswered', capital([gain], { special: '' }), 'special rules'],
    ['sales with special rules', capital([gain], { special: 'yes' }), 'not worked out here'],
    ['the wash sale question unanswered', capital([loss], { otherWash: '' }), 'buying the same shares again'],
    ['a wash sale the broker does not show', capital([loss], { otherWash: 'yes' }), 'within 30 days'],
    ['a total, which can hide a loss', capital([sale({ kind: 'total', proceeds: 10, cost: 5 })], { otherWash: '' }), 'buying the same shares again'],
    ['no cost', capital([sale({ proceeds: 10, cost: null })]), 'enter what it cost'],
    ['no term', capital([sale({ ...gain, term: '' })]), 'more than a year'],
    ['no box 12', capital([sale({ ...gain, reporting: '' })]), 'box 12'],
    ['a total without a 1099-B', capital([sale({ ...gain, kind: 'total', reporting: 'none' })]), 'one at a time'],
    ['a total with a corrected cost', capital([sale({ ...gain, kind: 'total', correctCost: 6 })]), 'by itself'],
    ['a wash sale and a corrected cost', capital([sale({ ...loss, correctCost: 11, washLoss: 1 })]), 'both cannot be changed'],
    ['a wash sale larger than the loss', capital([sale({ ...loss, washLoss: 5.01 })]), 'more than the loss'],
    ['a sale in another year', capital([sale({ ...gain, sold: '2024-12-31' })]), 'not in 2025'],
    ['sold before it was bought', capital([sale({ ...gain, acquired: '2025-07-01' })]), 'before it was bought'],
    ['inherited and short-term', capital([sale({ ...gain, acquired: 'INHERITED' })]), 'inherited'],
    ['a negative amount', capital([sale({ proceeds: -10 })]), 'zero or more'],
    ['a negative carryover', capital([], { carryover: { short: -10, long: 0 } }), 'zero or more'],
    ['an unreadable amount', capital([sale({ proceeds: Number.NaN })]), 'must be a number'],
  ])('%s', (_name, c, reason) => { expect(refusal(c)).toContain(reason) })

  it('asks nothing about wash sales when every sale made money, or special rules when nothing was sold', () => {
    expect(refusal(capital([gain], { otherWash: '' }))).toBe('')
    expect(refusal(capital([], { special: '', otherWash: '', carryover: { short: 5, long: 0 } }))).toBe('')
  })
})

describe('the card', () => {
  const draft = (over: Partial<SaleDraft>, amounts: Partial<SaleDraft['amounts']>) => {
    const s = emptySale(1, over.kind ?? 'sale')
    return { ...emptyStockSales(), sales: [{ ...s, ...over, amounts: { ...s.amounts, ...amounts } }] }
  }
  it('reads the amounts, leaves out an untouched card, and keeps an empty cost empty', () => {
    expect(capitalFrom({ ...emptyStockSales(), sales: [emptySale(1, 'sale')] }).sales).toEqual([])
    expect(capitalFrom(draft({ term: 'short', reporting: 'basis' }, { proceeds: '$1,200.50' })).sales[0]).toMatchObject({ proceeds: 1_200.5, cost: null, correctCost: null })
    expect(capitalFrom(draft({}, { proceeds: '5', cost: '0' })).sales[0].cost).toBe(0)
  })
  it('refuses a cost marked wrong with no right one, and ignores one that is not in use', () => {
    const wrong = draft({ term: 'short', reporting: 'basis', costWrong: true, acquired: '2025-01-15', sold: '2025-06-20' }, { proceeds: '5', cost: '1' })
    expect(refusal({ ...capitalFrom(wrong), special: 'no' })).toContain('enter the correct cost')
    const none = draft({ term: 'short', reporting: 'none', costWrong: true }, { proceeds: '5', cost: '1', correctCost: 'abc' })
    expect(capitalFrom(none).sales[0].correctCost).toBeNull()
    expect(unreadableSales(none)).toEqual([])
  })
  it('names what it cannot read', () => {
    expect(unreadableSales({ ...draft({ description: 'ABC' }, { proceeds: 'about 5', cost: '3' }), carriedLong: 'x' })).toEqual(['ABC proceeds', 'long-term loss carried over'])
  })
  it('an inherited sale is long-term, and a total has no dates', () => {
    expect(capitalFrom(draft({ bought: 'INHERITED', term: 'short' }, { cost: '1' })).sales[0]).toMatchObject({ term: 'long', acquired: 'INHERITED' })
    expect(capitalFrom(draft({ kind: 'total', acquired: '2020-01-01', sold: '2020-01-02' }, { cost: '1' })).sales[0]).toMatchObject({ acquired: '', sold: '' })
  })
})
