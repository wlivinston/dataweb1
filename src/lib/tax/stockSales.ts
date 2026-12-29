// Sales of stocks, funds and bonds: Form 8949 and Schedule D.
//
// Two ways to enter them, both from the broker's Form 1099-B: one sale at a
// time, or the total the broker prints for a whole category. A category whose
// cost was reported to the IRS and that has nothing to correct goes straight
// on Schedule D (lines 1a and 8a); everything else is listed on Form 8949.
// The estimate and the forms use the same lines worked out here.
//
// Anything with its own rules (collectibles, crypto, futures, a home...) is
// refused, not taxed as if it were an ordinary share.
//
// Money is integer cents. `round` is the identity on screen and whole dollars
// on the forms, where the rows of Form 8949 are rounded and then added.

import type { FilingStatus } from './federalTables';

export type Term = 'short' | 'long';
/** Whether the broker told the IRS the cost, showed it only to the user, or sent no form. */
export type Reporting = 'basis' | 'noBasis' | 'none';
type Answer = 'yes' | 'no' | '';

export interface Sale {
  /** One sale, or the broker's total for a category. */
  kind: 'sale' | 'total';
  /** "100 sh. XYZ Co.", or the broker's name for a total. */
  description: string;
  term: Term | '';
  reporting: Reporting | '';
  /** ISO date, 'VARIOUS', 'INHERITED' or ''. Single sales only. */
  acquired: string;
  /** ISO date or ''. */
  sold: string;
  /** Box 1d, or what was received after selling costs. */
  proceeds: number;
  /** Box 1e as printed; null when nothing was entered. */
  cost: number | null;
  /** The right cost, when box 1e is wrong. */
  correctCost: number | null;
  /** Box 1g: wash sale loss disallowed. */
  washLoss: number;
  /** Box 4 */
  federalWithheld: number;
}

export interface CapitalInput {
  sales: Sale[];
  /** Losses not used last year (Capital Loss Carryover Worksheet lines 8 and 13). */
  carryover: { short: number; long: number };
  /** Something among the sales has rules of its own (SPECIAL_KINDS). */
  special: Answer;
  /** A wash sale the broker does not show. */
  otherWash: Answer;
}

export const SPECIAL_KINDS = [
  'Cryptocurrency or another digital asset',
  'Collectibles, including gold, silver, and funds that hold them',
  'Futures, index options or other "Section 1256" contracts, short sales, or options you wrote',
  'Your home, land or other property',
  'Shares that were a gift, that became worthless, or that you sold to a relative or your own company',
  'Shares from incentive stock options (ISOs), or small business stock with a tax exclusion',
  'A qualified opportunity fund, or an amount in 1099-B box 1f, or "Ordinary" ticked in box 2',
];

/** Statutory, not indexed: the most of a net loss that other income can absorb (Schedule D line 21). */
export const lossLimit = (status: FilingStatus): number => (status === 'married_separate' ? 1_500 : 3_000);

const c = (dollars: number) => Math.round(dollars * 100);
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
export const validDate = (iso: string): boolean => {
  if (!isoDate.test(iso)) return false;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso;
};

/** Long-term is MORE than a year, counted from the day after buying. */
export function termFromDates(acquired: string, sold: string): Term | null {
  if (acquired === 'INHERITED') return 'long';
  if (!validDate(acquired) || !validDate(sold)) return null;
  const [y, m, d] = acquired.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d + 1));
  const longFrom = Date.UTC(start.getUTCFullYear() + 1, start.getUTCMonth(), start.getUTCDate());
  return Date.parse(`${sold}T00:00:00Z`) >= longFrom ? 'long' : 'short';
}

export const nameOfSale = (sale: Sale, index: number): string => sale.description.trim() || `Sale #${index + 1}`;

/** The cost that counts. */
const trueCost = (sale: Sale) => sale.correctCost ?? sale.cost ?? 0;
const corrected = (sale: Sale) => sale.correctCost !== null && c(sale.correctCost) !== c(sale.cost ?? 0);

/** A loss the user could have a wash sale in. A total can hide losses among gains. */
export const mayHoldLoss = (sales: Sale[]): boolean => sales.some(s => s.kind === 'total' || trueCost(s) > s.proceeds);

