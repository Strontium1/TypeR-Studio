"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Worker } = require("node:worker_threads");
const { app, dialog, ipcMain } = require("electron");
const torch = require("./upscale-torch");
const cuda = require("./upscale-cuda");
const { download, isChecked } = require("./local-ai");

const release = "https://github.com/the-database/MangaJaNai/releases/download/";
const ort = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/";
const files = {
  runtime: { name: "ort.webgpu.bundle.min.mjs", size: 117732, sha256: "0730816731ce2cdfb06f273da065d4a1c7091eb9d1756a83b2916c8a89d015e2" },
  wasm: { name: "ort-wasm-simd-threaded.asyncify.wasm", size: 26781914, sha256: "39f9f0894d478800487ed9f7dbe92618498db320cf55c8e3d89adff8dce658da" },
  color: { name: "2x_IllustrationJaNai_V3denoise_SPAN_S_30k_fp16_1x3xHxW_dyn-HW_strong_fp16_op23.onnx", size: 851846, sha256: "cd0344ebae36281206827954b730e0f944ce961dbbe059a41a083014f3e7c03a" },
};
for (const [height, step, sha256] of [
  [1200, 70, "4dd1d4a17a7c91414b3c9ac3b1dc724c5d7fbaf413b457ca6fcdf3aa18a3241e"],
  [1300, 75, "fcb1e5a0b85796f412f55f17b2168f0217e6f8d2e62534b418fab8fdf31c240a"],
  [1400, 70, "22a72d1afde7005cafa36bbc7e337075ec4182385b1b51ffb0ddabcd51b2354a"],
  [1500, 90, "f9e153c5d485174870d6190a346bf8cfa2a3130d4fb2e71214879097f737d9df"],
  [1600, 90, "f06bb093a7c69517baf0b60c90a5fa7fbf2c93183e56d3829716e82534ccd78b"],
  [1920, 70, "3f9ef3c21c9bf0c44e6521a1f911d8b7ff7b47a72af0ab1012ef3ccc3042bcff"],
  [2048, 95, "fe45cce48c2d5d9538a5801ed4566b75cc8eaf9f6ce7fdfd10f9ba2cc5388a49"],
]) files[height] = { name: `2x_MangaJaNai_${height}p_V1_ESRGAN_${step}k.onnx`, size: 33838648, sha256 };

