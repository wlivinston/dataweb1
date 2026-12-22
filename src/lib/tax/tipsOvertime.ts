// The 2025-2028 deductions for tips and overtime (Schedule 1-A, Parts II and III).
//
// Rules from the Schedule 1-A instructions, IRS fact sheet FS-2026-13 and the
// W-2 instructions. What counts differs by year:
//  - 2025: Form W-2 does not separate either amount. Tips may be taken from box
//    7, box 14 or the monthly tip reports; overtime is worked out from pay
//    statements by the instructions' methods (OVERTIME_METHODS).
//  - 2026 on: only what the W-2 shows in box 12, codes TP and TT. An employee
//    may not use their own records; a wrong W-2 needs a W-2c.
// Like the earned income credit, neither is included until its questions are
// answered.

import type { FederalYear, FilingStatus } from './federalTables';

export type Answer = 'yes' | 'no' | '';

export interface TipsOvertimeAnswers {
  /** Whoever received the pay has a Social Security number valid for work. */
  validSsn: Answer;
  /** Every tip was in an occupation on the IRS list. */
  listedOccupation: Answer;
  /** Freely given, the customer deciding the amount. */
  voluntary: Answer;
  /** Reported to the employer, with no allocated tips in box 8. */
  allReported: Answer;
  /** Overtime the Fair Labor Standards Act requires. */
  flsa: Answer;
}
export const emptyTipsOvertimeAnswers = (): TipsOvertimeAnswers => ({ validSsn: '', listedOccupation: '', voluntary: '', allReported: '', flsa: '' });

export type ClaimDecision = { status: 'claim' } | { status: 'unanswered' } | { status: 'ineligible'; reason: string };

const NO_SSN = 'Whoever received the pay needs a Social Security number that is valid for work.';
const SEPARATE = 'When married, it needs a joint return.';

const decide = (status: FilingStatus, checks: Array<[Answer, string]>): ClaimDecision => {
  if (status === 'married_separate') return { status: 'ineligible', reason: SEPARATE };
  const failed = checks.find(([answer]) => answer === 'no');
  if (failed) return { status: 'ineligible', reason: failed[1] };
  return { status: checks.every(([answer]) => answer === 'yes') ? 'claim' : 'unanswered' };
};

export const decideTips = (status: FilingStatus, answers: TipsOvertimeAnswers | undefined): ClaimDecision => {
  const a = answers ?? emptyTipsOvertimeAnswers();
  return decide(status, [
    [a.validSsn, NO_SSN],
    [a.listedOccupation, 'Only tips from an occupation on the IRS list count. If some of yours were, enter only those.'],
    [a.voluntary, 'Automatic gratuities and service charges do not count. If some of your tips were freely given, enter only those.'],
    [a.allReported, 'Tips not reported to your employer need Form 4137.'],
  ]);
};

export const decideOvertime = (status: FilingStatus, answers: TipsOvertimeAnswers | undefined): ClaimDecision => {
  const a = answers ?? emptyTipsOvertimeAnswers();
  return decide(status, [
    [a.validSsn, NO_SSN],
    [a.flsa, 'Only overtime that federal law (the Fair Labor Standards Act) requires counts. If some of yours was, enter only that part.'],
  ]);
};

/** From January 2026 the W-2 shows both amounts, and only those may be used. */
export const shownOnW2 = (year: number): boolean => year >= 2026;

/**
 * How the 2025 instructions turn what a pay statement shows into the "half" of
 * time and a half, the only part that counts (methods 1 to 4 and Examples 1 to 3).
 */
export const OVERTIME_METHODS = {
  half: { label: 'Only the extra half ("FLSA overtime premium", or box 14)', divideBy: 1 },
  timeAndHalf: { label: 'All pay for the overtime hours, at time and a half', divideBy: 3 },
  doubleTotal: { label: 'All pay for the overtime hours, at double time', divideBy: 4 },
  doubleExtra: { label: 'Only the extra above regular pay, at double time', divideBy: 2 },
} as const;
export type OvertimeMethod = keyof typeof OVERTIME_METHODS;

export const qualifiedOvertime = (amount: number, method: OvertimeMethod): number =>
  Math.round((amount * 100) / OVERTIME_METHODS[method].divideBy) / 100;

export interface ClaimLines {
  /** Everything entered (2025 lines 6 and 14c). */
  received: number;
  /** After the yearly maximum. */
  capped: number;
  threshold: number;
  over: number;
  /** Whole thousands over the threshold: a part of a thousand is dropped. */
  thousands: number;
  reduction: number;
  deduction: number;
}

/** Schedule 1-A Part II or III, in cents (`thousands` is a count). */
export function claimLines(received: number, agi: number, joint: boolean, rule: FederalYear['tipsDeduction']): ClaimLines {
  const side = joint ? 'joint' : 'other';
  const capped = Math.min(received, rule.maximum[side] * 100);
  const threshold = rule.phaseOutStart[side] * 100;
  const over = Math.max(0, agi - threshold);
  const thousands = Math.floor(over / 100_000);
  const reduction = thousands * rule.perThousand * 100;
  return { received, capped, threshold, over, thousands, reduction, deduction: Math.max(0, capped - reduction) };
}

/** An employer identification number as the form prints it, or null. */
export const einOf = (value: string | undefined): string | null => {
  const match = /^\s*(\d{2})[-\s]?(\d{7})\s*$/.exec(value ?? '');
  return match ? `${match[1]}-${match[2]}` : null;
};
