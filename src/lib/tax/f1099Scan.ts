// Reading a Form 1099-INT or 1099-DIV from a picture.
//
// As with a W-2 (w2Scan.ts), an amount is filled in only when several
// separate readings of it agree and none differs. What is new here is that an
// empty box is normal, and must be told from a missed one: so the labels are
// used to work out where the IRS form's boxes lie in the picture, and each box
// is looked at by itself. A form printed in another layout does not fit, and
// is refused rather than half read.

import { BOXES_1099, checkParts, type Box1099, type Form1099Found, type Read1099 } from './f1099Boxes';
import type { Form1099Kind } from './investmentDrafts';
import { crop, eraseLines, type GrayImage } from './w2Image';
import { editDistance, lineThrough, plane, prepare, readings, READINGS, tooSmall, valueOf, type Box, type Recognise, type Word } from './w2Scan';

/** More of the form's print, only to place it: words, end and middle of the line, in points. */
const MARKS: Record<Form1099Kind, Array<[string, number, number]>> = {
  interest: [['Investment expenses', 472.2, 185.3], ['Foreign country or U.S. territory', 496, 209.3]],
  dividends: [['Section 897 ordinary dividends', 392.7, 161.3], ['Section 897 capital gain', 485.3, 161.3], ['Investment expenses', 478.1, 209.3], ['Foreign country or U.S. possession', 495.4, 233.3]],
};
const KINDS: Form1099Kind[] = ['interest', 'dividends'];
/** Where "$" is printed in the two columns of boxes. */
const DOLLAR: Record<Form1099Kind, [number, number]> = { interest: [299.6, 400.4], dividends: [302.2, 403] };
const FEWEST_LABELS = 6;

interface Mark { kind: Form1099Kind; x: number; y: number; at: Word }

const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const PRINTED = KINDS.flatMap(kind => [
  ...BOXES_1099[kind].map(b => ({ kind, text: b.label, x: b.end, y: b.middle })),
  ...MARKS[kind].map(([text, x, y]) => ({ kind, text, x, y })),
]).map(mark => ({ ...mark, plain: letters(mark.text), words: mark.text.split(' ').length }));

/** The form's labels among the words, however the words were grouped. */
function marksIn(words: Word[]): Mark[] {
  const lines = new Map<number, Word[]>();
  for (const word of words) lines.set(word.baseline, [...(lines.get(word.baseline) ?? []), word]);
  const found: Mark[] = [];
  for (const line of lines.values()) {
    line.sort((a, b) => a.left - b.left);
    for (const mark of PRINTED) {
      for (let from = 0; from < line.length; from++) {
        for (const count of [mark.words, mark.words - 1, mark.words + 1]) {
          const part = line.slice(from, from + count);
          if (count < 1 || part.length < count) continue;
          const read = letters(part.map(w => w.text).join(''));
          if (Math.abs(read.length - mark.plain.length) > 2 || editDistance(read, mark.plain) > mark.plain.length * 0.12) continue;
          const [first, last] = [part[0], part[part.length - 1]];
          found.push({ kind: mark.kind, x: mark.x, y: mark.y, at: { ...last, left: first.left, top: Math.min(...part.map(w => w.top)), bottom: Math.max(...part.map(w => w.bottom)) } });
          break;
        }
      }
    }
  }
  return found;
}

interface Placed { kind: Form1099Kind; point: number; box: (space: [number, number, number, number]) => Box }

