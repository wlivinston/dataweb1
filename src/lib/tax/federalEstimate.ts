// A federal income tax estimate from W-2s, interest, dividends and stock
// sales, laid out the way Form 1040 does it.
//
// Scope, deliberately narrow: wages from W-2s, interest and dividends from
// 1099-INT and 1099-DIV (investmentIncome.ts), sales of stocks and funds
// (stockSales.ts), the standard deduction (with
// the 65+/blind additions), the 2025-2028 senior, tips and overtime deductions
// (tipsOvertime.ts), the ordinary
// brackets, the child tax credit and credit for other dependents (Schedule
// 8812), Additional Medicare Tax (Form 8959) and excess Social Security
// withholding. Everything else is listed as not included, and a situation the
// rules here would get wrong is refused rather than estimated.
//
// Two IRS details that change the answer by dollars, both applied:
//  - Below $100,000 of taxable income Form 1040 requires the Tax Table, whose
//    rows are $50 wide (narrower below $3,000) and whose tax is the schedule
//    tax at the row's MIDPOINT, rounded half up to whole dollars. The exact
//    schedule would differ from the 1040 by up to ~$6.
//  - The child tax credit phases out by $50 per $1,000 of income over the
//    threshold, or any fraction of $1,000.
//
// Money is integer cents throughout.

import {
  ACTC_EARNED_INCOME_FLOOR, ACTC_RATE, ADDITIONAL_MEDICARE_RATE, ADDITIONAL_MEDICARE_THRESHOLD, FEDERAL_YEARS,
  MEDICARE_RATE, RATES, SOCIAL_SECURITY_RATE, TAX_TABLE_LIMIT,
  type Brackets, type FederalYear, type FilingStatus,
} from './federalTables';
import {
  minimumTaxCents, preferredTaxCents, KIDDIE_TAX_LIMIT, NET_INVESTMENT_RATE, NET_INVESTMENT_THRESHOLD,
  type DividendStatement, type InterestStatement,
} from './investmentIncome';
import { claimLines, decideOvertime, decideTips, shownOnW2, type ClaimDecision, type ClaimLines, type TipsOvertimeAnswers } from './tipsOvertime';
import {
  carryoverToNextYear, needsScheduleD, salesRefusal, scheduleD, termDoubts,
  type CapitalInput, type ScheduleD,
} from './stockSales';
import { decideEic, eicForIncome, type EicAnswers, type EicDecision } from './earnedIncomeCredit';

export interface W2 {
  /** Whose W-2: only joint returns have a spouse's. */
  owner: 'taxpayer' | 'spouse';
  employer?: string;
  /** Box 1 */ wages: number;
  /** Box 2 */ federalWithheld: number;
  /** Box 3 */ socialSecurityWages: number;
  /** Box 4 */ socialSecurityWithheld: number;
  /** Box 5 */ medicareWages: number;
  /** Box 6 */ medicareWithheld: number;
  /** Box 7 */ socialSecurityTips?: number;
  /** Tips and overtime that qualify for Schedule 1-A (tipsOvertime.ts). */
  qualifiedTips?: number;
  qualifiedOvertime?: number;
  /** Box b, asked only for the 2026 Schedule 1-A. */
  ein?: string;
}

export interface Person {
  age65OrOlder: boolean;
  blind: boolean;
}

export interface TaxInput {
  year: number;
  filingStatus: FilingStatus;
  taxpayer: Person;
  /** Joint returns only. */
  spouse?: Person;
  /** Qualifying children under 17 at the end of the year. */
  qualifyingChildren: number;
  /** Other dependents (credit for other dependents). */
  otherDependents: number;
  /** Someone else can claim the taxpayer (or spouse) as a dependent. */
  canBeClaimedAsDependent: boolean;
  w2s: W2[];
  interest?: InterestStatement[];
  dividends?: DividendStatement[];
  /** Sales of stocks and funds, and losses carried over from last year. */
  capital?: CapitalInput;
  /** Answers for the earned income credit; left out until they settle it. */
  eic?: EicAnswers;
  /** Answers for the tips and overtime deductions; left out until they settle them. */
  tipsOvertime?: TipsOvertimeAnswers;
  /**
   * Round each line to whole dollars as it is worked out, the way a filed
   * Form 1040 is. The download uses this; the on-screen estimate keeps cents.
   */
  wholeDollars?: boolean;
  /**
   * Schedule B is attached, so its total is the sum of the whole-dollar
   * amounts listed on it, not the rounded sum of the cents.
   */
  listPayers?: boolean;
}

