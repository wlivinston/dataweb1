// The earned income credit (Form 1040 line 27a), for people whose earned
// income is W-2 wages.
//
// Two separate questions:
//  - who may claim it: the steps in the Form 1040 instructions for line 27a
//    (2025) and Publication 596 (2026), asked as yes/no questions;
//  - how much: the IRS prints a table in $50 rows. Its figures are the
//    statutory formula at each row's midpoint, rounded half up, with two
//    exceptions the table makes: a row that contains the point where the
//    credit peaks or starts to fall shows the maximum, and the last row ends
//    at the income limit. taxEic.test.ts checks every printed figure.
//
// An unanswered question leaves the credit out and says so. It is never
// assumed: claiming it wrongly can bar someone from it for 2 to 10 years.

import type { FederalYear, FilingStatus } from './federalTables';

type YesNo = 'yes' | 'no' | '';

export interface EicAnswers {
  /** Children who meet the credit's own rules, a valid SSN included; null until answered. */
  qualifyingChildren: number | null;
  /** The filer (and spouse) has a Social Security number valid for work. A
   *  child without one is left out of the count, not a bar to the credit. */
  validSsns: YesNo;
  /** U.S. citizen or resident all year (both spouses). */
  residentAllYear: YesNo;
  /** Could be someone else's qualifying child (not asked on a joint return). */
  anothersQualifyingChild: YesNo;
  /** No children: at least 25 and under 65 at year end (either spouse). */
  age25to64: YesNo;
  /** No children: main home in the U.S. for more than half the year. */
  mainHomeInUs: YesNo;
}

export const emptyEicAnswers = (): EicAnswers => ({
  qualifyingChildren: null, validSsns: '', residentAllYear: '', anothersQualifyingChild: '', age25to64: '', mainHomeInUs: '',
});

export type EicDecision =
  | { status: 'eligible'; children: number }
  /** `tick27c`: the instructions say to tick the "not claiming" box. */
  | { status: 'ineligible'; reason: string; tick27c: boolean }
  | { status: 'unanswered' };

/** The questions that still matter, given the answers so far. */
export const eicQuestions = (status: FilingStatus, dependents: number, answers: EicAnswers): Array<keyof EicAnswers> => {
  const asked: Array<keyof EicAnswers> = ['validSsns', 'residentAllYear'];
  if (status !== 'married_joint') asked.push('anothersQualifyingChild');
  if (dependents > 0) asked.push('qualifyingChildren');
  if (dependents === 0 || answers.qualifyingChildren === 0) asked.push('age25to64', 'mainHomeInUs');
  return asked;
};

export function decideEic(status: FilingStatus, dependents: number, answers: EicAnswers | undefined): EicDecision {
  if (!answers) return { status: 'unanswered' };
  const no = (reason: string, tick27c = true): EicDecision => ({ status: 'ineligible', reason, tick27c });
  // One "no" settles it, whatever is still unanswered.
  if (answers.validSsns === 'no') return no('You (and your spouse) need a Social Security number that is valid for work.');
  if (answers.residentAllYear === 'no') return no('You (and your spouse) must be U.S. citizens or residents for the whole year.');
  if (status !== 'married_joint' && answers.anothersQualifyingChild === 'yes') return no('You could be someone else\'s qualifying child.');
  const asked = eicQuestions(status, dependents, answers);
  if (asked.includes('age25to64') && answers.age25to64 === 'no') return no('Without a qualifying child, you (or your spouse) must be at least 25 and under 65 at the end of the year.', false);
  if (asked.includes('mainHomeInUs') && answers.mainHomeInUs === 'no') return no('Without a qualifying child, your main home must be in the U.S. for more than half the year.');
  const open = asked.some(key => answers[key] === '' || answers[key] === null);
  if (open) return { status: 'unanswered' };
  const children = dependents === 0 ? 0 : answers.qualifyingChildren ?? 0;
  if (!Number.isInteger(children) || children < 0 || children > dependents) return { status: 'unanswered' };
  return { status: 'eligible', children };
}

/** Statutory rates (section 32(b)), for 0, 1, 2 and 3 or more children. */
const CREDIT_RATE = [0.0765, 0.34, 0.4, 0.45] as const;
const PHASE_OUT_RATE = [0.0765, 0.1598, 0.2106, 0.2106] as const;

/** The credit in whole dollars, as the IRS EIC Table prints it. */
export function eicAmount(wages: number, children: number, joint: boolean, eic: FederalYear['earnedIncomeCredit']): number {
  const k = Math.min(3, children);
  const limit = eic.incomeLimit[joint ? 'joint' : 'other'][k];
  if (wages < 1 || wages >= limit) return 0;
  const from = Math.floor(wages / 50) * 50;
  const to = Math.min(from + 50, limit);
  const max = eic.maximum[k];
  const peak = eic.earnedAmount[k];
  const start = eic.phaseOutStart[joint ? 'joint' : 'other'][k];
  const contains = (point: number) => from < point && point < to;
  if (contains(peak) || contains(start)) return max;
  const middle = (from + to) / 2;
  const amount = middle < peak ? CREDIT_RATE[k] * middle : middle > start ? max - PHASE_OUT_RATE[k] * (middle - start) : max;
  // toFixed absorbs float noise so an exact half rounds up, as printed.
  return Math.max(0, Math.min(max, Math.floor(Number((amount + 0.5).toFixed(6)))));
}

/**
 * Worksheet A: the table is looked up for earned income, and again for
 * adjusted gross income once that reaches the start of the phase-out; the
 * smaller figure is the credit.
 */
export function eicForIncome(wages: number, agi: number, children: number, joint: boolean, eic: FederalYear['earnedIncomeCredit']): number {
  const onWages = eicAmount(wages, children, joint, eic);
  if (agi === wages || agi < eic.phaseOutStart[joint ? 'joint' : 'other'][Math.min(3, children)]) return onWages;
  return Math.min(onWages, eicAmount(agi, children, joint, eic));
}