/** Where the form lies in the picture, or null when the labels do not sit as the IRS prints them. */
function place(marks: Mark[], kind: Form1099Kind): Placed | null {
  // A page may hold several copies: the top one is read.
  const top = new Map<string, Mark>();
  for (const mark of marks.filter(m => m.kind === kind)) {
    const key = `${mark.x}:${mark.y}`;
    const held = top.get(key);
    if (!held || mark.at.top < held.at.top) top.set(key, mark);
  }
  let known: Array<{ x: number; y: number; end: number; middle: number }> = [...top.values()].map(m => ({ x: m.x, y: m.y, end: m.at.right, middle: (m.at.top + m.at.bottom) / 2 }));
  while (known.length >= FEWEST_LABELS) {
    const toX = plane(known.map(k => ({ x: k.x, y: k.y, v: k.end })));
    const toY = plane(known.map(k => ({ x: k.x, y: k.y, v: k.middle })));
    if (!toX || !toY) return null;
    const point = toX(400, 200) - toX(399, 200);
    const down = toY(400, 201) - toY(400, 200);
    const off = known.map(k => Math.max(Math.abs(toX(k.x, k.y) - k.end), Math.abs(toY(k.x, k.y) - k.middle)));
    const worst = Math.max(...off);
    if (point > 0.5 && down > 0 && Math.abs(point / down - 1) < 0.15 && worst <= point * 2) {
      return {
        kind, point,
        box: ([left, upper, right, lower]) => {
          const middle = (left + right) / 2;
          // A photo taken at an angle is not evenly stretched: the nearest labels place a box best.
          const far = (k: { x: number; y: number }) => Math.hypot((k.x - right) * 0.3, k.y - upper);
          const near = [...known].sort((a, b) => far(a) - far(b)).slice(0, 8);
          const spread = near.some(k => k.x < 398) && near.some(k => k.x > 420);
          const nearX = (spread && plane(near.map(k => ({ x: k.x, y: k.y, v: k.end })))) || toX;
          const nearY = (spread && plane(near.map(k => ({ x: k.x, y: k.y, v: k.middle })))) || toY;
          return { left: nearX(left, lower), right: nearX(right, lower), top: nearY(middle, upper), bottom: nearY(middle, lower) };
        },
      };
    }
    known = known.filter((_, i) => i !== off.indexOf(worst));
  }
  return null;
}

/** Runs of ink across a space, each with its height. */
function inkIn(image: GrayImage, space: Box, gap: number): Box[] {
  const [x0, x1] = [Math.max(0, Math.round(space.left)), Math.min(image.width, Math.round(space.right))];
  const [y0, y1] = [Math.max(0, Math.round(space.top)), Math.min(image.height, Math.round(space.bottom))];
  const groups: Box[] = [];
  for (let x = x0; x < x1; x++) {
    let [top, bottom] = [Infinity, -1];
    for (let y = y0; y < y1; y++) if (image.data[y * image.width + x] < 150) { top = Math.min(top, y); bottom = y; }
    if (bottom < 0) continue;
    const last = groups[groups.length - 1];
    if (last && x - last.right <= gap) {
      last.right = x + 1;
      last.top = Math.min(last.top, top);
      last.bottom = Math.max(last.bottom, bottom + 1);
    } else groups.push({ left: x, right: x + 1, top, bottom: bottom + 1 });
  }
  return groups;
}

/** How much of a "$" may lie where a plain one has no ink. */
const STRAY = 0.01;

/** Ink of one mark that is more than a pixel away from any ink of another, laid over it as well as they fit. */
function strayInk(image: GrayImage, mark: Box, model: Box): number {
  const ink = (x: number, y: number) => image.data[y * image.width + x] < 150;
  let least = Infinity;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -4; dx <= 4; dx++) {
    let stray = 0;
    for (let y = mark.top; y < mark.bottom; y++) for (let x = mark.left; x < mark.right; x++) {
      if (!ink(x, y)) continue;
      const [mx, my] = [x - mark.left + model.left + dx, y - mark.top + model.top + dy];
      let near = false;
      for (let j = -1; j <= 1 && !near; j++) for (let i = -1; i <= 1 && !near; i++) {
        near = mx + i >= model.left && mx + i < model.right && my + j >= model.top && my + j < model.bottom && ink(mx + i, my + j);
      }
      if (!near) stray++;
    }
    least = Math.min(least, stray);
  }
  return least;
}

