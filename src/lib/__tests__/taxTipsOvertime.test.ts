import { describe, expect, it } from 'vitest'
import { estimateFederalTax, type TaxInput, type W2 } from '../tax/federalEstimate'
import { FEDERAL_YEARS } from '../tax/federalTables'
import { minimumTaxCents } from '../tax/investmentIncome'
import { OVERTIME_METHODS, qualifiedOvertime, type TipsOvertimeAnswers } from '../tax/tipsOvertime'
import type { W2BoxRead, W2PayKey } from '../tax/w2Parse'
import { answersOf, applySavedPay, emptyPay, emptyTipsOvertimeDraft, fillPay, payOf, payToSave, stillUnread, unusablePay, type TipsOvertimeDraft } from '../tax/tipsOvertimeDrafts'

const w2 = (wages: number, over: Partial<W2> = {}): W2 => ({
  owner: 'taxpayer', wages, federalWithheld: 0, socialSecurityWages: wages, socialSecurityWithheld: Math.round(wages * 6.2) / 100,
  medicareWages: wages, medicareWithheld: Math.round(wages * 1.45) / 100, ...over,
})
const YES: TipsOvertimeAnswers = { validSsn: 'yes', listedOccupation: 'yes', voluntary: 'yes', allReported: 'yes', flsa: 'yes' }
const estimate = (over: Partial<TaxInput>) => estimateFederalTax({
  year: 2025, filingStatus: 'single', taxpayer: { age65OrOlder: false, blind: false }, qualifyingChildren: 0, otherDependents: 0,
  canBeClaimedAsDependent: false, w2s: [], tipsOvertime: YES, ...over,
})
const run = (over: Partial<TaxInput>) => {
  const e = estimate(over)
  if (!e.ok) throw new Error(e.refusal)
  return e
}
const refusal = (over: Partial<TaxInput>) => { const e = estimate(over); return e.ok ? '' : e.refusal }

describe('the tips and overtime deductions, worked by hand', () => {
  // 2025 single, wages 50,000 including tips 18,000 (the instructions' Example 1
  // for tips) and qualified overtime 5,000 (their Example 1 for overtime).
  //   taxable 50,000 - 15,750 - 18,000 - 5,000 = 11,250; row midpoint 11,275 x 10% = 1,127.50 -> 1,128
  it('takes both off taxable income, and not off adjusted gross income', () => {
    const e = run({ w2s: [w2(50_000, { qualifiedTips: 18_000, qualifiedOvertime: 5_000 })] })
    expect(e.detail).toMatchObject({ agi: 50_000, taxable: 11_250, tax: 1_128, additionalDeductions: 23_000 })
    expect(e.detail.tips).toMatchObject({ received: 18_000, capped: 18_000, reduction: 0, deduction: 18_000 })
  })

  // Tips are capped at 25,000 whatever the status; overtime at 12,500, or 25,000 on a joint return.
  it('applies each yearly maximum to the whole return', () => {
    const big = { qualifiedTips: 20_000, qualifiedOvertime: 9_000 }
    const single = run({ w2s: [w2(60_000, big), w2(60_000, big)] }).detail
    expect([single.tips!.received, single.tips!.deduction, single.overtime!.deduction]).toEqual([40_000, 25_000, 12_500])
    const joint = run({ filingStatus: 'married_joint', w2s: [w2(60_000, big), w2(60_000, { ...big, owner: 'spouse' })] }).detail
    expect([joint.tips!.deduction, joint.overtime!.deduction]).toEqual([25_000, 18_000])
  })

  // Line 11: 1.5 becomes 1 and 0.05 becomes 0. $100 for each full $1,000, from each deduction.
  it.each([
    ['single', 150_000, 0], ['single', 150_999.99, 0], ['single', 151_000, 100], ['single', 161_500, 1_100],
    ['head_of_household', 151_000, 100], ['surviving_spouse', 151_000, 100], ['married_joint', 300_999, 0], ['married_joint', 302_000, 200],
  ] as const)('%s at %s: reduced by $%s', (filingStatus, wages, less) => {
    const d = run({ filingStatus, w2s: [w2(wages, { qualifiedTips: 10_000, qualifiedOvertime: 8_000 })] }).detail
    expect([d.tips!.deduction, d.overtime!.deduction]).toEqual([10_000 - less, 8_000 - less])
  })

  // The cap comes before the reduction: 25,000 - 50 x 100 = 20,000 on 30,000 of tips.
  it('caps first and reduces second, down to nothing', () => {
    expect(run({ w2s: [w2(200_000, { qualifiedTips: 30_000 })] }).detail.tips!.deduction).toBe(20_000)
    const gone = run({ w2s: [w2(200_000, { qualifiedTips: 5_000 })] })
    expect(gone.detail.tips).toBeNull()
    expect(gone.notes.join(' ')).toContain('nothing is left at your income')
  })

  it('counts interest in the income that reduces them', () => {
    const interest = [{ payer: 'Bank', interest: 5_000, treasury: 0, federalWithheld: 0, taxExempt: 0 }]
    expect(run({ w2s: [w2(149_000, { qualifiedTips: 10_000 })], interest }).detail.tips!.deduction).toBe(9_600)
  })

  // Form 6251 line 1a adds back only Schedule 1-A's senior deduction.
  // 2025 single, income 500,000: (500,000 - 10,000 - 88,100) taxed 26% to 239,100, then 28%:
  //   401,900 -> 62,166 + 28% x 162,800 (45,584) = 107,750
  it('takes them off the minimum tax too', () => {
    expect(minimumTaxCents({ agi: 50_000_000, tipsAndOvertime: 1_000_000, taxable: 0, preferred: 0, regularTax: 0, table: FEDERAL_YEARS[2025], status: 'single' })).toBe(10_775_000)
  })

  // 2025 joint, wages 300,000, 50,000 deducted: taxable 218,500 ->
  //   2,385 + 8,772 + 22% x 109,750 (24,145) + 24% x 11,800 (2,832) = 38,134.
  // Minimum tax: 26% x (250,000 - 137,000) = 29,380, so none is owed. On the whole
  // 300,000 it would be 42,380, and the return would be refused for nothing.
  it('does not refuse a return over a minimum tax that is not owed', () => {
    const half = { qualifiedTips: 12_500, qualifiedOvertime: 12_500 }
    const e = run({ filingStatus: 'married_joint', w2s: [w2(150_000, half), w2(150_000, { ...half, owner: 'spouse' })] })
    expect(e.detail).toMatchObject({ taxable: 218_500, tax: 38_134 })
  })
})

