// Loading a W-2 file in the browser and reading its boxes: a PDF's own text,
// or, for a photo or a scan, the picture (w2Ocr.ts).
//
// pdf.js runs here, in the user's browser, from this app's own bundle (no
// CDN): the file never leaves the device. It is loaded only when someone
// uploads a W-2, so other pages do not carry it.

import type { TextItem } from './w2Parse';
import type { GrayImage } from './w2Image';
import type { Recognise, W2ScanRead } from './w2Scan';
import { parseW2 } from './w2Parse';

/** The parts of the pdf.js API used here, so tests can pass the Node build. */
export interface PdfJsLike {
  getDocument: (src: { data: Uint8Array; isEvalSupported?: boolean; disableFontFace?: boolean }) => {
    promise: Promise<{
      numPages: number;
      getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: unknown[] }> }>;
      destroy: () => Promise<void>;
    }>;
  };
}

const MAX_PAGES = 6;

export class TooManyPages extends Error {
  constructor(readonly most: number) { super(); }
}

/** Every positioned text item in the first pages of a PDF, or in all of them when there are at most `all`. */
export async function extractTextItems(data: Uint8Array, pdfjs: PdfJsLike, all?: number): Promise<TextItem[]> {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true }).promise;
  try {
    if (all !== undefined && doc.numPages > all) throw new TooManyPages(all);
    const items: TextItem[] = [];
    for (let page = 1; page <= Math.min(doc.numPages, all ?? MAX_PAGES); page++) {
      const content = await (await doc.getPage(page)).getTextContent();
      for (const raw of content.items) {
        const item = raw as { str?: string; transform?: number[]; width?: number; height?: number };
        if (typeof item.str !== 'string' || !item.transform) continue;
        const [a, b, , d, e, f] = item.transform;
        items.push({
          str: item.str,
          x: e,
          y: f,
          width: item.width ?? 0,
          height: item.height || Math.hypot(a, b) || Math.abs(d),
          page,
        });
      }
    }
    return items;
  } finally {
    await doc.destroy();
  }
}

let browserPdfJs: Promise<PdfJsLike> | null = null;

const loadBrowserPdfJs = (): Promise<PdfJsLike> => {
  browserPdfJs ??= (async () => {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    return pdfjs as unknown as PdfJsLike;
  })();
  return browserPdfJs;
};

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_PICTURE_BYTES = 30 * 1024 * 1024;
/** Scanned pages tried; a W-2 is on the first or second. */
const MAX_SCANNED_PAGES = 2;
/** The most when every page is to be read: each takes a while on a phone. */
const MAX_SCANNED_PAGES_ALL = 4;

export interface FileRead<T> {
  read: T | { ok: false; reason: string };
  /** Whether the boxes came from text or were recognised in a picture. */
  from: 'text' | 'picture';
}
export type W2FileRead = FileRead<W2ScanRead>;

/** How one kind of form is read from a file. */
export interface FormReader<T> {
  /** "W-2", for the messages. */
  name: string;
  /** Read every page of a PDF, and refuse one longer than this. Without it, the first pages are read. */
  allPages?: number;
  text: (items: TextItem[]) => T;
  pictures: (pictures: GrayImage[], recognise: Recognise) => Promise<T>;
}

/** The pages of a scanned PDF as pictures. */
async function pagePictures(data: Uint8Array, everyPage: boolean): Promise<GrayImage[]> {
  await loadBrowserPdfJs();
  const [pdfjs, { grayFrom }] = await Promise.all([import('pdfjs-dist'), import('./w2Ocr')]);
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  try {
    if (everyPage && doc.numPages > MAX_SCANNED_PAGES_ALL) throw new TooManyPages(MAX_SCANNED_PAGES_ALL);
    const pictures: GrayImage[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, everyPage ? MAX_SCANNED_PAGES_ALL : MAX_SCANNED_PAGES); n++) {
      const page = await doc.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 3_000 / Math.max(size.width, size.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
      pictures.push(grayFrom(canvas, canvas.width, canvas.height));
    }
    return pictures;
  } finally {
    await doc.destroy();
  }
}

const refused = (reason: string, from: FileRead<never>['from']): FileRead<never> => ({ read: { ok: false, reason }, from });

async function readPictureFile<T>(file: File, reader: FormReader<T>): Promise<FileRead<T>> {
  if (file.size > MAX_PICTURE_BYTES) return refused('This picture is over 30 MB. Use a smaller one.', 'picture');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return refused('This browser cannot open this kind of picture. Save it as a JPEG or PNG and upload that, or type the boxes in by hand.', 'picture');
  }
  try {
    const { grayFrom, withRecogniser } = await import('./w2Ocr');
    const picture = grayFrom(bitmap, bitmap.width, bitmap.height);
    return { read: await withRecogniser(recognise => reader.pictures([picture], recognise)), from: 'picture' };
  } catch {
    return refused('The picture reader could not start in this browser. Type the boxes in by hand.', 'picture');
  } finally {
    bitmap.close();
  }
}

/** Read a tax form from an uploaded file, in the browser. */
export async function readFormFile<T>(file: File, reader: FormReader<T>): Promise<FileRead<T>> {
  const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  if (!isPdf) {
    if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) return readPictureFile(file, reader);
    return refused(`Upload the ${reader.name} as a PDF or a picture (JPEG or PNG), or type the boxes in by hand.`, 'text');
  }
  if (file.size > MAX_PDF_BYTES) return refused(`This file is larger than a ${reader.name} PDF should be (over 10 MB).`, 'text');
  try {
    // pdf.js takes ownership of the bytes it is given, so each use gets a copy.
    const data = new Uint8Array(await file.arrayBuffer());
    const items = await extractTextItems(data.slice(), await loadBrowserPdfJs(), reader.allPages);
    if (items.some(item => item.str.trim() !== '')) return { read: reader.text(items), from: 'text' };
    const { withRecogniser } = await import('./w2Ocr');
    const pictures = await pagePictures(data, reader.allPages !== undefined);
    return { read: await withRecogniser(recognise => reader.pictures(pictures, recognise)), from: 'picture' };
  } catch (error) {
    if (error instanceof TooManyPages) return refused(`This PDF has more than ${error.most} ${error.most === MAX_SCANNED_PAGES_ALL ? 'scanned ' : ''}pages. Save the pages with the tax forms as a PDF of their own and upload that.`, 'text');
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message)) {
      return refused('This PDF is password-protected. Open it, save an unprotected copy, and upload that - or type the boxes in.', 'text');
    }
    return refused('This PDF could not be read. Type the boxes in by hand.', 'text');
  }
}

/** Read the W-2 boxes from an uploaded file, in the browser. */
export const readW2File = (file: File): Promise<W2FileRead> => readFormFile<W2ScanRead>(file, {
  name: 'W-2',
  text: parseW2,
  // The first page that is a W-2.
  pictures: async (pictures, recognise) => {
    const { readW2Picture } = await import('./w2Scan');
    let read: W2ScanRead = { ok: false, reason: 'There is no picture to read.' };
    for (const picture of pictures) {
      read = await readW2Picture(picture, recognise);
      if (read.ok) break;
    }
    return read;
  },
});
