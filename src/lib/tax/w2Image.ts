// Preparing a photo or scan of a W-2 for text recognition.
//
// Plain arithmetic on grey pixels, so the browser and the tests run the same
// code. What matters for correctness:
//  - uneven light is divided out, or half a photo reads as black;
//  - the picture is straightened, because the reader follows straight lines;
//  - the form's ruled lines are erased. A digit touching a line is dropped or
//    misread: before this, $98,906.08 came back as $8,906.08.

export interface GrayImage {
  width: number;
  height: number;
  /** One byte a pixel, 0 black to 255 white, row by row from the top. */
  data: Uint8Array;
}

/** Grey from RGBA pixels (a canvas's ImageData). Transparent reads as white. */
export function toGray(rgba: ArrayLike<number>, width: number, height: number): GrayImage {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    const alpha = rgba[p + 3] / 255;
    data[i] = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) * alpha + 255 * (1 - alpha);
  }
  return { width, height, data };
}

/** Sample a grey picture between pixels; outside it is white. */
const sample = (image: GrayImage, x: number, y: number): number => {
  const { width, height, data } = image;
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 255;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  return (data[y0 * width + x0] * (1 - fx) + data[y0 * width + x1] * fx) * (1 - fy)
    + (data[y1 * width + x0] * (1 - fx) + data[y1 * width + x1] * fx) * fy;
};

export function resize(image: GrayImage, factor: number): GrayImage {
  const width = Math.max(1, Math.round(image.width * factor));
  const height = Math.max(1, Math.round(image.height * factor));
  const data = new Uint8Array(width * height);
  // Shrinking averages a few samples a pixel so thin strokes survive.
  const steps = Math.max(1, Math.round(1 / factor));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let j = 0; j < steps; j++) {
        for (let i = 0; i < steps; i++) {
          sum += sample(image,
            Math.max(0, Math.min(image.width - 1, (x + (i + 0.5) / steps) / factor - 0.5)),
            Math.max(0, Math.min(image.height - 1, (y + (j + 0.5) / steps) / factor - 0.5)));
        }
      }
      data[y * width + x] = sum / (steps * steps);
    }
  }
  return { width, height, data };
}

/** Turn by quarter turns, clockwise. */
export function quarterTurn(image: GrayImage, turns: number): GrayImage {
  let current = image;
  for (let t = 0; t < ((turns % 4) + 4) % 4; t++) {
    const { width, height, data } = current;
    const next = new Uint8Array(data.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) next[x * height + (height - 1 - y)] = data[y * width + x];
    current = { width: height, height: width, data: next };
  }
  return current;
}

/** Mean of the square around each pixel, by running sums. */
function localMean({ width, height, data }: GrayImage, radius: number): Float32Array {
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += data[y * width + x];
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const sum = sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0];
      out[y * width + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** Paper made white everywhere, whatever the light: each pixel over its surroundings' paper. */
export function evenLight(image: GrayImage): GrayImage {
  const radius = Math.max(8, Math.round(image.width / 60));
  const mean = localMean(image, radius);
  // The paper is the mean of the pixels at least as bright as the surroundings.
  const paper = new Uint8Array(image.data.length);
  for (let i = 0; i < paper.length; i++) paper[i] = Math.max(image.data[i], mean[i]);
  const background = localMean({ ...image, data: paper }, radius);
  const data = new Uint8Array(image.data.length);
  for (let i = 0; i < data.length; i++) data[i] = Math.min(255, (image.data[i] / Math.max(1, background[i])) * 245);
  return { ...image, data };
}

/** Paper to plain white and ink to black, so specks are not read as marks. */
export function sharpenContrast(image: GrayImage): GrayImage {
  return { ...image, data: image.data.map(v => Math.max(0, Math.min(255, ((v - 70) / 130) * 255))) };
}

/** A light 3x3 blur: camera noise goes, strokes stay. */
export function soften(image: GrayImage): GrayImage {
  const mean = localMean(image, 1);
  return { ...image, data: Uint8Array.from(mean) };
}

/**
 * Whether the print runs up the page (a phone held sideways). Lines of print
 * leave empty rows between them; read across the lines, there are none.
 */
export function isSideways(clean: GrayImage): boolean {
  const small = resize(clean, Math.min(1, 1000 / Math.max(clean.width, clean.height)));
  const spread = (image: GrayImage) => {
    const rows = new Float64Array(image.height);
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (image.data[y * image.width + x] < 170) rows[y]++;
    let sharpness = 0;
    for (let i = 1; i < rows.length; i++) sharpness += (rows[i] - rows[i - 1]) ** 2;
    return sharpness / image.width;
  };
  return spread(quarterTurn(small, 1)) > spread(small);
}

/** The tilt, in degrees, at which rows of print line up best (within +-7). */
export function tiltOf(even: GrayImage): number {
  const small = even.width > 900 ? resize(even, 900 / even.width) : even;
  const dark: Array<[number, number]> = [];
  for (let y = 0; y < small.height; y++) for (let x = 0; x < small.width; x++) if (small.data[y * small.width + x] < 170) dark.push([x, y]);
  if (dark.length < 50) return 0;
  const score = (degrees: number): number => {
    const slope = Math.tan((degrees * Math.PI) / 180);
    const rows = new Float64Array(small.height + 2 * Math.ceil(small.width * 0.15) + 4);
    const offset = Math.ceil(small.width * 0.15) + 1;
    for (const [x, y] of dark) rows[Math.max(0, Math.min(rows.length - 1, Math.round(y - x * slope) + offset))]++;
    let sharpness = 0;
    for (let i = 1; i < rows.length; i++) sharpness += (rows[i] - rows[i - 1]) ** 2;
    return sharpness;
  };
  let best = 0;
  let bestScore = -1;
  for (let step = 0.5, from = -7, to = 7; step >= 0.1; from = best - step, to = best + step, step /= 5) {
    for (let angle = from; angle <= to + 1e-9; angle += step) {
      const s = score(angle);
      if (s > bestScore) { bestScore = s; best = angle; }
    }
  }
  return best;
}

export function straighten(image: GrayImage, degrees: number): GrayImage {
  if (Math.abs(degrees) < 0.05) return image;
  const angle = (degrees * Math.PI) / 180;
  const { width, height } = image;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - width / 2;
      const dy = y - height / 2;
      data[y * width + x] = sample(image, dx * cos - dy * sin + width / 2, dx * sin + dy * cos + height / 2);
    }
  }
  return { width, height, data };
}