/** A picture with some places painted white. */
function without(image: GrayImage, places: Box[]): GrayImage {
  const data = image.data.slice();
  for (const { left, right, top, bottom } of places) {
    for (let y = Math.max(0, Math.floor(top) - 2); y < Math.min(image.height, bottom + 2); y++) {
      data.fill(255, y * image.width + Math.max(0, Math.floor(left) - 1), y * image.width + Math.min(image.width, Math.ceil(right) + 1));
    }
  }
  return { ...image, data };
}

const UNREADABLE = 'No Form 1099-INT or 1099-DIV could be read from this picture. Only the IRS\'s own form layout can be read from a picture: try again with the whole form flat, in good light and filling the picture, or type the boxes in by hand.';

/** Read a 1099-INT or 1099-DIV from a grey picture. */
export async function read1099Picture(original: GrayImage, recognise: Recognise): Promise<Read1099<GrayImage>> {
  if (tooSmall(original)) {
    return { ok: false, reason: 'This picture is too small to read safely. Use a larger one, or type the boxes in by hand.' };
  }
  const prepared = await prepare(original, recognise, marksIn, FEWEST_LABELS + 2);
  const { even, words, labels } = prepared;
  const count = (kind: Form1099Kind) => labels.filter(l => l.kind === kind).length;
  const placed = place(labels, count('interest') > count('dividends') ? 'interest' : 'dividends');
  if (!placed) return { ok: false, reason: UNREADABLE };
  const { kind, point, box: at } = placed;
  const boxes = BOXES_1099[kind];

  // "$" is printed in every box, and as a digit it would be read as 5 or 8.
  // It is painted out, but only when the boxes plainly do have one: otherwise
  // what stands there could be the amount's first digit.
  const dollarAt = (box: Box1099) => {
    const centre = DOLLAR[kind][box.space[0] > 398 ? 1 : 0];
    const around = at([centre - 6, box.space[1], centre + 6, box.space[3]]);
    const middle = (around.left + around.right) / 2;
    return inkIn(prepared.clean, around, point * 0.4).filter(g =>
      g.right - g.left >= point * 2 && g.right - g.left <= point * 7 && g.bottom - g.top >= point * 5 && Math.abs((g.left + g.right) / 2 - middle) <= point * 2.5);
  };
  const inkOf = (g: Box) => {
    let ink = 0;
    for (let y = g.top; y < g.bottom; y++) for (let x = g.left; x < g.right; x++) if (prepared.clean.data[y * prepared.clean.width + x] < 150) ink++;
    return ink;
  };
  const dollars = boxes.map(box => dollarAt(box)).filter(found => found.length === 1).map(([g]) => g);
  // A few are enough: covered ones are not recognised, and a digit seldom passes for one.
  const printsDollars = dollars.length >= 3;
  // A digit printed over a "$" would be painted out with it, so each is held
  // against a plain one: ink where that has none means something else is there.
  const plain = [...dollars].sort((a, b) => inkOf(a) - inkOf(b))[Math.floor(dollars.length / 4)];
  const painted = printsDollars ? dollars.filter(g => strayInk(prepared.clean, g, plain) <= inkOf(plain) * STRAY) : [];
  // Print over one "$" means the form was printed too far left, over others too.
  const closest = point * (painted.length < dollars.length ? 4.5 : 1.7);
  const clean = without(prepared.clean, painted);
  const lineless = without(eraseLines(even), painted);

  /** What is in a box: an amount, nothing, or something that is not surely an amount. */
  const inBox = async (box: Box1099): Promise<number | 'empty' | 'unclear' | 'misplaced'> => {
    const space = at(box.space);
    // Without a "$" the amount may begin where it would stand.
    if (!printsDollars) space.left -= point * 5;
    // Misplaced print can start before the box's space, among or over the "$": its first digits would be missed.
    else if (inkIn(clean, { ...space, left: space.left - point * 7.5, right: space.left + 1 }, point * 0.8).some(g => g.bottom - g.top >= point * 2 && g.right - g.left > 1)) return 'unclear';
    // Specks a pixel wide are left where the form's lines crossed.
    const printed = (image: GrayImage) => inkIn(image, space, point * 0.8).filter(g =>
      (g.bottom - g.top >= point * 1.5 && g.right - g.left > Math.max(1, point * 0.5)) || g.right - g.left >= point * 7);
    const marks = printed(clean);
    if (marks.length === 0) return printed(lineless).length === 0 ? 'empty' : 'unclear';
    const all = inkIn(clean, space, point * 0.8).filter(g => g.bottom - g.top >= point * 0.7);
    const print = all.reduce((a, b) => ({ left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) }));
    // Print that runs out of the box is not all there.
    const edge = point * 0.4;
    if (print.top < space.top + edge || print.bottom > space.bottom - edge) return 'misplaced';
    if (print.right > space.right - edge || print.left < space.left + (printsDollars ? 0 : edge)) return 'unclear';
    // Print right against the "$" may have begun on top of it.
    if (painted.some(g => g.top < print.bottom && g.bottom > print.top && g.right <= print.left + 1 && print.left - g.right < closest)) return 'unclear';
    if (lineThrough(print, even, lineless)) return 'unclear';
    const values = (await readings(print, lineless, clean, recognise, 'amount', true)).map(valueOf).filter((v): v is number => v !== null);
    return values.length >= READINGS && new Set(values).size === 1 ? values[0] : 'unclear';
  };

  const form: Form1099Found<GrayImage> = { kind, payer: payerIn(words, at([52, 54, 294, 74]), point), boxes: {}, unread: [], others: [], notes: [], snippets: {} };
  const looked = new Map<Box1099, Awaited<ReturnType<typeof inBox>>>();
  for (const box of boxes) if (box.key || box.effect) looked.set(box, await inBox(box));
  // Print that has slipped over an edge may have slipped out of other boxes altogether.
  const slipped = [...looked.values()].includes('misplaced');
  if (slipped) form.notes.push('The amounts on this form are not printed squarely in their boxes, so a box that looks empty may not be. Enter 0 for each one that is.');
  for (const [box, seen] of looked) {
    const found = seen === 'misplaced' || (slipped && seen === 'empty' && box.key) ? 'unclear' : seen;
    if (box.key) {
      const space = at(box.space);
      form.snippets![box.key] = crop(even, space.left - point * 8, space.top - point * 10, space.right + point * 2, space.bottom + point * 2);
      if (found === 'unclear') {
        form.unread.push(box.key);
        form.notes.push(`Box ${box.box} was not clear enough to read. Type it in from your form.`);
      } else if (found !== 'empty' && found > 0) form.boxes[box.key] = found;
    } else if (found !== 'empty' && found !== 0) {
      form.others.push({ box: box.box, effect: box.effect!, value: found === 'unclear' ? null : found });
    }
  }
  if (Object.keys(form.boxes).length === 0 && form.unread.length === 0 && form.others.length === 0) {
    return { ok: false, reason: 'No amounts were found on this form. Type the boxes in by hand.' };
  }
  checkParts(form);
  // The year is not read: small, on a ruled line, it was once read wrongly by every reading.
  return { ok: true, year: null, forms: [form], notes: [] };
}

/** The first line printed under "PAYER'S name". */
function payerIn(words: Word[], space: Box, point: number): string | null {
  const inside = words.filter(w => w.left > space.left - point * 4 && w.right < space.right + point * 2 && (w.top + w.bottom) / 2 > space.top && w.top < space.bottom);
  if (inside.length === 0) return null;
  const first = Math.min(...inside.map(w => w.baseline));
  const name = inside.filter(w => w.baseline - first < point * 3).sort((a, b) => a.left - b.left).map(w => w.text).join(' ');
  return name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.)]+$/gu, '') || null;
}
