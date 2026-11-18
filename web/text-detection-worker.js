// Inference with the pinned dmMaze Comic Text Detector ONNX export.
// Inputs are RGB, normalized to [0, 1], and padded at the bottom and right.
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
          result = await session.run({ images: input }, ["seg"]);
        } catch (error) {
          if (device === "CPU") throw error;
          console.warn("TypeR: retrying local text detection on the CPU", error);
          await session.release().catch(() => {});
          session = await cpu();
          device = "CPU";
          result = await session.run({ images: input }, ["seg"]);
        }
        return { seg: result.seg, device };
      } finally {
        input.dispose();
      }
    },
  };
}

function modelInput(canvas, source, { x, y, width, height }) {
  const scale = SIZE / Math.max(width, height);
  const columns = Math.max(1, Math.round(width * scale));
  const rows = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, columns, rows);
  ctx.drawImage(source, x, y, width, height, 0, 0, columns, rows);
  const rgba = ctx.getImageData(0, 0, columns, rows).data;
  const plane = SIZE * SIZE;
  const rgb = new Float32Array(3 * plane);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const input = (row * columns + col) * 4;
      const output = row * SIZE + col;
      rgb[output] = rgba[input] / 255;
      rgb[output + plane] = rgba[input + 1] / 255;
      rgb[output + 2 * plane] = rgba[input + 2] / 255;
    }
  }
  return { rgb, columns, rows };
}

// Undo the letterboxing and threshold the bilinearly resampled segmentation.
function addMask(mask, stride, region, values, columns, rows, threshold) {
  const { x, y, width, height } = region;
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
    const top = y0 * SIZE;
    const bottom = Math.min(y0 + 1, rows - 1) * SIZE;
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

self.onmessage = async ({ data: { rgba, width, height, confidence } }) => {
  try {
    engine ||= load();
    const { segment } = await engine;
    const start = performance.now();
    const source = await createImageBitmap(new ImageData(new Uint8ClampedArray(rgba), width, height));
    try {
      const canvas = new OffscreenCanvas(SIZE, SIZE);
      const mask = new Uint8Array(width * height);
      const region = { x: 0, y: 0, width, height };
      const { rgb, columns, rows } = modelInput(canvas, source, region);
      const { seg, device } = await segment(rgb);
      try {
        addMask(mask, width, region, seg.data, columns, rows, confidence);
      } finally {
        seg.dispose();
      }
      self.postMessage({ mask: mask.buffer, device, seconds: (performance.now() - start) / 1000 }, [mask.buffer]);
    } finally {
      source.close();
    }
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
