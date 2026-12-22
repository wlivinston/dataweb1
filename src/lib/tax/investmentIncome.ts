// Interest and dividends: what the 1099s say, and the three calculations
// they bring to a Form 1040.
//
//  - Qualified dividends and capital gain distributions are taxed at 0, 15 or
//    20%: the Qualified Dividends and Capital Gain Tax Worksheet (line 16).
//  - Net investment income tax, Form 8960.
//  - Alternative minimum tax, Form 6251. A return that owes it is refused,
//    not filled in; the check is here because large dividends can cause it.
//    With wages and the standard deduction alone it is never owed.
//
// Money is integer cents.

import type { FederalYear, FilingStatus } from './federalTables';

/** Form 1099-INT. */
export interface InterestStatement {
  payer: string;
  /** Box 1 */ interest: number;
  /** Box 3: U.S. savings bonds and Treasury obligations (taxable here). */ treasury: number;
  /** Box 4 */ federalWithheld: number;
  /** Box 8 */ taxExempt: number;
}

/** Form 1099-DIV. */
export interface DividendStatement {
  payer: string;
  /** Box 1a */ ordinary: number;
  /** Box 1b, part of box 1a */ qualified: number;
  /** Box 2a */ capitalGain: number;
  /** Box 4 */ federalWithheld: number;
  /** Box 12 */ exemptInterest: number;
}

/** Above this much taxable interest, or ordinary dividends, Schedule B is required. */
export const SCHEDULE_B_LIMIT = 1_500;
/** Form 8615 line 2: above this a young person's investment income may be taxed at a parent's rate. */
export const KIDDIE_TAX_LIMIT = 2_700;

export const NET_INVESTMENT_RATE = 0.038;
/** Form 8960 line 14. Not the same as Form 8959: a surviving spouse has the joint amount here. */
export const NET_INVESTMENT_THRESHOLD: Record<FilingStatus, number> = {
  single: 200_000, head_of_household: 200_000, married_joint: 250_000, surviving_spouse: 250_000, married_separate: 125_000,
};

const forStatus = <T>(table: Record<Exclude<FilingStatus, 'surviving_spouse'>, T>, status: FilingStatus): T =>
  table[status === 'surviving_spouse' ? 'married_joint' : status];

const CENTS = 100;

interface TaxParts { zeroRate: number; fifteenRate: number; twentyRate: number }

/** How much of the preferred income falls at each rate (worksheet lines 5 to 20). */
function preferredBands(taxable: number, preferred: number, table: FederalYear, status: FilingStatus): TaxParts & { ordinary: number } {
  const ordinary = Math.max(0, taxable - preferred); // line 5
  const zeroTop = Math.min(taxable, forStatus(table.capitalGains.zeroUpTo, status) * CENTS); // line 7
  const zeroRate = zeroTop - Math.min(ordinary, zeroTop); // line 9
  const inTaxable = Math.min(taxable, preferred); // line 10
  const room = Math.max(0, Math.min(taxable, forStatus(table.capitalGains.fifteenUpTo, status) * CENTS) - (ordinary + zeroRate)); // line 16
  const fifteenRate = Math.min(inTaxable - zeroRate, room); // line 17
  return { ordinary, zeroRate, fifteenRate, twentyRate: inTaxable - zeroRate - fifteenRate };
}

/** Line 16 when there are qualified dividends or capital gain distributions. */
export function preferredTaxCents(
  taxable: number, preferred: number, table: FederalYear, status: FilingStatus,
  ordinaryTax: (cents: number) => number, round: (cents: number) => number
): TaxParts & { tax: number } {
  const bands = preferredBands(taxable, preferred, table, status);
  const worksheet = round(Math.round(bands.fifteenRate * 0.15)) + round(Math.round(bands.twentyRate * 0.2)) + round(ordinaryTax(bands.ordinary)); // line 23
  return { ...bands, tax: Math.min(worksheet, round(ordinaryTax(taxable))) }; // line 25
}

/** Form 6251 line 11. Only the standard deduction is added back; no other adjustment is possible here. */
export function minimumTaxCents(input: {
  agi: number; tipsAndOvertime: number; taxable: number; preferred: number; regularTax: number; table: FederalYear; status: FilingStatus;
}): number {
  const { agi, taxable, preferred, regularTax, table, status } = input;
  const amt = table.minimumTax;
  const separate = status === 'married_separate';
  const exemptionFull = forStatus(amt.exemption, status) * CENTS;
  const start = forStatus(amt.phaseOutStart, status) * CENTS;
  // The senior deduction is added back too (line 1a); tips and overtime are not.
  let income = Math.max(0, agi - input.tipsAndOvertime); // line 4
  const goneAt = start + exemptionFull / amt.phaseOutRate;
  if (separate && income > goneAt) income += Math.min(exemptionFull, (income - goneAt) * amt.phaseOutRate);
  const exemption = Math.max(0, exemptionFull - Math.max(0, income - start) * amt.phaseOutRate);
  const excess = Math.max(0, income - exemption); // line 6
  const lowTop = (separate ? amt.higherRateAbove / 2 : amt.higherRateAbove) * CENTS;
  const flat = (amount: number) => 0.26 * Math.min(amount, lowTop) + 0.28 * Math.max(0, amount - lowTop);
  // Part III: the preferred income keeps its own rates, on the regular tax's bands.
  const ordinary = Math.max(0, taxable - preferred);
  const inExcess = Math.min(excess, preferred);
  const zeroRoom = Math.max(0, forStatus(table.capitalGains.zeroUpTo, status) * CENTS - ordinary); // line 21
  const zero = Math.min(inExcess, zeroRoom); // line 23
  const fifteen = Math.min(inExcess - zero, Math.max(0, forStatus(table.capitalGains.fifteenUpTo, status) * CENTS - zeroRoom - ordinary)); // line 30
  const partIII = flat(excess - inExcess) + 0.15 * fifteen + 0.2 * (inExcess - zero - fifteen);
  return Math.max(0, Math.round(Math.min(partIII, flat(excess)) - regularTax));
}
