// Generative Fill on this computer with FLUX (FLUX.2 Klein 4B, FLUX 3 Klein): what a browser can't
// run. stable-diffusion.cpp's server draws the selection again, its weights in RAM or on the
// graphics card, and nothing leaves the computer.
//
// Nothing is here until someone picks one of these models: the engine (30 to 40 MB) and the
// model's files (about 6 GB) are downloaded then, from fixed addresses, and checked against their
// SHA-256. The page only names a model: it can't choose what is downloaded nor what is run, so an
// update of the site can do no more here than in a browser. Removing a model frees its files.

const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn, execFile } = require("child_process");
const guard = require("./local-engine-guard");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { app, nativeImage } = require("electron");

const RELEASES = "https://github.com/leejet/stable-diffusion.cpp/releases/download/";
const ENGINES = {
  // Universal (Apple silicon and Intel), built for macOS 26 and later
  darwin: { url: `${RELEASES}master-1056-9234ad8/sd-master-9234ad8-bin-Darwin-macOS-26.7.2-arm64.zip`, sha256: "a7c38d68b8a493fb46e35b353c789de7df406c18628ab72b73e4be0cf19b831d", size: 37890774, server: "sd-server" },
  // Vulkan: NVIDIA, AMD and Intel graphics cards alike, the processor otherwise. No older than
  // master-1060: before it, FLUX's large operations went to the processor on Intel and AMD
  // cards, about six times slower (stable-diffusion.cpp #2291)
  win32: { url: `${RELEASES}master-1060-0b3b98d/sd-master-0b3b98d-bin-win-vulkan-x64.zip`, sha256: "187644dc23cb391921196502291515d84f2fd8956468268b340410d42bd38265", size: 29941980, server: "sd-server.exe" },
};
const HF = "https://huggingface.co/";
const FILES = {
  vae: { name: "flux2-vae.safetensors", url: `${HF}unsloth/FLUX.2-VAE/resolve/bda21a63a9d498e7e718221c75f0a7fed443369f/split_files/vae/flux2-vae.safetensors`, sha256: "d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5", size: 336213556 },
  klein2: { name: "flux-2-klein-4b-Q5_K_M.gguf", url: `${HF}unsloth/FLUX.2-klein-4B-GGUF/resolve/a09d5bb51ac4000ccd9643d10e9db3ed14200508/flux-2-klein-4b-Q5_K_M.gguf`, sha256: "58c01c75fee2272eadb127f53e26dd05a5a8e7f812e37c36fa44603301f91e54", size: 3073368640 },
  qwen3: { name: "Qwen3-4B-Q4_K_M.gguf", url: `${HF}unsloth/Qwen3-4B-GGUF/resolve/22c9fc8a8c7700b76a1789366280a6a5a1ad1120/Qwen3-4B-Q4_K_M.gguf`, sha256: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a", size: 2497281312 },
  klein3: { name: "flux3-image-klein-Q4_K.gguf", url: `${HF}leejet/flux-3-image-klein-GGUF/resolve/1c2ad2f9b9247ccca6506a23bdb033fdb0873321/flux3-image-klein-Q4_K.gguf`, sha256: "19ddbfbed61da4bb16ebf169aaf48e9e5db43aba557be1ee537e9f00f586092e", size: 3514023104 },
  qwen3vl: { name: "Qwen3VL-4B-Instruct-Q4_K_M.gguf", url: `${HF}Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/1cd86afb9a95c410a6038ab3b40d8b578c892266/Qwen3VL-4B-Instruct-Q4_K_M.gguf`, sha256: "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a", size: 2497281664 },
};
// Each model: its diffusion model, its text encoder, the VAE they share, and its steps (FLUX 3
// Klein is made for 16; 8 erase as well, in half the time)
const MODELS = {
  "flux2-klein-4b": { diffusion: "klein2", llm: "qwen3", vae: "vae", steps: 4 },
  "flux3-klein": { diffusion: "klein3", llm: "qwen3vl", vae: "vae", steps: 8 },
};
const START_LIMIT = 3 * 60 * 1000;
// The model and the engine take 5 to 6 GB of memory: with less than this, the computer would
// only crawl, or stop (measured on an M4 with 24 GB: three servers left behind froze it)
const MEMORY = 15 * 1024 ** 3;
const enoughMemory = os.totalmem() >= MEMORY;

// The Mac's engine asks for macOS 26 (Darwin 25): an older system can't open it
const runsEngine = process.platform !== "darwin" || Number(os.release().split(".")[0]) >= 25;
const engine = (runsEngine && ENGINES[process.platform]) || null;
const root = () => process.env.TYPER_LOCAL_AI_DIR || path.join(app.getPath("userData"), "local-ai");
const engineDir = () => path.join(root(), "engine");
const filePath = (key) => path.join(root(), "models", FILES[key].name);
// A file is kept once checked: its mark says so, so it isn't hashed again at every start. The
// mark names the file it checked: an engine of another version isn't the one expected here.
const markPath = (target) => `${target}.ok`;
const isChecked = (target, { size, sha256 }) => {
  try {
    return fs.statSync(target).size === size && fs.readFileSync(markPath(target), "utf8").trim() === sha256;
  } catch (error) {
    return false;
  }
};
const filesOf = (model) => {
  const one = MODELS[model];
  return one ? [one.diffusion, one.llm, one.vae] : [];
};
const engineServerPath = () => path.join(engineDir(), engine.server);
const engineReady = () => {
  if (!engine) return false;
  const serverBin = engineServerPath();
  if (!fs.existsSync(serverBin)) return false;
  try {
    if (fs.readFileSync(markPath(serverBin), "utf8").trim() === engine.sha256) return true;
  } catch (error) {}
  // Legacy installs kept engine.zip beside the unpacked binary: migrate its mark and reclaim the archive
  const archive = path.join(engineDir(), "engine.zip");
  if (!isChecked(archive, engine)) return false;
  try {
    fs.writeFileSync(markPath(serverBin), engine.sha256);
    fs.rmSync(archive, { force: true });
    fs.rmSync(markPath(archive), { force: true });
  } catch (error) {}
  return true;
};
const installed = (model) => engineReady() && filesOf(model).every((key) => isChecked(filePath(key), FILES[key]));
// What is still to download for a model, in bytes
const missing = (model) => {
  let bytes = engine && !engineReady() ? engine.size : 0;
  filesOf(model).forEach((key) => { if (!isChecked(filePath(key), FILES[key])) bytes += FILES[key].size; });
  return bytes;
};
// Reply with the same revisioned snapshot used by state events. A renderer
// can receive an invoke result before the final busy=false event.
const state = () => runtime;
const status = () => ({
  runtime,
  available: Boolean(engine) && enoughMemory,
  memory: enoughMemory,
  models: Object.fromEntries(Object.keys(MODELS).map((model) => [model, { installed: installed(model), download: missing(model), size: filesOf(model).reduce((sum, key) => sum + FILES[key].size, 0) + (engine ? engine.size : 0) }])),
});

class LocalError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.kind = kind;
  }
}

