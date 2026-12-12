const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Exercise the actual editor operation, without duplicating its implementation.
const source = fs.readFileSync(path.join(__dirname, "../../web/photoshop.js"), "utf8");
const matchLevels = vm.runInNewContext(source.slice(source.indexOf("  const matchLevels ="), source.indexOf("  const matchTones =")) + "; matchLevels;");
const pixels = fn => {
  const data = new Uint8ClampedArray(4096);
  for (let p = 0; p < 1024; p++) data.set([...fn(p), 255], p * 4);
  return data;
};
const hole = pixels(p => [0, 0, 0]);
for (let p = 0; p < 1024; p++) hole[p * 4 + 3] = p < 64 ? 255 : 0;

test("unchanged monochrome artwork is not turned gray after generation", () => {
  for (const pattern of [() => [255, 255, 255], () => [128, 128, 128], p => p % 4 ? [255, 255, 255] : [0, 0, 0], p => [p % 256, p % 256, p % 256]]) {
    const page = pixels(pattern);
    const result = page.slice();
    matchLevels(result, page, hole);
    assert.deepEqual(result, page);
  }
});

test("matching flat surroundings preserves details reconstructed inside the selection", () => {
  const page = pixels(() => [255, 255, 255]);
  const result = page.slice();
  for (let p = 0; p < 64; p++) result.set([p * 4, p * 4, p * 4, 255], p * 4);
  const expected = result.slice();
  matchLevels(result, page, hole);
  assert.deepEqual(result, expected);
});

test("real exposure shifts are corrected without flattening the selected drawing", () => {
  const page = pixels(p => p % 2 ? [200, 180, 160] : [20, 40, 60]);
  const result = pixels(p => p % 2 ? [220, 190, 165] : [40, 50, 65]);
  result.set([130, 120, 115, 127], 0);
  matchLevels(result, page, hole);
  assert.deepEqual(Array.from(result.subarray(0, 4)), [110, 110, 110, 127]);
  assert.deepEqual(result.subarray(256), page.subarray(256));
});

test("insufficient surrounding pixels leave the model result unchanged", () => {
  const page = pixels(() => [255, 255, 255]);
  const result = pixels(() => [200, 200, 200]);
  const allSelected = pixels(() => [0, 0, 0]);
  const expected = result.slice();
  matchLevels(result, page, allSelected);
  assert.deepEqual(result, expected);
});

const matchTones = vm.runInNewContext(source.slice(source.indexOf("  const matchTones ="), source.indexOf("  const keepGrayscale =")) + "; matchTones;");
const keepGrayscale = vm.runInNewContext(source.slice(source.indexOf("  const keepGrayscale ="), source.indexOf("  const restoreDetail =")) + "; keepGrayscale;");
const restoreDetail = vm.runInNewContext(source.slice(source.indexOf("  const restoreDetail ="), source.indexOf("  /* -------------------------- Content-Aware Fill")) + "; restoreDetail;");
// A 64 × 64 area, the hole a 32 × 32 square in its middle; a dot every other pixel
const W = 64;
const area = (fn) => {
  const data = new Uint8ClampedArray(W * W * 4);
  for (let p = 0; p < W * W; p++) data.set([...fn(p % W, Math.floor(p / W)), 255], p * 4);
  return data;
};
const square = area((x, y) => [0, 0, 0]);
for (let p = 0; p < W * W; p++) square[p * 4 + 3] = p % W >= 16 && p % W < 48 && p >= 16 * W && p < 48 * W ? 255 : 0;
const inHole = (p) => square[p * 4 + 3] > 0;
const spreadIn = (data) => {
  let lo = 255, hi = 0;
  for (let p = 0; p < W * W; p++) if (inHole(p) && p % W > 20 && p % W < 44 && p > 20 * W && p < 44 * W) { lo = Math.min(lo, data[p * 4]); hi = Math.max(hi, data[p * 4]); }
  return hi - lo;
};

test("a screentone's dots softened by the model get their contrast back", () => {
  const dot = (x, y) => (x + y) % 2 === 0;
  const page = area((x, y) => (dot(x, y) ? [0, 0, 0] : [255, 255, 255]));
  const picture = area((x, y) => (dot(x, y) ? [110, 110, 110] : [190, 190, 190]));
  restoreDetail(picture, page, square, W, W);
  assert.ok(spreadIn(picture) >= 150, `spread ${spreadIn(picture)}`);
  // Outside the hole, nothing moves
  assert.deepEqual([picture[0], picture[1], picture[2]], [110, 110, 110]);
});

