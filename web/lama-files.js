// Keep the worker and the editor's offline availability check on the same versions.
"use strict";
(() => {
  const CACHE = "typer-models-1";
  const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/";
  const FILES = {
    model: {
      url: "https://huggingface.co/mayocream/lama-manga-onnx/resolve/b55497aadbfcb9740e1ed16f008268d71b4f3f79/lama-manga.onnx",
      sha256: "4512adab295ee5a5e02ccd1bdf8d45dccbac88309d9cff1532ffd5de876f02a4",
      size: 207482644,
    },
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
  self.TypeRLamaFiles = { cache: CACHE, files: FILES };
})();
