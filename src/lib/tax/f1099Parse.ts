// Reading Forms 1099-INT and 1099-DIV from the text of a PDF: the IRS form
// from a bank, or a broker's statement that lists several forms on one page.
//
// Most boxes of a 1099 are empty, so here "empty" and "not read" must be told
// apart: a missed amount would be income left out. Anything beside a box's
// label that looks like a number but is not plainly an amount, and any box
// given twice with different amounts, is left for the user to type.
//
// A label counts only with its box number ("1b Qualified dividends"):
// statements repeat the words as headings over lists of single payments.
// No taxpayer or account number is read.

import { BOXES_1099, checkParts, type Box1099, type Form1099Found, type Read1099 } from './f1099Boxes';
import type { Form1099Kind } from './investmentDrafts';
import { moneyOf, toRuns, type Run, type TextItem } from './w2Parse';

const KINDS: Form1099Kind[] = ['interest', 'dividends'];
const NAME: Record<Form1099Kind, string> = { interest: '1099-INT', dividends: '1099-DIV' };

/** "4", "1a", "Box 1a", "1a-", "12." and the words after it. */
const NUMBERED = /^(?:(?:box|line)\s*)?(\d{1,2}[a-f]?)\b[\s.:)–—-]*(.*)$/i;
const NUMBER_ALONE = /^(?:(?:box|line)\s*)?\d{1,2}[a-f]?[\s.:)–—-]*$/i;
/** A box number begins a new label even when it is printed close to the one before. */
const STARTS_LABEL = /^(?:(?:box|line)\s*)?\d{1,2}[a-f]?[\s.:)–—-]*(?:$|[A-Z])/;
/** Labels of other 1099s that share a statement; box 4 is "Federal income tax withheld" on all of them. */
const FOREIGN = /proceeds|cost or other basis|wash sale|rents|royalties|substitute payments|original issue discount|other income|nonemployee|gross distribution|taxable amount|calendar year/;
/** Something meant as a number: 1,234 or 12.3 or (5.00), but not a year. */
const NUMBERLIKE = /^(?!(?:19|20)\d{2}$)[$\s]*[(-]*[$\s]*\d[\d,. ]*[)-]*$/;

/** A label and its amount in one piece of text: "Qualified dividends ..... $1,234.56". */
const GLUED = /^(.*[a-z.)$:].*?)([\s$]*\$\s*[\d,]+(?:\.\d*)?|(?<=[\s.:$])[\d,]*\d[,.]\d+)\s*$/i;
function unglue(item: TextItem): TextItem[] {
  const match = item.str.match(GLUED);
  if (!match) return [item];
  const share = match[1].length / item.str.length;
  const cut = item.x + item.width * share;
  return [...unglue({ ...item, str: match[1], width: cut - item.x }), { ...item, str: match[2].trim(), x: cut, width: item.x + item.width - cut }];
}

/** A label with something like a number still stuck to its end. */
const ENDS_IN_NUMBER = /[\s.:$(–—-]\d[\d,.]*\)?-?$/;

interface Label { run: Run; kind: Form1099Kind | 'any' | 'other'; box?: Box1099 }

const gap = (a: Run, b: Run) => {
  const dx = Math.max(0, a.x - b.right, b.x - a.right);
  return Math.hypot(dx * 0.3, a.y - b.y);
};
const sameLine = (a: Run, b: Run) => a.page === b.page && Math.abs(a.y - b.y) <= Math.max(a.height, b.height, 4) * 0.5;

function labelsIn(runs: Run[]): Label[] {
  const labels: Label[] = [];
  for (const run of runs) {
    let number = '';
    let words = run.norm;
    const own = run.norm.match(NUMBERED);
    if (own && own[2]) [, number, words] = own;
    else if (!own) {
      // The number may be a piece of text of its own, to the left.
      const left = runs.filter(r => r !== run && sameLine(r, run) && r.right <= run.x + 1 && run.x - r.right < 45 && NUMBER_ALONE.test(r.norm)).sort((a, b) => b.right - a.right)[0];
      number = left?.norm.match(NUMBERED)?.[1] ?? '';
      if (left && number) {
        const joined = { ...run, x: left.x };
        add(joined, number, words);
        continue;
      }
    } else continue;
    add(run, number, words);
  }
  return labels;

  function add(run: Run, number: string, words: string) {
    const matches = KINDS.flatMap(kind => BOXES_1099[kind].filter(b => b.box === number && b.words.test(words)).map(box => ({ kind, box })));
    if (matches.length === 1) labels.push({ run, ...matches[0] });
    else if (matches.length > 1) labels.push({ run, kind: 'any', box: matches[0].box });
    else if (FOREIGN.test(words)) labels.push({ run, kind: 'other' });
    // Any other numbered label still owns what is printed under it.
    else if (number && /[a-z]{4}/.test(words) && run.norm.length < 80) labels.push({ run, kind: 'any' });
  }
}