test("a flat inside, like a balloon's, and an inside already as sharp as the page stay as they are", () => {
  const dot = (x, y) => (x + y) % 2 === 0;
  const page = area((x, y) => (dot(x, y) ? [0, 0, 0] : [255, 255, 255]));
  const flat = area((x, y) => (inHole(y * W + x) ? [250, 250, 250] : dot(x, y) ? [0, 0, 0] : [255, 255, 255]));
  const before = flat.slice();
  restoreDetail(flat, page, square, W, W);
  assert.deepEqual(flat, before);
  const sharp = page.slice();
  restoreDetail(sharp, page, square, W, W);
  assert.deepEqual(sharp, page);
});

const makeGrid = (w, h, fn) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...fn(x, y), 255], (y * w + x) * 4);
  return data;
};
const boxMask = (w, h, x0, y0, x1, y1) => {
  const mask = new Uint8ClampedArray(w * h * 4);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[(y * w + x) * 4 + 3] = 255;
  return mask;
};

test("matchTones removes a greenish cast and dark border rim without bleeding a hard outline", () => {
  const S = 180;
  const page = makeGrid(S, S, () => [100, 76, 64]);
  const mask = boxMask(S, S, 45, 45, 135, 135);
  const picture = makeGrid(S, S, (x, y) => {
    if (x < 45 || x >= 135 || y < 45 || y >= 135) return [100, 76, 64];
    const edge = Math.min(x - 45, 134 - x, y - 45, 134 - y);
    const rim = Math.max(0, 1 - edge / 14);
    // Global greenish shift + extra dark greenish rim at the selection edge
    return [100 - 16 - 18 * rim, 76 + 6 - 6 * rim, 64 - 12 - 8 * rim];
  });
  matchTones(picture, page, mask, S, S);
  const at = (x, y) => {
    const p = (y * S + x) * 4;
    return [picture[p], picture[p + 1], picture[p + 2]];
  };
  for (const pt of [at(48, 90), at(90, 48), at(90, 90)]) {
    assert.ok(Math.abs(pt[0] - 100) <= 6 && Math.abs(pt[1] - 76) <= 6 && Math.abs(pt[2] - 64) <= 6, `got ${pt}`);
  }
  // A white speech bubble bordered by a black outline stays clean white
  const bubblePage = makeGrid(S, S, (x, y) => (x >= 40 && x < 140 && y >= 40 && y < 140 ? [252, 252, 252] : [20, 20, 20]));
  const bubbleMask = boxMask(S, S, 42, 42, 138, 138);
  const bubblePic = bubblePage.slice();
  matchTones(bubblePic, bubblePage, bubbleMask, S, S);
  assert.ok(bubblePic[(90 * S + 90) * 4] >= 245, `bubble darkened to ${bubblePic[(90 * S + 90) * 4]}`);
});

test("matchTones touching page edges does not extrapolate a colour tint into the corner", () => {
  const S = 180;
  const page = makeGrid(S, S, (x) => (x < 60 ? [65, 25, 22] : [100, 75, 65]));
  const mask = boxMask(S, S, 60, 0, S, 120);
  const picture = makeGrid(S, S, (x, y) => (x >= 60 && y < 120 ? [98, 74, 64] : x < 60 ? [65, 25, 22] : [100, 75, 65]));
  matchTones(picture, page, mask, S, S);
  const corner = ((5 * S) + (S - 5)) * 4;
  const rgb = [picture[corner], picture[corner + 1], picture[corner + 2]];
  assert.ok(Math.abs(rgb[0] - 100) <= 10 && Math.abs(rgb[1] - 75) <= 10 && Math.abs(rgb[2] - 65) <= 10, `corner shifted to ${rgb}`);
});

test("keepGrayscale removes VAE chroma tints on greyscale pages and leaves colour pages alone", () => {
  const S = 64;
  const mask = boxMask(S, S, 16, 16, 48, 48);
  const grayPage = makeGrid(S, S, (x, y) => {
    const v = (x + y) % 2 ? 220 : 80;
    return [v, v, v];
  });
  const tinted = grayPage.slice();
  for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) tinted.set([150, 166, 148, 255], (y * S + x) * 4);
  assert.equal(keepGrayscale(tinted, grayPage, mask, S, S), true);
  for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) {
    const p = (y * S + x) * 4;
    assert.equal(tinted[p], tinted[p + 1]);
    assert.equal(tinted[p + 1], tinted[p + 2]);
  }
  const colorPage = makeGrid(S, S, () => [120, 82, 65]);
  const colorFill = colorPage.slice();
  const before = colorFill.slice();
  assert.equal(keepGrayscale(colorFill, colorPage, mask, S, S), false);
  assert.deepEqual(colorFill, before);
});

