// Getting a phone photo of a receipt ready for text recognition: find the receipt on the table, straighten it,
// even out the light and shadows, and make the print black on white at a size the recogniser reads best.
// The steps work on plain grey-level arrays (no canvas), so they can be tested on their own.

/** A grey image: width, height and one byte per pixel. */
export const grey = (width, height, data = new Uint8ClampedArray(width * height)) => ({ width, height, data });

/** Luminance from RGBA pixels. */
export function toGrey({ width, height, data }) {
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
  return grey(width, height, out);
}

/** The threshold that best splits the pixels into two groups (Otsu). */
export function otsu({ data }) {
  const hist = new Float64Array(256);
  for (let i = 0; i < data.length; i++) hist[data[i]]++;
  const total = data.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, at = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) { best = between; at = t; }
  }
  return at;
}

/**
 * Where the receipt is: the largest bright patch (paper is lighter than the table under it), as a box in this
 * image's pixels, or null when the whole picture is the receipt (a scan, or a photo filled by the paper).
 */
export function findPaper(img) {
  const { width: w, height: h, data } = img;
  const t = otsu(img);
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let best = null;
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || data[start] <= t) continue;
    let top = 0, n = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const p = stack[--top];
      const x = p % w, y = (p - x) / w;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !seen[p - 1] && data[p - 1] > t) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < w - 1 && !seen[p + 1] && data[p + 1] > t) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !seen[p - w] && data[p - w] > t) { seen[p - w] = 1; stack[top++] = p - w; }
      if (y < h - 1 && !seen[p + w] && data[p + w] > t) { seen[p + w] = 1; stack[top++] = p + w; }
    }
    if (!best || n > best.n) best = { n, x0, y0, x1, y1 };
  }
  if (!best) return null;
  const boxArea = (best.x1 - best.x0 + 1) * (best.y1 - best.y0 + 1);
  // Too small to be the receipt, or the paper fills the picture: use it all.
  if (best.n < w * h * 0.04 || boxArea > w * h * 0.92) return null;
  const mx = Math.round((best.x1 - best.x0) * 0.03) + 2, my = Math.round((best.y1 - best.y0) * 0.03) + 2;
  return {
    x: Math.max(0, best.x0 - mx), y: Math.max(0, best.y0 - my),
    width: Math.min(w, best.x1 + mx + 1) - Math.max(0, best.x0 - mx),
    height: Math.min(h, best.y1 + my + 1) - Math.max(0, best.y0 - my),
  };
}

/**
 * Make the table around the receipt white: dark areas joined to the edge of the picture. The print is inside
 * the paper and never touches the edge, so it stays.
 */
