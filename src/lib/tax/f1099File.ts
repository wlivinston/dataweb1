// Reading 1099s from an uploaded file, in the browser: nothing is sent.

import type { Form1099Found, Read1099 } from './f1099Boxes';
import { parse1099 } from './f1099Parse';
import type { GrayImage } from './w2Image';
import { readFormFile, type FileRead } from './w2Pdf';

/** A year-end statement can be long; its forms can be on any page. */
const MOST_PAGES = 60;

/** Two copies of one form: some amount in common, and none that differs. */
function copies(a: Form1099Found<GrayImage>, b: Form1099Found<GrayImage>): boolean {
  if (a.kind !== b.kind) return false;
  const keys = [...new Set([...Object.keys(a.boxes), ...Object.keys(b.boxes)])].filter(k => !a.unread.includes(k) && !b.unread.includes(k));
  return keys.length > 0 && keys.every(k => a.boxes[k] === b.boxes[k]);
}

/** Several pages read as one file: every form on them, or why the first had none. */
export function together(reads: Array<Read1099<GrayImage>>): Read1099<GrayImage> {
  const good = reads.filter((r): r is Extract<Read1099<GrayImage>, { ok: true }> => r.ok);
  if (good.length === 0) return reads[0] ?? { ok: false, reason: 'There is no picture to read.' };
  const notes = good.flatMap(r => r.notes);
  if (good.length < reads.length) notes.push('One page of this file could not be read. If it holds a form too, type it in.');
  const forms: Array<Form1099Found<GrayImage>> = [];
  for (const form of good.flatMap(r => r.forms)) {
    const at = forms.findIndex(f => copies(f, form));
    if (at < 0) forms.push(form);
    // Of two copies, the one read better.
    else if (form.unread.length < forms[at].unread.length) forms[at] = form;
  }
  return { ok: true, year: null, forms, notes };
}

export const read1099File = (file: File): Promise<FileRead<Read1099<GrayImage>>> => readFormFile<Read1099<GrayImage>>(file, {
  name: '1099',
  allPages: MOST_PAGES,
  text: items => parse1099(items),
  pictures: async (pictures, recognise) => {
    const { read1099Picture } = await import('./f1099Scan');
    const reads: Array<Read1099<GrayImage>> = [];
    for (const picture of pictures) reads.push(await read1099Picture(picture, recognise));
    return together(reads);
  },
});