/** The forms in a PDF's text, or why none could be read. */
export function parse1099(items: TextItem[]): Read1099 {
  const runs = toRuns(items.flatMap(unglue), STARTS_LABEL);
  const mentions = (pattern: RegExp) => runs.some(run => pattern.test(run.norm));
  if (!mentions(/1099/)) {
    return { ok: false, reason: mentions(/wage and tax statement/)
      ? 'This is a W-2. Use "Upload a W-2" instead.'
      : 'This does not look like a Form 1099-INT or 1099-DIV. Type the boxes in by hand.' };
  }
  const labels = labelsIn(runs);
  // "4 Federal income tax withheld" is on every 1099: it belongs to the form whose other boxes are nearest.
  for (const label of labels.filter(l => l.kind === 'any' && l.box)) {
    const nearest = labels
      .filter(l => l.kind !== 'any' && l.run.page === label.run.page)
      .sort((a, b) => gap(a.run, label.run) - gap(b.run, label.run))[0];
    label.kind = nearest?.kind ?? 'other';
    if (label.kind !== 'other') label.box = BOXES_1099[label.kind as Form1099Kind].find(b => b.box === label.box!.box && b.words.source === label.box!.words.source) ?? undefined;
  }

  const isLabelPart = new Set(labels.map(l => l.run.text));
  const numbers = runs
    .filter(run => !isLabelPart.has(run.text) && NUMBERLIKE.test(run.text.trim()))
    // A lone "3" beside its words is a box number.
    .filter(run => !(NUMBER_ALONE.test(run.text.trim()) && runs.some(r => r !== run && sameLine(r, run) && r.x >= run.right - 1 && r.x - run.right < 45 && /[a-z]{3}/.test(r.norm))))
    .map(run => ({ run, value: moneyOf(run.text) }));

  /** The label on a number's own line, with no other label between. */
  const beside = (run: Run): Label | null =>
    labels.filter(l => sameLine(l.run, run) && l.run.right <= run.x + 1).sort((a, b) => b.run.right - a.run.right)[0] ?? null;
  /** Where a label's cell ends: at the next label on its line, or about two columns on. */
  const cellEnd = new Map(labels.map(label => [label, Math.min(
    label.run.x + 210,
    ...labels.filter(l => sameLine(l.run, label.run) && l.run.x > label.run.x + 5).map(l => l.run.x - 8),
  )]));
  /** The label whose cell a number is printed in. */
  const above = (run: Run): Label | null =>
    labels
      .map(label => {
        const dy = label.run.y - run.y;
        const dx = run.x - label.run.x;
        const near = label.run.page === run.page && dy > 0.5 && dy <= Math.max(label.run.height, 4) * 4 + 14 && dx >= -12 && run.x < cellEnd.get(label)!;
        return { label, d: near ? dy + Math.abs(dx) * 0.05 : Infinity };
      })
      .filter(c => c.d < Infinity)
      .sort((a, b) => a.d - b.d)[0]?.label ?? null;

  const forms: Form1099Found[] = [];
  const refusals: string[] = [];
  for (const kind of KINDS) {
    const mine = labels.filter(l => l.kind === kind && l.box);
    if (mine.filter(l => l.box!.key).length === 0 || mine.length < 2) continue;
    // A form is a grid (amounts under their labels) or a list (beside them); never guess between the two.
    const near = numbers.map(n => ({ n, beside: beside(n.run), above: above(n.run) })).filter(c => mine.includes(c.beside!) || mine.includes(c.above!));
    const listed = near.filter(c => mine.includes(c.beside!)).length;
    const under = near.filter(c => mine.includes(c.above!) && !c.beside).length;
    if (listed > 0 && under > 0 && Math.min(listed, under) > (listed + under) * 0.2) {
      refusals.push(NAME[kind]);
      continue;
    }
    const owner = listed > under ? 'beside' : 'above';
    const seen = new Map<Box1099, Array<number | null>>();
    for (const label of mine) {
      const values = near.filter(c => c[owner] === label).map(c => c.n.value);
      const list = seen.get(label.box!) ?? [];
      // Two numbers in one place: which is the amount is not known.
      if (new Set(values).size > 1 || ENDS_IN_NUMBER.test(label.run.norm.replace(/\(includes [^)]*\)/, ''))) list.push(null);
      else if (values.length > 0) list.push(values[0]);
      // Printed empty here: a second copy with an amount would disagree with it.
      else list.push(0);
      seen.set(label.box!, list);
    }

    const form: Form1099Found = { kind, payer: payerOf(runs), boxes: {}, unread: [], others: [], notes: [] };
    const absent: string[] = [];
    for (const box of BOXES_1099[kind]) {
      const values = seen.get(box);
      if (!values) {
        if (box.key) absent.push(box.box);
        continue;
      }
      const distinct = new Set(values);
      const value = distinct.size === 1 ? values[0] : null;
      if (box.key) {
        if (value === null) {
          form.unread.push(box.key);
          form.notes.push(distinct.size > 1 && !distinct.has(null)
            ? `Box ${box.box} is in this file more than once with different amounts (${[...distinct].map(v => v!.toLocaleString('en-US', { minimumFractionDigits: 2 })).join(' and ')}). If it covers several accounts, enter the total.`
            : `Box ${box.box} could not be read with certainty. Type it in from your form.`);
        } else if (value > 0) form.boxes[box.key] = value;
      } else if (box.effect && value !== 0) form.others.push({ box: box.box, effect: box.effect, value });
    }
    // An amount among this form's boxes that belongs to none of them is not dropped in silence.
    const loose = numbers.filter(({ run, value }) => value !== null && value > 0 && !beside(run) && !above(run)
      && mine.some(l => l.run.page === run.page && l.run.y >= run.y && l.run.x <= run.x) && mine.some(l => l.run.page === run.page && l.run.y <= run.y));
    if (loose.length > 0) form.notes.push(`This file also shows ${[...new Set(loose.map(n => n.run.text.trim()))].slice(0, 5).join(', ')}, which could not be matched to a box. Check whether it belongs in one.`);
    if (Object.keys(form.boxes).length === 0 && form.unread.length === 0 && form.others.length === 0) continue;
    if (absent.length > 0) form.notes.push(`This file does not show box ${absent.join(', ')}. Fill in any that your form has.`);
    checkParts(form);
    forms.push(form);
  }
  if (forms.length === 0) {
    return { ok: false, reason: refusals.length > 0
      ? `The boxes of Form ${refusals.join(' and ')} in this file are laid out in a way that cannot be read safely. Type them in by hand.`
      : 'No interest or dividend amounts could be read from this file. Type the boxes in by hand.' };
  }
  const notes = refusals.map(name => `Form ${name} in this file could not be read safely. Type it in by hand.`);
  const also = [...new Set(runs.flatMap(run => [...run.norm.matchAll(/1099-?\s?(b|oid|misc|nec|r|k|g)\b/g)].map(m => `1099-${m[1].toUpperCase()}`)))].sort();
  if (also.length > 0) {
    notes.push(`This file also mentions Form ${also.join(', ')}. ${also.length > 1 ? 'Those are' : 'That is'} not read or counted here: if ${also.length > 1 ? 'they show' : 'it shows'} sales or income, your tax will be different.`);
  }
  return { ok: true, year: yearOf(runs), forms, notes };
}

