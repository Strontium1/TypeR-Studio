// TypeR: the Patch Tool's blend. What is dragged in takes the texture of where it comes from and
// the tones of where it lands, as Photoshop's healing does: the result is the source plus the
// smoothest correction that meets the target all around the edge (a membrane, the solution of
// Laplace's equation inside the selection), so no seam shows and the light carries on.
//
// - Diffusion (1 to 7): how far the edge is smoothed before the membrane is drawn from it. Low,
//   the patch meets every pixel of the edge (a fine grain stays sharp right up to it); high, the
//   edge is read as its average, so a screentone's dots crossing it don't print blotches inside.
// - Transparent: at each step between two pixels, the stronger of the two pictures' changes is
//   kept (Pérez's mixed gradients): what was under the selection shows through the texture.
//
// The membrane is solved by the conjugate gradient, each step guided by a V-cycle over a pyramid
// of the selection (multigrid): a few dozen passes over the pixels whatever the selection's size.
//
// Runs in a worker (new Worker("patch-blend.js")), loads as a plain script too, for a browser
// that refuses workers (window.TypeRPatchBlend.blend), and in Node for the tests
// (scripts/test-patch.js).

"use strict";

(function (root) {
  // Diffusion 1 to 7: the radius of the box blur (run twice) the edge is read through
  const DIFFUSION_RADIUS = [0, 0, 1, 2, 3, 5, 8, 12];
  // Below this many unknown pixels, or this small a side, a level is solved outright
  const COARSEST_COUNT = 256;
  const COARSEST_SIDE = 4;
  const MAX_STEPS = 80;
  // A coarse correction made from four pixels taken as one falls short: it is taken 1.5 times
  // (under 2, the cycle stays a contraction, so the conjugate gradient keeps its footing)
  const OVER = 1.5;
  // Close enough: what is left to correct is this small a share of what there was
  const TOLERANCE = 1e-6;

  /* ------------------------------ the pyramid ------------------------------ */

  // A level of the pyramid, its arrays one pixel wider all around (that border is never
  // unknown), so a neighbour is always there to read. Its equation, for each unknown pixel p:
  // d[p] u[p] - (its unknown neighbours' u, each weighed by aL, aR, aU or aD) = f[p]. u and f
  // hold C values a pixel; list has the unknown pixels in row order.
  const makeLevel = (w, h, C) => {
    const W = w + 2;
    const n = W * (h + 2);
    return { w, h, W, C, inside: new Uint8Array(n), d: new Float32Array(n), aL: new Float32Array(n), aR: new Float32Array(n), aU: new Float32Array(n), aD: new Float32Array(n), u: new Float32Array(n * C), f: new Float32Array(n * C), r: new Float32Array(n * C), list: null };
  };
  const listOf = (L) => {
    const { w, h, W, inside } = L;
    let count = 0;
    for (let y = 1; y <= h; y++) {
      for (let x = 1; x <= w; x++) if (inside[y * W + x]) count++;
    }
    const list = new Int32Array(count);
    let k = 0;
    for (let y = 1; y <= h; y++) {
      for (let x = 1; x <= w; x++) if (inside[y * W + x]) list[k++] = y * W + x;
    }
    L.list = list;
    return L;
  };
  // Half the size, four pixels taken as one (aggregation), and its equation made from the finer
  // one's (Galerkin: what the fine equation says of a correction even over each four): what the
  // coarse level solves is then exactly the part of the error the fine level smooths worst.
  const coarserLevel = (F) => {
    const w = Math.ceil(F.w / 2);
    const h = Math.ceil(F.h / 2);
    const L = makeLevel(w, h, F.C);
    // Each fine pixel's coarse one, kept for the V-cycles
    const up = new Int32Array(F.inside.length);
    for (let y = 1; y <= F.h; y++) {
      const row = (((y - 1) >> 1) + 1) * L.W;
      for (let x = 1; x <= F.w; x++) up[y * F.W + x] = row + ((x - 1) >> 1) + 1;
    }
    F.up = up;
    const { list, d, aL, aR, aU, aD, W } = F;
    for (let k = 0; k < list.length; k++) L.inside[up[list[k]]] = 1;
    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      const P = up[p];
      L.d[P] += d[p];
      // A tie to a fine pixel of the same four is inside the coarse pixel: it comes off its own weight
      if (aL[p]) {
        if (up[p - 1] === P) L.d[P] -= aL[p];
        else L.aL[P] += aL[p];
      }
      if (aR[p]) {
        if (up[p + 1] === P) L.d[P] -= aR[p];
        else L.aR[P] += aR[p];
      }
      if (aU[p]) {
        if (up[p - W] === P) L.d[P] -= aU[p];
        else L.aU[P] += aU[p];
      }
      if (aD[p]) {
        if (up[p + W] === P) L.d[P] -= aD[p];
        else L.aD[P] += aD[p];
      }
    }
    return listOf(L);
  };

  /* ------------------------------ the solver ------------------------------ */

  // Gauss-Seidel, forward or backward: each unknown becomes what its neighbours and its
  // right-hand side make it. Both ways in turn, it is symmetric, as the conjugate gradient needs.
  const smooth = (L, backward) => {
    const { list, W, C, u, f, d, aL, aR, aU, aD } = L;
    const count = list.length;
    for (let s = 0; s < count; s++) {
      const p = list[backward ? count - 1 - s : s];
      // A pixel alone on a page of one pixel: nothing to meet, nothing to change
      if (!d[p]) continue;
      const inv = 1 / d[p];
      const l = aL[p];
      const r = aR[p];
      const t = aU[p];
      const b = aD[p];
      for (let c = 0; c < C; c++) {
        u[p * C + c] = (f[p * C + c] + l * u[(p - 1) * C + c] + r * u[(p + 1) * C + c] + t * u[(p - W) * C + c] + b * u[(p + W) * C + c]) * inv;
      }
    }
  };
  // out = A v, on the unknowns
  const apply = (L, v, out) => {
    const { list, W, C, d, aL, aR, aU, aD } = L;
    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      for (let c = 0; c < C; c++) {
        out[p * C + c] = d[p] * v[p * C + c] - aL[p] * v[(p - 1) * C + c] - aR[p] * v[(p + 1) * C + c] - aU[p] * v[(p - W) * C + c] - aD[p] * v[(p + W) * C + c];
      }
    }
  };
  // One V-cycle from nothing: u ≈ A⁻¹ f, for each level from this one down
  const vCycle = (levels, at) => {
    const L = levels[at];
    L.u.fill(0);
    if (at === levels.length - 1) {
      for (let time = 0; time < 24; time++) {
        smooth(L, false);
        smooth(L, true);
      }
      return;
    }
    smooth(L, false);
    apply(L, L.u, L.r);
    const { C } = L;
    const coarse = levels[at + 1];
    coarse.f.fill(0);
    const { up } = L;
    for (let k = 0; k < L.list.length; k++) {
      const p = L.list[k];
      const P = up[p];
      for (let c = 0; c < C; c++) coarse.f[P * C + c] += L.f[p * C + c] - L.r[p * C + c];
    }
    vCycle(levels, at + 1);
    for (let k = 0; k < L.list.length; k++) {
      const p = L.list[k];
      const P = up[p];
      for (let c = 0; c < C; c++) L.u[p * C + c] += OVER * coarse.u[P * C + c];
    }
    smooth(L, true);
  };
  // Solves A x = b on the finest level by the conjugate gradient, each step's direction set by a
  // V-cycle (a preconditioner): a few dozen passes over the pixels, whatever their number. x
  // holds the start on the way in, the answer on the way out. Each channel goes its own way.
  const solve = (fine, x, b, progress) => {
    const levels = [fine];
    while (levels.length < 20) {
      const last = levels[levels.length - 1];
      // Down to a few pixels along its longer side too: a long thin selection still needs it
      if (last.list.length <= COARSEST_COUNT || Math.max(last.w, last.h) <= COARSEST_SIDE) break;
      levels.push(coarserLevel(last));
    }
    const { list, C } = fine;
    const size = fine.u.length;
    const r = new Float32Array(size);
    const p = new Float32Array(size);
    const Ap = new Float32Array(size);
    apply(fine, x, Ap);
    for (let k = 0; k < list.length; k++) {
      for (let c = 0; c < C; c++) {
        const i = list[k] * C + c;
        r[i] = b[i] - Ap[i];
      }
    }
    const dot = (a, v) => {
      const sums = new Float64Array(C);
      for (let k = 0; k < list.length; k++) {
        const at = list[k] * C;
        for (let c = 0; c < C; c++) sums[c] += a[at + c] * v[at + c];
      }
      return sums;
    };
    const start = dot(r, r);
    const precondition = () => {
      fine.f.set(r);
      vCycle(levels, 0);
      return fine.u;
    };
    let z = precondition();
    p.set(z);
    let rz = dot(r, z);
    const done = new Uint8Array(C);
    for (let step = 0; step < MAX_STEPS; step++) {
      apply(fine, p, Ap);
      const pAp = dot(p, Ap);
      const alpha = new Float64Array(C);
      for (let c = 0; c < C; c++) alpha[c] = done[c] || !pAp[c] ? 0 : rz[c] / pAp[c];
      for (let k = 0; k < list.length; k++) {
        const at = list[k] * C;
        for (let c = 0; c < C; c++) {
          x[at + c] += alpha[c] * p[at + c];
          r[at + c] -= alpha[c] * Ap[at + c];
        }
      }
      const rr = dot(r, r);
      let all = true;
      for (let c = 0; c < C; c++) {
        if (rr[c] <= TOLERANCE * start[c] || rr[c] < 1e-6) done[c] = 1;
        if (!done[c]) all = false;
      }
      if (progress) progress(Math.min(0.99, (step + 1) / 12));
      if (all) break;
      z = precondition();
      const rzNext = dot(r, z);
      for (let k = 0; k < list.length; k++) {
        const at = list[k] * C;
        for (let c = 0; c < C; c++) p[at + c] = done[c] ? 0 : z[at + c] + (rz[c] ? rzNext[c] / rz[c] : 0) * p[at + c];
      }
      rz = rzNext;
    }
    return x;
  };

  /* ------------------------------ the edge ------------------------------ */

  // A box blur of `values` (C a pixel) and of `weights`, both in place, radius r, run twice
  const boxBlur = (values, weights, w, h, C, r) => {
    const line = new Float32Array(Math.max(w, h) * (C + 1));
    const pass = (count, length, at) => {
      for (let j = 0; j < count; j++) {
        for (let i = 0; i < length; i++) {
          const p = at(j, i);
          for (let c = 0; c < C; c++) line[i * (C + 1) + c] = values[p * C + c];
          line[i * (C + 1) + C] = weights[p];
        }
        const sums = new Float64Array(C + 1);
        for (let i = 0; i < Math.min(r, length); i++) for (let c = 0; c <= C; c++) sums[c] += line[i * (C + 1) + c];
        for (let i = 0; i < length; i++) {
          if (i + r < length) for (let c = 0; c <= C; c++) sums[c] += line[(i + r) * (C + 1) + c];
          if (i - r - 1 >= 0) for (let c = 0; c <= C; c++) sums[c] -= line[(i - r - 1) * (C + 1) + c];
          const p = at(j, i);
          for (let c = 0; c < C; c++) values[p * C + c] = sums[c];
          weights[p] = sums[C];
        }
      }
    };
    for (let time = 0; time < 2; time++) {
      pass(h, w, (y, x) => y * w + x);
      pass(w, h, (x, y) => y * w + x);
    }
  };

  /* ------------------------------ the blend ------------------------------ */

  // width × height pixels, in RGBA: `target` where the patch goes, `source` where it is read,
  // `mask` the selection there (0 to 255; the patch is what is above 0). Returns RGBA: the
  // patch within the selection, the target elsewhere. The caller lays it through the selection.
  // mode: "normal" or "transparent"; diffusion: 1 to 7.
  const blend = ({ width, height, target, source, mask, mode, diffusion }, progress) => {
    const w = width;
    const h = height;
    const n = w * h;
    let any = false;
    for (let i = 0; i < n; i++) {
      if (mask[i]) {
        any = true;
        break;
      }
    }
    if (!any) return new Uint8ClampedArray(target);
    // Opaque all over, rgb is enough; else the alpha is solved too, rgb premultiplied by it
    let opaque = true;
    for (let i = 0; i < n && opaque; i++) if (target[i * 4 + 3] < 255 || source[i * 4 + 3] < 255) opaque = false;
    const C = opaque ? 3 : 4;
    const read = (data) => {
      const values = new Float32Array(n * C);
      for (let i = 0; i < n; i++) {
        const a = data[i * 4 + 3] / 255;
        for (let c = 0; c < 3; c++) values[i * C + c] = opaque ? data[i * 4 + c] : data[i * 4 + c] * a;
        if (!opaque) values[i * C + 3] = data[i * 4 + 3];
      }
      return values;
    };
    // What only the equation needs is let go before it is solved: a large selection holds
    // several of these at once
    let T = read(target);
    const S = read(source);

    // The finest level: each unknown pixel weighs one for each neighbour on the page, and is
    // tied to those that are unknown too
    const L = makeLevel(w, h, C);
    const W = L.W;
    const at = (i) => ((i / w) | 0) * W + W + (i % w) + 1;
    for (let i = 0; i < n; i++) if (mask[i]) L.inside[at(i)] = 1;
    listOf(L);
    for (let k = 0; k < L.list.length; k++) {
      const p = L.list[k];
      const x = (p % W) - 1;
      const y = ((p / W) | 0) - 1;
      L.d[p] = (x > 0) + (x < w - 1) + (y > 0) + (y < h - 1);
      L.aL[p] = L.inside[p - 1];
      L.aR[p] = L.inside[p + 1];
      L.aU[p] = L.inside[p - W];
      L.aD[p] = L.inside[p + W];
    }

    // The edge: the pixels beside the selection, where the patch has to meet the target. Its
    // value is how far the target is from the source there, smoothed along the edge by the
    // diffusion: through a box blur weighed by where the edge is, so nothing else is read.
    let edge = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (mask[i]) continue;
      const x = i % w;
      if ((x > 0 && mask[i - 1]) || (x < w - 1 && mask[i + 1]) || (i >= w && mask[i - w]) || (i < n - w && mask[i + w])) edge[i] = 1;
    }
    let gap = new Float32Array(n * C);
    let weight = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!edge[i]) continue;
      weight[i] = 1;
      for (let c = 0; c < C; c++) gap[i * C + c] = T[i * C + c] - S[i * C + c];
    }
    const radius = DIFFUSION_RADIUS[Math.max(1, Math.min(7, Math.round(diffusion) || 5))];
    if (radius > 0) {
      boxBlur(gap, weight, w, h, C, radius);
      for (let i = 0; i < n; i++) {
        if (!edge[i] || !weight[i]) continue;
        for (let c = 0; c < C; c++) gap[i * C + c] /= weight[i];
      }
    }
    // The right-hand side: the edge's values, for the unknowns beside it; and, transparent,
    // where the target changes more than the source between two pixels, that change instead
    const f = new Float32Array(L.u.length);
    const transparent = mode === "transparent";
    const steps = [-1, 1, -w, w];
    for (let k = 0; k < L.list.length; k++) {
      const p = L.list[k];
      const x = (p % W) - 1;
      const y = ((p / W) | 0) - 1;
      const i = y * w + x;
      for (let s = 0; s < 4; s++) {
        const step = steps[s];
        if ((step === -1 && x === 0) || (step === 1 && x === w - 1) || (step === -w && y === 0) || (step === w && y === h - 1)) continue;
        const j = i + step;
        if (edge[j]) for (let c = 0; c < C; c++) f[p * C + c] += gap[j * C + c];
        if (!transparent) continue;
        let byTarget = 0;
        let bySource = 0;
        for (let c = 0; c < C; c++) {
          byTarget += Math.abs(T[i * C + c] - T[j * C + c]);
          bySource += Math.abs(S[i * C + c] - S[j * C + c]);
        }
        if (byTarget <= bySource) continue;
        for (let c = 0; c < C; c++) f[p * C + c] += T[i * C + c] - T[j * C + c] - (S[i * C + c] - S[j * C + c]);
      }
    }
    // A start close to the answer: the mean of the edge everywhere
    const mean = new Float64Array(C);
    let edges = 0;
    for (let i = 0; i < n; i++) {
      if (!edge[i]) continue;
      edges++;
      for (let c = 0; c < C; c++) mean[c] += gap[i * C + c];
    }
    const u = new Float32Array(L.u.length);
    if (edges) {
      for (let k = 0; k < L.list.length; k++) {
        const p = L.list[k];
        for (let c = 0; c < C; c++) u[p * C + c] = mean[c] / edges;
      }
    }
    T = null;
    edge = null;
    gap = null;
    weight = null;
    solve(L, u, f, progress);

    const out = new Uint8ClampedArray(target);
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      const p = at(i);
      if (opaque) {
        for (let c = 0; c < 3; c++) out[i * 4 + c] = S[i * 3 + c] + u[p * 3 + c];
        out[i * 4 + 3] = 255;
        continue;
      }
      const alpha = Math.max(0, Math.min(255, S[i * 4 + 3] + u[p * 4 + 3]));
      out[i * 4 + 3] = alpha;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = alpha > 0 ? ((S[i * 4 + c] + u[p * 4 + c]) * 255) / alpha : 0;
    }
    return out;
  };

  const api = { blend, DIFFUSION_RADIUS };
  root.TypeRPatchBlend = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  // As a worker: one job at a time, with its progress
  if (typeof WorkerGlobalScope !== "undefined" && root instanceof WorkerGlobalScope) {
    root.onmessage = ({ data }) => {
      const { id, payload } = data;
      let lastTold = 0;
      try {
        const result = blend(payload, (fraction) => {
          const now = Date.now();
          if (now - lastTold < 80) return;
          lastTold = now;
          root.postMessage({ id, progress: fraction });
        });
        root.postMessage({ id, result }, [result.buffer]);
      } catch (error) {
        root.postMessage({ id, error: String((error && error.message) || error) });
      }
    };
    root.postMessage({ ready: true });
  }
})(typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : globalThis);