const packs = [
  { name: "mono.7z", url: release + "1.0.0/MangaJaNai_V1_ONNX.7z", size: 421712273,
    sha256: "2b94e2bcd7b51c097530ec68c48d04edf2bf03ddfc55c0fbf8a1c6fd0b85e616",
    models: Object.keys(files).filter(key => Number(key)).map(key => files[key]) },
  { name: "color.zip", url: release + "3.0.0/IllustrationJaNai_V3denoise_onnx.zip", size: 72377257,
    sha256: "86d393d5c55a7ac0df986cd42e79a0351ecf89b370752f79d4fd0a9cf3f2aa58", models: [files.color] },
  ...[files.runtime, files.wasm].map(file => ({ ...file, url: ort + file.name })),
];
const setting = () => path.join(app.getPath("userData"), "upscale-folder.json");
function folder() {
  let base = app.getPath("userData");
  if (fs.existsSync(setting())) base = JSON.parse(fs.readFileSync(setting(), "utf8"));
  return path.join(base, "TypeR-MangaJaNai");
}
const sum = list => list.reduce((total, item) => total + item.size, 0);
const names = [...new Set([...Object.values(files), ...packs].flatMap(({ name }) => [name, name + ".ok", name + ".part"]))];
// Only paths selected in a native dialog are registered. Keep the references in
// the private profile, never in the user-selected (possibly shared) model folder.
const libraryPath = () => path.join(app.getPath("userData"), "upscale-library.json");
function library() {
  return fs.existsSync(libraryPath()) ? JSON.parse(fs.readFileSync(libraryPath(), "utf8")) : [];
}
function saveLibrary(items) {
  const target = libraryPath();
  fs.writeFileSync(target + ".tmp", JSON.stringify(items), { mode: 0o600 });
  fs.renameSync(target + ".tmp", target);
}
async function addModels(paths, signal) {
  const items = library();
  const added = [];
  for (const file of paths) {
    if (!/\.(onnx|pth|safetensors)$/i.test(file)) throw Error("Model");
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || !stat.size || stat.size >= 2 ** 31) throw Error("Model · 2 GB");
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
    const id = hash.digest("hex");
    const item = { id, file, name: path.basename(file), size: stat.size };
    const index = items.findIndex(m => m.id === id);
    if (index < 0) items.push(item);
    else items[index] = item;
    added.push(id);
  }
  signal.throwIfAborted();
  saveLibrary(items);
  return added[0];
}
async function readModel(key, torchModel = false) {
  const item = library().find(m => m.id === key);
  if (!item || torchModel !== /\.(pth|safetensors)$/i.test(item.file) || (await fs.promises.stat(item.file)).size !== item.size) throw Error("Model");
  const data = await fs.promises.readFile(item.file);
  if (crypto.createHash("sha256").update(data).digest("hex") !== key) throw Error("SHA-256 · " + item.name);
  return data;
}
function status(dir, runtimeOnly = false) {
  const size = sum(Object.values(files).filter(f => !runtimeOnly || !f.name.endsWith(".onnx")));
  const pending = packs.filter(pack => !runtimeOnly || !pack.models).filter(pack => (pack.models || [pack]).some(file => !isChecked(path.join(dir, file.name), file)));
  const used = names.filter(name => !runtimeOnly || name.startsWith("ort")).reduce((total, name) => total + (fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.size || 0), 0);
  const disk = fs.statfsSync(fs.existsSync(dir) ? dir : path.dirname(dir));
  const peak = pending.length ? size + Math.max(...pending.map(pack => pack.models ? pack.size : 0)) : 0;
  return { dir, size, used, peak, free: disk.bavail * disk.bsize, download: sum(pending), ready: !pending.length };
}
function extract(directory, archive, names, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve("./upscale-extract"), { workerData: { directory, archive, names } });
    const cancel = () => worker.terminate();
    signal.addEventListener("abort", cancel, { once: true });
    worker.once("error", reject);
    worker.once("exit", code => {
      signal.removeEventListener("abort", cancel);
      if (code || signal.aborted) reject(Error(archive));
      else resolve();
    });
  });
}
async function verified(target, file) {
  const data = await fs.promises.readFile(target);
  if (crypto.createHash("sha256").update(data).digest("hex") !== file.sha256) {
    await fs.promises.rm(target + ".ok", { force: true });
    throw Error("SHA-256 · " + file.name);
  }
  return data;
}
async function install(dir, signal, tell, runtimeOnly = false) {
  const info = status(dir, runtimeOnly);
  if (info.peak > info.free + info.used) throw Error("ENOSPC");
  await fs.promises.mkdir(dir, { recursive: true });
  for (const name of ["", ...names]) {
    const stat = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || (name && stat.nlink > 1))) throw Error("ELOOP");
  }
  let done = 0, last = 0;
  for (const pack of packs) {
    if (runtimeOnly && pack.models) continue;
    signal.throwIfAborted();
    if ((pack.models || [pack]).every(file => isChecked(path.join(dir, file.name), file))) continue;
    const target = path.join(dir, pack.name);
    await download(pack, target, signal, bytes => {
      if (Date.now() - last < 100 && bytes !== pack.size) return;
      last = Date.now();
      tell({ loaded: done + bytes, total: info.download });
    });
    done += pack.size;
    if (!pack.models) continue;
    tell({ loaded: done, total: info.download, extracting: true });
    // The chosen drive may have changed since a previous, interrupted install.
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(target, { signal })) hash.update(chunk);
    if (hash.digest("hex") !== pack.sha256) {
      await fs.promises.rm(target + ".ok", { force: true });
      throw Error("SHA-256 · " + pack.name);
    }
    signal.throwIfAborted();
    await extract(dir, pack.name, pack.models.map(file => file.name), signal);
    for (const file of pack.models) {
      const model = path.join(dir, file.name);
      await verified(model, file);
      await fs.promises.writeFile(model + ".ok", file.sha256);
    }
    await fs.promises.unlink(target);
    await fs.promises.unlink(target + ".ok");
  }
}

