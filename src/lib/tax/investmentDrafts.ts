// The 1099-INT and 1099-DIV cards as typed on the tax page, and their amounts.

import { parseMoney } from '@/lib/money';
import { BOXES_1099, type Form1099Found } from './f1099Boxes';
import type { DividendStatement, InterestStatement } from './investmentIncome';

export type Form1099Kind = 'interest' | 'dividends';
export interface Form1099Draft {
  id: number;
  kind: Form1099Kind;
  payer: string;
  /** What was typed, by box. */
  boxes: Record<string, string>;
  /** Present when the card was filled from a file: it counts only once the user has checked it. */
  fill?: Fill1099;
}

export interface Fill1099 {
  file: string;
  source: 'PDF' | 'picture';
  /** Boxes filled from the file and not edited since. */
  read: string[];
  /** Boxes with something in them that was not read. */
  unread: string[];
  others: Form1099Found['others'];
  notes: string[];
  /** The year printed on the form, when it was read. */
  year: number | null;
  /** A picture of each box, by key. */
  snippets: Record<string, string>;
  /** The tax year the user confirmed the form is for. */
  confirmedFor: number | null;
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

const shown = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A card for a form read from a file. */
export function draftFrom(id: number, form: Form1099Found<unknown>, from: { file: string; source: Fill1099['source']; year: number | null; notes: string[]; snippets: Record<string, string> }): Form1099Draft {
  return {
    id,
    kind: form.kind,
    payer: form.payer ?? '',
    boxes: Object.fromEntries(Object.entries(form.boxes).map(([key, value]) => [key, shown(value)])),
    fill: { ...from, notes: [...from.notes, ...form.notes], read: Object.keys(form.boxes), unread: form.unread, others: form.others, confirmedFor: null },
  };
}

/** The same form already on a card: added twice, its income would count twice. */
export const sameForm = (a: Form1099Draft, b: Form1099Draft): boolean =>
  a.kind === b.kind && a.payer.trim().toLowerCase() === b.payer.trim().toLowerCase()
  && FORM_1099[a.kind].boxes.every(({ key }) => amount(a, key) === amount(b, key));

/** Boxes that were seen in the file but not read, and are still empty. */
export const boxesToType = (draft: Form1099Draft) =>
  FORM_1099[draft.kind].boxes.filter(({ key }) => draft.fill?.unread.includes(key) && (draft.boxes[key] ?? '').trim() === '');

export const notChecked = (draft: Form1099Draft, year: number): boolean =>
  Boolean(draft.fill) && (draft.fill!.confirmedFor !== year || boxesToType(draft).length > 0);

const listed = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
/** What the boxes that the estimate does not use mean for it. */
export function otherBoxNotes(draft: Form1099Draft): Array<{ warning: boolean; text: string }> {
  const others = draft.fill?.others ?? [];
  const named = (list: typeof others) => listed(list.map(o => {
    const { label } = BOXES_1099[draft.kind].find(b => b.box === o.box)!;
    return `box ${o.box} (${label.replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase())}: ${o.value === null ? 'not readable' : shown(o.value)})`;
  }));
  const of = (effect: typeof others[number]['effect']) => others.filter(o => o.effect === effect);
  const out: Array<{ warning: boolean; text: string }> = [];
  const [blocks, lowers, basis] = [of('blocks'), of('lowers'), of('basis')];
  if (blocks.length > 0) out.push({ warning: true, text: `This form has ${named(blocks)}. That needs tax forms that are not made here, so the estimate may be wrong and Form 1040 cannot be downloaded.${blocks.some(o => o.value === null) ? ' If the box is in fact empty, remove this card and type the form in.' : ''}` });
  if (basis.length > 0) out.push({ warning: true, text: `This form has ${named(basis)}. It is not counted: it is taxed only once it is more than you paid for the shares.` });
  if (lowers.length > 0) out.push({ warning: false, text: `Not counted: ${named(lowers)}. It can only lower your tax.` });
  return out;
}

/** Whether a form read from a file has an amount in a box that Form 1040 cannot be made with. */
export const hasBlockingBox = (drafts: Form1099Draft[]): boolean => drafts.some(d => d.fill?.others.some(o => o.effect === 'blocks'));