describe('who may claim them', () => {
  const JOB = w2(50_000, { qualifiedTips: 8_000, qualifiedOvertime: 3_000 })
  it.each<[string, Partial<TipsOvertimeAnswers>, boolean, boolean]>([
    ['all answered', {}, true, true],
    ['SSN not answered', { validSsn: '' }, false, false],
    ['no valid SSN', { validSsn: 'no' }, false, false],
    ['occupation not answered', { listedOccupation: '' }, false, true],
    ['occupation not on the list', { listedOccupation: 'no' }, false, true],
    ['service charges', { voluntary: 'no' }, false, true],
    ['voluntary not answered', { voluntary: '' }, false, true],
    ['reporting not answered', { allReported: '' }, false, true],
    ['overtime not under the FLSA', { flsa: 'no' }, true, false],
    ['overtime law not answered', { flsa: '' }, true, false],
  ])('%s', (_, change, tips, overtime) => {
    const e = run({ w2s: [JOB], tipsOvertime: { ...YES, ...change } })
    expect([e.detail.tips !== null, e.detail.overtime !== null]).toEqual([tips, overtime])
    if (!tips || !overtime) expect(e.notes.some(n => /left out|not included/.test(n))).toBe(true)
  })

  it('leaves them out with no answers at all, and on a separate return', () => {
    expect(run({ w2s: [JOB], tipsOvertime: undefined }).detail.additionalDeductions).toBe(0)
    const separate = run({ filingStatus: 'married_separate', w2s: [JOB] })
    expect(separate.detail.additionalDeductions).toBe(0)
    expect(separate.notes.join(' ')).toContain('joint return')
  })

  it('refuses unreported tips and impossible amounts', () => {
    expect(refusal({ w2s: [JOB], tipsOvertime: { ...YES, allReported: 'no' } })).toContain('Form 4137')
    expect(refusal({ w2s: [w2(20_000, { qualifiedTips: 20_001 })] })).toContain('more than all the pay')
    // All the overtime pay typed as if it were the half.
    expect(refusal({ w2s: [w2(30_000, { qualifiedOvertime: 10_001 })] })).toContain('more than a third')
    expect(run({ w2s: [w2(30_000, { qualifiedOvertime: 10_000 })] }).detail.overtime!.deduction).toBe(10_000)
    expect(refusal({ w2s: [w2(30_000, { qualifiedTips: -1 })] })).toContain('zero or more')
  })
})

