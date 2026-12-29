// Writing a built return into the official IRS PDFs, in the browser.
//
// The forms are the IRS's own files (public/forms/<year>), untouched; their
// fields are filled, then flattened so nothing shifts when printed, and the
// schedules follow the 1040 in IRS attachment order. Names and Social
// Security numbers are used here and nowhere else: not sent, not stored.

import { PDFDocument, StandardFonts } from 'pdf-lib';
import formFields from './formFields.json';
import { printedAmount, type BuiltReturn, type FormId } from './form1040';

interface FieldMap {
  lines: Record<string, string>;
  text: Record<string, string>;
  checks: Record<string, string>;
}

const mapOf = (year: number, id: FormId): FieldMap =>
  (formFields as unknown as Record<string, Record<FormId, FieldMap>>)[String(year)][id];

const need = (map: Record<string, string>, key: string, where: string): string => {
  const name = map[key];
  // A value with no box would silently vanish from a signed return.
  if (!name) throw new Error(`No box for "${key}" on ${where}`);
  return name;
};

/** The lines where a loss can make the amount negative; anywhere else a negative is a mistake. */
const MAY_BE_NEGATIVE: Partial<Record<FormId, string[]>> = {
  f1040: ['7a', '9', '11a', '11b'], f1040sd: ['7', '15', '16'], f1040s8: ['1', '3'], f8960: ['5a', '5d'],
  // Where each part repeats line 3: 8, 16 and 31 in 2025; 10, 22 and 37 in 2026.
  f1040s1a: ['1', '3', '8', '10', '16', '22', '31', '37'],
};

export async function fillReturn(
  built: Extract<BuiltReturn, { ok: true }>,
  loadForm: (year: number, id: FormId) => Promise<Uint8Array | ArrayBuffer>
): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setTitle(`Form 1040 (${built.year})`);
  for (const form of built.forms) {
    const map = mapOf(built.year, form.id);
    const doc = await PDFDocument.load(await loadForm(built.year, form.id), { ignoreEncryption: true });
    const fields = doc.getForm();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const [line, amount] of Object.entries(form.lines)) {
      if (!Number.isInteger(amount) || (amount < 0 && !MAY_BE_NEGATIVE[form.id]?.includes(line))) throw new Error(`${form.title} line ${line} is not a whole amount`);
      fields.getTextField(need(map.lines, line, form.title)).setText(printedAmount(amount));
    }
    for (const [key, value] of Object.entries(form.text)) {
      if (value === '') continue;
      const field = fields.getTextField(need(map.text, key, form.title));
      const max = field.getMaxLength();
      if (max !== undefined && value.length > max) throw new Error(`"${key}" is too long for ${form.title}`);
      field.setText(value);
    }
    // The forms' own tick symbol prints as a smudge once flattened (its font
    // is not in the file), so a plain X is printed in the box instead.
    const pages = doc.getPages();
    const ticks = form.checks.map(key => {
      const widget = fields.getCheckBox(need(map.checks, key, form.title)).acroField.getWidgets()[0];
      const page = pages.find(p => p.node.Annots()?.asArray().some(ref => doc.context.lookup(ref) === widget.dict));
      if (!page) throw new Error(`No box for "${key}" on ${form.title}`);
      return { page, box: widget.getRectangle() };
    });
    fields.updateFieldAppearances(font);
    fields.flatten();
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    for (const { page, box } of ticks) {
      const size = Math.min(box.width, box.height) * 1.1;
      page.drawText('X', { x: box.x + (box.width - bold.widthOfTextAtSize('X', size)) / 2, y: box.y + (box.height - size * 0.72) / 2, size, font: bold });
    }
    for (const page of await out.copyPages(doc, form.pages?.map(n => n - 1) ?? doc.getPageIndices())) out.addPage(page);
  }
  return out.save();
}

/** The official form from this app's own files. */
export const loadOfficialForm = async (year: number, id: FormId): Promise<ArrayBuffer> => {
  const response = await fetch(`/forms/${year}/${id}.pdf`);
  const bytes = await response.arrayBuffer();
  if (!response.ok || new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') {
    throw new Error('The official form could not be loaded. Check your connection and try again.');
  }
  return bytes;
};
