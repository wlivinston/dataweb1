// The browser side of reading a W-2 picture: decoding the file and running
// the text recogniser (Tesseract, compiled to WebAssembly).
//
// Every part of it is served from this site (the library would otherwise
// fetch them from a public CDN), and the picture never leaves the device.
// Loaded only when someone uploads a picture.

import { toBmp, toGray, type GrayImage } from './w2Image';
import { readW2Picture, type Recognise, type W2ScanRead, type Word } from './w2Scan';

/** Where vite.config.ts serves the recogniser's English data. */
export const LANGUAGE_PATH = '/ocr/eng-4.0.0-best-int';

const MODES = { page: '11', cell: '6', amount: '7', code: '7', number: '7' } as const;
const DIGITS = '0123456789.,';
const LETTERS = { page: '', cell: DIGITS, amount: DIGITS, code: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', number: '0123456789-' } as const;

interface Box { x0: number; y0: number; x1: number; y1: number }
interface OcrPage {
  blocks: Array<{ paragraphs: Array<{ lines: Array<{ baseline: Box; words: Array<{ text: string; bbox: Box }> }> }> }> | null;
}
/** The parts of a Tesseract worker used here, so tests can pass the Node one. */
export interface OcrWorker {
  setParameters: (params: Record<string, string>) => Promise<unknown>;
  recognize: (image: never, options: object, output: { blocks: boolean; text: boolean }) => Promise<{ data: OcrPage }>;
}

export const wordsOf = (page: OcrPage): Word[] =>
  (page.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(line => line.words.map(word => ({
    text: word.text, left: word.bbox.x0, top: word.bbox.y0, right: word.bbox.x1, bottom: word.bbox.y1,
    baseline: (line.baseline.y0 + line.baseline.y1) / 2,
  })))));

export const recogniserFrom = (worker: OcrWorker, wrap: (bmp: Uint8Array) => unknown): Recognise => async (image, as) => {
  await worker.setParameters({ tessedit_pageseg_mode: MODES[as], tessedit_char_whitelist: LETTERS[as] });
  return wordsOf((await worker.recognize(wrap(toBmp(image)) as never, {}, { blocks: true, text: false })).data);
};

const TOO_LONG = 3_000;

/** A picture's grey pixels, no longer than the reader has use for. */
export function grayFrom(source: CanvasImageSource, width: number, height: number): GrayImage {
  const by = Math.min(1, TOO_LONG / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * by));
  canvas.height = Math.max(1, Math.round(height * by));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('No canvas');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return toGray(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
}

/** Read the first of these pictures that is a W-2. */
export async function readPictures(pictures: GrayImage[]): Promise<W2ScanRead> {
  const [{ createWorker }, worker, core] = await Promise.all([
    import('tesseract.js'),
    import('tesseract.js/dist/worker.min.js?url'),
    import('tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url'),
  ]);
  const ocr = await createWorker('eng', 1, {
    workerPath: worker.default,
    corePath: core.default,
    langPath: LANGUAGE_PATH,
    workerBlobURL: false,
    cacheMethod: 'none',
  });
  try {
    const recognise = recogniserFrom(ocr as unknown as OcrWorker, bmp => new Blob([bmp as BlobPart], { type: 'image/bmp' }));
    let result: W2ScanRead = { ok: false, reason: 'There is no picture to read.' };
    for (const picture of pictures) {
      result = await readW2Picture(picture, recognise);
      if (result.ok) break;
    }
    return result;
  } finally {
    await ocr.terminate();
  }
}

/** A piece of picture as an address an <img> can show. */
export function pictureUrl(image: GrayImage): string {
  let binary = '';
  for (const byte of toBmp(image)) binary += String.fromCharCode(byte);
  return `data:image/bmp;base64,${btoa(binary)}`;
}
