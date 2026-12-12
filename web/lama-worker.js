// Generative Fill on this device: LaMa Manga, a LaMa inpainting model trained again on manga and
// anime pages (mayocream/lama-manga, here in its ONNX form), run by ONNX Runtime Web, on the
// graphics card through WebGPU when there is one, on the processor otherwise. No key, no prompt:
// it redraws what is under the mask from what surrounds it.
//
// The model (207 MB) and the runtime (27 MB) are downloaded the first time, checked against their
// SHA-256, and kept in the browser's Cache Storage: from then on it works offline.
//
// Messages in: { id, image: ArrayBuffer (RGBA, SIZE × SIZE), mask: ArrayBuffer (one byte a pixel,
// 1 where to draw) }. Out: { id, progress: { phase, loaded, total } }, then { id, image } (RGBA)
// or { id, error: { kind, message } }. { id, task: "download" } only fetches the files, ahead of
// the first fill. Load warms up the session, release frees it, remove deletes the files.

"use strict";

const SIZE = 512;
importScripts("lama-files.js");
const { cache: CACHE, files: FILES } = self.TypeRLamaFiles;

class LamaError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.kind = kind;
  }
}

const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
const openCache = async () => {
  try {
    return await caches.open(CACHE);
  } catch (error) {
    // A private window may refuse it: the files then come from the network each time
    return null;
  }
};

// A file, from the cache or else downloaded, checked, and kept. `onBytes(loaded)` follows it.
const fetchFile = async (file, onBytes) => {
  const cache = await openCache();
  if (cache) {
    const held = await cache.match(file.url);
    if (held) {
      const buffer = await held.arrayBuffer();
      if (buffer.byteLength === file.size) {
        onBytes(file.size);
        return buffer;
      }
      await cache.delete(file.url);
    }
  }
  let response;
  try {
    response = await fetch(file.url, { cache: "no-store" });
  } catch (error) {
    throw new LamaError("download", String((error && error.message) || error));
  }
  if (!response.ok || !response.body) throw new LamaError("download", `HTTP ${response.status}`);
  const bytes = new Uint8Array(file.size);
  const reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch (error) {
      throw new LamaError("download", String((error && error.message) || error));
    }
    if (step.done) break;
    if (loaded + step.value.length > file.size) throw new LamaError("download", "The file is bigger than expected.");
    bytes.set(step.value, loaded);
    loaded += step.value.length;
    onBytes(loaded);
  }
  if (loaded !== file.size) throw new LamaError("download", "The download stopped before the end.");
  if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== file.sha256) throw new LamaError("download", "The file downloaded isn't the one expected.");
  if (cache) {
    try {
      await cache.put(file.url, new Response(bytes, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(file.size) } }));
    } catch (error) {
      // No room left: it works this time, and downloads again next time
    }
  }
  return bytes.buffer;
};

// Everything at once, its progress as one: { phase: "download", loaded, total }
let progressOf = () => {};
let loading = null;
const fetchAll = () => {
  const total = FILES.model.size + FILES.wasm.size + FILES.runtime.size;
  const done = { model: 0, wasm: 0, runtime: 0 };
  let shown = 0;
  const tell = (name) => (loaded) => {
    done[name] = loaded;
    const sum = done.model + done.wasm + done.runtime;
    // Not on every chunk: a few hundred messages for the whole download
    if (sum === total || sum - shown > total / 400) {
      shown = sum;
      progressOf({ phase: "download", loaded: sum, total });
    }
  };
  return Promise.all([fetchFile(FILES.model, tell("model")), fetchFile(FILES.wasm, tell("wasm")), fetchFile(FILES.runtime, tell("runtime"))]);
};
const release = async () => {
  const current = loading;
  loading = null;
  if (current) await (await current).session.release();
};
// Deleting files is a separate task. Unloading leaves the cache intact.
const removeAll = async () => {
  await release();
  const cache = await openCache();
  if (cache) await Promise.all(Object.values(FILES).map((file) => cache.delete(file.url)));
};
const load = () => {
  if (loading) return loading;
  loading = (async () => {
    const [model, wasm, runtime] = await fetchAll();
    progressOf({ phase: "start" });
    const script = URL.createObjectURL(new Blob([runtime], { type: "text/javascript" }));
    let ort;
    try {
      ort = await import(script);
    } finally {
      URL.revokeObjectURL(script);
    }
    ort.env.wasm.wasmBinary = wasm;
    ort.env.logLevel = "error";
    if (!self.crossOriginIsolated) ort.env.wasm.numThreads = 1;
    let session = null;
    let device = "wasm";
    const gpu = self.navigator && self.navigator.gpu;
    if (gpu) {
      try {
        if (await gpu.requestAdapter()) {
          session = await ort.InferenceSession.create(model, { executionProviders: ["webgpu"], graphOptimizationLevel: "all" });
          device = "webgpu";
          const active = loading;
          const gpuDevice = ort.env.webgpu?.device;
          gpuDevice?.lost?.then((info) => {
            if (loading === active) self.postMessage({ lost: info.message || "GPU device lost." });
          });
        }
      } catch (error) {
        console.warn("TypeR web: LaMa Manga can't use the graphics card, it runs on the processor", error);
        session = null;
      }
    }
    if (!session) session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    progressOf({ phase: "engine", device });
    return { ort, session, device };
  })();
  // A failed download is tried again on the next generation
  loading.catch(() => { loading = null; });
  return loading;
};