export function whitenSurroundings(img) {
  const { width: w, height: h } = img;
  const data = new Uint8ClampedArray(img.data);
  const t = otsu(img);
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  const push = (p) => { if (!seen[p] && data[p] <= t) { seen[p] = 1; stack[top++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (top) {
    const p = stack[--top];
    data[p] = 255;
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < w * (h - 1)) push(p + w);
  }
  return grey(w, h, data);
}

/** Sums of pixel values (and squares, if asked) for any rectangle in constant time. */
function integral({ width: w, height: h, data }, squares) {
  const W = w + 1;
  const s = new Float64Array(W * (h + 1));
  const q = squares ? new Float64Array(W * (h + 1)) : null;
  for (let y = 0; y < h; y++) {
    let row = 0, rowQ = 0;
    for (let x = 0; x < w; x++) {
      const v = data[y * w + x];
      row += v; s[(y + 1) * W + x + 1] = s[y * W + x + 1] + row;
      if (q) { rowQ += v * v; q[(y + 1) * W + x + 1] = q[y * W + x + 1] + rowQ; }
    }
  }
  return { s, q, W };
}
const boxSum = (arr, W, x0, y0, x1, y1) => arr[y1 * W + x1] - arr[y0 * W + x1] - arr[y1 * W + x0] + arr[y0 * W + x0];

/**
 * Even out the light: divide each pixel by the brightness of the paper around it, so shadows and a dim
 * corner become white paper again and the print keeps its contrast. Then stretch to the full range.
 */
export function flatten(img) {
  const { width: w, height: h, data } = img;
  const r = Math.max(8, Math.round(Math.min(w, h) / 16));
  // The paper's brightness is near the top of what's around each point, so first lift the print away
  // (a 5×5 maximum), then average.
  const lifted = new Uint8ClampedArray(w * h);
  const tmp = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, x - 2); k <= Math.min(w - 1, x + 2); k++) if (data[y * w + k] > m) m = data[y * w + k];
    tmp[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, y - 2); k <= Math.min(h - 1, y + 2); k++) if (tmp[k * w + x] > m) m = tmp[k * w + x];
    lifted[y * w + x] = m;
  }
  const { s, W } = integral(grey(w, h, lifted));
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const bg = boxSum(s, W, x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0));
      out[y * w + x] = bg > 0 ? Math.min(255, (data[y * w + x] / bg) * 255) : 255;
    }
  }
  // Stretch: the darkest 1% to black, the brightest to white.
  const hist = new Uint32Array(256);
  for (let i = 0; i < out.length; i++) hist[out[i]]++;
  let lo = 0, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < out.length * 0.01) lo++;
  const span = Math.max(40, 250 - lo);
  for (let i = 0; i < out.length; i++) out[i] = ((out[i] - lo) * 255) / span;
  return grey(w, h, out);
}

/**
 * Black print on white (Sauvola): each pixel against the mean and spread of its neighbourhood, so faded print
 * still comes out black and paper texture doesn't.
 */
export function binarize(img, { k = 0.2, radius } = {}) {
  const { width: w, height: h, data } = img;
  const r = radius || Math.max(7, Math.round(Math.min(w, h) / 50));
  const { s, q, W } = integral(img, true);
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const n = (x1 - x0) * (y1 - y0);
      const mean = boxSum(s, W, x0, y0, x1, y1) / n;
      const sd = Math.sqrt(Math.max(0, boxSum(q, W, x0, y0, x1, y1) / n - mean * mean));
      out[y * w + x] = data[y * w + x] > mean * (1 + k * (sd / 128 - 1)) ? 255 : 0;
    }
  }
  return grey(w, h, out);
}

/**
 * How far the lines of print are tilted, in degrees: the angle at which the dark pixels line up into the
 * sharpest rows. Within ±limit; 0 when there's too little print to tell.
 */
export function skewAngle(bin, limit = 12) {
  const { width: w, height: h, data } = bin;
  const xs = [], ys = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!data[y * w + x]) { xs.push(x - w / 2); ys.push(y); }
  if (xs.length < 200) return 0;
  // Use at most 40k points: plenty to find the angle.
  const step = Math.max(1, Math.floor(xs.length / 40000));
  const rows = new Float64Array(h * 2 + 2);
  const score = (deg) => {
    const t = Math.tan((deg * Math.PI) / 180);
    rows.fill(0);
    for (let i = 0; i < xs.length; i += step) {
      const yy = Math.round(ys[i] - xs[i] * t + h / 2);
      if (yy >= 0 && yy < rows.length) rows[yy]++;
    }
    let sum = 0;
    for (let i = 1; i < rows.length; i++) sum += (rows[i] - rows[i - 1]) ** 2;
    return sum;
  };
  let best = 0, bestScore = -1;
  for (let d = -limit; d <= limit; d += 0.5) { const sc = score(d); if (sc > bestScore) { bestScore = sc; best = d; } }
  const coarse = best;
  for (let d = coarse - 0.5; d <= coarse + 0.5; d += 0.1) { const sc = score(d); if (sc > bestScore) { bestScore = sc; best = d; } }
  return Math.round(best * 10) / 10;
}

