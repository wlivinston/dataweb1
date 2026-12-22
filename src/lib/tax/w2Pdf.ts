// Loading a W-2 file in the browser and reading its boxes: a PDF's own text,
// or, for a photo or a scan, the picture (w2Ocr.ts).
//
// pdf.js runs here, in the user's browser, from this app's own bundle (no
// CDN): the file never leaves the device. It is loaded only when someone
// uploads a W-2, so other pages do not carry it.

import type { TextItem } from './w2Parse';
import type { GrayImage } from './w2Image';
import type { W2ScanRead } from './w2Scan';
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

/** Every positioned text item in the first pages of a PDF. */
export async function extractTextItems(data: Uint8Array, pdfjs: PdfJsLike): Promise<TextItem[]> {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true }).promise;
  try {
    const items: TextItem[] = [];
    for (let page = 1; page <= Math.min(doc.numPages, MAX_PAGES); page++) {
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

export interface W2FileRead {
  read: W2ScanRead;
  /** Whether the boxes came from text or were recognised in a picture. */
  from: 'text' | 'picture';
}

/** The pages of a scanned PDF as pictures. */
async function pagePictures(data: Uint8Array): Promise<GrayImage[]> {
  await loadBrowserPdfJs();
  const [pdfjs, { grayFrom }] = await Promise.all([import('pdfjs-dist'), import('./w2Ocr')]);
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  try {
    const pictures: GrayImage[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_SCANNED_PAGES); n++) {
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

const refused = (reason: string, from: W2FileRead['from']): W2FileRead => ({ read: { ok: false, reason }, from });

async function readPictureFile(file: File): Promise<W2FileRead> {
  if (file.size > MAX_PICTURE_BYTES) return refused('This picture is over 30 MB. Use a smaller one.', 'picture');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return refused('This browser cannot open this kind of picture. Save it as a JPEG or PNG and upload that, or type the boxes in by hand.', 'picture');
  }
  try {
    const { grayFrom, readPictures } = await import('./w2Ocr');
    return { read: await readPictures([grayFrom(bitmap, bitmap.width, bitmap.height)]), from: 'picture' };
  } catch {
    return refused('The picture reader could not start in this browser. Type the boxes in by hand.', 'picture');
  } finally {
    bitmap.close();
  }
}

/** Read the W-2 boxes from an uploaded file, in the browser. */
export async function readW2File(file: File): Promise<W2FileRead> {
  const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  if (!isPdf) {
    if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) return readPictureFile(file);
    return refused('Upload the W-2 as a PDF or a picture (JPEG or PNG), or type the boxes in by hand.', 'text');
  }
  if (file.size > MAX_PDF_BYTES) return refused('This file is larger than a W-2 PDF should be (over 10 MB).', 'text');
  try {
    // pdf.js takes ownership of the bytes it is given, so each use gets a copy.
    const data = new Uint8Array(await file.arrayBuffer());
    const items = await extractTextItems(data.slice(), await loadBrowserPdfJs());
    if (items.some(item => item.str.trim() !== '')) return { read: parseW2(items), from: 'text' };
    const { readPictures } = await import('./w2Ocr');
    return { read: await readPictures(await pagePictures(data)), from: 'picture' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message)) {
      return refused('This PDF is password-protected. Open it, save an unprotected copy, and upload that - or type the boxes in.', 'text');
    }
    return refused('This PDF could not be read. Type the boxes in by hand.', 'text');
  }
}