/** Why the sales cannot be worked out as entered, or null. */
export function salesRefusal(input: CapitalInput, year: number): string | null {
  const { sales, carryover } = input;
  const uncorrected = sales.findIndex(s => s.correctCost !== null && Number.isNaN(s.correctCost));
  if (uncorrected >= 0) return `${nameOfSale(sales[uncorrected], uncorrected)}: enter the correct cost, or untick that the printed one is wrong.`;
  const amounts = [carryover.short, carryover.long, ...sales.flatMap(s => [s.proceeds, s.cost ?? 0, s.correctCost ?? 0, s.washLoss, s.federalWithheld])];
  if (amounts.some(n => !Number.isFinite(n) || n < 0)) return 'Every amount under Stock sales must be a number of zero or more. Enter carried-over losses without a minus sign.';
  for (const [i, sale] of sales.entries()) {
    const name = nameOfSale(sale, i);
    if (sale.cost === null) return `${name}: enter what it cost. An empty cost would count the whole sale as profit; type 0 only if it really cost nothing.`;
    if (sale.term === '') return `${name}: say whether it was held for more than a year (1099-B box 2).`;
    if (sale.reporting === '') return `${name}: say whether the broker reported the cost to the IRS (1099-B box 12).`;
    if (sale.kind === 'total' && sale.reporting === 'none') return `${name}: sales with no 1099-B have to be entered one at a time.`;
    if (sale.correctCost !== null && (sale.kind === 'total' || sale.reporting === 'none')) return `${name}: only one sale with a 1099-B can have its cost corrected. Enter that sale by itself.`;
    if (corrected(sale) && sale.washLoss > 0) return `${name}: the wash sale amount depends on the cost, so both cannot be changed here. Ask your broker for a corrected 1099-B.`;
    if (sale.kind === 'sale') {
      if (c(sale.washLoss) > Math.max(0, c(trueCost(sale)) - c(sale.proceeds))) return `${name}: the wash sale loss (box 1g) is more than the loss on this sale. Check the boxes.`;
      if (sale.sold && (!validDate(sale.sold) || !sale.sold.startsWith(`${year}-`))) return `${name}: the sale date is not in ${year}. Check the date, or change the tax year.`;
      if (isoDate.test(sale.acquired) && sale.sold && (!validDate(sale.acquired) || sale.acquired > sale.sold)) return `${name}: it was sold before it was bought. Check the dates.`;
      if (sale.acquired === 'INHERITED' && sale.term === 'short') return `${name}: inherited shares count as held for more than a year.`;
    }
  }
  if (sales.length > 0) {
    if (input.special === '') return 'Answer the question under Stock sales about sales with special rules.';
    if (input.special === 'yes') return 'Some of your sales have tax rules of their own that are not worked out here. Use a tax professional or full tax software for this return.';
    if (mayHoldLoss(sales)) {
      if (input.otherWash === '') return 'Answer the question under Stock sales about buying the same shares again.';
      if (input.otherWash === 'yes') return 'A loss is not allowed when you bought the same shares within 30 days, and working out how much is not done here. Use a tax professional or full tax software for this return.';
    }
  }
  return null;
}

/** Columns (d), (e), (g) and (h). */
export interface Amounts { proceeds: number; cost: number; adjustment: number; gain: number }
export type Box = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export interface Row8949 extends Amounts { box: Box; sale: Sale; code: string }

export interface ScheduleD {
  /** Lines 1a and 8a. */
  direct: Record<Term, Amounts | null>;
  /** Form 8949, in entry order. */
  rows: Row8949[];
  /** Lines 1b, 2, 3, 8b, 9 and 10, by Form 8949 box. */
  totals: Partial<Record<Box, Amounts>>;
  distributions: number;
  carriedShort: number;
  carriedLong: number;
  /** Lines 7, 15 and 16. */
  short: number;
  long: number;
  net: number;
  /** Form 1040 line 7a: a loss is limited. */
  line7a: number;
  /** What the lower rates apply to (tax worksheet line 3). */
  preferred: number;
}

const BOX: Record<Term, Record<Reporting, Box>> = { short: { basis: 'A', noBasis: 'B', none: 'C' }, long: { basis: 'D', noBasis: 'E', none: 'F' } };

const add = (list: Amounts[]): Amounts => list.reduce(
  (t, r) => ({ proceeds: t.proceeds + r.proceeds, cost: t.cost + r.cost, adjustment: t.adjustment + r.adjustment, gain: t.gain + r.gain }),
  { proceeds: 0, cost: 0, adjustment: 0, gain: 0 }
);

