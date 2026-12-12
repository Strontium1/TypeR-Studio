// Image > Brightness/Contrast's curves (web/app.js), the ones the page is drawn with: read from
// the app's own source, no browser, no page.
//
//   node scripts/test-brightness-contrast.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const source = fs.readFileSync(path.resolve(__dirname, "..", "web", "app.js"), "utf8");
const start = source.indexOf("  /* ---- Image > Brightness/Contrast");
const end = source.indexOf("  // Use Legacy stays as it was last applied");
assert.ok(start > 0 && end > start, "the curves are found in web/app.js");
const { table, values } = vm.runInNewContext(`${source.slice(start, end)}; ({ table: brightnessContrastTable, values: bcValues })`);

const results = [];
const test = (name, run) => {
  try {
    run();
    results.push(true);
    console.log(`ok   ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL ${name}\n     ${String(error.message).split("\n")[0]}`);
  }
};
const near = (got, want, by, what) => assert.ok(Math.abs(got - want) <= by, `${what}: ${got}, not ${want} ± ${by}`);
const BRIGHTNESS = [-150, -120, -100, -50, -10, -1, 1, 10, 50, 100, 109, 110, 120, 140, 150];
const CONTRAST = [-50, -25, -1, 0, 1, 25, 50, 75, 100];

test("0 and 0 change nothing, in either mode", () => {
  [false, true].forEach((legacy) => {
    const t = table({ brightness: 0, contrast: 0, legacy });
    for (let v = 0; v < 256; v++) assert.strictEqual(t[v], v, `${legacy ? "Legacy" : "modern"} ${v}`);
  });
});

test("modern: pure black and pure white never move", () => {
  BRIGHTNESS.forEach((brightness) => CONTRAST.forEach((contrast) => {
    const t = table({ brightness, contrast });
    assert.strictEqual(t[0], 0, `black at ${brightness}/${contrast}`);
    assert.strictEqual(t[255], 255, `white at ${brightness}/${contrast}`);
  }));
});

test("modern: no value passes another (the curves only rise)", () => {
  BRIGHTNESS.forEach((brightness) => CONTRAST.forEach((contrast) => {
    const t = table({ brightness, contrast });
    for (let v = 1; v < 256; v++) assert.ok(t[v] >= t[v - 1], `${brightness}/${contrast}: ${v - 1} gives ${t[v - 1]}, ${v} gives ${t[v]}`);
  }));
});

test("modern Brightness lifts the tones between black and white, lowered darkens them, more as it goes", () => {
  let before = table({ brightness: 0 });
  [1, 10, 50, 100, 110, 130, 150].forEach((brightness) => {
    const up = table({ brightness });
    const down = table({ brightness: -brightness });
    for (let v = 0; v < 256; v++) {
      assert.ok(up[v] >= v && down[v] <= v, `${brightness}: ${v} gives ${up[v]} and ${down[v]}`);
      assert.ok(up[v] >= before[v], `${v} falls from ${before[v]} to ${up[v]} as Brightness goes up to ${brightness}`);
    }
    if (brightness >= 10) assert.ok(up[128] > 128 && down[128] < 128, `${brightness}: the middle grey gives ${up[128]} and ${down[128]}`);
    before = up;
  });
});

test("modern Brightness at +150 follows Photoshop's: a straight line from black, then into white", () => {
  const t = table({ brightness: 150 });
  near(t[20], Math.round(2.585 * 20), 1, "20");
  near(t[52], 134, 1, "52");
  near(t[168], 250, 1, "168");
  near(t[220], 254, 1, "220");
  // And Photoshop's -150, the same curve the other way
  near(table({ brightness: -150 })[254], 214, 2, "254 at -150");
});

test("modern Brightness lowered undoes it raised", () => {
  [25, 75, 150].forEach((brightness) => {
    const up = table({ brightness });
    const down = table({ brightness: -brightness });
    for (let v = 0; v <= 128; v++) near(down[up[v]], v, 1, `${v} raised by ${brightness} and lowered`);
  });
});

test("modern Contrast darkens under the middle grey and lightens over it, the middle grey staying", () => {
  [25, 50, 100].forEach((contrast) => {
    const more = table({ contrast });
    const less = table({ contrast: -contrast / 2 });
    for (let v = 1; v < 255; v++) {
      if (v < 127) assert.ok(more[v] <= v && less[v] >= v, `${contrast}: ${v} gives ${more[v]} and ${less[v]}`);
      if (v > 128) assert.ok(more[v] >= v && less[v] <= v, `${contrast}: ${v} gives ${more[v]} and ${less[v]}`);
      near(more[v] + more[255 - v], 255, 1, `${contrast}: ${v} and ${255 - v} alike`);
    }
    near(more[128], 128, 1, `the middle grey at ${contrast}`);
    assert.ok(more[64] < 64 - contrast / 10 && more[192] > 192 + contrast / 10, `${contrast}: 64 gives ${more[64]}, 192 gives ${more[192]}`);
  });
});

test("Legacy Brightness moves every value as much, and what passes black or white is lost", () => {
  const up = table({ brightness: 40, legacy: true });
  assert.deepStrictEqual([up[0], up[100], up[214], up[215], up[255]], [40, 140, 254, 255, 255]);
  const down = table({ brightness: -40, legacy: true });
  assert.deepStrictEqual([down[0], down[40], down[100], down[255]], [0, 0, 60, 215]);
});

test("Legacy Contrast spreads the values from 128 in a straight line, and clips", () => {
  const t = table({ contrast: 50, legacy: true });
  assert.deepStrictEqual([t[0], t[64], t[100], t[128], t[160], t[192], t[255]], [0, 0, 72, 128, 192, 255, 255]);
  const flat = table({ contrast: -100, legacy: true });
  assert.ok(flat.every((v) => v === 128), "-100: all 128");
  const lifted = table({ brightness: 100, contrast: -100, legacy: true });
  assert.ok(lifted.every((v) => v === 228), "-100 and Brightness +100: all 228");
  const hard = table({ contrast: 100, legacy: true });
  assert.ok(hard.every((v) => v === 0 || v === 255) && hard[127] === 0 && hard[128] === 255, "+100: black or white only");
  // Brightness raised goes before the Contrast, lowered after it
  const both = table({ brightness: 10, contrast: 20, legacy: true });
  assert.strictEqual(both[100], Math.round((100 + 10 - 128) * 1.25 + 128));
  const after = table({ brightness: -10, contrast: -20, legacy: true });
  assert.strictEqual(after[100], Math.round((100 - 128) * 0.8 + 128 - 10));
});

test("the values stay whole and within the ranges of their mode", () => {
  assert.deepStrictEqual({ ...values({ brightness: 200, contrast: -80 }) }, { brightness: 150, contrast: -50, legacy: false });
  assert.deepStrictEqual({ ...values({ brightness: 200, contrast: -80, legacy: true }) }, { brightness: 100, contrast: -80, legacy: true });
  assert.deepStrictEqual({ ...values({ brightness: "12.6", contrast: "abc" }) }, { brightness: 13, contrast: 0, legacy: false });
});

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `\n${failed} of ${results.length} failed` : `\nall ${results.length} passed`);
process.exit(failed ? 1 : 0);
