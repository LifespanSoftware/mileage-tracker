import assert from 'node:assert/strict';
import { grey, otsu, findPaper, whitenSurroundings, binarize, skewAngle, lineHeight } from '../src/receipt-image.js';

// A photo: a dark table with a white receipt on it, and lines of print at a slant.
function photo(w, h, { slant = 0, paper = { x: 60, y: 40, width: 160, height: 220 } } = {}) {
  const img = grey(w, h);
  img.data.fill(60);
  const t = Math.tan((slant * Math.PI) / 180);
  for (let y = paper.y; y < paper.y + paper.height; y++) for (let x = paper.x; x < paper.x + paper.width; x++) {
    const yy = y - (x - w / 2) * t;
    const inLine = (yy - paper.y - 12) % 20 < 6 && yy > paper.y + 10 && yy < paper.y + paper.height - 12;
    const inWord = (x - paper.x) % 14 < 10 && x > paper.x + 10 && x < paper.x + paper.width - 10;
    img.data[y * w + x] = inLine && inWord ? 20 : 235;
  }
  return img;
}

// Otsu splits dark from light.
const two = grey(4, 1, new Uint8ClampedArray([10, 20, 200, 210]));
const t = otsu(two);
assert.ok(t >= 20 && t < 200, `threshold ${t}`);

// The receipt is found, with a small margin.
const p = photo(300, 320);
const box = findPaper(p);
assert.ok(box, 'paper found');
assert.ok(Math.abs(box.x - 60) <= 8 && Math.abs(box.y - 40) <= 10, JSON.stringify(box));
assert.ok(Math.abs(box.width - 160) <= 16 && Math.abs(box.height - 220) <= 20, JSON.stringify(box));
// A photo filled by the paper is used whole.
assert.equal(findPaper(photo(200, 200, { paper: { x: 0, y: 0, width: 200, height: 200 } })), null);

// The table goes white, the print stays.
const white = whitenSurroundings(p);
assert.equal(white.data[0], 255);
assert.equal(white.data[(40 + 13) * 300 + 60 + 15], 20);

// Binarizing gives black print on white.
const bin = binarize(white);
assert.ok(bin.data.every((v) => v === 0 || v === 255));
assert.equal(bin.data[(40 + 14) * 300 + 60 + 16], 0);
assert.equal(bin.data[(40 + 5) * 300 + 60 + 5], 255);

// The slant is measured, also on an odd height.
assert.equal(skewAngle(bin), 0);
for (const slant of [4, -6]) {
  const a = skewAngle(binarize(whitenSurroundings(photo(301, 321, { slant }))));
  assert.ok(Math.abs(a - slant) <= 0.6, `slant ${slant}: got ${a}`);
}
assert.equal(skewAngle(grey(50, 50, new Uint8ClampedArray(2500).fill(255))), 0);

// Lines of print are 6 pixels high.
assert.equal(lineHeight(bin), 6);
assert.equal(lineHeight(grey(10, 10, new Uint8ClampedArray(100).fill(255))), 0);

console.log('Receipt image tests passed');
