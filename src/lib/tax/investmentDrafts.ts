// The 1099-INT and 1099-DIV cards as typed on the tax page, and their amounts.

import { parseMoney } from '@/lib/money';
import type { DividendStatement, InterestStatement } from './investmentIncome';

export type Form1099Kind = 'interest' | 'dividends';
export interface Form1099Draft {
  id: number;
  kind: Form1099Kind;
  payer: string;
  /** What was typed, by box. */
  boxes: Record<string, string>;
}

export const FORM_1099: Record<Form1099Kind, { form: string; title: string; boxes: Array<{ key: string; box: string; label: string }> }> = {
  interest: {
    form: '1099-INT',
    title: 'Interest',
    boxes: [
      { key: 'interest', box: '1', label: 'Interest income' },
      { key: 'treasury', box: '3', label: 'U.S. savings bonds and Treasury interest' },
      { key: 'federalWithheld', box: '4', label: 'Federal income tax withheld' },
      { key: 'taxExempt', box: '8', label: 'Tax-exempt interest' },
    ],
  },
  dividends: {
    form: '1099-DIV',
    title: 'Dividends',
    boxes: [
      { key: 'ordinary', box: '1a', label: 'Total ordinary dividends' },
      { key: 'qualified', box: '1b', label: 'Qualified dividends' },
      { key: 'capitalGain', box: '2a', label: 'Total capital gain distributions' },
      { key: 'federalWithheld', box: '4', label: 'Federal income tax withheld' },
      { key: 'exemptInterest', box: '12', label: 'Exempt-interest dividends' },
    ],
  },
};

const amount = (draft: Form1099Draft, key: string) => parseMoney(draft.boxes[key] ?? '') ?? 0;

export function statementsFrom(drafts: Form1099Draft[]): { interest: InterestStatement[]; dividends: DividendStatement[] } {
  const filled = drafts.filter(d => FORM_1099[d.kind].boxes.some(({ key }) => amount(d, key) !== 0));
  return {
    interest: filled.filter(d => d.kind === 'interest').map(d => ({
      payer: d.payer.trim(), interest: amount(d, 'interest'), treasury: amount(d, 'treasury'),
      federalWithheld: amount(d, 'federalWithheld'), taxExempt: amount(d, 'taxExempt'),
    })),
    dividends: filled.filter(d => d.kind === 'dividends').map(d => ({
      payer: d.payer.trim(), ordinary: amount(d, 'ordinary'), qualified: amount(d, 'qualified'), capitalGain: amount(d, 'capitalGain'),
      federalWithheld: amount(d, 'federalWithheld'), exemptInterest: amount(d, 'exemptInterest'),
    })),
  };
}

/** Boxes with something typed that is not an amount. */
export const unreadable1099Boxes = (drafts: Form1099Draft[]): string[] =>
  drafts.flatMap(d => FORM_1099[d.kind].boxes
    .filter(({ key }) => (d.boxes[key] ?? '').trim() !== '' && parseMoney(d.boxes[key]) === null)
    .map(({ box }) => `${FORM_1099[d.kind].form}${d.payer.trim() ? ` (${d.payer.trim()})` : ''} box ${box}`));