// One at a time: the graphics card has one model, and a second run would only wait for it
let queue = Promise.resolve();
const run = async ({ image, mask }) => {
  const { ort, session, device } = await load();
  const rgba = new Uint8ClampedArray(image);
  const hole = new Uint8Array(mask);
  const plane = SIZE * SIZE;
  const pixels = new Float32Array(plane * 3);
  const holes = new Float32Array(plane);
  for (let i = 0; i < plane; i++) {
    pixels[i] = rgba[i * 4] / 255;
    pixels[plane + i] = rgba[i * 4 + 1] / 255;
    pixels[plane * 2 + i] = rgba[i * 4 + 2] / 255;
    holes[i] = hole[i] ? 1 : 0;
  }
  const feeds = {
    image: new ort.Tensor("float32", pixels, [1, 3, SIZE, SIZE]),
    mask: new ort.Tensor("float32", holes, [1, 1, SIZE, SIZE]),
  };
  const started = Date.now();
  let results;
  try {
    results = await session.run(feeds);
    const output = results[session.outputNames[0]];
    const data = output.data instanceof Float32Array ? output.data : await output.getData();
    // Outside the mask, the page as it was, to the bit
    const out = new Uint8ClampedArray(plane * 4);
    for (let i = 0; i < plane; i++) {
      if (hole[i]) {
        out[i * 4] = Math.round(data[i] * 255);
        out[i * 4 + 1] = Math.round(data[plane + i] * 255);
        out[i * 4 + 2] = Math.round(data[plane * 2 + i] * 255);
      } else {
        out[i * 4] = rgba[i * 4];
        out[i * 4 + 1] = rgba[i * 4 + 1];
        out[i * 4 + 2] = rgba[i * 4 + 2];
      }
      out[i * 4 + 3] = 255;
    }
    return { image: out.buffer, device, ms: Date.now() - started };
  } finally {
    for (const tensor of [...Object.values(feeds), ...Object.values(results || {})]) tensor.dispose?.();
  }
};

const warm = async () => {
  const image = new Uint8ClampedArray(SIZE * SIZE * 4).fill(255);
  const mask = new Uint8Array(SIZE * SIZE);
  for (let y = 240; y < 272; y++) mask.fill(1, y * SIZE + 240, y * SIZE + 272);
  const { device } = await run({ image: image.buffer, mask: mask.buffer });
  return device;
};

self.onmessage = (event) => {
  const { id, task, image, mask } = event.data || {};
  if (task ? !["download", "remove", "load", "release"].includes(task) : !image || !mask) return;
  const job = queue.then(async () => {
    progressOf = (progress) => self.postMessage({ id, progress });
    try {
      if (task) {
        let device;
        if (task === "load") device = await warm();
        else if (task === "release") await release();
        else if (task === "download") await fetchAll();
        else await removeAll();
        self.postMessage({ id, done: true, device });
        return;
      }
      const done = await run({ image, mask });
      self.postMessage({ id, image: done.image, device: done.device, ms: done.ms }, [done.image]);
    } catch (error) {
      console.warn("TypeR web: LaMa Manga failed", error);
      self.postMessage({ id, error: { kind: (error && error.kind) || "other", message: String((error && error.message) || error) } });
    }
  });
  queue = job.catch(() => {});
};
