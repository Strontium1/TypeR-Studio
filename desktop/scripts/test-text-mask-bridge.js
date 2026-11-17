const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../web/textmask.js"), "utf8"), { window });
const { bridge } = window.TypeRTextMask;
const w = 300, h = 400;
const rect = (mask, x, y, width, height) => {
  for (let row = y; row < y + height; row++) mask.fill(1, row * w + x, row * w + x + width);
};
const paper = () => new Uint8ClampedArray(w * h * 4).fill(255);
const ink = (rgba, x, y, width, height) => {
  for (let row = y; row < y + height; row++) for (let col = x; col < x + width; col++) rgba.set([0, 0, 0, 255], (row * w + col) * 4);
};

test("joins vertical columns and small ruby in the channel without expanding the outer edges", () => {
  const mask = new Uint8Array(w * h), rgba = paper();
  rect(mask, 20, 20, 12, 100); rect(mask, 38, 20, 14, 100);
  // Detached ruby-sized strokes, previously unselected.
  for (let y = 25; y < 115; y += 12) ink(rgba, 34, y, 2, 5);
  const original = mask.slice(), source = rgba.slice();
  const result = bridge(mask, rgba, w, h);
  for (let y = 20; y < 120; y++) for (let x = 20; x < 52; x++) assert.equal(result[y * w + x], 1);
  assert.equal(result.reduce((a, b) => a + b, 0), 32 * 100);
  assert.deepEqual(mask, original); assert.deepEqual(rgba, source);
});

test("also closes channels between horizontal lines", () => {
  const mask = new Uint8Array(w * h);
  rect(mask, 40, 30, 110, 14); rect(mask, 40, 50, 110, 12);
  const result = bridge(mask, paper(), w, h);
  for (let y = 30; y < 62; y++) for (let x = 40; x < 150; x++) assert.equal(result[y * w + x], 1);
  assert.equal(result.reduce((a, b) => a + b, 0), 110 * 32);
});

test("keeps wide gaps, short facing tips, and text with very different widths apart", () => {
  for (const [gap, height, width] of [[20, 100, 14], [6, 5, 14], [6, 100, 80]]) {
    const mask = new Uint8Array(w * h);
    rect(mask, 20, 20, 14, height); rect(mask, 34 + gap, 20, width, height);
    assert.deepEqual(bridge(mask, paper(), w, h), mask);
  }
});

test("does not select a dark balloon or panel rule down a narrow channel", () => {
  for (const vertical of [true, false]) {
    const mask = new Uint8Array(w * h), rgba = paper();
    if (vertical) {
      rect(mask, 20, 20, 14, 100); rect(mask, 40, 20, 14, 100);
      ink(rgba, 36, 20, 2, 100);
    } else {
      rect(mask, 20, 20, 100, 14); rect(mask, 20, 40, 100, 14);
      ink(rgba, 20, 36, 100, 2);
    }
    assert.deepEqual(bridge(mask, rgba, w, h), mask);
  }
});

test("handles empty/full masks and page edges without wrapping between rows", () => {
  for (const fill of [0, 1]) {
    const mask = new Uint8Array(w * h).fill(fill);
    assert.deepEqual(bridge(mask, paper(), w, h), mask);
  }
  const mask = new Uint8Array(w * h);
  rect(mask, 0, 20, 14, 100); rect(mask, w - 14, 20, 14, 100);
  assert.deepEqual(bridge(mask, paper(), w, h), mask);
});

test("page-size cap scales with resolution and prevents jumping between passages", () => {
  for (const scale of [1, 2, 3]) {
    const width = w * scale, height = h * scale;
    const mask = new Uint8Array(width * height);
    for (let y = 20 * scale; y < 120 * scale; y++) {
      mask.fill(1, y * width + 20 * scale, y * width + 34 * scale);
      mask.fill(1, y * width + 40 * scale, y * width + 54 * scale);
      mask.fill(1, y * width + 100 * scale, y * width + 114 * scale);
    }
    const result = bridge(mask, null, width, height);
    assert.equal(result[50 * scale * width + 36 * scale], 1);
    assert.equal(result[50 * scale * width + 70 * scale], 0);
  }
});