/**
 * Erase the form's ruled lines: dark runs far longer than any character is
 * wide or tall. Where a line passes through a character, the part of the
 * character on either side of the line is kept. Blurred words can run
 * together sideways, so a level line must be longer to count than an upright one.
 */
export function eraseLines(image: GrayImage): GrayImage {
  const { width, height } = image;
  const data = Uint8Array.from(image.data);
  const isDark = (i: number) => image.data[i] < 185;
  const sweep = (outer: number, inner: number, longest: number, at: (o: number, i: number) => number) => {
    const line = new Uint8Array(width * height);
    for (let o = 0; o < outer; o++) {
      let start = -1;
      let gap = 0;
      for (let i = 0; i <= inner; i++) {
        const dark = i < inner && isDark(at(o, i));
        if (dark) { if (start < 0) start = i; gap = 0; continue; }
        // A pixel or two of noise does not break a line.
        if (start >= 0 && i < inner && ++gap <= 1) continue;
        if (start >= 0 && i - start >= longest) for (let k = start; k < i; k++) line[at(o, Math.min(k, inner - 1))] = 1;
        start = -1;
        gap = 0;
      }
    }
    for (let o = 0; o < outer; o++) {
      for (let i = 0; i < inner; i++) {
        if (!line[at(o, i)]) continue;
        data[at(o, i)] = 255;
        for (const side of [-1, 1]) {
          const next = o + side;
          if (next < 0 || next >= outer || line[at(next, i)]) continue;
          // The soft edge of the line, but not a stroke that crosses it.
          const beyond = next + side;
          if (beyond >= 0 && beyond < outer && !isDark(at(beyond, i))) data[at(next, i)] = 255;
        }
      }
    }
  };
  sweep(height, width, width / 14, (o, i) => o * width + i);
  sweep(width, height, width / 25, (o, i) => i * width + o);
  return { width, height, data };
}

export function crop(image: GrayImage, left: number, top: number, right: number, bottom: number): GrayImage {
  const x0 = Math.max(0, Math.floor(left));
  const y0 = Math.max(0, Math.floor(top));
  const width = Math.max(1, Math.min(image.width, Math.ceil(right)) - x0);
  const height = Math.max(1, Math.min(image.height, Math.ceil(bottom)) - y0);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) data.set(image.data.subarray((y0 + y) * image.width + x0, (y0 + y) * image.width + x0 + width), y * width);
  return { width, height, data };
}

/** White margin on every side; the reader misses text at the very edge. */
export function pad(image: GrayImage, by: number): GrayImage {
  const width = image.width + 2 * by;
  const data = new Uint8Array(width * (image.height + 2 * by)).fill(255);
  for (let y = 0; y < image.height; y++) data.set(image.data.subarray(y * image.width, (y + 1) * image.width), (y + by) * width + by);
  return { width, height: image.height + 2 * by, data };
}

/** The picture as an 8-bit BMP file, which needs no compressor. */
export function toBmp({ width, height, data }: GrayImage): Uint8Array {
  const stride = (width + 3) & ~3;
  const offset = 54 + 1024;
  const bytes = new Uint8Array(offset + stride * height);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x42; bytes[1] = 0x4d;
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, offset, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 8, true);
  view.setUint32(34, stride * height, true);
  view.setInt32(38, 11811, true);
  view.setInt32(42, 11811, true);
  view.setUint32(46, 256, true);
  for (let i = 0; i < 256; i++) bytes.fill(i, 54 + i * 4, 54 + i * 4 + 3);
  for (let y = 0; y < height; y++) bytes.set(data.subarray((height - 1 - y) * width, (height - y) * width), offset + y * stride);
  return bytes;
}