describe('box 7 and the box 4 check', () => {
  // Box 3 is 30,000, box 7 is 10,000: box 4 is 6.2% of 40,000 = 2,480.
  const tipped = (tips?: number) => run({ w2s: [w2(40_000, { socialSecurityWages: 30_000, socialSecurityWithheld: 2_480, socialSecurityTips: tips })] }).notes.join(' ')
  it('counts tips in box 7, and points to them when they are missing', () => {
    expect(tipped(10_000)).not.toContain('box 4')
    expect(tipped()).toContain('If box 7 shows tips')
  })
  it('holds boxes 3 and 7 together to the wage base', () => {
    const notes = run({ w2s: [w2(180_000, { socialSecurityWages: 170_000, socialSecurityTips: 10_000, socialSecurityWithheld: 10_918.2 })] }).notes.join(' ')
    expect(notes).toContain('boxes 3 and 7 together are above')
    expect(notes).not.toContain('box 4')
  })
})

describe('what is typed on the page', () => {
  // Examples 1 to 3 of the 2025 instructions all come to 5,000.
  it('turns each kind of overtime amount into the extra half', () => {
    expect(qualifiedOvertime(15_000, 'timeAndHalf')).toBe(5_000)
    expect(qualifiedOvertime(10_000, 'doubleExtra')).toBe(5_000)
    expect(qualifiedOvertime(20_000, 'doubleTotal')).toBe(5_000)
    expect(qualifiedOvertime(5_000, 'half')).toBe(5_000)
    expect(qualifiedOvertime(100, 'timeAndHalf')).toBe(33.33)
    expect(Object.keys(OVERTIME_METHODS)).toHaveLength(4)
  })

  const draft = (over: Partial<TipsOvertimeDraft>, pay = {}): TipsOvertimeDraft => ({ ...emptyTipsOvertimeDraft(), tips: true, overtime: true, answers: YES, pay: { 1: { ...emptyPay(), box7: '9,000', overtime: '3,000', method: 'timeAndHalf', codeTP: '8,500', codeTT: '700', ein: '12-3456789', ...pay } }, ...over })
  it('uses each year\'s own boxes', () => {
    expect(payOf(draft({}), 1, 2025)).toEqual({ socialSecurityTips: 9_000, qualifiedTips: 9_000, qualifiedOvertime: 1_000 })
    expect(payOf(draft({}, { otherTips: '9,400' }), 1, 2025)).toMatchObject({ socialSecurityTips: 9_000, qualifiedTips: 9_400 })
    expect(payOf(draft({}, { otherTips: '0' }), 1, 2025).qualifiedTips).toBe(0)
    expect(payOf(draft({}), 1, 2026)).toEqual({ ein: '12-3456789', socialSecurityTips: 9_000, qualifiedTips: 8_500, qualifiedOvertime: 700 })
    // A 2025 amount never becomes a 2026 one.
    expect(payOf(draft({}, { codeTP: '', codeTT: '' }), 1, 2026)).toMatchObject({ qualifiedTips: 0, qualifiedOvertime: 0 })
  })
  it('counts nothing that is unticked', () => {
    expect(payOf(draft({ tips: false, overtime: false }), 1, 2025)).toEqual({})
    expect(answersOf(draft({ tips: false, answers: { ...YES, allReported: 'no' } }))).toEqual({ validSsn: 'yes', listedOccupation: '', voluntary: '', allReported: '', flsa: 'yes' })
    expect(answersOf(draft({ overtime: false })).flsa).toBe('')
  })
  it('names what cannot be used', () => {
    expect(unusablePay(draft({}), [1], 2025)).toEqual([])
    expect(unusablePay(draft({}, { box7: 'x', method: '' }), [5, 1], 2025)).toEqual(['W-2 #2 box 7', 'W-2 #2 overtime (choose what the amount is)'])
    expect(unusablePay(draft({}, { codeTP: 'x', codeTT: 'y', method: '' }), [1], 2026)).toEqual(['W-2 #1 box 12 code TP', 'W-2 #1 box 12 code TT'])
    expect(unusablePay(draft({ tips: false, overtime: false }, { box7: 'x', method: '' }), [1], 2025)).toEqual([])
  })
})

