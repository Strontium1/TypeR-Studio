// Checks the Patch Tool's blend (web/patch-blend.js): the patch meets the page all around its
// edge, keeps the texture it was taken from, lets the page through when Transparent, and stays
// quick on a large selection.
//
//   node scripts/test-patch.js
const path = require("path");
const { blend } = require(path.resolve(__dirname, "..", "web", "patch-blend.js"));

let failed = 0;
const check = (ok, text) => {
  console.log(`${ok ? "✓" : "✗"} ${text}`);
  if (!ok) failed++;
};

const picture = (w, h, colour) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b, a] = colour(i % w, Math.floor(i / w));
    data.set([r, g, b, a === undefined ? 255 : a], i * 4);
  }
  return data;
};
const ellipse = (w, h, inset) => {
  const mask = new Uint8Array(w * h);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const rx = w / 2 - inset;
  const ry = h / 2 - inset;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) mask[y * w + x] = 255;
  }
  return mask;
};
const worst = (out, expected, mask, w, h) => {
  let most = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i]) continue;
    for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(out[i * 4 + c] - expected[i * 4 + c]));
  }
  return most;
};

// A flat source on a flat page: the patch takes the page's tone
{
  const w = 120;
  const h = 80;
  const mask = ellipse(w, h, 4);
  const target = picture(w, h, () => [200, 180, 160]);
  const source = picture(w, h, () => [40, 60, 80]);
  const out = blend({ width: w, height: h, target, source, mask, mode: "normal", diffusion: 5 });
  check(worst(out, target, mask, w, h) <= 1, "a flat source on a flat page takes the page's tone");
}

// A gradient of the page carries on through the patch (it is harmonic: the membrane is it)
{
  const w = 140;
  const h = 100;
  const mask = ellipse(w, h, 6);
  const target = picture(w, h, (x, y) => [x, y * 2, 100]);
  const source = picture(w, h, () => [128, 128, 128]);
  const out = blend({ width: w, height: h, target, source, mask, mode: "normal", diffusion: 1 });
  check(worst(out, target, mask, w, h) <= 1, "the page's gradient carries on through the patch");
}

// The texture of the source stays, its tone set by the page
{
  const w = 100;
  const h = 100;
  const mask = ellipse(w, h, 5);
  const target = picture(w, h, () => [220, 220, 220]);
  const source = picture(w, h, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? [90, 90, 90] : [50, 50, 50]);
  const out = blend({ width: w, height: h, target, source, mask, mode: "normal", diffusion: 7 });
  const centre = (50 * w + 50) * 4;
  const step = out[centre] - out[centre + 4 * 4];
  const near = Math.abs(out[centre] - (source[centre] + 150)) <= 12;
  check(Math.abs(Math.abs(step) - 40) <= 4 && near, `the source's texture stays, lifted to the page's tone (${out[centre]}, step ${step})`);
}

// Transparent: a line of the page under the selection shows through a flat source
{
  const w = 100;
  const h = 60;
  const mask = ellipse(w, h, 3);
  const target = picture(w, h, (x) => (x >= 48 && x <= 51 ? [0, 0, 0] : [255, 255, 255]));
  const source = picture(w, h, () => [255, 255, 255]);
  const normal = blend({ width: w, height: h, target, source, mask, mode: "normal", diffusion: 1 });
  const clear = blend({ width: w, height: h, target, source, mask, mode: "transparent", diffusion: 1 });
  const at = (30 * w + 49) * 4;
  check(normal[at] > 200, "Normal: the line under the selection is covered");
  check(clear[at] < 80, `Transparent: the line under the selection shows through (${clear[at]})`);
}

// Half transparent pixels: the alpha is solved too
{
  const w = 60;
  const h = 60;
  const mask = ellipse(w, h, 3);
  const target = picture(w, h, () => [0, 0, 0, 0]);
  const source = picture(w, h, () => [255, 0, 0, 255]);
  const out = blend({ width: w, height: h, target, source, mask, mode: "normal", diffusion: 1 });
  const at = (30 * w + 30) * 4;
  check(out[at + 3] <= 2, `on an empty layer, the patch stays empty (alpha ${out[at + 3]})`);
}

// A long thin strip (a panel's border on a webtoon) is solved as quickly and as exactly
{
  const w = 6;
  const h = 4000;
  const mask = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) mask[y * w + x] = 255;
  const target = picture(w, h, (x, y) => [Math.round((y / h) * 255), 100, 50]);
  const source = picture(w, h, () => [128, 128, 128]);
  const started = Date.now();
  const out = blend({ width: w, height: h, target, source, mask, mode: "normal", diffusion: 1 });
  const took = Date.now() - started;
  check(worst(out, target, mask, w, h) <= 1 && took < 500, `a 6 × 4000 strip carries the page's gradient through (${took} ms)`);
}

// A single pixel with nothing around it: the source, not a black pixel
{
  const out = blend({ width: 1, height: 1, target: picture(1, 1, () => [10, 10, 10]), source: picture(1, 1, () => [200, 100, 50]), mask: new Uint8Array([255]), mode: "normal", diffusion: 5 });
  check(out[0] === 200 && out[1] === 100 && out[2] === 50, "a selection of one pixel alone takes the source");
}

// Large: a 1500 × 1000 selection, timed
{
  const w = 1500;
  const h = 1000;
  const mask = ellipse(w, h, 2);
  const target = picture(w, h, (x, y) => [(x * 7 + y * 3) % 256, (x + y) % 256, 200]);
  const source = picture(w, h, (x, y) => [((x >> 3) + (y >> 3)) % 2 ? 30 : 90, 60, 60]);
  const started = Date.now();
  const out = blend({ width: w, height: h, target, source, mask, mode: "normal", diffusion: 5 });
  const took = Date.now() - started;
  check(out.length === w * h * 4 && took < 6000, `a 1500 × 1000 selection blends in ${took} ms`);
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll good");
