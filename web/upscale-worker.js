// Distribute padding evenly: one input shape per page, with the same 24 px of
// context on each side. Multiples of 16 preserve the 2x model's pixel phase.
"use strict";
const BORDER = 24, GPU_STEP = 400, SMALL_STEP = 144;
let gpuStep = GPU_STEP;
let scale = 2, custom = null;
function grid(width, height, limit) {
  const step = length => 16 * Math.ceil(length / Math.ceil(length / limit) / 16);
  const border = custom?.border ?? BORDER;
  const dx = custom?.width ? custom.width - 2 * border : step(width);
  const dy = custom?.height ? custom.height - 2 * border : step(height);
  const w = dx + 2 * border, h = dy + 2 * border;
  const count = Math.ceil(width / dx) * Math.ceil(height / dy);
  return { dx, dy, w, h, border, count, work: w * h * count };
}
let ort, session, model, device;

async function init({ wasm, runtime }) {
  const script = URL.createObjectURL(new Blob([runtime], { type: "text/javascript" }));
  try { ort = await import(script); } finally { URL.revokeObjectURL(script); }
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";
}
async function load(bytes, imported) {
  native = false;
  scale = 2;
  custom = null;
  if (session) await session.release();
  session = null;
  // The pinned exports use identical symbolic height/width for input and 2x output.
  // Distinguish the input dimensions without changing protobuf lengths or the weights.
  const shape = "\x12\x06height\n\x07\x12\x05width";
  const input = "\n\x05input\x12!\n\x1f\x08\x0a\x12\x1b\n\x02\x08\x01\n\x02\x08\x03\n\x08";
  // Graph inputs follow the initializers, near EOF in all eight verified models.
  const tail = bytes.subarray(-128 * 1024);
  const index = new TextDecoder("latin1").decode(tail).indexOf(input + shape);
  if (index < 0 && !imported) throw Error("ONNX input");
  if (index >= 0) {
    tail[index + input.length + shape.indexOf("height")] = "H".charCodeAt(0);
    tail[index + input.length + shape.indexOf("width")] = "W".charCodeAt(0);
  }
  model = bytes;
  if (self.navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (adapter && (imported || adapter.features.has("shader-f16"))) {
        session = await ort.InferenceSession.create(model, { executionProviders: ["webgpu"] });
        device = "WebGPU";
      }
    } catch (e) { console.warn(e); }
  }
  if (!session) await cpu();
  if (imported) {
    try { await inspect(); }
    catch (error) {
      if (device !== "WebGPU") throw error;
      await cpu();
      await inspect();
    }
    return { scale, ...custom };
  }
}
async function cpu() {
  if (session) await session.release().catch(() => {});
  session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  device = "CPU";
}
// Probe an actual tile. Many ONNX exporters leave output sizes symbolic.
async function inspect() {
  const [input] = session.inputMetadata;
  const [output] = session.outputMetadata;
  const valid = t => t?.isTensor && t.shape.length === 4 && ["float16", "float32"].includes(t.type);
  if (session.inputNames.length !== 1 || session.outputNames.length !== 1 || !valid(input) || !valid(output)) throw Error("ONNX I/O");
  // ORT Web reports anonymous dynamic dimensions as unsigned -1.
  const dim = n => Number.isInteger(n) && n > 0 && n !== 0xffffffff ? n : 0;
  const [batch, first, middle, last] = input.shape.map(dim);
  const nhwc = ![1, 3, 4].includes(first) && [1, 3, 4].includes(last);
  const channels = (nhwc ? last : first) || 3;
  const width = nhwc ? middle : last, height = nhwc ? first : middle;
  if (batch > 1 || ![1, 3, 4].includes(channels) || [width, height].some(n => n && (n < 8 || n > 2048))) throw Error("ONNX shape " + JSON.stringify(input));
  const border = Math.min(BORDER, Math.floor(Math.min(width || 128, height || 128) / 4));
  custom = { width, height, channels, nhwc, type: input.type, border };
  const w = width || 64, h = height || 64;
  const result = await runModel(allocate(w * h), w, h);
  const [n, a, b, d] = result.dims;
  const interleaved = [1, 3, 4].includes(d);
  const colors = interleaved ? d : a;
  const factor = (interleaved ? b : d) / w;
  if (result.dims.length !== 4 || n !== 1 || ![1, 3, 4].includes(colors) ||
      !Number.isInteger(factor) || factor < 1 || factor > 8 || (interleaved ? a : b) !== h * factor) throw Error("ONNX scale");
  Object.assign(custom, { colors, interleaved });
  scale = factor;
}
function allocate(plane) {
  const ArrayType = custom?.type === "float32" ? Float32Array : Float16Array;
  return new ArrayType(plane * (custom?.channels || 3));
}
async function runModel(pixels, w, h) {
  const c = custom?.channels || 3;
  const shape = custom?.nhwc ? [1, h, w, c] : [1, c, h, w];
  const input = new ort.Tensor(custom?.type || "float16", pixels, shape);
  const out = await session.run({ [session.inputNames[0]]: input });
  return out[session.outputNames[0]];
}
// Keep preprocessing, tile overlap, alpha and PNG encoding identical on every backend.
let reply, native = false;
async function infer(pixels, w, h) {
  if (device === "CUDA" || native) {
    const bytes = await new Promise((resolve, reject) => {
      reply = data => data.error ? reject(Error(data.error)) : resolve(data.bytes);
      postMessage({ tile: { width: w, height: h, bytes: new Uint8Array(pixels.buffer) } });
    });
    if (bytes.byteLength !== w * h * 6 * scale ** 2) throw Error("CUDA output");
    return new Float16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  }
  const { data, dims, type } = await runModel(pixels, w, h);
  const colors = custom?.colors || 3;
  const expected = custom?.interleaved ? [1, h * scale, w * scale, colors] : [1, colors, h * scale, w * scale];
  if (dims.join() !== expected.join()) throw Error("ONNX output");
  return type === "float32" ? data : new Float16Array(data.buffer, data.byteOffset, data.length);
}
function classify(bitmap) {
  const { width, height } = bitmap;
  const ctx = new OffscreenCanvas(128, 128).getContext("2d");
  ctx.drawImage(bitmap, 0, 0, 128, 128);
  const { data } = ctx.getImageData(0, 0, 128, 128);
  let color = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (data[i + 3] && Math.max(r, g, b) - Math.min(r, g, b) > 12) color++;
  }
  const heights = [1200, 1300, 1400, 1500, 1600, 1920, 2048];
  const nearest = heights.reduce((a, b) => Math.abs(height - b) < Math.abs(height - a) ? b : a);
  return { width, height, key: color > 32 ? "color" : String(nearest), work: grid(width, height, GPU_STEP).work };
}
// Reflect the page at its boundaries. Discard the halo so neighbouring tiles share context.
function mirror(i, size) {
  const t = Math.abs(i) % (2 * size);
  return t < size ? t : 2 * size - t - 1;
}
async function upscale(bitmap, mono, target = scale) {
  const { width, height } = bitmap;
  const largest = Math.max(scale, target);
  if (width * height * largest ** 2 > 240000000 || Math.max(width, height) * largest > 32767) throw Error(width + " × " + height);
  const src = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  src.drawImage(bitmap, 0, 0);
  bitmap.close();
  const out = new OffscreenCanvas(width * scale, height * scale);
  const ctx = out.getContext("2d");
  if (!ctx) throw Error(width + " × " + height);
  // Retry only inference failures, first with less GPU memory, then on CPU.
  // Reuse the canvases so retrying does not duplicate a full page.
  for (;;) {
    const limit = device === "CPU" ? SMALL_STEP : native || scale > 2 ? Math.min(gpuStep, 208) : gpuStep;
    const layout = grid(width, height, limit);
    const success = await draw(src, ctx, mono, layout);
    if (success) {
      if (target === scale) return out.convertToBlob({ type: "image/png" });
      // Resize the assembled page once, avoiding discontinuities between tiles.
      const resized = new OffscreenCanvas(Math.round(width * target), Math.round(height * target));
      const dest = resized.getContext("2d");
      dest.imageSmoothingQuality = "high";
      dest.drawImage(out, 0, 0, resized.width, resized.height);
      out.width = 0;
      return resized.convertToBlob({ type: "image/png" });
    }
    if (gpuStep > SMALL_STEP && Math.max(layout.dx, layout.dy) > SMALL_STEP) gpuStep = SMALL_STEP;
    else await cpu();
  }
}
async function draw(src, ctx, mono, { dx, dy, w, h, border, count }) {
  const { width, height } = src.canvas;
  const plane = w * h;
  const pixels = allocate(plane);
  const channels = custom?.channels || 3, colors = custom?.colors || 3;
  const stride = custom?.interleaved ? 1 : plane * scale * scale;
  let done = 0;
  for (let y = 0; y < height; y += dy) {
    // Shift the final strip up: reflected rows below the page may reach
    // above y - border when very few rows remain.
    const top = Math.max(0, Math.min(height - h, y - border));
    const strip = src.getImageData(0, top, width, Math.min(h, height)).data;
    for (let x = 0; x < width; x += dx) {
      for (let j = 0; j < h; j++) {
        const row = (mirror(y + j - border, height) - top) * width;
        for (let i = 0; i < w; i++) {
          const index = (row + mirror(x + i - border, width)) * 4;
          const p = j * w + i;
          if (channels === 1) pixels[p] = (0.299 * strip[index] + 0.587 * strip[index+1] + 0.114 * strip[index+2]) / 255;
          else for (let c = 0; c < channels; c++) pixels[custom?.nhwc ? p * channels + c : p + plane * c] = strip[index + c] / 255;
        }
      }
      let result;
      try { result = await infer(pixels, w, h); }
      catch (error) {
        if (device !== "WebGPU") throw error;
        console.warn(error);
        return false;
      }
      const tile = ctx.createImageData(scale * Math.min(dx, width - x), scale * Math.min(dy, height - y));
      for (let j = 0; j < tile.height; j++) {
        for (let i = 0; i < tile.width; i++) {
          const offset = (j + scale * border) * scale * w + i + scale * border;
          const p = custom?.interleaved ? offset * colors : offset;
          const k = 4 * (j * tile.width + i);
          const r = result[p], g = colors === 1 ? r : result[p + stride], b = colors === 1 ? r : result[p + 2 * stride];
          const gray = (r + g + b) / 3;
          tile.data[k] = 255 * (mono ? gray : r);
          tile.data[k + 1] = 255 * (mono ? gray : g);
          tile.data[k + 2] = 255 * (mono ? gray : b);
          tile.data[k + 3] = colors === 4 ? 255 * result[p + 3 * stride] :
            strip[4 * ((y - top + Math.floor(j / scale)) * width + x + Math.floor(i / scale)) + 3];
        }
      }
      ctx.putImageData(tile, scale * x, scale * y);
      postMessage({ done: ++done, count, device });
    }
  }
  return true;
}
self.onmessage = async ({ data }) => {
  try {
    let value;
    if (data.cudaReply) { reply(data); reply = null; return; }
    if (data.native) {
      native = true;
      scale = data.native.scale;
      device = data.native.device;
    } else if (data.cuda) device = "CUDA";
    else if (data.runtime) await init(data);
    else if (data.model) value = await load(data.model, data.imported);
    else {
      const bitmap = await createImageBitmap(data.file);
      try { value = data.scan ? classify(bitmap) : await upscale(bitmap, data.mono, data.target); }
      finally { bitmap.close(); }
    }
    postMessage({ value });
  } catch (e) { postMessage({ error: String(e.message || e) }); }
};
