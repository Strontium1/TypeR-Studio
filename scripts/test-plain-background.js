// node scripts/test-plain-background.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve("../web/textmask.js"), "utf8"), { window });
const { areasOf } = window.TypeRTextMask;

const w = 320, h = 100;
const full = new Uint8Array(w * h);
for (let y = 30; y < 70; y++) {
  for (const x of [30, 190]) full.fill(1, y * w + x, y * w + x + 100);
}
function classify(background) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ink = y >= 40 && y < 60 && x % 160 >= 40 && x % 160 < 120 && x % 10 < 5;
      rgba.set(ink ? [0, 0, 0, 255] : [...background(x, y), 255], (y * w + x) * 4);
    }
  }
  return areasOf(full, rgba, w, h, 3, 6);
}

const white = [255, 255, 255];
const mixed = classify((x, y) => {
  if (x < 160) return [220, 180, 90];
  // The text's white outline hides the first three pixels of the pale screen.
  if (x >= 187 && x < 293 && y >= 27 && y < 73) return white;
  return x % 4 === 0 && y % 4 === 0 ? [210, 210, 210] : white;
});
assert.equal(mixed.length, 2);
assert.equal(mixed[0].plain, true);
assert.deepEqual({ ...mixed[0].colour }, { r: 220, g: 180, b: 90 });
assert.equal(mixed[1].plain, false);
assert.equal(mixed[1].data.reduce((sum, p) => sum + p, 0), 4000);

let seed = 42;
const dust = classify(() => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32 < 0.045 ? [205, 205, 205] : white;
});
assert.ok(dust.every(area => area.plain), "random specks on white paper");
assert.ok(classify(x => [x / 2 + 60, 130, 180]).every(area => area.plain && area.pixels), "smooth shading");
const border = classify((x, y) => y === 29 ? [0, 0, 0] : white);
assert.ok(border.every(area => area.plain), "solid panel border");
console.log("Plain colours, shading, scan dust, borders and outlined text over screentone OK");
