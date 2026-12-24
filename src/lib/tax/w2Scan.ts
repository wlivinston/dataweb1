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
import { LABELS, PAY_NAMES, parseW2, type TextItem, type W2BoxKey, type W2BoxRead, type W2PayKey, type W2Read } from './w2Parse';
import { shownOnW2 } from './tipsOvertime';

export interface Word {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** The line's baseline, the same for every word on it. */
  baseline: number;
}

/** The text recogniser: `page` for a whole form, `cell` for the digits in one box, `amount` for one number, `code` for a box 12 code, `number` for an employer number. */
export type Recognise = (image: GrayImage, as: 'page' | 'cell' | 'amount' | 'code' | 'number') => Promise<Word[]>;

/** Boxes read from a picture, each with the piece of picture it came from. */
export type W2ScanRead = W2Read & { snippets?: Partial<Record<W2BoxKey | W2PayKey | 'ein', GrayImage>> };

/** Pixels across the picture that the amounts are read from. */
const WORKING_WIDTH = 2000;
/** The whole page is read smaller: it only has to find the boxes, and it is slow. */
const PAGE_SCALE = 0.75;
/** Readings that must agree before a box is filled. */
export const READINGS = 3;
const scaled = (w: Word, by: number): Word => ({ text: w.text, left: w.left * by, top: w.top * by, right: w.right * by, bottom: w.bottom * by, baseline: w.baseline * by });
/** Labels looked for in a picture: the six boxes, box 7 and box b. */
type LabelKey = W2BoxKey | 'socialSecurityTips' | 'ein';
const NAMES: Record<LabelKey, string> = {
  wages: 'wages, tips, other compensation',
  federalWithheld: 'federal income tax withheld',
  socialSecurityWages: 'social security wages',
  socialSecurityWithheld: 'social security tax withheld',
  medicareWages: 'medicare wages and tips',
  medicareWithheld: 'medicare tax withheld',
  socialSecurityTips: 'social security tips',
  ein: 'employer identification number (EIN)',
};
/** Near neighbours of the labels, so "State income tax" is not taken for box 2. */
const OTHERS = ['allocated tips', 'dependent care benefits', 'state wages, tips, etc.', 'local wages, tips, etc.', 'state income tax', 'local income tax', 'nonqualified plans', "employee's social security number"];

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
export function labelled(text: string): LabelKey | null {
  const read = letters(text);
  if (read.length < 12) return null;
  const score = (name: string) => editDistance(read, letters(name)) / letters(name).length;
  const best = (Object.keys(NAMES) as LabelKey[]).map(key => ({ key, d: score(NAMES[key]) })).sort((a, b) => a.d - b.d);
  const other = Math.min(...OTHERS.map(score));
  return best[0].d <= 0.25 && best[0].d < best[1].d && best[0].d < other ? best[0].key : null;
}