/** The year the form is for, when the file names just one. A revision date ("Rev. January 2024") is not it. */
function yearOf(runs: Run[]): number | null {
  const found = new Set<number>();
  for (const run of runs) {
    if (/\brev\b/.test(run.norm)) continue;
    const named = run.norm.match(/calendar year\s*(20\d{2})\b/) ?? run.norm.match(/\btax year\s*(20\d{2})\b/)
      ?? run.norm.match(/\b(20\d{2})\b.{0,25}\b(?:1099|tax (?:reporting|information|statement|form|year))/) ?? run.norm.match(/\b1099\b.{0,40}\b(20\d{2})\b/);
    if (named) found.add(Number(named[1]));
    if (/calendar year$/.test(run.norm)) {
      const under = runs.filter(r => r.page === run.page && /^(20)?\d{2}$/.test(r.text.trim()) && r.x >= run.x - 10 && r.x <= run.right + 40 && run.y - r.y > -4 && run.y - r.y < 24);
      for (const r of under) found.add(2000 + (Number(r.text.trim()) % 100));
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

/** The first line under "PAYER'S name", which runs over two lines itself. */
function payerOf(runs: Run[]): string | null {
  const label = runs.find(run => /payer'?s name/.test(run.norm));
  if (!label) return null;
  return runs
    .filter(run => run.page === label.page && label.y - run.y > 0.5 && label.y - run.y < 45 && Math.abs(run.x - label.x) < 60)
    .filter(run => !/postal code|telephone|street address|\btin\b|recipient/.test(run.norm) && /[a-z]{2}/.test(run.norm))
    .sort((a, b) => b.y - a.y)[0]?.text.trim() || null;
}
