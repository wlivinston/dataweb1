// Reading W-2 boxes from a picture.
//
// Text recognition is wrong now and then, and a wrong digit looks as sure of
// itself as a right one. So no single reading is trusted:
//  - the whole page is read once, to find the boxes and a first value;
//  - each amount is then cut out and read again on its own, digits only,
//    several times from differently prepared pictures;
//  - a box is filled only when at least three readings agree and none differs.
//    Otherwise it is left empty, with a note, for the user to type.
// Boxes 4 and 6 are also a fixed share of boxes 3 and 5, which is checked.
// The user still confirms every box against the picture.

import { crop, eraseLines, evenLight, isSideways, pad, quarterTurn, resize, sharpenContrast, soften, straighten, tiltOf, type GrayImage } from './w2Image';
import { LABELS, parseW2, type TextItem, type W2BoxKey, type W2BoxRead, type W2Read } from './w2Parse';

export interface Word {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** The line's baseline, the same for every word on it. */
  baseline: number;
}

/** The text recogniser: `page` for a whole form, `cell` for the digits in one box, `amount` for one number. */
export type Recognise = (image: GrayImage, as: 'page' | 'cell' | 'amount') => Promise<Word[]>;

/** Boxes read from a picture, each with the piece of picture it came from. */
export type W2ScanRead = W2Read & { snippets?: Partial<Record<W2BoxKey, GrayImage>> };

/** Pixels across the picture that the amounts are read from. */
const WORKING_WIDTH = 2000;
/** The whole page is read smaller: it only has to find the boxes, and it is slow. */
const PAGE_SCALE = 0.75;
/** Readings that must agree before a box is filled. */
const READINGS = 3;
const scaled = (w: Word, by: number): Word => ({ text: w.text, left: w.left * by, top: w.top * by, right: w.right * by, bottom: w.bottom * by, baseline: w.baseline * by });
const NAMES: Record<W2BoxKey, string> = {
  wages: 'wages, tips, other compensation',
  federalWithheld: 'federal income tax withheld',
  socialSecurityWages: 'social security wages',
  socialSecurityWithheld: 'social security tax withheld',
  medicareWages: 'medicare wages and tips',
  medicareWithheld: 'medicare tax withheld',
};
/** Near neighbours of the labels, so "Social security tips" is not taken for box 3. */
const OTHERS = ['social security tips', 'allocated tips', 'dependent care benefits', 'state wages, tips, etc.', 'local wages, tips, etc.', 'state income tax', 'local income tax', 'nonqualified plans', "employee's social security number"];

/** Letter changes needed to turn one text into another. */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

const letters = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '');

/** The box a slightly misread label names, or null. */
export function labelled(text: string): W2BoxKey | null {
  const read = letters(text);
  if (read.length < 12) return null;
  const score = (name: string) => editDistance(read, letters(name)) / letters(name).length;
  const best = (Object.keys(NAMES) as W2BoxKey[]).map(key => ({ key, d: score(NAMES[key]) })).sort((a, b) => a.d - b.d);
  const other = Math.min(...OTHERS.map(score));
  return best[0].d <= 0.25 && best[0].d < best[1].d && best[0].d < other ? best[0].key : null;
}