/** The amounts behind the lines, in dollars, for filling in the forms. */
export interface EstimateDetail {
  wages: number;
  /** 1040 lines 2a, 2b, 3a, 3b and 7a. */
  taxExemptInterest: number;
  interest: number;
  qualifiedDividends: number;
  dividends: number;
  /** Line 7a. Negative for a loss. */
  capitalGains: number;
  /** Schedule D in CENTS, when one is filed, and the losses left for next year in dollars. */
  scheduleD: ScheduleD | null;
  carryover: { short: number; long: number };
  /** Interest, dividends and any capital gain (a loss does not reduce it). */
  investmentIncome: number;
  agi: number;
  /** Tax withheld on 1099s (line 25b). */
  withheldOn1099s: number;
  /** Form 8960 lines 14, 15 and 17. */
  netInvestmentThreshold: number;
  overInvestmentThreshold: number;
  netInvestmentTax: number;
  standardDeduction: number;
  seniorStart: number;
  seniorReduction: number;
  seniorEach: number;
  seniorTotal: number;
  /** Schedule 1-A Parts II and III; null when not claimed or nothing is left. */
  tips: ClaimLines | null;
  overtime: ClaimLines | null;
  tipsStatus: ClaimDecision['status'] | 'none';
  overtimeStatus: ClaimDecision['status'] | 'none';
  /** Schedule 1-A's total. */
  additionalDeductions: number;
  taxable: number;
  tax: number;
  childCreditThreshold: number;
  /** Schedule 8812 line 10: income over the threshold, up to the next $1,000. */
  childCreditExcess: number;
  childCreditReduction: number;
  childCreditAfterPhaseOut: number;
  nonrefundable: number;
  refundable: number;
  /** The most of the child credit that can be refunded ($1,700 a child). */
  childRefundCap: number;
  /** 15% of wages above $2,500 (Schedule 8812 line 20). */
  earnedPart: number;
  /** Schedule 8812 Part II-B, when it has to be worked: lines 21, 24, 25 and 26. */
  partIIB: { payroll: number; against: number; net: number; larger: number } | null;
  medicareWages: number;
  medicareWithheld: number;
  regularMedicare: number;
  additionalMedicareThreshold: number;
  additionalMedicare: number;
  additionalMedicareWithheld: number;
  withheld: number;
  excessSocialSecurity: number;
  totalTax: number;
  totalPayments: number;
  mayQualifyForEic: boolean;
  eic: number;
  eicChildren: number;
  /** What was decided about the earned income credit. */
  eicStatus: EicDecision['status'];
  /** The instructions say to tick line 27c, "do not want to claim the EIC". */
  eicTick27c: boolean;
}

export interface EstimateLine {
  /** The Form 1040 (or schedule) line this corresponds to. */
  form: string;
  label: string;
  /** Dollars, to the cent. */
  amount: number;
  /** How it was worked out, in words. */
  how?: string;
  kind?: 'income' | 'deduction' | 'subtotal' | 'tax' | 'credit' | 'payment' | 'result';
}

export type Estimate =
  | {
      ok: true;
      year: number;
      lines: EstimateLine[];
      /** Positive: refund. Negative: amount owed. */
      refundOrOwed: number;
      totalTax: number;
      totalPayments: number;
      detail: EstimateDetail;
      /** Checks on the W-2s and situations worth a second look. */
      notes: string[];
      notIncluded: string[];
      sources: string[];
    }
  | { ok: false; refusal: string };

const cents = (dollars: number): number => Math.round(dollars * 100);
const dollars = (c: number): number => c / 100;
/** Round cents to whole dollars, half up (the Tax Table's rounding). */
const roundToDollarCents = (c: number): number => Math.floor((c + 50) / 100) * 100;

const bracketsFor = (table: FederalYear, status: FilingStatus): Brackets =>
  table.brackets[status === 'surviving_spouse' ? 'married_joint' : status];

const standardFor = (table: FederalYear, status: FilingStatus): number =>
  table.standardDeduction[status === 'surviving_spouse' ? 'married_joint' : status];

const isMarriedForAdditional = (status: FilingStatus) =>
  status === 'married_joint' || status === 'married_separate' || status === 'surviving_spouse';

/** Tax from the rate schedule, in cents, on a taxable income in cents. */
export function scheduleTaxCents(taxableCents: number, brackets: Brackets): number {
  let tax = 0;
  let lower = 0;
  for (let i = 0; i < RATES.length; i++) {
    const upper = brackets[i] === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : cents(brackets[i]);
    if (taxableCents <= lower) break;
    const inBand = Math.min(taxableCents, upper) - lower;
    tax += inBand * RATES[i];
    lower = upper;
  }
  return Math.round(tax);
}

/** The Tax Table row (in dollars) that a taxable income falls in. */
export function taxTableRow(taxable: number): { from: number; to: number } {
  if (taxable < 5) return { from: 0, to: 5 };
  if (taxable < 15) return { from: 5, to: 15 };
  if (taxable < 25) return { from: 15, to: 25 };
  if (taxable < 50) return { from: 25, to: 50 };
  if (taxable < 3_000) {
    const from = 50 + Math.floor((taxable - 50) / 25) * 25;
    return { from, to: from + 25 };
  }
  const from = Math.floor(taxable / 50) * 50;
  return { from, to: from + 50 };
}

/** Income tax as Form 1040 line 16 computes it for ordinary income. */
export function incomeTaxCents(taxableCents: number, brackets: Brackets): { taxCents: number; how: string } {
  if (taxableCents <= 0) return { taxCents: 0, how: 'No taxable income.' };
  const taxable = dollars(taxableCents);
  if (taxable < TAX_TABLE_LIMIT) {
    const row = taxTableRow(taxable);
    const midpointCents = cents((row.from + row.to) / 2);
    return {
      taxCents: roundToDollarCents(scheduleTaxCents(midpointCents, brackets)),
      how: `Tax Table row $${row.from.toLocaleString()}-$${row.to.toLocaleString()} (tax on the row's midpoint, rounded to whole dollars, as the IRS table does).`,
    };
  }
  return { taxCents: scheduleTaxCents(taxableCents, brackets), how: 'Tax Computation Worksheet (rate schedule), for taxable income of $100,000 or more.' };
}