describe('amounts read from a W-2 and saved ones', () => {
  const box = (value: number): W2BoxRead => ({ value, confidence: 'agreed', seen: [value], at: { x: 0, y: 0, right: 0, height: 0, page: 1 } })
  const file = (year: number | null, pay: Partial<Record<W2PayKey, number>>, payUnread: W2PayKey[] = [], ein: string | null = null) => ({
    ok: true as const, year, employer: null, boxes: {}, copies: 1, notes: [], payUnread, ein,
    pay: Object.fromEntries(Object.entries(pay).map(([k, v]) => [k, box(v)])),
  })

  it('fills the card and opens the parts it needs', () => {
    const d = fillPay(emptyTipsOvertimeDraft(), 3, file(2026, { socialSecurityTips: 9_000.5, codeTP: 8_500, codeTT: 700 }, [], '12-3456789'))
    expect([d.tips, d.overtime]).toEqual([true, true])
    expect(payOf(d, 3, 2026)).toEqual({ ein: '12-3456789', socialSecurityTips: 9_000.5, qualifiedTips: 8_500, qualifiedOvertime: 700 })
    // No answer is assumed, so nothing is deducted yet.
    expect(answersOf(d)).toEqual({ validSsn: '', listedOccupation: '', voluntary: '', allReported: '', flsa: '' })
  })
  it('stays closed for a W-2 with no tips or overtime', () => {
    expect(fillPay(emptyTipsOvertimeDraft(), 1, file(2026, { socialSecurityTips: 0 }, [], '12-3456789'))).toMatchObject({ tips: false, overtime: false })
  })
  it('opens for an amount that was seen but not read, until it is typed or withdrawn', () => {
    const d = fillPay(emptyTipsOvertimeDraft(), 1, file(2026, {}, ['codeTP', 'codeTT']))
    expect([d.tips, d.overtime]).toEqual([true, true])
    expect(stillUnread(d, 1, ['codeTP', 'codeTT'], 2026)).toEqual(['codeTP', 'codeTT'])
    expect(stillUnread({ ...d, pay: { 1: { ...emptyPay(), codeTP: '0' } } }, 1, ['codeTP', 'codeTT'], 2026)).toEqual(['codeTT'])
    expect(stillUnread({ ...d, overtime: false }, 1, ['codeTP', 'codeTT'], 2026)).toEqual(['codeTP'])
    // The 2025 card has no such boxes to type in.
    expect(stillUnread(d, 1, ['codeTP', 'codeTT'], 2025)).toEqual([])
  })
  it('keeps what was already typed on that W-2', () => {
    const typed: TipsOvertimeDraft = { ...emptyTipsOvertimeDraft(), overtime: true, pay: { 1: { ...emptyPay(), overtime: '900', method: 'half' } } }
    expect(fillPay(typed, 1, file(2025, { socialSecurityTips: 100 })).pay[1]).toMatchObject({ overtime: '900', method: 'half', box7: '100.00' })
  })

  it('saves only what the W-2 prints and the card shows, and reads it back', () => {
    const d: TipsOvertimeDraft = { ...emptyTipsOvertimeDraft(), tips: true, overtime: true, pay: { 1: { ...emptyPay(), box7: '9,000', otherTips: '5', overtime: '300', method: 'half', codeTP: '8,500', codeTT: '700.25', ein: '123456789' } } }
    const saved = payToSave(d, 1, 2026)
    expect(saved).toEqual({ ok: true, pay: { socialSecurityTips: 9_000, codeTP: 8_500, codeTT: 700.25, ein: '12-3456789' } })
    expect(payToSave(d, 1, 2025)).toEqual({ ok: true, pay: { socialSecurityTips: 9_000 } })
    expect(payToSave({ ...d, tips: false, overtime: false }, 1, 2026)).toEqual({ ok: true, pay: {} })
    if (saved.ok) expect(payOf(applySavedPay(emptyTipsOvertimeDraft(), 7, saved.pay), 7, 2026)).toEqual({ ein: '12-3456789', socialSecurityTips: 9_000, qualifiedTips: 8_500, qualifiedOvertime: 700.25 })
    expect(applySavedPay(emptyTipsOvertimeDraft(), 7, {})).toMatchObject({ tips: false, overtime: false })
  })
  it('does not save an amount or employer number that cannot be right', () => {
    const d = (pay: object): TipsOvertimeDraft => ({ ...emptyTipsOvertimeDraft(), tips: true, pay: { 1: { ...emptyPay(), ...pay } } })
    expect(payToSave(d({ box7: 'abc' }), 1, 2026)).toMatchObject({ ok: false })
    // A Social Security number typed in box b is never sent.
    expect(payToSave(d({ ein: '123-45-6789' }), 1, 2026)).toMatchObject({ ok: false })
  })
})