test("restoreDetail reinjects phase-locked screentone dots into a completely smoothed fill while preserving colour, lines and bubbles", () => {
  const S = 180;
  const pitch = 5.5;
  const angle = 45 * Math.PI / 180;
  const co = Math.cos(angle);
  const si = Math.sin(angle);
  const dotAt = (x, y) => {
    const u = (x * co + y * si) / pitch;
    const v = (-x * si + y * co) / pitch;
    return (Math.cos(2 * Math.PI * u) + Math.cos(2 * Math.PI * v)) / 2 > 0.2 ? -40 : 12;
  };
  const page = makeGrid(S, S, (x, y) => {
    const d = dotAt(x, y);
    return [110 + d, 84 + d, 72 + d];
  });
  const mask = boxMask(S, S, 55, 55, 125, 125);
  // Completely smoothed fill (zero dots) with a crisp dark line across the middle
  const smoothed = makeGrid(S, S, (x, y) => {
    if (x >= 55 && x < 125 && y >= 55 && y < 125) {
      return Math.abs(y - 90) <= 1 ? [15, 15, 15] : [102, 76, 64];
    }
    const d = dotAt(x, y);
    return [110 + d, 84 + d, 72 + d];
  });
  restoreDetail(smoothed, page, mask, S, S);
  // Dots restored in the smooth halftone region (away from the line)
  let lo = 255, hi = 0, rSum = 0, gSum = 0, bSum = 0, cnt = 0;
  for (let y = 62; y < 82; y++) for (let x = 62; x < 118; x++) {
    const p = (y * S + x) * 4;
    lo = Math.min(lo, smoothed[p]);
    hi = Math.max(hi, smoothed[p]);
    rSum += smoothed[p]; gSum += smoothed[p + 1]; bSum += smoothed[p + 2]; cnt++;
  }
  assert.ok(hi - lo >= 28, `expected restored dots spread >= 28, got ${hi - lo}`);
  // Hue preserved on coloured halftone
  assert.ok(Math.abs(rSum / cnt - 102) <= 4 && Math.abs(gSum / cnt - 76) <= 4 && Math.abs(bSum / cnt - 64) <= 4, "mean colour preserved");
  // Crisp dark line stays dark
  assert.ok(smoothed[(90 * S + 90) * 4] <= 30, `line washed out: ${smoothed[(90 * S + 90) * 4]}`);

  // 1D hatching is not treated as a 2D screentone
  const hatchPage = makeGrid(S, S, (x) => (x % 5 === 0 ? [40, 40, 40] : [220, 220, 220]));
  const hatchFill = makeGrid(S, S, (x, y) => (x >= 55 && x < 125 && y >= 55 && y < 125 ? [184, 184, 184] : x % 5 === 0 ? [40, 40, 40] : [220, 220, 220]));
  const hatchBefore = hatchFill.slice();
  restoreDetail(hatchFill, hatchPage, mask, S, S);
  assert.deepEqual(hatchFill, hatchBefore);
});

test("matchTones does not stain pure white paper near black debris cut by the selection", () => {
  const S = 140;
  const mask = boxMask(S, S, 40, 40, 100, 100);
  // Pure white sky with a small black ink chip right outside the left edge of the selection
  const page = makeGrid(S, S, (x, y) => (x >= 32 && x < 40 && y >= 65 && y < 78 ? [15, 15, 15] : [255, 255, 255]));
  const picture = makeGrid(S, S, (x, y) => (x >= 32 && x < 40 && y >= 65 && y < 78 ? [15, 15, 15] : [255, 255, 255]));
  matchTones(picture, page, mask, S, S);
  let minWhite = 255;
  for (let y = 45; y < 95; y++) for (let x = 42; x < 95; x++) {
    minWhite = Math.min(minWhite, picture[(y * S + x) * 4]);
  }
  assert.ok(minWhite >= 253, `expected pure white inside selection to stay >= 253, got ${minWhite}`);
});

