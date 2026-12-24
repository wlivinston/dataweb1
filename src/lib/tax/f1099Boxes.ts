// The boxes of Forms 1099-INT and 1099-DIV that matter to a Form 1040, for
// the PDF reader (f1099Parse.ts) and the picture reader (f1099Scan.ts).

import type { Form1099Kind } from './investmentDrafts';

export interface Box1099 {
  box: string;
  /** Where the amount goes on the tax page; absent for boxes that are only reported. */
  key?: string;
  /** The label as the IRS prints it. */
  label: string;
  /** The label's words in a PDF's text, after the box number. */
  words: RegExp;
  /**
   * What an amount in a box the estimate does not use means for it.
   * blocks: the tax is worked out differently, on forms not made here.
   * lowers: it can only reduce the tax. basis: it is taxed only in some cases.
   */
  effect?: 'blocks' | 'lowers' | 'basis';
  /** On the IRS form (Rev. January 2024), in points from the top left: the end and middle of the label's first line... */
  end: number;
  middle: number;
  /** ...and the space where the amount is printed: left, top, right, bottom. */
  space: [number, number, number, number];
}

const LEFT = { interest: [302.6, 394.6], dividends: [305, 394.6] } as const;
const RIGHT = { interest: [403.4, 495.6], dividends: [405.7, 495.6] } as const;
const inLeft = (kind: Form1099Kind, top: number, bottom: number): Box1099['space'] => [LEFT[kind][0], top, LEFT[kind][1], bottom];
const inRight = (kind: Form1099Kind, top: number, bottom: number): Box1099['space'] => [RIGHT[kind][0], top, RIGHT[kind][1], bottom];

