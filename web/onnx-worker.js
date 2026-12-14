// Shared by the LaMa and text detection workers. Each supplies its own MODEL before importing.
"use strict";

const CACHE = "typer-models-1";
const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/";
const FILES = {
  model: MODEL,
  wasm: {
    url: `${ORT}ort-wasm-simd-threaded.asyncify.wasm`,
    sha256: "39f9f0894d478800487ed9f7dbe92618498db320cf55c8e3d89adff8dce658da",
    size: 26781914,
  },
  runtime: {
    url: `${ORT}ort.webgpu.bundle.min.mjs`,
    sha256: "0730816731ce2cdfb06f273da065d4a1c7091eb9d1756a83b2916c8a89d015e2",
    size: 117732,
  },
};

class ModelError extends Error {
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
    throw new ModelError("download", String((error && error.message) || error));
  }
  if (!response.ok || !response.body) throw new ModelError("download", `HTTP ${response.status}`);
  const bytes = new Uint8Array(file.size);
  const reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch (error) {
      throw new ModelError("download", String((error && error.message) || error));
    }
    if (step.done) break;
    if (loaded + step.value.length > file.size) throw new ModelError("download", "The file is bigger than expected.");
    bytes.set(step.value, loaded);
    loaded += step.value.length;
    onBytes(loaded);
  }
  if (loaded !== file.size) throw new ModelError("download", "The download stopped before the end.");
  if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== file.sha256) throw new ModelError("download", "The file downloaded isn't the one expected.");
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
// The files let go: the next request downloads them again
const removeAll = async () => {
  loading = null;
  const cache = await openCache();
  if (cache) await Promise.all(Object.values(FILES).map((file) => cache.delete(file.url)));
};
const load = (forceCPU = false) => {
  if (loading && !forceCPU) return loading;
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
    if (gpu && !forceCPU) {
      try {
        if (await gpu.requestAdapter()) {
          session = await ort.InferenceSession.create(model, { executionProviders: ["webgpu"], graphOptimizationLevel: "all" });
          device = "webgpu";
        }
      } catch (error) {
        console.warn("TypeR web: ONNX can't use the graphics card, it runs on the processor", error);
        session = null;
      }
    }
    if (!session) session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return { ort, session, device };
  })();
  // A failed download is tried again on the next request
  loading.catch(() => { loading = null; });
  return loading;
};
