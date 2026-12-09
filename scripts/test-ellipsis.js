// Checks that Detect Text finds the dots of a balloon that only says "……" (web/textmask.js),
// which the detection model often leaves: a row or a column of dots alone on a light
// background, and not a tone's dots, a dotted line, a colon or the art.
//
//   node scripts/test-ellipsis.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const window = { localStorage: { getItem: () => null, setItem() {} }, addEventListener() {} };
vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "web", "textmask.js"), "utf8"), vm.createContext({ window, document: {}, console, setTimeout, clearTimeout, navigator: {} }));
const { ellipses, dilate, areasOf } = window.TypeRTextMask;

let failed = 0;
const check = (ok, text) => {
  console.log(`${ok ? "✓" : "✗"} ${text}`);
  if (!ok) failed++;
};

const W = 1200;
const H = 1800;
const page = (grey = 255) => new Uint8ClampedArray(W * H * 4).fill(255).map((value, i) => (i % 4 === 3 ? 255 : grey));
const put = (rgba, x, y, value) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  rgba[i] = rgba[i + 1] = rgba[i + 2] = Math.min(rgba[i], value);
};
// A dot with a soft edge, as a scan has
const dot = (rgba, cx, cy, r) => {
  for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) {
    for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
      const cover = Math.max(0, Math.min(1, r + 0.5 - Math.hypot(x - cx, y - cy)));
      if (cover > 0) put(rgba, x, y, Math.round(255 * (1 - cover)));
    }
  }
};
const rect = (rgba, x0, y0, x1, y1) => {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(rgba, x, y, 0);
};
const found = (rgba, mask = new Uint8Array(W * H)) => {
  const before = mask.reduce((sum, value) => sum + value, 0);
  return ellipses(mask, rgba, W, H).reduce((sum, value) => sum + value, 0) - before;
};
const maskedAt = (rgba, x, y, mask = new Uint8Array(W * H)) => ellipses(mask, rgba, W, H)[y * W + x] === 1;

{
  const rgba = page();
  for (let k = 0; k < 6; k++) dot(rgba, 500 + k * 14, 900, 4);
  const mask = ellipses(new Uint8Array(W * H), rgba, W, H);
  check([0, 1, 2, 3, 4, 5].every((k) => mask[900 * W + 500 + k * 14]), "six dots in a row, alone in a balloon, are found");
  const grow = 4;
  const areas = areasOf(dilate(mask, W, H, grow), rgba, W, H, 2, grow);
  check(areas.length === 1 && areas[0].plain, "and make one area, on a plain background, which Remove Text paints over");
}
{
  const rgba = page();
  for (let k = 0; k < 3; k++) dot(rgba, 300, 400 + k * 20, 5);
  check(maskedAt(rgba, 300, 420), "three dots in a column, as in a vertical text, are found");
}
{
  const rgba = page(236);
  for (let k = 0; k < 4; k++) dot(rgba, 700 + k * 12, 300, 3);
  check(maskedAt(rgba, 712, 300), "dots on paper that isn't pure white are found");
}
{
  const rgba = page();
  for (let row = 0; row < 12; row++) for (let k = 0; k < 20; k++) dot(rgba, 200 + k * 14, 600 + row * 14, 4);
  check(found(rgba) === 0, "the dots of a tone are left alone");
}
{
  const rgba = page();
  for (let k = 0; k < 40; k++) dot(rgba, 100 + k * 14, 1000, 4);
  check(found(rgba) === 0, "a long dotted line is left alone");
}
{
  const rgba = page();
  dot(rgba, 400, 500, 4);
  dot(rgba, 400, 520, 4);
  check(found(rgba) === 0, "two dots (a colon) are left alone");
}
{
  const rgba = page();
  for (let k = 0; k < 4; k++) dot(rgba, 500 + k * 14, 900, 4);
  rect(rgba, 488, 880, 490, 930);
  check(found(rgba) === 0, "dots right beside a line of the art are left alone");
}
{
  const rgba = page(120);
  for (let k = 0; k < 4; k++) dot(rgba, 500 + k * 14, 900, 4);
  check(found(rgba) === 0, "dots over a grey part of the art are left alone");
}
{
  // A word the model found, then dots it left: taken with it
  const rgba = page();
  const mask = new Uint8Array(W * H);
  rect(rgba, 440, 888, 470, 908);
  for (let y = 886; y <= 910; y++) for (let x = 438; x <= 472; x++) mask[y * W + x] = 1;
  for (let k = 0; k < 3; k++) dot(rgba, 484 + k * 14, 904, 4);
  check(maskedAt(rgba, 498, 904, mask), "dots after a word the model found are found too");
}
{
  const rgba = page();
  [4, 9, 4, 9].forEach((r, k) => dot(rgba, 500 + k * 30, 900, r));
  check(found(rgba) === 0, "marks of different sizes are left alone");
}
{
  // A webtoon's strip: many screens long, its dots no larger than a page's
  const w = 800;
  const h = 14000;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let k = 0; k < 6; k++) {
    for (let y = 6996; y <= 7004; y++) {
      for (let x = 296 + k * 9; x <= 304 + k * 9; x++) {
        const cover = Math.max(0, Math.min(1, 3 - Math.hypot(x - 300 - k * 9, y - 7000)));
        const i = (y * w + x) * 4;
        rgba[i] = rgba[i + 1] = rgba[i + 2] = Math.round(255 * (1 - cover));
      }
    }
  }
  const mask = ellipses(new Uint8Array(w * h), rgba, w, h);
  check([0, 1, 2, 3, 4, 5].every((k) => mask[7000 * w + 300 + k * 9]), "six small dots on a long webtoon strip are found");
}
{
  const big = 3000 * 4500;
  const rgba = new Uint8ClampedArray(big * 4).fill(255);
  // Art all over it: lines, and a tone
  for (let y = 0; y < 4500; y++) for (let x = 0; x < 3000; x++) if (y % 40 < 3 || (x % 9 < 4 && y % 9 < 4 && x > 1500)) rgba[(y * 3000 + x) * 4] = rgba[(y * 3000 + x) * 4 + 1] = rgba[(y * 3000 + x) * 4 + 2] = 0;
  const started = Date.now();
  window.TypeRTextMask.ellipses(new Uint8Array(big), rgba, 3000, 4500);
  const ms = Date.now() - started;
  check(ms < 3000, `a page of 3000 by 4500 pixels is looked at in ${ms} ms`);
}

console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