export const BOXES_1099: Record<Form1099Kind, Box1099[]> = {
  interest: [
    { box: '1', key: 'interest', label: 'Interest income', words: /interest income/, end: 355.4, middle: 77.3, space: inLeft('interest', 82.5, 108.3) },
    { box: '2', label: 'Early withdrawal penalty', words: /early withdrawal/, effect: 'lowers', end: 383, middle: 113.3, space: [302.6, 118.5, 495.6, 144.3] },
    { box: '3', key: 'treasury', label: 'Interest on U.S. Savings Bonds and Treasury obligations', words: /savings bonds|treasury/, end: 483.7, middle: 149.3, space: [302.6, 154.5, 495.6, 180.3] },
    { box: '4', key: 'federalWithheld', label: 'Federal income tax withheld', words: /federal (income )?tax withheld/, end: 394.5, middle: 185.3, space: inLeft('interest', 190.5, 204.3) },
    { box: '6', label: 'Foreign tax paid', words: /foreign tax/, effect: 'lowers', end: 357.7, middle: 209.3, space: inLeft('interest', 214.5, 228.3) },
    { box: '8', key: 'taxExempt', label: 'Tax-exempt interest', words: /tax-? ?exempt interest/, end: 369.8, middle: 233.3, space: inLeft('interest', 238.5, 264.3) },
    { box: '9', label: 'Specified private activity bond', words: /private activity/, effect: 'blocks', end: 493, middle: 233.3, space: inRight('interest', 246.3, 264.3) },
    { box: '10', label: 'Market discount', words: /market discount/, effect: 'blocks', end: 357.6, middle: 269.3, space: inLeft('interest', 274.5, 300.3) },
    { box: '11', label: 'Bond premium', words: /^bond premium(?! on)/, effect: 'lowers', end: 454.2, middle: 269.3, space: inRight('interest', 274.5, 300.3) },
    { box: '12', label: 'Bond premium on Treasury obligations', words: /bond premium on (u\.?s\.? )?treasury/, effect: 'lowers', end: 394.6, middle: 305.3, space: inLeft('interest', 310.5, 324.3) },
    { box: '13', label: 'Bond premium on tax-exempt bond', words: /bond premium on tax/, end: 495.2, middle: 305.3, space: inRight('interest', 310.5, 324.3) },
  ],
  dividends: [
    { box: '1a', key: 'ordinary', label: 'Total ordinary dividends', words: /ordinary dividends/, end: 386.2, middle: 41.3, space: inLeft('dividends', 46.5, 72.3) },
    { box: '1b', key: 'qualified', label: 'Qualified dividends', words: /qualified dividends/, end: 371, middle: 77.3, space: inLeft('dividends', 82.5, 108.3) },
    { box: '2a', key: 'capitalGain', label: 'Total capital gain distr.', words: /capital gain/, end: 382, middle: 113.3, space: inLeft('dividends', 118.5, 132.3) },
    { box: '2b', label: 'Unrecap. Sec. 1250 gain', words: /1250/, effect: 'blocks', end: 489.3, middle: 113.3, space: inRight('dividends', 118.5, 132.3) },
    { box: '2c', label: 'Section 1202 gain', words: /1202/, effect: 'blocks', end: 367.4, middle: 137.3, space: inLeft('dividends', 142.5, 156.3) },
    { box: '2d', label: 'Collectibles (28%) gain', words: /collectibles/, effect: 'blocks', end: 484, middle: 137.3, space: inRight('dividends', 142.5, 156.3) },
    { box: '3', label: 'Nondividend distributions', words: /non-?dividend/, effect: 'basis', end: 391, middle: 185.3, space: inLeft('dividends', 190.5, 204.3) },
    { box: '4', key: 'federalWithheld', label: 'Federal income tax withheld', words: /federal (income )?tax withheld/, end: 495.4, middle: 185.3, space: inRight('dividends', 190.5, 204.3) },
    { box: '5', label: 'Section 199A dividends', words: /199a/, effect: 'lowers', end: 384.9, middle: 209.3, space: inLeft('dividends', 214.5, 228.3) },
    { box: '7', label: 'Foreign tax paid', words: /foreign tax/, effect: 'lowers', end: 361.6, middle: 233.3, space: inLeft('dividends', 238.5, 264.3) },
    { box: '9', label: 'Cash liquidation distributions', words: /^cash liquidation/, effect: 'basis', end: 394.3, middle: 269.3, space: inLeft('dividends', 274.5, 288.3) },
    { box: '10', label: 'Noncash liquidation distributions', words: /non-?cash liquidation/, effect: 'basis', end: 495.7, middle: 269.3, space: inRight('dividends', 274.5, 288.3) },
    { box: '12', key: 'exemptInterest', label: 'Exempt-interest dividends', words: /exempt-? ?interest/, end: 394.4, middle: 293.3, space: inLeft('dividends', 298.5, 324.3) },
    { box: '13', label: 'Specified private activity', words: /private activity/, effect: 'blocks', end: 488.2, middle: 293.3, space: inRight('dividends', 306.7, 324.3) },
  ],
};

export interface Form1099Found<Picture = never> {
  kind: Form1099Kind;
  payer: string | null;
  /** Amounts read, by their key on the tax page. A box found empty is not here. */
  boxes: Record<string, number>;
  /** Keys of boxes with something in them that was not read: to be typed. */
  unread: string[];
  /** Boxes the estimate does not use that hold an amount, or something that could not be read. */
  others: Array<{ box: string; effect: NonNullable<Box1099['effect']>; value: number | null }>;
  notes: string[];
  /** The space of each main box in the picture, the empty ones too. */
  snippets?: Record<string, Picture>;
}

export type Read1099<Picture = never> =
  | { ok: true; year: number | null; forms: Array<Form1099Found<Picture>>; notes: string[] }
  | { ok: false; reason: string };

/** Part of a box can never be more than the whole of it. */
export function checkParts(form: Form1099Found<unknown>): void {
  const { ordinary = 0, qualified = 0 } = form.boxes;
  if (form.kind !== 'dividends' || form.unread.includes('ordinary') || qualified <= ordinary) return;
  form.notes.push('Box 1b is part of box 1a, so it cannot be larger. Check both against your form.');
}