/** Schedule D, in cents. The input has passed `salesRefusal`. */
export function scheduleD(input: CapitalInput | undefined, distributions: number, status: FilingStatus, round: (cents: number) => number): ScheduleD {
  const rows: Row8949[] = [];
  const straight: Record<Term, Sale[]> = { short: [], long: [] };
  for (const sale of input?.sales ?? []) {
    const term = sale.term as Term;
    if (sale.reporting === 'basis' && !corrected(sale) && c(sale.washLoss) === 0) { straight[term].push(sale); continue; }
    const proceeds = round(c(sale.proceeds));
    const right = round(c(trueCost(sale)));
    // A cost the IRS has is shown as reported and put right in column (g);
    // one it does not have is simply entered right.
    const cost = sale.reporting === 'basis' ? round(c(sale.cost ?? 0)) : right;
    const adjustment = cost - right + round(c(sale.washLoss));
    const code = `${corrected(sale) ? 'B' : ''}${sale.kind === 'total' ? 'M' : ''}${c(sale.washLoss) > 0 ? 'W' : ''}`;
    rows.push({ box: BOX[term][sale.reporting as Reporting], sale, code, proceeds, cost, adjustment, gain: proceeds - cost + adjustment });
  }
  const direct = (sales: Sale[]): Amounts | null => {
    if (sales.length === 0) return null;
    const proceeds = round(sales.reduce((all, s) => all + c(s.proceeds), 0));
    const cost = round(sales.reduce((all, s) => all + c(s.cost ?? 0), 0));
    return { proceeds, cost, adjustment: 0, gain: proceeds - cost };
  };
  const totals: ScheduleD['totals'] = {};
  for (const box of new Set(rows.map(r => r.box))) totals[box] = add(rows.filter(r => r.box === box));
  const lines = { short: direct(straight.short), long: direct(straight.long) };
  const carriedShort = round(c(input?.carryover.short ?? 0));
  const carriedLong = round(c(input?.carryover.long ?? 0));
  const gains = (boxes: Box[]) => boxes.reduce((all, box) => all + (totals[box]?.gain ?? 0), 0);
  const short = (lines.short?.gain ?? 0) + gains(['A', 'B', 'C']) - carriedShort;
  const long = (lines.long?.gain ?? 0) + gains(['D', 'E', 'F']) + distributions - carriedLong;
  const net = short + long;
  return {
    direct: lines, rows, totals, distributions, carriedShort, carriedLong, short, long, net,
    line7a: Math.max(net, -c(lossLimit(status))),
    preferred: Math.max(0, Math.min(long, net)),
  };
}

/** Whether Schedule D is filed. Capital gain distributions alone do not need it. */
export const needsScheduleD = (input: CapitalInput | undefined): boolean =>
  Boolean(input && (input.sales.length > 0 || input.carryover.short > 0 || input.carryover.long > 0));

/**
 * The Capital Loss Carryover Worksheet: what is left for next year.
 * `income` is income less deductions BEFORE it is held at zero: a loss that
 * found no income to set off is not used up.
 */
export function carryoverToNextYear(d: Pick<ScheduleD, 'short' | 'long' | 'net' | 'line7a'>, income: number): { short: number; long: number } {
  if (d.net >= 0) return { short: 0, long: 0 };
  const line2 = -d.line7a;
  const line4 = Math.min(line2, Math.max(0, income + line2));
  const line5 = Math.max(0, -d.short);
  const line8 = Math.max(0, line5 - (line4 + Math.max(0, d.long)));
  const line11 = Math.max(0, line4 - line5);
  const line13 = Math.max(0, Math.max(0, -d.long) - (Math.max(0, d.short) + line11));
  return { short: line8, long: line13 };
}

/** Entries whose dates disagree with the term chosen: possible (a wash sale moves the start), but worth a look. */
export const termDoubts = (sales: Sale[]): string[] => sales.flatMap((sale, i) => {
  const byDates = sale.kind === 'sale' ? termFromDates(sale.acquired, sale.sold) : null;
  if (!byDates || !sale.term || byDates === sale.term) return [];
  return [`${nameOfSale(sale, i)}: by its dates this was held for ${byDates === 'long' ? 'more than a year' : 'a year or less'}, but you chose the other. Check box 2 of the 1099-B.`];
});