const NOT_INCLUDED = [
  'Income other than W-2 wages, interest, dividends and the stock sales you enter: sales of a home, crypto or other property, self-employment or other 1099 income, unemployment, retirement distributions, Social Security benefits',
  'Savings from other 1099 boxes: the foreign tax credit, the deduction for section 199A dividends, early withdrawal penalties and bond premium',
  'Adjustments and itemized deductions: IRA, HSA, student loan interest; mortgage interest, state and local taxes, charity',
  'The 2025-2028 deduction for car loan interest, and tips or overtime paid on a 1099',
  'Education credits, child and dependent care credit, saver\'s credit',
  'State and local income tax',
];

/** A federal estimate from W-2s, or the reason it cannot be made. */
export function estimateFederalTax(input: TaxInput): Estimate {
  const table = FEDERAL_YEARS[input.year];
  if (!table) {
    return { ok: false, refusal: `Tax year ${input.year} is not supported. Supported years: ${Object.keys(FEDERAL_YEARS).join(', ')}.` };
  }
  if (input.canBeClaimedAsDependent) {
    return { ok: false, refusal: 'Someone else can claim you as a dependent. Your standard deduction is then limited by a different rule this estimate does not apply.' };
  }
  if (input.w2s.length === 0) return { ok: false, refusal: 'Enter at least one W-2.' };
  const joint = input.filingStatus === 'married_joint';
  if (!joint && input.w2s.some(w => w.owner === 'spouse')) {
    return { ok: false, refusal: 'A spouse\'s W-2 belongs on a joint return. Choose "Married filing jointly", or leave the spouse\'s W-2 out.' };
  }
  const numbers = input.w2s.flatMap(w => [w.socialSecurityTips ?? 0, w.qualifiedTips ?? 0, w.qualifiedOvertime ?? 0, w.wages, w.federalWithheld, w.socialSecurityWages, w.socialSecurityWithheld, w.medicareWages, w.medicareWithheld]);
  if (numbers.some(n => !Number.isFinite(n) || n < 0)) {
    return { ok: false, refusal: 'Every W-2 box must be a number of zero or more.' };
  }
  if (input.tipsOvertime?.allReported === 'no') {
    return { ok: false, refusal: 'Tips you did not report to your employer, and allocated tips in box 8, are income that is not in box 1, and they need Form 4137. That is not worked out here.' };
  }
  for (const [index, w] of input.w2s.entries()) {
    const name = w.employer || `W-2 #${index + 1}`;
    const pay = Math.max(w.wages, w.medicareWages);
    if ((w.qualifiedTips ?? 0) > pay || (w.socialSecurityTips ?? 0) > pay) {
      return { ok: false, refusal: `${name}: the tips are more than all the pay on this W-2. Check them.` };
    }
    // The half is at most a third of overtime pay, which is itself only part of the pay.
    if ((w.qualifiedOvertime ?? 0) * 3 > pay) {
      return { ok: false, refusal: `${name}: only the extra half of time-and-a-half pay counts, so it cannot be more than a third of the pay on this W-2. Check the overtime amount.` };
    }
  }
  const interestForms = input.interest ?? [];
  const dividendForms = input.dividends ?? [];
  const boxes1099 = [
    ...interestForms.flatMap(f => [f.interest, f.treasury, f.federalWithheld, f.taxExempt]),
    ...dividendForms.flatMap(f => [f.ordinary, f.qualified, f.capitalGain, f.federalWithheld, f.exemptInterest]),
  ];
  if (boxes1099.some(n => !Number.isFinite(n) || n < 0)) {
    return { ok: false, refusal: 'Every 1099 box must be a number of zero or more.' };
  }
  const tooQualified = dividendForms.find(f => cents(f.qualified) > cents(f.ordinary));
  if (tooQualified) {
    return { ok: false, refusal: `${tooQualified.payer || 'A 1099-DIV'}: qualified dividends (box 1b) are part of ordinary dividends (box 1a), so they cannot be more. Check both boxes.` };
  }
  const salesProblem = input.capital && salesRefusal(input.capital, input.year);
  if (salesProblem) return { ok: false, refusal: salesProblem };
  if (![input.qualifyingChildren, input.otherDependents].every(n => Number.isInteger(n) && n >= 0)) {
    return { ok: false, refusal: 'The numbers of children and other dependents must be whole numbers.' };
  }

  const notes: string[] = [];
  const lines: EstimateLine[] = [];
  // Cents are kept while adding and only the total is rounded (1040 instructions).
  const round = (c: number) => (input.wholeDollars ? roundToDollarCents(c) : c);
  const sum = (pick: (w: W2) => number) => round(input.w2s.reduce((total, w) => total + cents(pick(w)), 0));

  // --- Income -------------------------------------------------------------
  const wagesCents = sum(w => w.wages);
  lines.push({ form: '1040 line 1a', label: 'Wages (W-2 box 1)', amount: dollars(wagesCents), kind: 'income', how: `${input.w2s.length} W-2${input.w2s.length > 1 ? 's' : ''}.` });
  const total = <T,>(forms: T[], pick: (form: T) => number, listed = false) =>
    round(forms.reduce((all, form) => all + (listed && input.listPayers ? round(cents(pick(form))) : cents(pick(form))), 0));
  const interestCents = total(interestForms, f => f.interest + f.treasury, true);
  const dividendCents = total(dividendForms, f => f.ordinary, true);
  const qualifiedCents = Math.min(dividendCents, total(dividendForms, f => f.qualified));
  const distributionCents = total(dividendForms, f => f.capitalGain);
  const capital = scheduleD(input.capital, distributionCents, input.filingStatus, round);
  const filesScheduleD = needsScheduleD(input.capital);
  const capitalCents = capital.line7a;
  const taxExemptCents = round([...interestForms.map(f => f.taxExempt), ...dividendForms.map(f => f.exemptInterest)].reduce((all, n) => all + cents(n), 0));
  const withheld1099Cents = round([...interestForms, ...dividendForms, ...(input.capital?.sales ?? [])].reduce((all, f) => all + cents(f.federalWithheld), 0));
  const investmentCents = interestCents + dividendCents + Math.max(0, capitalCents);
  if (taxExemptCents > 0) lines.push({ form: '1040 line 2a', label: 'Tax-exempt interest (not taxed)', amount: dollars(taxExemptCents), kind: 'income', how: 'Reported, but not added to your income.' });
  if (interestCents > 0) lines.push({ form: '1040 line 2b', label: 'Taxable interest', amount: dollars(interestCents), kind: 'income', how: '1099-INT boxes 1 and 3.' });
  if (dividendCents > 0) {
    lines.push({
      form: '1040 line 3b', label: 'Ordinary dividends', amount: dollars(dividendCents), kind: 'income',
      how: `1099-DIV box 1a.${qualifiedCents > 0 ? ` $${dollars(qualifiedCents).toLocaleString()} of it is qualified (line 3a) and taxed at a lower rate.` : ''}`,
    });
  }
  if (filesScheduleD) {
    const usd = (c: number) => `${c < 0 ? 'a loss of ' : ''}$${dollars(Math.abs(c)).toLocaleString()}`;
    const parts = [
      `Held a year or less: ${usd(capital.short)}; longer: ${usd(capital.long)}`,
      ...(capital.distributions > 0 ? [`including $${dollars(capital.distributions).toLocaleString()} of capital gain distributions`] : []),
      ...(capital.carriedShort + capital.carriedLong > 0 ? [`after $${dollars(capital.carriedShort + capital.carriedLong).toLocaleString()} of losses from last year`] : []),
    ].join(', ');
    lines.push({
      form: '1040 line 7a', label: capitalCents < 0 ? 'Capital loss' : 'Capital gain', amount: dollars(capitalCents), kind: 'income',
      how: `${parts}.${capital.net < capitalCents ? ` Only $${dollars(-capitalCents).toLocaleString()} of a loss can be used in one year.` : ''} (Schedule D)`,
    });
  } else if (capitalCents > 0) {
    lines.push({ form: '1040 line 7a', label: 'Capital gain distributions', amount: dollars(capitalCents), kind: 'income', how: '1099-DIV box 2a, taxed at a lower rate.' });
  }
  const agiCents = wagesCents + interestCents + dividendCents + capitalCents;
  lines.push({
    form: '1040 line 11a', label: 'Adjusted gross income', amount: dollars(agiCents), kind: 'subtotal',
    how: filesScheduleD ? 'Wages, taxable interest, ordinary dividends, and capital gain or loss.' : investmentCents > 0 ? 'Wages, taxable interest, ordinary dividends and capital gain distributions.' : 'Wages only; no other income or adjustments are included.',
  });

  // --- Deductions ---------------------------------------------------------
  const people: Person[] = [input.taxpayer, ...(joint && input.spouse ? [input.spouse] : [])];
  const conditions = people.reduce((n, p) => n + (p.age65OrOlder ? 1 : 0) + (p.blind ? 1 : 0), 0);
  const perCondition = isMarriedForAdditional(input.filingStatus)
    ? table.additionalStandardDeduction.married
    : table.additionalStandardDeduction.unmarried;
  const standardCents = cents(standardFor(table, input.filingStatus) + conditions * perCondition);
  lines.push({
    form: '1040 line 12e',
    label: 'Standard deduction',
    amount: dollars(standardCents),
    kind: 'deduction',
    how: conditions > 0
      ? `$${standardFor(table, input.filingStatus).toLocaleString()} plus $${perCondition.toLocaleString()} for each of ${conditions} (age 65+ or blind).`
      : undefined,
  });
  if (input.filingStatus === 'married_separate' && input.spouse && (input.spouse.age65OrOlder || input.spouse.blind)) {
    notes.push('On a separate return your spouse\'s age or blindness counts only in narrow cases; it is not included here.');
  }

  let seniorCents = 0;
  let seniorEachCents = 0;
  let seniorReductionCents = 0;
  const seniors = people.filter(p => p.age65OrOlder).length;
  if (table.seniorDeduction && seniors > 0) {
    if (input.filingStatus === 'married_separate') {
      notes.push('The senior deduction needs a joint return when married; it is not available on a separate return.');
    } else {
      const start = cents(joint ? table.seniorDeduction.phaseOutStart.joint : table.seniorDeduction.phaseOutStart.other);
      const reduction = round(Math.round(Math.max(0, agiCents - start) * table.seniorDeduction.phaseOutRate));
      const each = Math.max(0, cents(table.seniorDeduction.perPerson) - reduction);
      seniorCents = each * seniors;
      seniorEachCents = each;
      seniorReductionCents = reduction;
      lines.push({
        form: 'Schedule 1-A',
        label: 'Senior deduction (age 65+)',
        amount: dollars(seniorCents),
        kind: 'deduction',
        how: reduction > 0
          ? `$6,000 each for ${seniors}, reduced by 6% of income above $${dollars(start).toLocaleString()}.`
          : `$6,000 each for ${seniors}.`,
      });
    }
  }

  // Schedule 1-A Parts II and III. The 2026 form lists each employer's amount in
  // whole dollars; the 2025 form has only the total, so its cents are added first.
  const claim = (label: string, part: string, pick: (w: W2) => number, decision: ClaimDecision, rule: FederalYear['tipsDeduction']): { status: ClaimDecision['status'] | 'none'; lines: ClaimLines | null } => {
    const each = input.w2s.map(w => cents(pick(w)));
    const received = round(each.reduce((all, c) => all + (shownOnW2(input.year) ? round(c) : c), 0));
    if (received === 0) return { status: 'none', lines: null };
    if (decision.status === 'unanswered') {
      notes.push(`Answer the questions about your ${label.toLowerCase()} to include the deduction; until then it is left out.`);
      return { status: decision.status, lines: null };
    }
    if (decision.status === 'ineligible') {
      notes.push(`${label} deduction: not included. ${decision.reason}`);
      return { status: decision.status, lines: null };
    }
    const worked = claimLines(received, agiCents, joint, rule);
    if (worked.deduction === 0) {
      notes.push(`${label} deduction: nothing is left at your income.`);
      return { status: decision.status, lines: null };
    }
    const usd = (c: number) => `$${dollars(c).toLocaleString()}`;
    lines.push({
      form: `Schedule 1-A ${part}`, label: `${label} deduction`, amount: dollars(worked.deduction), kind: 'deduction',
      how: `${worked.capped < received ? `${usd(received)}, limited to ${usd(worked.capped)}` : usd(received)}${worked.reduction > 0 ? `, less $100 for each full $1,000 of income above ${usd(worked.threshold)}` : ''}. Social Security and Medicare tax still apply to it.`,
    });
    return { status: decision.status, lines: worked };
  };
  const tips = claim('Tips', 'Part II', w => w.qualifiedTips ?? 0, decideTips(input.filingStatus, input.tipsOvertime), table.tipsDeduction);
  const overtime = claim('Overtime', 'Part III', w => w.qualifiedOvertime ?? 0, decideOvertime(input.filingStatus, input.tipsOvertime), table.overtimeDeduction);
  const tipsAndOvertimeCents = (tips.lines?.deduction ?? 0) + (overtime.lines?.deduction ?? 0);
  const inDollars = (worked: ClaimLines | null): ClaimLines | null => worked && {
    received: dollars(worked.received), capped: dollars(worked.capped), threshold: dollars(worked.threshold), over: dollars(worked.over),
    thousands: worked.thousands, reduction: dollars(worked.reduction), deduction: dollars(worked.deduction),
  };

  const afterDeductions = agiCents - standardCents - seniorCents - tipsAndOvertimeCents;
  const taxableCents = Math.max(0, afterDeductions);
  const carryover = carryoverToNextYear(capital, afterDeductions);
  if (carryover.short + carryover.long > 0) {
    const left = [['short-term', carryover.short], ['long-term', carryover.long]] as const;
    notes.push(`Losses to carry over to ${input.year + 1}: ${left.filter(([, amount]) => amount > 0).map(([term, amount]) => `$${dollars(amount).toLocaleString()} ${term}`).join(' and ')}. Keep this figure for next year's return.`);
  }
  notes.push(...termDoubts(input.capital?.sales ?? []));
  lines.push({ form: '1040 line 15', label: 'Taxable income', amount: dollars(taxableCents), kind: 'subtotal' });

  // --- Tax ----------------------------------------------------------------
  const brackets = bracketsFor(table, input.filingStatus);
  const plain = incomeTaxCents(taxableCents, brackets);
  let taxCents = round(plain.taxCents);
  let taxHow = plain.how;
  const preferredCents = qualifiedCents + capital.preferred;
  if (preferredCents > 0 && taxableCents > 0) {
    const split = preferredTaxCents(taxableCents, preferredCents, table, input.filingStatus, c => incomeTaxCents(c, brackets).taxCents, round);
    taxCents = split.tax;
    const at = [['0%', split.zeroRate], ['15%', split.fifteenRate], ['20%', split.twentyRate]] as const;
    taxHow = `Qualified dividends and long-term capital gain are taxed separately: ${at.filter(([, c]) => c > 0).map(([rate, c]) => `$${dollars(c).toLocaleString()} at ${rate}`).join(', ')}; the rest at the ordinary rates (Qualified Dividends and Capital Gain Tax Worksheet).`;
  }
  const minimumTax = minimumTaxCents({ agi: agiCents, tipsAndOvertime: tipsAndOvertimeCents, taxable: taxableCents, preferred: preferredCents, regularTax: taxCents, table, status: input.filingStatus });
  if (roundToDollarCents(minimumTax) > 0) {
    return { ok: false, refusal: 'With this much investment income you would owe the alternative minimum tax (Form 6251), which is not worked out here. Use a tax professional or full tax software for this return.' };
  }
  lines.push({ form: '1040 line 16', label: 'Income tax', amount: dollars(taxCents), kind: 'tax', how: taxHow });

  // --- Excess Social Security (used by Part II-B below) --------------------
  // Excess Social Security: only across two or more employers, per person.
  const ssMaxCents = Math.round(cents(table.socialSecurityWageBase) * SOCIAL_SECURITY_RATE);
  let excessSsCents = 0;
  for (const owner of ['taxpayer', 'spouse'] as const) {
    const theirs = input.w2s.filter(w => w.owner === owner);
    for (const w of theirs) {
      if (cents(w.socialSecurityWithheld) > ssMaxCents) {
        notes.push(`${w.employer || 'One employer'} withheld more Social Security tax than the yearly maximum ($${dollars(ssMaxCents).toLocaleString()}). That excess is not a credit on your return; the employer should refund it.`);
      }
    }
    if (theirs.length >= 2) {
      const creditable = theirs.reduce((total, w) => total + Math.min(cents(w.socialSecurityWithheld), ssMaxCents), 0);
      excessSsCents += Math.max(0, creditable - ssMaxCents);
    }
  }
  excessSsCents = round(excessSsCents);

  // --- Earned income credit (needed before the child credit's Part II-B) ----
  const dependents = input.qualifyingChildren + input.otherDependents;
  const eicTable = table.earnedIncomeCredit;
  // Any dependent may turn out to be a qualifying child for this credit.
  const tooMuchInvestment = dollars(investmentCents + taxExemptCents) > eicTable.investmentIncomeLimit;
  const withinEicIncome = wagesCents > 0 && dollars(agiCents) < eicTable.incomeLimit[joint ? 'joint' : 'other'][Math.min(3, dependents)];
  const mayQualifyForEic = withinEicIncome && !tooMuchInvestment;
  if (withinEicIncome && tooMuchInvestment) {
    notes.push(`Earned income credit: not available, because your interest, dividends and capital gain are over $${eicTable.investmentIncomeLimit.toLocaleString()}.`);
  }
  const eicDecision: EicDecision = decideEic(input.filingStatus, dependents, input.eic);
  let eicCents = 0;
  let eicChildren = 0;
  if (mayQualifyForEic) {
    if (input.filingStatus === 'married_separate') {
      notes.push('On a separate return the earned income credit is only for some parents who lived apart from their spouse. It is not worked out here; see irs.gov/eitc.');
    } else if (eicDecision.status === 'unanswered') {
      notes.push('At this income you may qualify for the earned income credit. Answer the questions about it to include it; until then it is left out.');
    } else if (eicDecision.status === 'ineligible') {
      notes.push(`Earned income credit: not included. ${eicDecision.reason}`);
    } else {
      eicChildren = eicDecision.children;
      eicCents = cents(eicForIncome(dollars(wagesCents), dollars(agiCents), eicChildren, joint, eicTable));
      if (eicCents === 0) notes.push('Earned income credit: your income is above the limit for the number of qualifying children.');
    }
  }
  const eicSettled = !mayQualifyForEic || (input.filingStatus !== 'married_separate' && eicDecision.status !== 'unanswered');

  // --- Child tax credit and credit for other dependents (Schedule 8812) ----
  const ctc = table.childTaxCredit;
  const tentativeCents = cents(input.qualifyingChildren * ctc.perChild + input.otherDependents * ctc.otherDependent);
  let nonrefundableCents = 0;
  let refundableCents = 0;
  let earnedPart = 0;
  let creditCents = 0;
  let childExcessCents = 0;
  let childReductionCents = 0;
  let partIIB: EstimateDetail['partIIB'] = null;
  const childThreshold = joint ? ctc.phaseOutStart.joint : ctc.phaseOutStart.other;
  if (tentativeCents > 0) {
    const threshold = cents(childThreshold);
    const excess = Math.max(0, agiCents - threshold);
    childExcessCents = Math.ceil(excess / cents(1000)) * cents(1000);
    const reductionCents = (childExcessCents / cents(1000)) * cents(50);
    childReductionCents = reductionCents;
    creditCents = Math.max(0, tentativeCents - reductionCents);
    nonrefundableCents = Math.min(creditCents, taxCents);
    lines.push({
      form: '1040 line 19',
      label: 'Child tax credit / credit for other dependents',
      amount: dollars(nonrefundableCents),
      kind: 'credit',
      how: `$${ctc.perChild.toLocaleString()} x ${input.qualifyingChildren} children + $${ctc.otherDependent} x ${input.otherDependents} other dependents` +
        (reductionCents > 0 ? `, less $${dollars(reductionCents).toLocaleString()} phase-out` : '') +
        (nonrefundableCents < creditCents ? `; limited to your tax of $${dollars(taxCents).toLocaleString()}` : '') + '.',
    });
    if (input.qualifyingChildren > 0) {
      const unused = creditCents - nonrefundableCents;
      const cap = cents(input.qualifyingChildren * ctc.refundablePerChild);
      earnedPart = round(Math.round(Math.max(0, wagesCents - cents(ACTC_EARNED_INCOME_FLOOR)) * ACTC_RATE));
      refundableCents = Math.min(unused, cap, earnedPart);
      // Part II-B: with three or more children, Social Security and Medicare
      // tax above the earned income credit can stand in for the 15%.
      if (input.qualifyingChildren >= 3 && earnedPart < Math.min(unused, cap)) {
        if (eicSettled) {
          const payroll = round(input.w2s.reduce((total, w) => total + cents(w.socialSecurityWithheld) + cents(w.medicareWithheld), 0));
          const against = eicCents + excessSsCents;
          const net = Math.max(0, payroll - against);
          partIIB = { payroll: dollars(payroll), against: dollars(against), net: dollars(net), larger: dollars(Math.max(earnedPart, net)) };
          refundableCents = Math.min(unused, cap, Math.max(earnedPart, net));
        } else {
          notes.push('With three or more children the refundable child credit can be larger. That depends on the earned income credit, so answer its questions first.');
        }
      }
      if (refundableCents > 0) {
        lines.push({
          form: '1040 line 28',
          label: 'Additional child tax credit (refundable)',
          amount: dollars(refundableCents),
          kind: 'payment',
          how: `The unused credit, up to $${ctc.refundablePerChild.toLocaleString()} per child and 15% of wages above $2,500.`,
        });
      }
    }
  }

  // --- Additional Medicare Tax (Form 8959) --------------------------------
  const medicareWagesCents = sum(w => w.medicareWages);
  const additionalMedicareCents = round(Math.round(
    Math.max(0, medicareWagesCents - cents(ADDITIONAL_MEDICARE_THRESHOLD[input.filingStatus])) * ADDITIONAL_MEDICARE_RATE
  ));
  if (additionalMedicareCents > 0) {
    lines.push({
      form: input.year >= 2026 ? 'Schedule 2 line 17b' : 'Schedule 2 line 11',
      label: 'Additional Medicare Tax',
      amount: dollars(additionalMedicareCents),
      kind: 'tax',
      how: `0.9% of Medicare wages above $${ADDITIONAL_MEDICARE_THRESHOLD[input.filingStatus].toLocaleString()}.`,
    });
  }
  const medicareWithheldCents = sum(w => w.medicareWithheld);
  const regularMedicareCents = round(Math.round(medicareWagesCents * MEDICARE_RATE));
  const additionalMedicareWithheldCents = Math.max(0, medicareWithheldCents - regularMedicareCents);

  // --- Net investment income tax (Form 8960) ------------------------------
  const investmentThreshold = NET_INVESTMENT_THRESHOLD[input.filingStatus];
  const overInvestmentCents = Math.max(0, agiCents - cents(investmentThreshold));
  const netInvestmentTaxCents = round(Math.round(Math.max(0, Math.min(interestCents + dividendCents + capitalCents, overInvestmentCents)) * NET_INVESTMENT_RATE));
  if (netInvestmentTaxCents > 0) {
    lines.push({
      form: input.year >= 2026 ? 'Schedule 2 line 6' : 'Schedule 2 line 12',
      label: 'Net investment income tax', amount: dollars(netInvestmentTaxCents), kind: 'tax',
      how: `3.8% of your investment income, or of your income above $${investmentThreshold.toLocaleString()} if that is less.`,
    });
  }

  const totalTaxCents = taxCents - nonrefundableCents + additionalMedicareCents + netInvestmentTaxCents;
  lines.push({ form: input.year >= 2026 ? '1040 line 24a' : '1040 line 24', label: 'Total tax', amount: dollars(totalTaxCents), kind: 'subtotal' });

  // --- Payments -----------------------------------------------------------
  const withheldCents = sum(w => w.federalWithheld);
  lines.push({ form: '1040 line 25a', label: 'Federal income tax withheld (W-2 box 2)', amount: dollars(withheldCents), kind: 'payment' });
  if (withheld1099Cents > 0) {
    lines.push({ form: '1040 line 25b', label: 'Federal income tax withheld (1099 box 4)', amount: dollars(withheld1099Cents), kind: 'payment' });
  }
  if (additionalMedicareWithheldCents > 0) {
    lines.push({ form: '1040 line 25c', label: 'Additional Medicare Tax withheld', amount: dollars(additionalMedicareWithheldCents), kind: 'payment', how: 'Medicare tax withheld above 1.45% of Medicare wages (Form 8959).' });
  }

  if (excessSsCents > 0) {
    lines.push({ form: 'Schedule 3 line 11', label: 'Excess Social Security tax withheld', amount: dollars(excessSsCents), kind: 'payment', how: `More than one employer withheld; the yearly maximum is $${dollars(ssMaxCents).toLocaleString()} per person.` });
  }

  if (eicCents > 0) {
    lines.push({
      form: '1040 line 27a', label: 'Earned income credit', amount: dollars(eicCents), kind: 'payment',
      how: `From the IRS Earned Income Credit Table: ${eicChildren === 0 ? 'no' : eicChildren >= 3 ? '3 or more' : eicChildren} qualifying ${eicChildren === 1 ? 'child' : 'children'}.`,
    });
  }
  const totalPaymentsCents = withheldCents + withheld1099Cents + additionalMedicareWithheldCents + excessSsCents + refundableCents + eicCents;
  lines.push({ form: '1040 line 33', label: 'Total payments', amount: dollars(totalPaymentsCents), kind: 'subtotal' });
  const resultCents = totalPaymentsCents - totalTaxCents;
  lines.push({
    form: resultCents >= 0 ? '1040 line 34' : '1040 line 37',
    label: resultCents >= 0 ? 'Estimated refund' : 'Estimated amount you owe',
    amount: dollars(Math.abs(resultCents)),
    kind: 'result',
  });

  // --- Checks on the W-2s --------------------------------------------------
  input.w2s.forEach((w, index) => {
    const name = w.employer || `W-2 #${index + 1}`;
    const box7 = w.socialSecurityTips ?? 0;
    const subject = w.socialSecurityWages + box7;
    const boxes = box7 > 0 ? 'boxes 3 and 7' : 'box 3';
    const expectedSs = Math.round(Math.min(cents(subject), cents(table.socialSecurityWageBase)) * SOCIAL_SECURITY_RATE);
    if (Math.abs(cents(w.socialSecurityWithheld) - expectedSs) > 100) {
      notes.push(`${name}: box 4 ($${w.socialSecurityWithheld.toLocaleString()}) is not 6.2% of ${boxes} ($${dollars(expectedSs).toLocaleString()} expected). Check the numbers were copied correctly.${box7 > 0 ? '' : ' If box 7 shows tips, enter them under "Tips and overtime".'}`);
    }
    if (subject > table.socialSecurityWageBase) {
      notes.push(`${name}: ${boxes === 'box 3' ? 'box 3 is' : 'boxes 3 and 7 together are'} above the ${input.year} Social Security wage base ($${table.socialSecurityWageBase.toLocaleString()}). Check ${boxes}.`);
    }
    const medicare = cents(w.medicareWages);
    const expectedMedicare = Math.round(medicare * MEDICARE_RATE) + Math.round(Math.max(0, medicare - cents(200_000)) * ADDITIONAL_MEDICARE_RATE);
    if (Math.abs(cents(w.medicareWithheld) - expectedMedicare) > 100) {
      notes.push(`${name}: box 6 ($${w.medicareWithheld.toLocaleString()}) is not what 1.45% of box 5 gives ($${dollars(expectedMedicare).toLocaleString()} expected). Check the numbers were copied correctly.`);
    }
  });
  if (!joint && dollars(investmentCents) > KIDDIE_TAX_LIMIT) {
    notes.push(`If you were under 18, or under 24 and a full-time student, investment income above $${KIDDIE_TAX_LIMIT.toLocaleString()} may be taxed at your parents' rate (Form 8615), which is not worked out here.`);
  }
  if (eicCents + refundableCents > 0) {
    if (input.year >= 2026) {
      notes.push('For 2026 the IRS is adding Schedule 3-A, which can reduce the refunded part of the earned income credit and the additional child tax credit depending on citizenship or immigration status. It is still a draft and is not applied here.');
    }
    notes.push('By law the IRS cannot send refunds that include the earned income credit or additional child tax credit before mid-February.');
  }

  return {
    ok: true,
    year: input.year,
    lines,
    refundOrOwed: dollars(resultCents),
    totalTax: dollars(totalTaxCents),
    totalPayments: dollars(totalPaymentsCents),
    detail: {
      wages: dollars(wagesCents),
      taxExemptInterest: dollars(taxExemptCents),
      interest: dollars(interestCents),
      qualifiedDividends: dollars(qualifiedCents),
      dividends: dollars(dividendCents),
      capitalGains: dollars(capitalCents),
      scheduleD: filesScheduleD ? capital : null,
      carryover: { short: dollars(carryover.short), long: dollars(carryover.long) },
      investmentIncome: dollars(investmentCents),
      agi: dollars(agiCents),
      withheldOn1099s: dollars(withheld1099Cents),
      netInvestmentThreshold: investmentThreshold,
      overInvestmentThreshold: dollars(overInvestmentCents),
      netInvestmentTax: dollars(netInvestmentTaxCents),
      standardDeduction: dollars(standardCents),
      seniorStart: table.seniorDeduction ? (joint ? table.seniorDeduction.phaseOutStart.joint : table.seniorDeduction.phaseOutStart.other) : 0,
      seniorReduction: dollars(seniorReductionCents),
      seniorEach: dollars(seniorEachCents),
      seniorTotal: dollars(seniorCents),
      tips: inDollars(tips.lines),
      overtime: inDollars(overtime.lines),
      tipsStatus: tips.status,
      overtimeStatus: overtime.status,
      additionalDeductions: dollars(seniorCents + tipsAndOvertimeCents),
      taxable: dollars(taxableCents),
      tax: dollars(taxCents),
      childCreditThreshold: childThreshold,
      childCreditExcess: dollars(childExcessCents),
      childCreditReduction: dollars(childReductionCents),
      childCreditAfterPhaseOut: dollars(creditCents),
      nonrefundable: dollars(nonrefundableCents),
      refundable: dollars(refundableCents),
      childRefundCap: input.qualifyingChildren * ctc.refundablePerChild,
      earnedPart: dollars(earnedPart),
      partIIB,
      medicareWages: dollars(medicareWagesCents),
      medicareWithheld: dollars(medicareWithheldCents),
      regularMedicare: dollars(regularMedicareCents),
      additionalMedicareThreshold: ADDITIONAL_MEDICARE_THRESHOLD[input.filingStatus],
      additionalMedicare: dollars(additionalMedicareCents),
      additionalMedicareWithheld: dollars(additionalMedicareWithheldCents),
      withheld: dollars(withheldCents),
      excessSocialSecurity: dollars(excessSsCents),
      totalTax: dollars(totalTaxCents),
      totalPayments: dollars(totalPaymentsCents),
      mayQualifyForEic,
      eic: dollars(eicCents),
      eicChildren,
      eicStatus: eicDecision.status,
      eicTick27c: mayQualifyForEic && eicDecision.status === 'ineligible' && eicDecision.tick27c,
    },
    notes,
    notIncluded: NOT_INCLUDED,
    sources: table.sources,
  };
}