test("restoreDetail restores partial-screentone selections and leaves adjacent white sky untouched", () => {
  const W = 160;
  const H = 260;
  // Top 95px is a crisp 45° B&W screentone (hair), bottom 165px is pure white sky
  const dotAt = (x, y) => (((x + y) & 3) === 0 && ((x - y) & 3) === 0 ? 20 : 242);
  const page = makeGrid(W, H, (x, y) => {
    const v = y < 95 ? dotAt(x, y) : 255;
    return [v, v, v];
  });
  const mask = boxMask(W, H, 50, 35, 110, 225);
  // Inside selection: hair part has softened/out-of-phase grey dots at the same mean tone (~214); sky part is pure white
  const picture = makeGrid(W, H, (x, y) => {
    if (x >= 50 && x < 110 && y >= 35 && y < 225) {
      const v = y < 95 ? (214 + (((x + 1 + y) & 1) ? -22 : 22)) : 255;
      return [v, v, v];
    }
    const v = y < 95 ? dotAt(x, y) : 255;
    return [v, v, v];
  });
  restoreDetail(picture, page, mask, W, H);
  // Hair part inside selection regains high-contrast crisp dots
  let lo = 255, hi = 0;
  for (let y = 45; y < 85; y++) for (let x = 58; x < 102; x++) {
    const v = picture[(y * W + x) * 4];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  assert.ok(hi - lo >= 120, `expected restored hair dots spread >= 120, got ${hi - lo}`);
  // White sky inside selection stays pure white
  let minSky = 255;
  for (let y = 120; y < 215; y++) for (let x = 55; x < 105; x++) {
    minSky = Math.min(minSky, picture[(y * W + x) * 4]);
  }
  assert.equal(minSky, 255, `white sky contaminated to ${minSky}`);
});

test("restoreDetail keeps uniform dot levels on non-integer screen pitches without beating", () => {
  const S = 200;
  const pitch = 3.235;
  const inv = 1 / (pitch * Math.SQRT2);
  const dotAt = (x, y) => {
    const u = (-x + y) * inv;
    const v = (x + y) * inv;
    const d = Math.hypot(u - Math.round(u), v - Math.round(v));
    const t = d < 0.27 ? 0 : d > 0.37 ? 1 : (d - 0.27) / 0.1;
    const g = Math.round(25 + t * 222);
    return [g, g, g];
  };
  const page = makeGrid(S, S, dotAt);
  const mask = boxMask(S, S, 50, 50, 150, 150);
  const picture = makeGrid(S, S, (x, y) => (x >= 50 && x < 150 && y >= 50 && y < 150 ? [188, 188, 188] : dotAt(x, y)));
  restoreDetail(picture, page, mask, S, S);
  // Check that every 20x20 sub-block inside the fill has uniform dot RMS (no checkered beating)
  const blockStds = [];
  for (let by = 60; by < 140; by += 20) {
    for (let bx = 60; bx < 140; bx += 20) {
      let sum = 0, sq = 0, cnt = 0;
      for (let y = by; y < by + 20; y++) for (let x = bx; x < bx + 20; x++) {
        const v = picture[(y * S + x) * 4];
        sum += v; sq += v * v; cnt++;
      }
      const m = sum / cnt;
      blockStds.push(Math.sqrt(Math.max(0, sq / cnt - m * m)));
    }
  }
  const minStd = Math.min(...blockStds);
  const maxStd = Math.max(...blockStds);
  assert.ok(minStd >= 55, `expected uniform high-contrast dots, got min block std ${minStd.toFixed(1)}`);
  assert.ok(maxStd / minStd <= 1.18, `checkered beating detected: block stds ranged ${minStd.toFixed(1)}..${maxStd.toFixed(1)}`);
});

test("restoreDetail preserves coloured halftone saturation and adapts to multi-region contrast", () => {
  const S = 200;
  const pitch = 3.45;
  const inv = 1 / (pitch * Math.SQRT2);
  // Multiply-style warm golden-peach halftone: R is ~2.2x brighter than B, so R dot std > B dot std
  const pixelAt = (x, y) => {
    const u = (-x + y) * inv;
    const v = (x + y) * inv;
    const d = Math.hypot(u - Math.round(u), v - Math.round(v));
    const depth = x < 100 ? 0.36 : 0.16; // Left half has stronger halftone contrast than right half
    const k = d < 0.28 ? 1 - depth : d < 0.38 ? 1 - depth * (1 - (d - 0.28) / 0.1) : 1;
    return [Math.round(220 * k), Math.round(145 * k), Math.round(95 * k)];
  };
  const page = makeGrid(S, S, pixelAt);
  const mask = boxMask(S, S, 55, 55, 145, 145);
  const picture = makeGrid(S, S, (x, y) => {
    if (x >= 55 && x < 145 && y >= 55 && y < 145) {
      const k = x < 100 ? 0.89 : 0.95;
      return [Math.round(220 * k), Math.round(145 * k), Math.round(95 * k)];
    }
    return pixelAt(x, y);
  });
  restoreDetail(picture, page, mask, S, S);
  const channelStds = (x0, x1) => [0, 1, 2].map((c) => {
    let s = 0, sq = 0, cnt = 0;
    for (let y = 70; y < 130; y++) for (let x = x0; x < x1; x++) {
      const v = picture[(y * S + x) * 4 + c];
      s += v; sq += v * v; cnt++;
    }
    const m = s / cnt;
    return Math.sqrt(Math.max(0, sq / cnt - m * m));
  });
  const left = channelStds(62, 92);
  const right = channelStds(108, 138);
  // Proportional channel modulation keeps R dots substantially stronger than B dots (no chalky washout)
  assert.ok(left[0] > left[2] * 1.6, `expected R std (${left[0].toFixed(1)}) > 1.6x B std (${left[2].toFixed(1)})`);
  // Local border amplitude propagation gives the stronger left region higher dot contrast than the subtle right region
  assert.ok(left[0] > right[0] * 1.35, `expected left region std (${left[0].toFixed(1)}) > 1.35x right (${right[0].toFixed(1)})`);
});