function register({ fromEditor, window }) {
  let job, engine, gpu;
  const stop = () => { engine?.stop(); engine = null; };
  const cancel = () => { job?.abort(); stop(); };
  const describe = dir => ({ ...status(dir), runtime: status(dir, true), cuda: cuda.status(dir, gpu),
    torch: torch.status(dir, false), torchGpu: torch.status(dir, true),
    models: library().map(({ id, name, size }) => ({ id, name, size })) });
  ipcMain.on("upscale-stop", event => { if (fromEditor(event)) stop(); });
  app.on("render-process-gone", (_, contents) => {
    if (contents === window()?.webContents) cancel();
  });
  app.on("before-quit", cancel);
  ipcMain.on("upscale-cancel", event => { if (fromEditor(event)) cancel(); });
  ipcMain.handle("upscale", async (event, action, key) => {
    if (!fromEditor(event)) return null;
    const dir = folder();
    if (action === "status") {
      gpu = await cuda.detect();
      return describe(dir);
    }
    if (job) throw Error("EBUSY");
    if (action === "read" && typeof key === "string" && Object.hasOwn(files, key)) {
      return verified(path.join(dir, files[key].name), files[key]);
    }
    if (action === "model-read") return readModel(key);
    if (action === "cuda-tile") {
      if (!engine) throw Error("CUDA stopped");
      return engine.tile(key);
    }
    const tell = data => {
      if (!event.sender.isDestroyed()) event.sender.send("upscale-progress", data);
    };
    job = new AbortController();
    try {
      if (action === "cuda-load" || action === "trt-load") {
        if (typeof key !== "string" || !Object.hasOwn(files, key) || !files[key].name.endsWith(".onnx")) throw Error("Model");
        const bytes = await verified(path.join(dir, files[key].name), files[key]);
        job.signal.throwIfAborted();
        const tensor = action === "trt-load";
        if (engine && (engine.torch || engine.tensor !== tensor)) stop();
        engine ||= cuda.start(dir, gpu, tensor, tell);
        await engine.load(bytes);
        return true;
      }
      stop();
      if (action === "torch-load" || action === "torch-gpu-load") {
        const accelerated = action === "torch-gpu-load";
        if (accelerated && !gpu) throw Error("CUDA unavailable");
        const data = await readModel(key, true);
        const item = library().find(m => m.id === key);
        job.signal.throwIfAborted();
        engine = torch.start(dir, accelerated ? gpu : null, /\.safetensors$/i.test(item.file));
        return await engine.load(data);
      }
      if (action === "torch-install" || action === "torch-remove") {
        if (action === "torch-remove") await torch.remove(dir, key === true);
        else {
          if (key === true && !gpu) throw Error("CUDA unavailable");
          await torch.install(dir, key === true, job.signal, tell);
        }
      } else if (action === "model-add") {
        const pick = await dialog.showOpenDialog(window(), { properties: ["openFile", "multiSelections"],
          filters: [{ name: "ONNX, PyTorch, SafeTensors", extensions: ["onnx", "pth", "safetensors"] }] });
        const selected = pick.canceled ? null : await addModels(pick.filePaths, job.signal);
        return { ...describe(dir), selected };
      } else if (action === "model-remove") {
        saveLibrary(library().filter(m => m.id !== key));
      } else if (action === "choose") {
        const pick = await dialog.showOpenDialog(window(), { properties: ["openDirectory", "createDirectory"] });
        if (!pick.canceled) await fs.promises.writeFile(setting(), JSON.stringify(pick.filePaths[0]));
      } else if (action === "install" || action === "runtime") {
        await install(dir, job.signal, tell, action === "runtime");
      } else if (action === "cuda-install" || action === "trt-install") {
        gpu = await cuda.detect();
        job.signal.throwIfAborted();
        await cuda.install(dir, gpu, job.signal, tell, action === "trt-install");
      } else if (action === "cuda-remove" || action === "trt-remove") {
        await cuda.remove(dir, action === "trt-remove");
      } else if (action === "remove" && !fs.lstatSync(dir).isSymbolicLink()) {
        for (const name of names) await fs.promises.rm(path.join(dir, name), { force: true });
      }
      return describe(folder());
    } finally { job = null; }
  });
}
module.exports = { register, status, install, files };
