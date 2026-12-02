// Inference with the pinned dmMaze Comic Text Detector ONNX export.
// Inputs are RGB, normalized to [0, 1]. Whole pages are padded at the bottom and right.
const SIZE = 1024;
const ASSETS = new URL("./local-text-assets/", self.location.href);
let engine;

async function load() {
  let ort;
  try {
    ort = await import(new URL("ort.webgpu.min.mjs", ASSETS).href);
  } catch (error) {
    throw new Error("Couldn't load the local text detector runtime.", { cause: error });
  }
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = ASSETS.href;
  const response = await fetch(new URL("comictextdetector.pt.onnx", ASSETS), { cache: "no-store" }).catch(() => null);
  if (!response?.ok) throw new Error("Couldn't read the local Comic Text Detector model.");
  const model = new Uint8Array(await response.arrayBuffer());
  const cpu = () => ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  let session;
  let device = "CPU";
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (adapter && !adapter.info?.isFallbackAdapter) {
        ort.env.webgpu.adapter = adapter;
        session = await ort.InferenceSession.create(model, { executionProviders: ["webgpu", "wasm"] });
        device = "WebGPU";
      }
    } catch (error) {
      console.warn("TypeR: local text detection will use the CPU", error);
    }
  }
  session ||= await cpu();
  return {
    async segment(rgb) {
      const input = new ort.Tensor("float32", rgb, [1, 3, SIZE, SIZE]);
      try {
        let result;
        try {
          result = await session.run({ images: input }, ["seg", "det"]);
        } catch (error) {
          if (device === "CPU") throw error;
          console.warn("TypeR: retrying local text detection on the CPU", error);
          await session.release().catch(() => {});
          session = await cpu();
          device = "CPU";
          result = await session.run({ images: input }, ["seg", "det"]);
        }
        return { seg: result.seg, det: result.det, device };
      } finally {
        input.dispose();
      }
    },
  };
}

function modelInput(canvas, source, { x, y, width, height }, referenceSize) {
  const fit = SIZE / Math.max(width, height);
  // Small selections would make the letters much larger than they were on the page.
  // Allow some enlargement relative to whole-page inference, and center the rest on white.
  const scale = referenceSize > 0 ? Math.min(fit, 1, 1.45 * SIZE / referenceSize) : fit;
  const columns = Math.max(1, Math.round(width * scale));
  const rows = Math.max(1, Math.round(height * scale));
  const padded = scale < fit;
  const offsetX = padded ? Math.floor((SIZE - columns) / 2) : 0;
  const offsetY = padded ? Math.floor((SIZE - rows) / 2) : 0;
  const readWidth = padded ? SIZE : columns;
  const readHeight = padded ? SIZE : rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, readWidth, readHeight);
  ctx.drawImage(source, x, y, width, height, offsetX, offsetY, columns, rows);
  const rgba = ctx.getImageData(0, 0, readWidth, readHeight).data;
  const plane = SIZE * SIZE;
  const rgb = new Float32Array(3 * plane);
  for (let row = 0; row < readHeight; row++) {
    for (let col = 0; col < readWidth; col++) {
      const input = (row * readWidth + col) * 4;
      const output = row * SIZE + col;
      rgb[output] = rgba[input] / 255;
      rgb[output + plane] = rgba[input + 1] / 255;
      rgb[output + 2 * plane] = rgba[input + 2] / 255;
    }
  }
  return { rgb, columns, rows, offsetX, offsetY, readWidth, readHeight };
}