/** An amount as recognised, or null unless it has exactly the shape of one. */
export function amountText(text: string): string | null {
  const clean = text.replace(/^[$|[\]({\s'‘’`_.:;-]+|[|[\])}\s'‘’`_.:;-]+$/g, '');
  return /^(\d{1,3}(,\d{3})+|\d+)\.\d{2}$/.test(clean) ? clean : null;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Words of one line, joined where they stand close together. */
function phrases(words: Word[]): Word[] {
  const lines = new Map<number, Word[]>();
  for (const word of words) lines.set(word.baseline, [...(lines.get(word.baseline) ?? []), word]);
  const out: Word[] = [];
  for (const line of lines.values()) {
    line.sort((a, b) => a.left - b.left);
    let current: Word | null = null;
    for (const word of line) {
      const near = current && word.left - current.right < (word.bottom - word.top) * 1.3;
      if (current && near && !amountText(word.text) && !amountText(current.text)) {
        current.text += ` ${word.text}`;
        current.right = word.right;
        current.top = Math.min(current.top, word.top);
        current.bottom = Math.max(current.bottom, word.bottom);
      } else {
        current = { ...word };
        out.push(current);
      }
    }
  }
  return out;
}

interface Labels { found: Array<{ key: W2BoxKey; at: Word }>; }

const labelsIn = (words: Word[]): Labels['found'] =>
  phrases(words).flatMap(phrase => {
    // The box number in front ("1 Wages, ...") is not part of the name.
    const key = labelled(phrase.text);
    return key ? [{ key, at: phrase }] : [];
  });

/** Text items as the PDF reader has them, in points with y upward. */
function toItems(words: Word[], labels: Labels['found'], perPoint: number): TextItem[] {
  const item = (str: string, w: Word): TextItem => ({
    str, x: w.left / perPoint, y: -w.bottom / perPoint, width: (w.right - w.left) / perPoint, height: (w.bottom - w.top) / perPoint, page: 1,
  });
  const inLabel = (w: Word) => labels.some(({ at }) => w.left < at.right && w.right > at.left && w.top < at.bottom && w.bottom > at.top);
  const rest = phrases(words).filter(w => !inLabel(w)).map(w => item(amountText(w.text) ?? w.text, w));
  return [...labels.map(({ key, at }) => item(NAMES[key], at)), ...rest, { str: 'W-2 Wage and Tax Statement', x: 0, y: -1e6, width: 10, height: 6, page: 1 }];
}

const looksLikeW2 = (words: Word[]) => phrases(words).some(p => /w[a-z]?ge\s*and\s*tax\s*statement|\bw-2\b/i.test(p.text));

const UNREADABLE = 'The W-2 could not be read from this picture. Try again in good light, with the page flat and filling the picture, or type the boxes in by hand.';

interface Box { left: number; top: number; right: number; bottom: number }

/**
 * The space under a label where its amount is printed. It ends where the next
 * column starts: with that column's label unread, its amount would otherwise
 * look like this box's own. No column to the right and none to the left means
 * the edge is unknown, and the box is not read.
 */
function cellUnder(label: Word, labels: Labels['found'], lines: Word[], h: number): Box | null {
  const columns = [
    ...labels.map(l => l.at.left),
    ...lines.filter(w => letters(w.text).length >= 5 && Math.abs(w.top - label.top) < h * 1.5).map(w => w.left),
  ];
  const right = columns.filter(x => x > label.left + h * 8);
  if (right.length === 0 && !columns.some(x => x < label.left - h * 8)) return null;
  // Labels follow their box number, so the column itself starts a little before.
  const edge = Math.min(...right, label.left + h * 22) - h * 1.5;
  return { left: label.left - h * 2.5, top: label.bottom - h * 0.2, right: edge, bottom: label.bottom + h * 2.6 };
}

const startsIn = (w: Word, cell: Box) =>
  w.left >= cell.left && w.left < cell.right - (w.bottom - w.top) * 1.5 && w.right <= cell.right + (w.bottom - w.top) && (w.top + w.bottom) / 2 > cell.top && (w.top + w.bottom) / 2 < cell.bottom;

/** The one amount in a cell, when the page reading missed it. */
async function amountIn(cell: Box, clean: GrayImage, recognise: Recognise): Promise<Box | null> {
  const margin = 20;
  const amounts = (await recognise(pad(crop(clean, cell.left, cell.top, cell.right, cell.bottom), margin), 'cell')).filter(w => amountText(w.text));
  if (amounts.length !== 1) return null;
  const [w] = amounts;
  const x = Math.max(0, Math.floor(cell.left)) - margin;
  const y = Math.max(0, Math.floor(cell.top)) - margin;
  return { left: x + w.left, top: y + w.top, right: x + w.right, bottom: y + w.bottom };
}

const valueOf = (text: string): number | null => {
  const clean = amountText(text);
  return clean ? Number(clean.replace(/,/g, '')) : null;
};

/** One amount cut out and read again from differently prepared pictures. */
async function readAlone(at: Box, lineless: GrayImage, clean: GrayImage, recognise: Recognise): Promise<Array<number | null>> {
  const height = at.bottom - at.top;
  // Room for a digit the page reading may have missed at either end.
  const cut = (image: GrayImage) => crop(image, at.left - height * 1.6, at.top - height * 0.35, at.right + height * 1.2, at.bottom + height * 0.35);
  const versions = [
    resize(cut(clean), 60 / height),
    resize(cut(clean), 36 / height),
    soften(resize(cut(lineless), 48 / height)),
    resize(cut(lineless), 42 / height),
  ];
  const values: Array<number | null> = [];
  for (const version of versions) {
    values.push(valueOf((await recognise(pad(version, 24), 'amount')).map(w => w.text).join('')));
  }
  return values;
}

/** Read a W-2 from a grey picture. */
export async function readW2Picture(original: GrayImage, recognise: Recognise): Promise<W2ScanRead> {
  if (Math.max(original.width, original.height) < 700) {
    return { ok: false, reason: 'This picture is too small to read safely. Use a larger one, or type the boxes in by hand.' };
  }
  let prepared: { even: GrayImage; clean: GrayImage; words: Word[]; labels: Labels['found'] } | null = null;
  // The likeliest way up first, then the other ways a phone may have been held.
  const trial = evenLight(resize(original, Math.min(1, 1400 / Math.max(original.width, original.height))));
  const sideways = isSideways(eraseLines(straighten(trial, tiltOf(trial))));
  const [likely, reverse, ...others] = sideways ? [1, 3, 0, 2] : [0, 2, 1, 3];
  const attempts: Array<{ turns: number; corner: boolean }> = [
    { turns: likely, corner: false }, { turns: likely, corner: true },
    { turns: reverse, corner: false }, { turns: reverse, corner: true },
    ...others.map(turns => ({ turns, corner: false })),
  ];
  for (const { turns, corner } of attempts) {
    const upright = quarterTurn(original, turns);
    // Four copies to a sheet are too small to read together: take the first.
    if (corner && Math.min(upright.width, upright.height) < 1500) continue;
    const turned = corner ? crop(upright, 0, 0, upright.width * 0.53, upright.height * 0.53) : upright;
    const sized = resize(turned, WORKING_WIDTH / turned.width);
    const rough = evenLight(sized);
    const even = evenLight(straighten(sized, tiltOf(rough)));
    const clean = sharpenContrast(eraseLines(soften(even)));
    const words = (await recognise(resize(clean, PAGE_SCALE), 'page')).map(w => scaled(w, 1 / PAGE_SCALE));
    const labels = labelsIn(words);
    if (!prepared || labels.length > prepared.labels.length) prepared = { even, clean, words, labels };
    if (labels.length >= 3) break;
  }
  const { even, clean, words, labels } = prepared!;
  if (labels.length < 2) return { ok: false, reason: UNREADABLE };
  if (!looksLikeW2(words)) {
    return { ok: false, reason: 'This does not look like a W-2 (no "Wage and Tax Statement"). Type the boxes in by hand.' };
  }
  // The labels are printed at about 7 points; that gives the picture's scale.
  const labelHeight = median(labels.map(l => l.at.bottom - l.at.top));
  const perPoint = Math.max(1, labelHeight / 7);
  const page = parseW2(toItems(words, labels, perPoint));

  const boxes: Partial<Record<W2BoxKey, W2BoxRead>> = {};
  const snippets: Partial<Record<W2BoxKey, GrayImage>> = {};
  const notes: string[] = [];
  const lines = phrases(words);
  const lineless = eraseLines(even);
  for (const [key, , box] of LABELS) {
    // A sheet may repeat the form; up to two copies are read and must agree.
    const seen: number[] = [];
    let where: Box | null = null;
    let unclear = false;
    for (const label of labels.filter(l => l.key === key).slice(0, 2)) {
      const cell = cellUnder(label.at, labels, lines, labelHeight);
      if (!cell) continue;
      const onPage = lines.filter(w => amountText(w.text) && startsIn(w, cell));
      const place: Box | null = onPage.length === 1 ? onPage[0] : onPage.length > 1 ? null : await amountIn(cell, clean, recognise);
      if (!place) continue;
      const readings = await readAlone(place, lineless, clean, recognise);
      if (onPage.length === 1) readings.push(valueOf(onPage[0].text));
      const values = readings.filter((v): v is number => v !== null);
      if (values.length < READINGS || new Set(values).size > 1) { unclear = true; continue; }
      seen.push(values[0]);
      where ??= place;
    }
    if (!where || new Set(seen).size > 1) {
      notes.push(unclear || seen.length > 0 ? `Box ${box} was not clear enough to read. Type it in from your W-2.` : `Box ${box} could not be read. Type it in from your W-2.`);
      continue;
    }
    const height = where.bottom - where.top;
    boxes[key] = {
      value: seen[0], confidence: 'agreed', seen,
      at: { x: where.left / perPoint, y: -where.bottom / perPoint, right: where.right / perPoint, height: height / perPoint, page: 1 },
    };
    snippets[key] = crop(even, where.left - height * 2, where.top - height * 1.8, where.right + height * 2, where.bottom + height * 0.8);
  }
  checkShares(boxes, notes);
  return { ok: true, year: page.ok ? page.year : null, employer: (page.ok && page.employer?.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.)]+$/gu, '')) || null, boxes, copies: 1, notes, snippets };
}

/** Box 4 is 6.2% of boxes 3 and 7; box 6 is 1.45% of box 5, plus 0.9% above $200,000. */
export function checkShares(boxes: Partial<Record<W2BoxKey, W2BoxRead>>, notes: string[]): void {
  const check = (wages: W2BoxKey, tax: W2BoxKey, expected: (w: number) => number, text: string) => {
    const w = boxes[wages];
    const t = boxes[tax];
    // Payroll rounds every pay period, so allow a dollar.
    if (!w || !t || Math.abs(expected(w.value) - t.value) <= 1) return;
    w.confidence = 'conflict';
    t.confidence = 'conflict';
    notes.push(text);
  };
  check('socialSecurityWages', 'socialSecurityWithheld', w => w * 0.062, 'Box 4 is not 6.2% of box 3. That is right only if you have tips in box 7; check both against your W-2.');
  check('medicareWages', 'medicareWithheld', w => w * 0.0145 + Math.max(0, w - 200_000) * 0.009, 'Box 6 is not 1.45% of box 5. Check both against your W-2.');
}