/** The height of a typical line of print, in pixels, from the gaps between rows of dark pixels. */
export function lineHeight(bin) {
  const { width: w, height: h, data } = bin;
  const ink = new Float64Array(h);
  for (let y = 0; y < h; y++) { let n = 0; for (let x = 0; x < w; x++) if (!data[y * w + x]) n++; ink[y] = n; }
  const max = Math.max(...ink);
  if (!max) return 0;
  const heights = [];
  let run = 0;
  for (let y = 0; y < h; y++) {
    if (ink[y] > max * 0.08) run++;
    else { if (run >= 3) heights.push(run); run = 0; }
  }
  if (run >= 3) heights.push(run);
  if (!heights.length) return 0;
  heights.sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)];
}

// ── With a canvas, in the browser ──

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
const pixels = (c) => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
function toCanvas(img) {
  const c = canvas(img.width, img.height);
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(img.width, img.height);
  for (let i = 0, j = 0; j < img.data.length; i += 4, j++) { id.data[i] = id.data[i + 1] = id.data[i + 2] = img.data[j]; id.data[i + 3] = 255; }
  ctx.putImageData(id, 0, 0);
  return c;
}
/** Draw part of a picture rotated and scaled onto a new white canvas. */
function draw(src, box, deg, scale) {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
  const w = Math.round((box.width * cos + box.height * sin) * scale);
  const h = Math.round((box.width * sin + box.height * cos) * scale);
  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(w / 2, h / 2);
  ctx.rotate(rad);
  ctx.scale(scale, scale);
  ctx.drawImage(src, box.x, box.y, box.width, box.height, -box.width / 2, -box.height / 2, box.width, box.height);
  return c;
}

// The recogniser reads best with lines of print about this tall.
const TARGET_LINE = 34;

/**
 * Prepare a photo for reading. Returns canvases to try in order: the cleaned-up picture as black on white,
 * the same with the light evened out but still grey, and the steps taken (for the review screen).
 */
export async function prepareReceipt(blob) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const notes = [];
  // A small copy to find the paper on.
  const small = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
  const sc = canvas(Math.max(1, Math.round(bmp.width * small)), Math.max(1, Math.round(bmp.height * small)));
  sc.getContext('2d').drawImage(bmp, 0, 0, sc.width, sc.height);
  const found = findPaper(toGrey(pixels(sc)));
  const box = found
    ? { x: found.x / small, y: found.y / small, width: found.width / small, height: found.height / small }
    : { x: 0, y: 0, width: bmp.width, height: bmp.height };
  if (found) notes.push('found the receipt in the photo');

  // A working copy of the receipt about 1000 px wide, to measure the tilt and the size of the print.
  const probeScale = Math.min(2, 1000 / box.width);
  const probe = draw(bmp, box, 0, probeScale);
  const clean = (c) => binarize(flatten(whitenSurroundings(toGrey(pixels(c)))));
  const probeBin = clean(probe);
  const deg = skewAngle(probeBin);
  if (Math.abs(deg) >= 0.3) notes.push(`straightened it by ${Math.abs(deg).toFixed(1)}°`);
  const straight = Math.abs(deg) >= 0.3 ? clean(draw(bmp, box, -deg, probeScale)) : probeBin;
  const lh = lineHeight(straight);
  // Scale so the print is the size the recogniser likes, within reason (and the picture under ~8 megapixels).
  // Never smaller than the working copy's 1000 px across, at most three times it.
  let scale = lh ? probeScale * Math.min(3, Math.max(1, TARGET_LINE / lh)) : probeScale;
  const maxScale = Math.sqrt(8e6 / (box.width * box.height));
  scale = Math.min(scale, maxScale);
  const out = draw(bmp, box, -deg, scale);
  const flat = flatten(whitenSurroundings(toGrey(pixels(out))));
  const bin = binarize(flat);
  bmp.close?.();
  return { variants: [toCanvas(bin), toCanvas(flat)], notes };
}