/** An amount as recognised, or null unless it has exactly the shape of one. */
export function amountText(text: string): string | null {
  const clean = text.replace(/^[$|[\]({\s'‘’`_.:;-]+|[|[\])}\s'‘’`_.:;-]+$/g, '');
  return /^(\d{1,3}(,\d{3})+|\d+)\.\d{2}$/.test(clean) ? clean : null;
}

export const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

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

interface Labels { found: Array<{ key: LabelKey; at: Word }>; }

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

export interface Box { left: number; top: number; right: number; bottom: number }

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
  // Print touching the edge may be the end of a longer number from the next box.
  if (w.left < margin + (w.bottom - w.top) * 0.3) return null;
  const x = Math.max(0, Math.floor(cell.left)) - margin;
  const y = Math.max(0, Math.floor(cell.top)) - margin;
  return { left: x + w.left, top: y + w.top, right: x + w.right, bottom: y + w.bottom };
}

export const valueOf = (text: string): number | null => {
  const clean = amountText(text);
  return clean ? Number(clean.replace(/,/g, '')) : null;
};

/**
 * Whether a ruled line ran through this print. Erasing the line took part of
 * a character with it, and every reading then agrees on the damaged shape
 * (5,278.06 was read four times as 5,278.66).
 */
export function lineThrough(at: Box, even: GrayImage, lineless: GrayImage): boolean {
  const h = at.bottom - at.top;
  const [x0, x1] = [Math.max(0, Math.round(at.left)), Math.min(even.width, Math.round(at.right))];
  const [y0, y1] = [Math.max(0, Math.round(at.top - h * 0.2)), Math.min(even.height, Math.round(at.bottom + h * 0.2))];
  const erased = (x: number, y: number) => (even.data[y * even.width + x] < 185 && lineless.data[y * even.width + x] === 255 ? 1 : 0);
  for (let x = x0; x < x1; x++) {
    let n = 0;
    for (let y = y0; y < y1; y++) n += erased(x, y);
    if (n > (y1 - y0) * 0.7) return true;
  }
  for (let y = Math.round(at.top + h * 0.1); y < at.bottom - h * 0.1; y++) {
    let n = 0;
    for (let x = x0; x < x1; x++) n += erased(x, y);
    if (n > (x1 - x0) * 0.7) return true;
  }
  return false;
}

/** One amount cut out and read again from differently prepared pictures. */
async function readAlone(at: Box, lineless: GrayImage, clean: GrayImage, recognise: Recognise): Promise<Array<number | null>> {
  return (await readings(at, lineless, clean, recognise, 'amount')).map(valueOf);
}

/** The same piece of picture read from four preparations of it, as text. */
export async function readings(at: Box, lineless: GrayImage, clean: GrayImage, recognise: Recognise, as: 'amount' | 'code' | 'number', tight = false): Promise<string[]> {
  const height = at.bottom - at.top;
  // Room for a digit the page reading may have missed at either end.
  // `tight` when `at` already holds all the print, and what is beside it is the form's.
  const [before, after] = tight ? [0.2, 0.2] : [1.6, 1.2];
  const cut = (image: GrayImage) => crop(image, at.left - height * before, at.top - height * 0.35, at.right + height * after, at.bottom + height * 0.35);
  const versions = [
    resize(cut(clean), 60 / height),
    resize(cut(clean), 36 / height),
    soften(resize(cut(lineless), 48 / height)),
    resize(cut(lineless), 42 / height),
  ];
  const texts: string[] = [];
  for (const version of versions) texts.push((await recognise(pad(version, 24), as)).map(w => w.text).join(''));
  return texts;
}

/**
 * Where the IRS form prints each label, in points: the end of its last word, and
 * the middle of the line. (Its start is no guide: the box number is often misread.)
 */
const PRINTED: Partial<Record<LabelKey, [end: number, middle: number]>> = {
  wages: [442.7, 65.4],
  federalWithheld: [558.9, 65.4],
  socialSecurityWages: [416.3, 89.4],
  socialSecurityWithheld: [556.3, 89.4],
  medicareWages: [427.0, 113.4],
  medicareWithheld: [539.8, 113.4],
  socialSecurityTips: [407.4, 137.4],
};
/** Box 12's four rows on that form: the code, then the amount. */
const ROWS = [192, 216, 240, 264].map(top => ({ top, bottom: top + 11, code: [459, 489], amount: [488, 575] }));

/** Least squares for v = a*x + b*y + c. */
export function plane(points: Array<{ x: number; y: number; v: number }>): ((x: number, y: number) => number) | null {
  const n = points.length;
  const mean = (f: (p: typeof points[number]) => number) => points.reduce((s, p) => s + f(p), 0) / n;
  const [mx, my, mv] = [mean(p => p.x), mean(p => p.y), mean(p => p.v)];
  const sum = (f: (p: typeof points[number]) => number) => points.reduce((s, p) => s + f(p), 0);
  const [xx, yy, xy] = [sum(p => (p.x - mx) ** 2), sum(p => (p.y - my) ** 2), sum(p => (p.x - mx) * (p.y - my))];
  const [xv, yv] = [sum(p => (p.x - mx) * (p.v - mv)), sum(p => (p.y - my) * (p.v - mv))];
  const det = xx * yy - xy * xy;
  if (n < 4 || det < 1) return null;
  const a = (xv * yy - yv * xy) / det;
  const b = (yv * xx - xv * xy) / det;
  return (x, y) => mv + a * (x - mx) + b * (y - my);
}

/**
 * What is printed in a box 12 cell, without the form's own marks: the small
 * upright "Code" and the ruled line between code and amount. Null when the
 * cell is empty.
 */
function printIn(image: GrayImage, cell: Box, point: number, what: 'code' | 'amount'): Box | null {
  const [x0, x1] = [Math.max(0, Math.round(cell.left)), Math.min(image.width, Math.round(cell.right))];
  const [y0, y1] = [Math.max(0, Math.round(cell.top)), Math.min(image.height, Math.round(cell.bottom))];
  const gap = what === 'code' ? 2 : 0.8;
  const groups: Box[] = [];
  for (let x = x0; x < x1; x++) {
    let [top, bottom] = [Infinity, -1];
    for (let y = y0; y < y1; y++) if (image.data[y * image.width + x] < 128) { top = Math.min(top, y); bottom = y; }
    if (bottom < 0) continue;
    const last = groups[groups.length - 1];
    if (last && x - last.right <= point * gap) {
      last.right = x + 1;
      last.top = Math.min(last.top, top);
      last.bottom = Math.max(last.bottom, bottom + 1);
    } else groups.push({ left: x, right: x + 1, top, bottom: bottom + 1 });
  }
  const print = groups.filter(({ left, right, top, bottom }) => what === 'code'
    ? right - left >= point * 4 && bottom - top >= point * 4
    // Every mark counts, so that a leading "1" is never dropped - except the ruled line.
    : !(right - left < point * 2 && bottom - top > point * 10));
  // The ruled line run together with a digit would be read as a 1.
  if (what === 'amount' && print.some(g => g.bottom - g.top > point * 10)) return null;
  if (!print.some(g => g.bottom - g.top >= point * 4)) return null;
  return print.reduce((a, b) => ({ left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) }));
}

type Coded = { value: number; at: Box } | 'unclear' | null;

/**
 * Codes TP and TT in box 12. The labels already found say where the IRS form's
 * rows are; a form laid out differently does not fit them and is left alone.
 * The code and its amount are each read four times, and each must agree.
 */
async function codedIn(labels: Labels['found'], even: GrayImage, lineless: GrayImage, clean: GrayImage, recognise: Recognise): Promise<Record<'TP' | 'TT', Coded>> {
  const out: Record<'TP' | 'TT', Coded> = { TP: null, TT: null };
  const seen = new Set<LabelKey>();
  const known = labels.flatMap(({ key, at }) => {
    const spot = PRINTED[key];
    if (!spot || seen.has(key)) return [];
    seen.add(key);
    return [{ x: spot[0], y: spot[1], end: at.right, middle: (at.top + at.bottom) / 2 }];
  });
  const toX = plane(known.map(k => ({ x: k.x, y: k.y, v: k.end })));
  const toY = plane(known.map(k => ({ x: k.x, y: k.y, v: k.middle })));
  if (!toX || !toY) return out;
  const point = toX(400, 100) - toX(399, 100);
  if (point <= 0 || known.some(k => Math.abs(toX(k.x, k.y) - k.end) > point * 4 || Math.abs(toY(k.x, k.y) - k.middle) > point * 3)) return out;

  for (const row of ROWS) {
    const cell = ([x0, x1]: number[]): Box => ({
      left: toX(x0, row.top), right: toX(x1, row.top), top: toY((x0 + x1) / 2, row.top) - point, bottom: toY((x0 + x1) / 2, row.bottom) + point * 1.5,
    });
    const codeAt = printIn(clean, cell(row.code), point, 'code');
    if (!codeAt) continue;
    const codes = (await readings(codeAt, lineless, clean, recognise, 'code', true)).filter(c => c !== '');
    const ours = codes.filter((c): c is 'TP' | 'TT' => c === 'TP' || c === 'TT');
    if (ours.length === 0) continue;
    // A row that might be TP or TT, but is not surely one of them.
    if (codes.length < READINGS || new Set(codes).size > 1) {
      if (ours.length >= 2) for (const code of new Set(ours)) out[code] ??= 'unclear';
      continue;
    }
    const [code] = ours;
    const place = printIn(clean, cell(row.amount), point, 'amount');
    const values = place ? (await readings(place, lineless, clean, recognise, 'amount', true)).map(valueOf).filter((v): v is number => v !== null) : [];
    const sure = place && !lineThrough(place, even, lineless) && values.length >= READINGS && new Set(values).size === 1 && out[code] === null;
    out[code] = sure ? { value: values[0], at: { ...place, left: codeAt.left } } : 'unclear';
  }
  return out;
}

const EIN = /^\d{2}-\d{7}$/;

/** Box b, under its own label and only in the shape 12-3456789. */
async function einUnder(labels: Labels['found'], words: Word[], even: GrayImage, lineless: GrayImage, clean: GrayImage, recognise: Recognise): Promise<{ value: string; at: Box } | null> {
  const label = labels.find(l => l.key === 'ein')?.at;
  if (!label) return null;
  const h = label.bottom - label.top;
  const under = words.filter(w => (w.text.match(/\d/g) ?? []).length >= 7 && w.left > label.left - h * 3 && w.left < label.right + h * 14 && w.top > label.top + h * 0.6 && w.top < label.bottom + h * 2.4);
  if (under.length !== 1 || lineThrough(under[0], even, lineless)) return null;
  const read = (await readings(under[0], lineless, clean, recognise, 'number')).concat(under[0].text).filter(t => EIN.test(t));
  return read.length >= READINGS && new Set(read).size === 1 ? { value: read[0], at: under[0] } : null;
}

export const tooSmall = (picture: GrayImage) => Math.max(picture.width, picture.height) < 700;

interface Prepared<L> { even: GrayImage; clean: GrayImage; words: Word[]; labels: L[] }

/** The picture upright, straight and evenly lit, with the labels found on it. */
export async function prepare<L>(original: GrayImage, recognise: Recognise, find: (words: Word[]) => L[], enough: number): Promise<Prepared<L>> {
  let prepared: Prepared<L> | null = null;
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
    const labels = find(words);
    if (!prepared || labels.length > prepared.labels.length) prepared = { even, clean, words, labels };
    if (labels.length >= enough) break;
  }
  return prepared!;
}

/** Read a W-2 from a grey picture. */
export async function readW2Picture(original: GrayImage, recognise: Recognise): Promise<W2ScanRead> {
  if (tooSmall(original)) {
    return { ok: false, reason: 'This picture is too small to read safely. Use a larger one, or type the boxes in by hand.' };
  }
  const { even, clean, words, labels } = await prepare(original, recognise, labelsIn, 3);
  if (labels.length < 2) return { ok: false, reason: UNREADABLE };
  if (!looksLikeW2(words)) {
    return { ok: false, reason: 'This does not look like a W-2 (no "Wage and Tax Statement"). Type the boxes in by hand.' };
  }
  // The labels are printed at about 7 points; that gives the picture's scale.
  const labelHeight = median(labels.map(l => l.at.bottom - l.at.top));
  const perPoint = Math.max(1, labelHeight / 7);
  const page = parseW2(toItems(words, labels, perPoint));

  const boxes: Partial<Record<W2BoxKey, W2BoxRead>> = {};
  const snippets: NonNullable<W2ScanRead['snippets']> = {};
  const notes: string[] = [];
  const lines = phrases(words);
  const lineless = eraseLines(even);
  const snippetOf = (at: Box) => {
    const height = at.bottom - at.top;
    return crop(even, at.left - height * 2, at.top - height * 1.8, at.right + height * 2, at.bottom + height * 0.8);
  };
  const boxOf = (value: number, at: Box): W2BoxRead => ({
    value, confidence: 'agreed', seen: [value],
    at: { x: at.left / perPoint, y: -at.bottom / perPoint, right: at.right / perPoint, height: (at.bottom - at.top) / perPoint, page: 1 },
  });
  /** The amount under a box's label: read, there but not clear, or not there. */
  const amountUnder = async (key: LabelKey): Promise<{ value: number; at: Box } | 'unclear' | null> => {
    // A sheet may repeat the form; up to two copies are read and must agree.
    const seen: number[] = [];
    let where: Box | null = null;
    let unclear = false;
    for (const label of labels.filter(l => l.key === key).slice(0, 2)) {
      const cell = cellUnder(label.at, labels, lines, labelHeight);
      if (!cell) continue;
      const onPage = lines.filter(w => amountText(w.text) && startsIn(w, cell));
      const place: Box | null = onPage.length === 1 ? onPage[0] : onPage.length > 1 ? null : await amountIn(cell, clean, recognise);
      if (!place) {
        // Something is printed there, but it does not make one amount.
        const inside = { left: label.at.left, right: cell.right, top: label.at.bottom + labelHeight * 0.4, bottom: cell.bottom - labelHeight * 0.5 };
        if (onPage.length > 1 || printIn(clean, inside, perPoint, 'code')) unclear = true;
        continue;
      }
      if (lineThrough(place, even, lineless)) { unclear = true; continue; }
      const values = await readAlone(place, lineless, clean, recognise);
      if (onPage.length === 1) values.push(valueOf(onPage[0].text));
      const read = values.filter((v): v is number => v !== null);
      if (read.length < READINGS || new Set(read).size > 1) { unclear = true; continue; }
      seen.push(read[0]);
      where ??= place;
    }
    if (!where || new Set(seen).size > 1) return unclear || seen.length > 0 ? 'unclear' : null;
    return { value: seen[0], at: where };
  };

  for (const [key, , box] of LABELS) {
    const found = await amountUnder(key);
    if (found === null || found === 'unclear') {
      notes.push(found ? `Box ${box} was not clear enough to read. Type it in from your W-2.` : `Box ${box} could not be read. Type it in from your W-2.`);
      continue;
    }
    boxes[key] = boxOf(found.value, found.at);
    snippets[key] = snippetOf(found.at);
  }

  const pay: Partial<Record<W2PayKey, W2BoxRead>> = {};
  const payUnread: W2PayKey[] = [];
  const keep = (key: W2PayKey, found: { value: number; at: Box } | 'unclear' | null) => {
    if (found === 'unclear') {
      payUnread.push(key);
      notes.push(`${PAY_NAMES[key]} was not clear enough to read. Type it in from your W-2.`);
    } else if (found) {
      pay[key] = boxOf(found.value, found.at);
      snippets[key] = snippetOf(found.at);
    }
  };
  keep('socialSecurityTips', await amountUnder('socialSecurityTips'));
  const year = page.ok ? page.year : null;
  if (year === null || shownOnW2(year)) {
    const coded = await codedIn(labels, even, lineless, clean, recognise);
    keep('codeTP', coded.TP);
    keep('codeTT', coded.TT);
    if (!coded.TP || !coded.TT) {
      const missing = [!coded.TP && 'TP', !coded.TT && 'TT'].filter(Boolean).join(' or ');
      notes.push(`No code ${missing} was found in box 12. If your W-2 has one, type its amount under Tips and overtime.`);
    }
  }
  const number = await einUnder(labels, words, even, lineless, clean, recognise);
  if (number) snippets.ein = snippetOf(number.at);
  checkShares(boxes, notes, pay.socialSecurityTips?.value ?? 0);
  return { ok: true, year, employer: (page.ok && page.employer?.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.)]+$/gu, '')) || null, boxes, pay, payUnread, ein: number?.value ?? null, copies: 1, notes, snippets };
}

/** Box 4 is 6.2% of boxes 3 and 7; box 6 is 1.45% of box 5, plus 0.9% above $200,000. */
export function checkShares(boxes: Partial<Record<W2BoxKey, W2BoxRead>>, notes: string[], tips = 0): void {
  const check = (wages: W2BoxKey, tax: W2BoxKey, expected: (w: number) => number, text: string) => {
    const w = boxes[wages];
    const t = boxes[tax];
    // Payroll rounds every pay period, so allow a dollar.
    if (!w || !t || Math.abs(expected(w.value) - t.value) <= 1) return;
    w.confidence = 'conflict';
    t.confidence = 'conflict';
    notes.push(text);
  };
  check('socialSecurityWages', 'socialSecurityWithheld', w => (w + tips) * 0.062, tips > 0
    ? 'Box 4 is not 6.2% of boxes 3 and 7 together. Check all three against your W-2.'
    : 'Box 4 is not 6.2% of box 3. That is right only if you have tips in box 7; check both against your W-2.');
  check('medicareWages', 'medicareWithheld', w => w * 0.0145 + Math.max(0, w - 200_000) * 0.009, 'Box 6 is not 1.45% of box 5. Check both against your W-2.');
}
