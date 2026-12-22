import { describe, expect, it } from 'vitest'
import { decideEic, eicAmount, eicQuestions, emptyEicAnswers, type EicAnswers } from '../tax/earnedIncomeCredit'
import { estimateFederalTax, type TaxInput } from '../tax/federalEstimate'
import { FEDERAL_YEARS } from '../tax/federalTables'
import irsEicTable from './fixtures/irsEicTable.json'

describe('the amount, against the official IRS Earned Income Credit Table', () => {
  // Publication 1040: single/head of household 0-3 children, then joint 0-3.
  // -1 marks the cells printed as a footnote; those are checked below.
  it.each([2025, 2026])('%s: every printed cell', (year) => {
    const eic = FEDERAL_YEARS[year].earnedIncomeCredit
    const rows = (irsEicTable as Record<string, number[][]>)[year]
    expect(rows.length).toBeGreaterThan(1_300)
    const wrong: number[][] = []
    for (const [from, ...printed] of rows) {
      for (const wages of [Math.max(1, from), from + 49]) {
        printed.forEach((credit, c) => {
          const mine = eicAmount(wages, c % 4, c >= 4, eic)
          if (credit !== -1 && mine !== credit) wrong.push([wages, c, credit, mine])
        })
      }
    }
    expect(wrong).toEqual([])
  })

  // The table's footnotes: [year, joint, children, just under the limit, credit].
  it.each([
    [2025, false, 0, 19_103, 0], [2025, true, 0, 26_213, 1], [2025, false, 1, 50_433, 3], [2025, false, 2, 57_309, 1],
    [2025, true, 1, 57_553, 0], [2025, false, 3, 61_554, 1], [2025, true, 2, 64_429, 3], [2025, true, 3, 68_674, 3],
    [2026, false, 0, 19_539, 2], [2026, true, 0, 26_819, 1], [2026, false, 1, 51_592, 3], [2026, false, 2, 58_628, 3],
    [2026, true, 1, 58_862, 1], [2026, false, 3, 62_973, 2], [2026, true, 2, 65_898, 5], [2026, true, 3, 70_243, 5],
  ] as Array<[number, boolean, number, number, number]>)('%s joint=%s %s children at $%s: $%s, and nothing at the limit', (year, joint, children, wages, credit) => {
    const eic = FEDERAL_YEARS[year].earnedIncomeCredit
    expect(eicAmount(wages, children, joint, eic)).toBe(credit)
    expect(eicAmount(wages + 1, children, joint, eic)).toBe(0)
  })

  it('four children earn the same as three', () => {
    const eic = FEDERAL_YEARS[2025].earnedIncomeCredit
    expect(eicAmount(20_000, 4, false, eic)).toBe(8_046)
  })
})

const yes = (over: Partial<EicAnswers> = {}): EicAnswers => ({
  qualifyingChildren: 1, validSsns: 'yes', residentAllYear: 'yes', anothersQualifyingChild: 'no', age25to64: 'yes', mainHomeInUs: 'yes', ...over,
})

describe('who may claim it', () => {
  it('is never assumed: any open question leaves it undecided', () => {
    expect(decideEic('single', 0, undefined).status).toBe('unanswered')
    expect(decideEic('single', 0, emptyEicAnswers()).status).toBe('unanswered')
    for (const key of ['validSsns', 'residentAllYear', 'anothersQualifyingChild'] as const) {
      expect([key, decideEic('head_of_household', 1, yes({ [key]: '' })).status]).toEqual([key, 'unanswered'])
    }
    expect(decideEic('head_of_household', 1, yes({ qualifyingChildren: null })).status).toBe('unanswered')
    expect(decideEic('single', 0, yes({ age25to64: '' })).status).toBe('unanswered')
    // More children than there are dependents is not an answer.
    expect(decideEic('head_of_household', 1, yes({ qualifyingChildren: 2 })).status).toBe('unanswered')
  })

  it('with a child, age does not matter; without one it does', () => {
    expect(decideEic('head_of_household', 1, yes({ age25to64: 'no', mainHomeInUs: '' }))).toEqual({ status: 'eligible', children: 1 })
    expect(decideEic('head_of_household', 1, yes({ qualifyingChildren: 0, age25to64: 'no' }))).toMatchObject({ status: 'ineligible', tick27c: false })
    expect(decideEic('single', 0, yes({ age25to64: 'no' })).status).toBe('ineligible')
  })

  it('the instructions\' "tick line 27c" cases', () => {
    for (const over of [{ validSsns: 'no' }, { residentAllYear: 'no' }, { anothersQualifyingChild: 'yes' }] as Array<Partial<EicAnswers>>) {
      expect(decideEic('single', 1, yes(over))).toMatchObject({ status: 'ineligible', tick27c: true })
    }
    expect(decideEic('single', 0, yes({ mainHomeInUs: 'no' }))).toMatchObject({ status: 'ineligible', tick27c: true })
  })

  it('a joint return is not asked about being someone else\'s child', () => {
    expect(eicQuestions('married_joint', 1, emptyEicAnswers())).toEqual(['validSsns', 'residentAllYear', 'qualifyingChildren'])
    expect(decideEic('married_joint', 1, yes({ anothersQualifyingChild: 'yes' })).status).toBe('eligible')
  })
})

describe('in the estimate', () => {
  const input = (over: Partial<TaxInput>): TaxInput => ({
    year: 2025, filingStatus: 'single', taxpayer: { age65OrOlder: false, blind: false }, qualifyingChildren: 0, otherDependents: 0, canBeClaimedAsDependent: false,
    w2s: [{ owner: 'taxpayer', wages: 12_000, federalWithheld: 0, socialSecurityWages: 12_000, socialSecurityWithheld: 744, medicareWages: 12_000, medicareWithheld: 174 }], ...over,
  })
  const run = (over: Partial<TaxInput>) => { const r = estimateFederalTax(input(over)); if (!r.ok) throw new Error(r.refusal); return r }

  // 2025 single, wages 12,000, no children: 649 - 7.65% x (12,025 - 10,620) = 541.52 -> 542
  it('is added to the refund once every question is answered', () => {
    const r = run({ eic: yes({ qualifyingChildren: null }) })
    expect(r.lines.find(l => l.label === 'Earned income credit')?.amount).toBe(542)
    expect(r.refundOrOwed).toBe(542)
  })
  it('is left out, and said to be, until then', () => {
    const r = run({})
    expect(r.refundOrOwed).toBe(0)
    expect(r.notes.some(n => n.includes('Answer the questions'))).toBe(true)
  })
  it('is left to irs.gov on a separate return', () => {
    const r = run({ filingStatus: 'married_separate', eic: yes({ qualifyingChildren: null }) })
    expect(r.detail.eic).toBe(0)
    expect(r.notes.some(n => n.includes('separate return'))).toBe(true)
  })
  it('says when 2026 Schedule 3-A may change it', () => {
    expect(run({ year: 2026, eic: yes({ qualifyingChildren: null }) }).notes.some(n => n.includes('Schedule 3-A'))).toBe(true)
  })
})