// The first plane of `det` scores the centers of text lines. Use their local
// thickness to allow for full-size glyphs, punctuation and parallel ruby.
// Only clear unsupported segmentation: the support window is never selected.
function validateLines(values, lines, columns, rows) {
  const seen = new Uint8Array(SIZE * rows);
  const queue = new Int32Array(columns * rows);
  const stride = SIZE + 1;
  const support = new Int32Array(stride * (rows + 1));
  function collect(map, threshold, accept) {
    seen.fill(0);
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
      const start = y * SIZE + x;
      if (seen[start] || map[start] < threshold) continue;
      let tail = 1, left = x, right = x, top = y, bottom = y, peak = 0;
      queue[0] = start;
      seen[start] = 1;
      const visit = i => {
        if (!seen[i] && map[i] >= threshold) { seen[i] = 1; queue[tail++] = i; }
      };
      for (let head = 0; head < tail; head++) {
        const i = queue[head], col = i % SIZE, row = (i - col) / SIZE;
        left = Math.min(left, col); right = Math.max(right, col);
        top = Math.min(top, row); bottom = Math.max(bottom, row);
        peak = Math.max(peak, map[i]);
        if (col > 0) visit(i - 1);
        if (col + 1 < columns) visit(i + 1);
        if (row > 0) visit(i - SIZE);
        if (row + 1 < rows) visit(i + SIZE);
      }
      const pad = accept(tail, right - left + 1, bottom - top + 1, peak);
      if (!pad) continue;
      // Difference array: expand around the actual line, even for slanted SFX.
      for (let j = 0; j < tail; j++) {
        const col = queue[j] % SIZE, row = (queue[j] - col) / SIZE;
        const l = Math.max(0, col - pad), r = Math.min(columns, col + pad + 1);
        const t = Math.max(0, row - pad) * stride, b = Math.min(rows, row + pad + 1) * stride;
        support[t + l]++; support[t + r]--; support[b + l]--; support[b + r]++;
      }
    }
  }
  collect(lines, 0.35, (count, w, h, peak) => count >= 4 && peak >= 0.65 &&
    Math.max(3, Math.ceil(2.5 * count / Math.max(w, h))));
  // Display lettering can be too stylized for the line head. Retain a substantial
  // connected glyph and nearby marks, but not thin motion lines or tiny specks.
  // All measurements are on the fixed model grid, not document pixels.
  collect(values, 0.5, (count, w, h, peak) => count >= 600 && peak >= 0.9 &&
    count / Math.max(w, h) >= 9 && Math.min(32, Math.ceil(Math.min(w, h) * 0.6)));
  for (let y = 0; y < rows; y++) {
    let sum = 0;
    for (let x = 0; x < columns; x++) {
      const i = y * stride + x;
      sum += support[i];
      support[i] = sum + (y ? support[i - stride] : 0);
      if (!support[i]) values[y * SIZE + x] = 0;
    }
  }
}

// Undo the letterboxing and threshold the bilinearly resampled segmentation.
function addMask(mask, stride, region, values, input, threshold) {
  const { x, y, width, height } = region;
  const { columns, rows, offsetX, offsetY } = input;
  const left = new Uint16Array(width);
  const weight = new Float32Array(width);
  for (let col = 0; col < width; col++) {
    const u = Math.max(0, Math.min(columns - 1, (col + 0.5) * columns / width - 0.5));
    left[col] = Math.floor(u);
    weight[col] = u - left[col];
  }
  for (let row = 0; row < height; row++) {
    const v = Math.max(0, Math.min(rows - 1, (row + 0.5) * rows / height - 0.5));
    const y0 = Math.floor(v);
    const mix = v - y0;
    const top = (offsetY + y0) * SIZE + offsetX;
    const bottom = (offsetY + Math.min(y0 + 1, rows - 1)) * SIZE + offsetX;
    const out = (y + row) * stride + x;
    for (let col = 0; col < width; col++) {
      const x0 = left[col];
      const x1 = Math.min(x0 + 1, columns - 1);
      const a = values[top + x0] + (values[top + x1] - values[top + x0]) * weight[col];
      const b = values[bottom + x0] + (values[bottom + x1] - values[bottom + x0]) * weight[col];
      if (a + (b - a) * mix >= threshold) mask[out + col] = 1;
    }
  }
}

self.onmessage = async ({ data: { rgba, width, height, confidence, referenceSize } }) => {
  try {
    engine ||= load();
    const { segment } = await engine;
    const start = performance.now();
    const source = await createImageBitmap(new ImageData(new Uint8ClampedArray(rgba), width, height));
    try {
      const canvas = new OffscreenCanvas(SIZE, SIZE);
      const mask = new Uint8Array(width * height);
      const region = { x: 0, y: 0, width, height };
      const input = modelInput(canvas, source, region, referenceSize);
      const { seg, det, device } = await segment(input.rgb);
      try {
        validateLines(seg.data, det.data, input.readWidth, input.readHeight);
        addMask(mask, width, region, seg.data, input, confidence);
      } finally {
        seg.dispose();
        det.dispose();
      }
      self.postMessage({ mask: mask.buffer, device, seconds: (performance.now() - start) / 1000 }, [mask.buffer]);
    } finally {
      source.close();
    }
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