/* ------------------------------------ downloading ----------------------------------- */

const hashFile = (target, hash) => new Promise((resolve, reject) => {
  const stream = fs.createReadStream(target);
  stream.on("data", (chunk) => hash.update(chunk));
  stream.on("end", resolve);
  stream.on("error", reject);
});

// Downloads one file, going on from where a stopped download left it, and checks it
const download = async ({ url, sha256, size }, target, signal, onBytes) => {
  if (isChecked(target, { size, sha256 })) {
    onBytes(size);
    return;
  }
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.part`;
  const hash = crypto.createHash("sha256");
  // A file checked as another one (the engine before an update of the app) is no start for this one
  const marked = await fs.promises.readFile(markPath(target), "utf8").catch(() => "");
  if (marked && marked.trim() !== sha256) {
    for (const one of [target, markPath(target)]) await fs.promises.rm(one, { force: true });
  }
  // A file already whole (put there by hand, or a mark lost) only needs checking
  let start = 0;
  for (const candidate of [target, part]) {
    try {
      const { size: had } = await fs.promises.stat(candidate);
      if (had > 0 && had <= size) {
        if (candidate === target) await fs.promises.rename(target, part);
        start = had;
        break;
      }
    } catch (error) {}
  }
  if (start) await hashFile(part, hash);
  onBytes(start);
  if (start < size) {
    let response;
    try {
      response = await fetch(url, { signal, headers: start ? { Range: `bytes=${start}-` } : {} });
    } catch (error) {
      if (signal && signal.aborted) throw new LocalError("cancelled");
      throw new LocalError("download", String((error && error.message) || error));
    }
    // A server that ignores the range sends it all again
    if (start && response.status === 200) {
      await fs.promises.rm(part, { force: true });
      return download({ url, sha256, size }, target, signal, onBytes);
    }
    if (!response.ok || !response.body) throw new LocalError("download", `HTTP ${response.status}`);
    const out = fs.createWriteStream(part, { flags: start ? "a" : "w" });
    let loaded = start;
    try {
      // Propagate write errors (e.g. a full or disconnected external drive) and
      // close both streams on cancellation, keeping the partial file for resume.
      await pipeline(Readable.fromWeb(response.body), async function* (source) {
        for await (const chunk of source) {
          hash.update(chunk);
          loaded += chunk.length;
          if (loaded > size) throw new LocalError("download", "The file is bigger than expected.");
          yield chunk;
          onBytes(loaded);
        }
      }, out, { signal });
    } catch (error) {
      if (signal && signal.aborted) throw new LocalError("cancelled");
      throw error instanceof LocalError ? error : new LocalError("download", String((error && error.message) || error));
    }
    if (loaded !== size) throw new LocalError("download", "The download stopped before the end.");
  }
  if (hash.digest("hex") !== sha256) {
    await fs.promises.rm(part, { force: true });
    throw new LocalError("download", "The file downloaded isn't the one expected.");
  }
  await fs.promises.rename(part, target);
  await fs.promises.writeFile(markPath(target), sha256);
};

const unzip = (archive, folder) => new Promise((resolve, reject) => {
  // bsdtar reads zip files, on the Mac and on Windows 10 and later alike
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar";
  execFile(tar, ["-xf", archive, "-C", folder], { windowsHide: true }, (error) => (error ? reject(new LocalError("download", `The engine could not be unpacked: ${error.message}`)) : resolve()));
});

// One install at a time: two models share the engine and the VAE
let installing = Promise.resolve();
const install = (model, signal, onProgress) => {
  const run = installing.then(async () => {
    if (!engine || !enoughMemory) throw new LocalError("unsupported");
    if (!validModel(model)) throw new LocalError("other", "Unknown model.");
    const parts = [];
    if (!engineReady()) parts.push({ file: engine, target: path.join(engineDir(), "engine.zip"), engine: true });
    filesOf(model).forEach((key) => parts.push({ file: FILES[key], target: filePath(key) }));
    const total = parts.reduce((sum, one) => sum + one.file.size, 0);
    const done = parts.map(() => 0);
    let told = 0;
    const tell = () => {
      const loaded = done.reduce((sum, one) => sum + one, 0);
      if (loaded === total || loaded - told > total / 500) {
        told = loaded;
        onProgress({ phase: "download", loaded, total });
      }
    };
    // Two at a time: as fast as one big download, and a slow file doesn't hold the rest. One
    // failing stops the other, and the install ends only once both have stopped writing.
    const queue = parts.map((one, index) => ({ one, index }));
    const stop = new AbortController();
    const cancelled = () => stop.abort();
    if (signal) {
      if (signal.aborted) stop.abort();
      else signal.addEventListener("abort", cancelled, { once: true });
    }
    const worker = async () => {
      try {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { one, index } = next;
          await download(one.file, one.target, stop.signal, (bytes) => {
            done[index] = bytes;
            tell();
          });
          if (one.engine) {
            await unzip(one.target, engineDir());
            await fs.promises.writeFile(markPath(engineServerPath()), one.file.sha256);
            await fs.promises.rm(one.target, { force: true });
            await fs.promises.rm(markPath(one.target), { force: true });
          }
        }
      } catch (error) {
        stop.abort();
        throw error;
      }
    };
    const ends = await Promise.allSettled([worker(), worker()]);
    if (signal) signal.removeEventListener("abort", cancelled);
    const failures = ends.filter((end) => end.status === "rejected").map((end) => end.reason);
    // The worker stopped by the other says "cancelled": the other's reason is the one to tell
    if (failures.length) throw failures.find((error) => !(error instanceof LocalError && error.kind === "cancelled")) || failures[0];
    if (process.platform === "darwin") await fs.promises.chmod(path.join(engineDir(), engine.server), 0o755).catch(() => {});
    return status();
  });
  installing = run.catch(() => {});
  return run;
};

// A model's own files go; the VAE and the engine stay while another model needs them. After any
// install under way: its files are being written.
const remove = (model) => {
  if (!validModel(model)) return Promise.reject(new LocalError("other", "Unknown model."));
  if (jobs) return Promise.reject(new LocalError("local", "Local model busy."));
  const previous = installing;
  const run = queue(async () => {
    await previous;
    await removeNow(model);
  }).then(status);
  installing = run.catch(() => {});
  return run;
};
const removeNow = async (model) => {
  if (server?.model === model) await stopServer();
  const kept = new Set(Object.keys(MODELS).filter((other) => other !== model && installed(other)).flatMap(filesOf));
  for (const key of filesOf(model)) {
    if (kept.has(key)) continue;
    for (const one of [filePath(key), markPath(filePath(key)), `${filePath(key)}.part`]) await fs.promises.rm(one, { force: true });
  }
  if (!kept.size) {
    await stopServer();
    await fs.promises.rm(engineDir(), { recursive: true, force: true });
  }
};

/* -------------------------------------- the server ---------------------------------- */

let server = null;
let closing = false;
let runtime = { revision: 0, phase: "idle", model: null, device: "", error: "", busy: false };
let changed = () => {};
const onState = (listener) => { changed = listener; };
const report = (phase, model = null, device = "", error = "", failedModel = null) => {
  runtime = { revision: runtime.revision + 1, phase, model, device, error, failedModel, busy: jobs > 0 };
  changed(runtime);
};
const pidPath = () => path.join(root(), "server.pid");
const recover = async () => {
  if (!engine || !fs.existsSync(pidPath())) return;
  try {
    const record = JSON.parse(fs.readFileSync(pidPath(), "utf8"));
    const result = await guard.recover(record, engineServerPath());
    if (result === "owned") throw new LocalError("local", "Another process still owns the local engine.");
    if (result !== "gone") console.warn("Local Generative Fill: could not verify the saved process. Left it running.");
    fs.rmSync(pidPath(), { force: true });
  } catch (error) {
    console.warn("Local Generative Fill recovery:", error.message);
    if (!(error instanceof SyntaxError)) throw error;
    // Invalid metadata has no authority over a live process.
    fs.rmSync(pidPath(), { force: true });
  }
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (current) => current.proc.pid && current.proc.exitCode === null && !current.proc.signalCode;
const stopServer = async (current = server) => {
  if (!current || current !== server) return;
  if (current.stopping) return current.stopping;
  report("unloading", current.model, current.device);
  current.stopping = (async () => {
    if (alive(current)) current.proc.kill();
    for (let attempt = 0; attempt < 2 && server === current; attempt++) {
      await Promise.race([current.exited, delay(2500)]);
      if (alive(current)) current.proc.kill("SIGKILL");
    }
    if (server === current) throw new LocalError("local", "The local engine did not stop. Retry Unload Model.");
  })().catch((error) => {
    if (server === current) {
      current.stopping = null;
      report("error", current.model, current.device, error.message, current.model);
    }
    throw error;
  });
  return current.stopping;
};
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.unref();
  probe.on("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
const ask = async (port, route, body, signal) => {
  signal ||= AbortSignal.timeout(30000);
  const response = await fetch(`http://127.0.0.1:${port}${route}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal } : { signal });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (error) {}
  if (!response.ok) throw new LocalError("local", (json && json.error && (json.error.message || json.error)) || text.slice(0, 300) || `HTTP ${response.status}`);
  return json;
};
// What the engine says about the graphics card it draws with, written in the app's log (Help >
// Show Log File, main.js) so that a fill that runs on the processor can be explained: the Vulkan
// devices it sees and which one it keeps (its auto-fit plan, with their free memory), the backend
// it falls back to, where the weights went (VRAM or RAM). Only these lines, never a step's: INFO
// and WARN come on its stdout, ERROR and ggml's own lines before it is set up on its stderr.
const DEVICE_LINE = /ggml_vulkan:|ggml_metal\w*: GPU name|loaded \w+ backend from|failed to load \S+ backend|backend devices|(^|\] )#\d+: |Initializing backend|CPU backend|SD_VK_DEVICE|failed to init|No devices found|auto-fit|free +-?\d+ MiB|-> compute |total params memory size|max-vram/i;
const DEVICE_LINES_MAX = 40;
const logDeviceLines = (current) => {
  const devices = new Map();
  let selected;
  let count = 0;
  return (line) => {
    if (count >= DEVICE_LINES_MAX || !DEVICE_LINE.test(line)) return;
    count += 1;
    // The engine can enumerate a GPU and still select CPU. Use the diffusion
    // compute assignment, never the list of installed devices or memory totals.
    const choice = line.match(/\bDiT\b.*?-> compute ([\w.-]+)/i) || line.match(/--backend "diffusion=([\w.-]+)/i);
    const gpu = line.match(/ggml_vulkan:\s*(\d+)\s*=\s*([^|]+)/i);
    if (gpu) devices.set("Vulkan" + gpu[1], gpu[2].trim().replace(/\s+\([^()]+\)$/, ""));
    if (choice) selected = choice[1];
    if (selected) current.device = devices.has(selected) ? devices.get(selected) + " (" + selected + ")" : selected;
    // Without the source file and line the engine adds to its own
    console.warn("Local Generative Fill engine:", line.replace(/\s+---\s+\S+$/, "").trim().slice(0, 400));
  };
};
// A stream's lines, whole even when they come in pieces
const eachLine = (stream, use) => {
  let rest = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    const parts = (rest + chunk).split(/\r?\n|\r/);
    rest = parts.pop();
    parts.forEach((line) => { if (line.trim()) use(line); });
  });
  stream.on("end", () => { if (rest.trim()) use(rest); });
};
const startServer = async (model, signal) => {
  if (server?.model === model && alive(server) && !server.stopping && runtime.phase === "ready") return server;
  await stopServer();
  const one = MODELS[model];
  const port = await freePort();
  if (closing || signal?.aborted) throw new LocalError("cancelled");
  report("loading", model);
  // --verbose includes the auto-fit plan and the backend used for the diffusion step.
  const args = ["--diffusion-model", filePath(one.diffusion), "--llm", filePath(one.llm), "--vae", filePath(one.vae), "--listen-ip", "127.0.0.1", "--listen-port", String(port), "--verbose"];
  const proc = spawn(engineServerPath(), args, { cwd: engineDir(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const current = { model, proc, port, device: "", stopping: null };
  server = current;
  const lines = [];
  const device = logDeviceLines(current);
  eachLine(proc.stdout, device);
  eachLine(proc.stderr, (line) => {
    device(line);
    lines.push(line);
    if (lines.length > 3) lines.shift();
  });
  current.exited = new Promise((resolve) => {
    const exited = (reason) => {
      if (server === current) {
        server = null;
        try { fs.rmSync(pidPath(), { force: true }); } catch (error) { console.warn("FLUX:", error.message); }
        if (current.stopping || closing) report("idle");
        else report("error", null, "", reason || lines.join(" / ").slice(-350) || "The local engine stopped.", model);
      }
      resolve();
    };
    proc.once("exit", () => exited());
    proc.on("error", (error) => {
      if (!proc.pid) exited(error.message);
      else console.warn("FLUX:", error.message);
    });
  });
  if (!proc.pid) {
    await current.exited;
    throw new LocalError("local", runtime.error || "The local engine could not start.");
  }
  const record = await guard.watch(proc, engineServerPath(), (error) => {
    if (current !== server || current.stopping) return;
    console.warn("Local Generative Fill:", error.message);
    stopServer(current).then(() => {
      if (!server && !closing) report("error", null, "", error.message, model);
    }).catch((failure) => console.warn("FLUX:", failure.message));
  });
  if (server !== current || closing) throw new LocalError("local", runtime.error || "The engine stopped during startup.");
  fs.writeFileSync(pidPath(), JSON.stringify(record));
  const started = Date.now();
  while (server === current && alive(current) && !closing) {
    if (signal?.aborted) throw new LocalError("cancelled");
    try {
      await ask(port, "/sdcpp/v1/capabilities", null, AbortSignal.timeout(3000));
      return current;
    } catch {
      if (Date.now() - started > START_LIMIT) throw new LocalError("local", "The engine didn't start.");
      await delay(300);
    }
  }
  throw new LocalError("local", runtime.error || "The engine stopped during startup.");
};

// Exercise the same image and mask path as a fill, without using document pixels.
const sample = () => {
  const size = 256;
  const png = (mask) => {
    const pixels = Buffer.alloc(size * size * 4, 255);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const value = mask ? (x >= 100 && x < 156 && y >= 100 && y < 156 ? 255 : 0) : (y % 16 ? 255 : 0);
        const at = (y * size + x) * 4;
        pixels.fill(value, at, at + 3);
      }
    }
    return nativeImage.createFromBitmap(pixels, { width: size, height: size }).toPNG();
  };
  return { image: png(false), mask: png(true), prompt: "Continue the lines.", width: size, height: size };
};

const draw = async (current, request, signal, onProgress) => {
  const { port, model } = current;
  const { image, mask, prompt, width, height } = request || sample();
  const deadline = request ? Infinity : Date.now() + START_LIMIT;
  const picture = Buffer.from(image).toString("base64");
  const body = {
    prompt: String(prompt || "").slice(0, 4000),
    width: Math.max(64, Math.round(width / 16) * 16),
    height: Math.max(64, Math.round(height / 16) * 16),
    strength: 1,
    seed: -1,
    init_image: picture,
    mask_image: Buffer.from(mask).toString("base64"),
    ref_images: [picture],
    sample_params: { sample_method: "euler", sample_steps: MODELS[model].steps, guidance: { txt_cfg: 1, img_cfg: 1 } },
    // The cheapest preview: it only says which step the drawing is at
    preview: "proj",
    preview_interval: 1,
    output_format: "png",
  };
  const job = await ask(port, "/sdcpp/v1/img_gen", body);
  let cancelledAt = 0;
  const cancel = () => {
    cancelledAt = Date.now();
    ask(port, `/sdcpp/v1/jobs/${job.id}/cancel`, {}).catch(() => {});
  };
  if (signal) signal.addEventListener("abort", cancel, { once: true });
  if (signal && signal.aborted) cancel();
  try {
    for (;;) {
      await delay(500);
      if (server !== current || current.stopping) throw new LocalError("local", runtime.error || "The local engine stopped.");
      if (Date.now() > deadline) throw new LocalError("local", "Model warm-up timed out. Retry Load Model.");
      if (cancelledAt && Date.now() - cancelledAt > 5000) {
        await stopServer(current);
        throw new LocalError("cancelled");
      }
      const now = await ask(port, `/sdcpp/v1/jobs/${job.id}`);
      if (now.preview && now.preview.total_steps) onProgress({ phase: "step", step: now.preview.step, total: now.preview.total_steps });
      if (now.status === "completed") return Buffer.from(now.result.images[0].b64_json, "base64");
      if (now.status === "cancelled") throw new LocalError("cancelled");
      if (now.status === "failed") throw new LocalError("local", (now.error && now.error.message) || "The engine failed.");
    }
  } finally {
    if (signal) signal.removeEventListener("abort", cancel);
  }
};

// The native queue also protects requests from a previous renderer during reload.
let drawing = Promise.resolve();
let jobs = 0;
const validModel = (model) => typeof model === "string" && Object.hasOwn(MODELS, model);
const changedJobs = () => {
  if (runtime.busy !== (jobs > 0)) report(runtime.phase, runtime.model, runtime.device, runtime.error, runtime.failedModel);
};
const queue = (work) => {
  if (closing) return Promise.reject(new LocalError("cancelled"));
  jobs++;
  changedJobs();
  const run = drawing.then(async () => {
    if (closing) throw new LocalError("cancelled");
    // The owner of an earlier session might have exited since startup.
    await recovery.catch(() => (recovery = recover()));
    if (closing) throw new LocalError("cancelled");
    return work();
  }).finally(() => {
    jobs--;
    changedJobs();
  });
  drawing = run.catch(() => {});
  return run;
};
const unload = (model) => {
  if (!validModel(model)) return Promise.reject(new LocalError("other", "Unknown model."));
  if (jobs) return Promise.reject(new LocalError("local", "Local model busy."));
  return queue(async () => {
    if (server?.model === model) await stopServer();
  }).then(state);
};
const runModel = (model, request, signal, onProgress = () => {}) => queue(async () => {
  if (!validModel(model)) throw new LocalError("other", "Unknown model.");
  if (!engine || !enoughMemory) throw new LocalError("unsupported");
  if (!installed(model)) throw new LocalError("notinstalled");
  if (signal?.aborted) throw new LocalError("cancelled");
  if (!request && server?.model === model && runtime.phase === "ready") return;
  const start = Date.now();
  onProgress({ phase: "start" });
  try {
    const current = await startServer(model, signal);
    onProgress({ phase: "engine", ms: Date.now() - start });
    if (signal?.aborted || closing) throw new LocalError("cancelled");
    const result = await draw(current, request, signal, onProgress);
    if (current !== server || current.stopping || !alive(current)) throw new LocalError("local", "The local engine stopped.");
    report("ready", model, current.device);
    if (request) return result;
  } catch (error) {
    const cancelled = error.kind === "cancelled";
    if (!closing && !(cancelled && runtime.phase === "ready")) {
      await stopServer();
      if (!cancelled) report("error", null, "", error.message, model);
    }
    throw error;
  }
});
const generate = (request, signal, onProgress) => runModel(request.model, request, signal, onProgress);
const load = (model, signal, onProgress) => runModel(model, null, signal, onProgress).then(state);

// will-quit runs only after the editor has accepted the unsaved-work decision.
app.on("will-quit", (event) => {
  if (closing) return;
  closing = true;
  if (!server) return;
  event.preventDefault();
  stopServer().catch((error) => console.warn("FLUX quit:", error.message)).finally(() => app.quit());
});
process.on("exit", () => {
  if (server && alive(server)) server.proc.kill();
});
let recovery = app.whenReady().then(recover);
recovery.catch((error) => console.warn("FLUX recovery:", error.message));

module.exports = { state, status, install, remove, generate, load, unload, onState, stopServer, LocalError, download, isChecked };
