// Optional private runtime. The renderer never chooses a URL, executable, path or command.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const exec = require("node:util").promisify(execFile);
const { app } = require("electron");
const { download } = require("./local-ai");
const packages = require("./upscale-cuda.json")[process.platform] || [];
const trtPackages = require("./upscale-trt.json")[process.platform] || [];
const trtRevision = crypto.createHash("sha256").update(JSON.stringify(trtPackages)).digest("hex");
const windows = process.platform === "win32";
const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const python = root => path.join(root, "python", windows ? "python.exe" : "bin/python3");
const revision = crypto.createHash("sha256").update(JSON.stringify(packages)).digest("hex");
const total = (list, key) => list.reduce((n, file) => n + file[key], 0);

function compatible(output, platform) {
  // CUDA 12.8 Update 1, FP16. Use a UUID because CUDA and nvidia-smi can number GPUs differently.
  const minimum = platform === "win32" ? [572, 61, 0] : [570, 124, 6];
  let first = null;
  for (const row of output.split(/\r?\n/)) {
    const [uuid, name, sm, version, mode, memory] = row.split(",").map(s => s.trim());
    if (!/^GPU-[0-9a-f-]{36}$/i.test(uuid) || !name || !/^\d+\.\d+(\.\d+)?$/.test(version)) continue;
    const driver = version.split(".").map(Number);
    const diff = minimum.map((n, i) => (driver[i] || 0) - n).find(n => n !== 0);
    if (diff < 0 || mode !== "Default" || !(Number(memory) >= 2048)) continue;
    if (Number(sm) >= 7.5 && Number(sm) <= 12.0) {
      const gpu = { uuid, name, driver: version, rtx: /\bRTX\b/i.test(name) };
      if (gpu.rtx) return gpu;
      first ||= gpu;
    }
  }
  return first;
}
async function detect() {
  if (!packages.length || process.arch !== "x64") return null;
  if (!windows) {
    const [major, minor] = (process.report.getReport().header.glibcVersionRuntime || "0.0").split(".").map(Number);
    if (major < 2 || (major === 2 && minor < 28)) return null;
  }
  const commands = windows ? [path.join(system, "nvidia-smi.exe"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe")] : ["/usr/bin/nvidia-smi"];
  for (const file of commands) {
    try {
      const { stdout } = await exec(file, ["--query-gpu=uuid,name,compute_cap,driver_version,compute_mode,memory.total",
        "--format=csv,noheader,nounits"], { timeout: 5000, windowsHide: true });
      return compatible(stdout, process.platform);
    } catch {}
  }
  return null;
}

// Keep ownership records outside the picked directory. Never run or remove an unrelated installation.
function record(dir) {
  const id = crypto.createHash("sha256").update(dir).digest("hex");
  return path.join(app.getPath("userData"), "upscale-cuda-" + id + ".json");
}
function read(dir) {
  if (!fs.existsSync(record(dir))) return null;
  const state = JSON.parse(fs.readFileSync(record(dir), "utf8"));
  if (!/^cuda-[a-zA-Z0-9]{6}$/.test(state.name)) throw Error("CUDA folder");
  const root = path.join(dir, state.name);
  if (!fs.existsSync(root)) return null;
  if (fs.lstatSync(dir).isSymbolicLink() || fs.lstatSync(root).isSymbolicLink()) throw Error("ELOOP");
  return { ...state, root };
}
function saveState(dir, { root, ...state }) {
  const file = record(dir);
  fs.writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}
function bundle(list, root, state, current) {
  const count = current ? state.count : 0;
  const remaining = list.slice(count);
  const size = total(list, "installed");
  const used = total(list.slice(0, count), "installed");
  const partial = state && remaining.length ? Math.min(remaining[0].size, Math.max(...["download", "download.part"].map(name =>
    fs.statSync(path.join(root, name), { throwIfNoEntry: false })?.size || 0))) : 0;
  return { present: !!state, ready: !!current && !!state.ready,
    size, used: used + partial, download: Math.max(0, total(remaining, "size") - partial),
    peak: size + Math.max(0, ...remaining.map(f => f.size)) };
}
function status(dir, gpu) {
  const state = read(dir);
  if (!gpu && !state) return null;
  const info = bundle(packages, state?.root, state, state?.revision === revision && fs.existsSync(python(state.root)));
  info.gpu = gpu?.name;
  info.ready &&= !!gpu;
  const available = !!gpu?.rtx && trtPackages.length > 0;
  if (available || state?.trt) {
    const root = state && path.join(state.root, "trt");
    const trt = bundle(trtPackages, root, state?.trt, state?.trt?.revision === trtRevision && fs.existsSync(path.join(root, "packages")));
    trt.available = available;
    trt.ready &&= available && info.ready;
    const cache = root && path.join(root, "engines");
    trt.cache = cache && fs.existsSync(cache) ? fs.readdirSync(cache).filter(f => f.endsWith(".plan"))
      .reduce((n, f) => n + (fs.lstatSync(path.join(cache, f), { throwIfNoEntry: false })?.size || 0), 0) : 0;
    trt.used += trt.cache;
    info.trt = trt;
  }
  return info;
}
async function remove(dir, tensor = false) {
  const state = read(dir);
  if (tensor) {
    if (!state?.trt) return;
    await fs.promises.rm(path.join(state.root, "trt"), { recursive: true, force: true, maxRetries: 4 });
    delete state.trt;
    saveState(dir, state);
    return;
  }
  if (state) await fs.promises.rm(state.root, { recursive: true, force: true, maxRetries: 4 });
  await fs.promises.rm(record(dir), { force: true });
}
const unpack = "import zipfile; zipfile.ZipFile('download').extractall('packages')";
async function install(dir, gpu, signal, tell, tensor = false) {
  if (!gpu) throw Error("CUDA unavailable");
  await fs.promises.mkdir(dir, { recursive: true });
  if (fs.lstatSync(dir).isSymbolicLink()) throw Error("ELOOP");
  let state = read(dir);
  const current = status(dir, gpu);
  if (tensor && (!current.ready || !current.trt?.available)) throw Error("TensorRT unavailable");
  if (tensor && state.trt && (state.trt.revision !== trtRevision || !fs.existsSync(path.join(state.root, "trt", "packages")) && state.trt.count)) {
    await remove(dir, true);
    delete state.trt;
  }
  if (state && (state.revision !== revision || (state.count && !fs.existsSync(python(state.root))))) {
    await remove(dir);
    state = null;
  }
  const info = tensor ? current.trt : current;
  const disk = fs.statfsSync(dir);
  if (info.peak - info.used > disk.bavail * disk.bsize) throw Error("ENOSPC");
  const root = state?.root || await fs.promises.mkdtemp(path.join(dir, "cuda-"));
  state ||= { name: path.basename(root), revision };
  if (tensor) state.trt ||= { revision: trtRevision, secret: crypto.randomBytes(32).toString("hex") };
  const part = tensor ? state.trt : state;
  const list = tensor ? trtPackages : packages;
  const cwd = tensor ? path.join(root, "trt") : root;
  await fs.promises.mkdir(cwd, { recursive: true });
  if (fs.lstatSync(cwd).isSymbolicLink()) throw Error("ELOOP");
  const save = (count, ready = false) => {
    Object.assign(part, { count, ready });
    saveState(dir, state);
  };
  let index = part.count || 0;
  save(index);
  const target = path.join(cwd, "download");
  const totalBytes = total(list, "size");
  let done = total(list.slice(0, index), "size"), last = 0;
  for (; index < list.length; index++) {
    signal.throwIfAborted();
    const file = list[index];
    const report = (bytes, extracting = false) => {
      if (!extracting && Date.now() - last < 120) return;
      last = Date.now();
      tell({ cuda: true, tensor, loaded: done + bytes, total: totalBytes, extracting });
    };
    for (const suffix of ["", ".ok", ".part"]) {
      const stat = fs.lstatSync(target + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("ELOOP");
    }
    // A previous archive could still be present after an interrupted extraction.
    await fs.promises.rm(target + ".ok", { force: true });
    await download(file, target, signal, report);
    report(file.size, true);
    const opts = { cwd, signal, windowsHide: true };
    if (!tensor && !index) await exec(windows ? path.join(system, "tar.exe") : "/usr/bin/tar", ["-xzf", "download"], opts);
    else await exec(python(root), ["-I", "-B", "-S", "-c", unpack], opts);
    await fs.promises.unlink(target);
    await fs.promises.unlink(target + ".ok");
    done += file.size;
    save(index + 1);
  }
  signal.throwIfAborted();
  try {
    await exec(python(root), args(true, tensor), { ...options(root, gpu, tensor), signal, timeout: 90000 });
  } catch (error) {
    signal.throwIfAborted();
    console.warn("CUDA", error.stderr);
    throw Error((tensor ? "TensorRT · " : "CUDA · ") + (error.stderr?.trim().split("\n").pop() || error.code || gpu.name));
  }
  save(index, true);
}
function options(root, gpu, tensor) {
  const lib = path.join(root, "packages", "nvidia");
  const bins = fs.readdirSync(lib, { withFileTypes: true }).filter(f => f.isDirectory())
    .map(f => path.join(lib, f.name, windows ? "bin" : "lib"));
  if (tensor) bins.unshift(path.join(root, "trt", "packages", "tensorrt_libs"));
  const env = { ...process.env, CUDA_VISIBLE_DEVICES: gpu.uuid, CUDA_CACHE_DISABLE: "1" };
  if (windows) env.PATH = [...bins, system, process.env.SystemRoot].join(";");
  else env.LD_LIBRARY_PATH = bins.join(":");
  return { cwd: root, env, windowsHide: true };
}
function args(probe, tensor) {
  return ["-I", "-B", "-S", "-c", fs.readFileSync(path.join(__dirname, "upscale-cuda.py"), "utf8"), ...(tensor ? ["trt"] : []), ...(probe ? ["probe"] : [])];
}

// One child per batch. Only the main process supplies model bytes. All other
// frames are bounded FP16 RGB tiles, with exactly one reply outstanding.
function start(dir, gpu, tensor = false, tell = () => {}) {
  if (!status(dir, gpu)?.ready) throw Error("CUDA unavailable");
  const { root, trt } = read(dir);
  const opts = options(root, gpu, tensor);
  if (tensor) {
    if (!status(dir, gpu).trt?.ready) throw Error("TensorRT unavailable");
    opts.env.TYPER_PLAN_KEY = crypto.createHmac("sha256", trt.secret)
      .update([gpu.uuid, gpu.driver, revision, trtRevision, "dynamic-448-v1"].join(":")).digest("hex");
  }
  const child = spawn(python(root), args(false, tensor), opts);
  return bridge(child, { tensor, tell });
}

function bridge(child, { tensor = false, tell, torch = false }) {
  let scale = 2;
  if (tensor) require("node:readline").createInterface({ input: child.stderr }).on("line", line => {
    if (!stopped && line === "TRT_BUILD") tell({ building: true });
  });
  let pending, stopped = false, log = "";
  function stop(reason) {
    if (stopped) return;
    stopped = true;
    child.kill();
    if (pending) {
      clearTimeout(pending.timeout);
      pending.reject(reason || Error("CUDA stopped"));
      pending = null;
    }
  }
  child.on("error", stop);
  child.stdin.on("error", stop);
  child.stdout.on("error", stop);
  child.stderr.on("data", chunk => { log = (log + chunk).slice(-2000); });
  child.on("exit", () => stop(Error(log || "CUDA exited")));
  child.stdout.on("data", chunk => {
    if (!pending || pending.offset + chunk.length > pending.result.length) return stop(Error("CUDA frame"));
    pending.result.set(chunk, pending.offset);
    pending.offset += chunk.length;
    if (pending.offset === pending.result.length) {
      clearTimeout(pending.timeout);
      pending.resolve(pending.result);
      pending = null;
    }
  });
  function send(width, height, bytes) {
    if (pending || stopped) throw Error("CUDA busy or stopped");
    const header = Buffer.alloc(12);
    header.writeUInt32LE(width);
    header.writeUInt32LE(height, 4);
    header.writeUInt32LE(bytes.byteLength, 8);
    return new Promise((resolve, reject) => {
      pending = { resolve, reject, offset: 0, result: new Uint8Array(width ? bytes.byteLength * scale ** 2 : 2),
        timeout: setTimeout(() => stop(Error("CUDA timeout")), tensor && !width ? 900000 : 90000) };
      child.stdin.write(header);
      child.stdin.write(bytes);
    });
  }
  return {
    stop, tensor, torch,
    async load(bytes) {
      const result = await send(0, 0, bytes);
      if (torch) {
        const device = ["CPU", "MPS", "CUDA"][result[1]];
        if (!device || result[0] < 1 || result[0] > 8) throw Error("PyTorch model");
        scale = result[0];
        return { scale, device };
      }
      if (result[0] !== 79 || result[1] !== 75) throw Error("CUDA model");
    },
    tile({ width, height, bytes }) {
      if (![width, height].every(n => Number.isInteger(n) && n >= 64 && n <= 448 && n % 16 === 0)
          || !(bytes instanceof Uint8Array) || bytes.byteLength !== width * height * 6) throw Error("CUDA tile");
      return send(width, height, bytes);
    },
  };
}
module.exports = { compatible, detect, install, remove, status, start, bridge };
