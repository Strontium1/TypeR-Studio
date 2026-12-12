const assert = require("node:assert/strict");
global.self = global;
require("../web/inpaint.js");
const { copyTone, toneAt } = TypeRInpaint;

const width = 192, height = 172, left = 57, top = 23;
const data = new Uint8ClampedArray(width * height * 4);
function sample(fn) {
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    data.fill(255 * (1 - fn(x + left, y + top)), i, i + 3);
    data[i + 3] = 255;
  }
  return copyTone({ data, width, height, left, top });
}
for (const [pitch, angle] of [[10, 45], [7.35, 18], [5, 45], [3.33, 45], [8, 0], [6.8, 32]]) {
  const c = Math.cos(angle * Math.PI / 180) / pitch, s = Math.sin(angle * Math.PI / 180) / pitch;
  const frac = (v) => v - Math.round(v);
  const dot = (x, y) => Math.max(0, Math.min(1, 0.5 + pitch * (0.28 - Math.hypot(frac(c*x+s*y+0.12), frac(-s*x+c*y-0.18)))));
  const tone = sample(dot);
  assert.ok(tone, "missing " + pitch);
  let mae = 0;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 2048; x++) mae += Math.abs(dot(x,y) - toneAt(tone,x,y));
  mae /= 2048 * 256;
  console.log({ pitch, angle, measured: tone.pitch, mae });
  assert.ok(Math.abs(tone.pitch - pitch) < 0.01 && mae < 0.06);
}
assert.equal(sample(() => 0.4), null);
assert.equal(sample((x,y) => (x+y)%7 < 2), null);
assert.equal(sample((x,y) => x%8 < 2 || y%8 < 2), null);
let seed = 25;
const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
assert.equal(sample(noise), null);
const dirty = sample((x, y) => {
  if (Math.abs(x - y) < 2) return 1;
  const u = (x + y) / (Math.SQRT2 * 7.3);
  const v = (y - x) / (Math.SQRT2 * 7.3);
  const r = Math.hypot(u - Math.round(u), v - Math.round(v));
  return Math.max(0, Math.min(1, 0.5 + 7.3 * (0.25 + 0.0003 * x - r))) + 0.1 * (noise() - 0.5);
});
assert.ok(dirty && Math.abs(dirty.pitch - 7.3) < 0.02);
for (let x = 0; x < 80; x++) {
  let last = 0;
  for (let i = 0; i <= 100; i++) {
    const ink = toneAt(dirty, x, 12, i / 100);
    assert.ok(ink >= last);
    last = ink;
  }
  assert.equal(last, 1);
}
// Dots smaller than a pixel leave about the same ink everywhere in a light gradient
{
  const k = Math.SQRT1_2 / 4.38;
  const fine = { u: [k, k, 0.1], v: [-k, k, 0.3], pitch: 4.38 };
  const patches = [];
  for (let top = 0; top < 300; top += 12) for (let left = 0; left < 300; left += 12) {
    let ink = 0;
    for (let y = top; y < top + 12; y++) for (let x = left; x < left + 12; x++) ink += toneAt(fine, x, y, 0.08);
    patches.push(ink);
  }
  assert.ok(Math.min(...patches) > 0.5 * Math.max(...patches));
}
