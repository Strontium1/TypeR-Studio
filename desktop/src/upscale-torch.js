"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const exec = require("node:util").promisify(execFile);
const { app } = require("electron");
const { download } = require("./local-ai");
const { bridge } = require("./upscale-cuda");
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const archive = mac && process.arch === "arm64" ? {
  url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261211/cpython-3.13.18%2B20261211-aarch64-apple-darwin-install_only_stripped.tar.gz",
  sha256: "20f92cc152f5aa46ea47acace237833feb7c1b2a538e7845cca186aa69f99041", size: 22954497,
} : process.arch === "x64" && require("./upscale-cuda.json")[process.platform]?.[0];
const packages = ["spandrel==0.4.2", "numpy==2.3.5", "packaging==25.0", "safetensors==0.6.2"];
const python = root => path.join(root, "python", windows ? "python.exe" : "bin/python3");

function record(dir, accelerated) {
  const id = crypto.createHash("sha256").update(dir).digest("hex");
  return path.join(app.getPath("userData"), "upscale-torch-" + (accelerated ? "gpu-" : "") + id + ".json");
}
function read(dir, accelerated) {
  const file = record(dir, accelerated);
  if (!fs.existsSync(file)) return null;
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!/^torch-[a-zA-Z0-9]{6}$/.test(state.name)) throw Error("PyTorch folder");
  const root = path.join(dir, state.name);
  if (!fs.existsSync(root)) return null;
  if (fs.lstatSync(dir).isSymbolicLink() || fs.lstatSync(root).isSymbolicLink()) throw Error("ELOOP");
  return { ...state, root };
}
function status(dir, accelerated) {
  const state = read(dir, accelerated);
  const ready = !!state && fs.existsSync(python(state.root));
  // Include Python and wheel extraction. CUDA builds carry their own NVIDIA libraries.
  const [mb, installed] = mac ? [120, 550] : accelerated ? (windows ? [3500, 6500] : [4400, 8900]) : [240, 950];
  const size = ready ? state.size : installed * 1e6;
  return { available: !!archive, ready, used: state?.size || 0, size, download: ready ? 0 : mb * 1e6,
    peak: ready ? size : size + mb * 1e6 };
}
async function remove(dir, accelerated) {
  const state = read(dir, accelerated);
  if (state) await fs.promises.rm(state.root, { recursive: true, force: true, maxRetries: 4 });
  await fs.promises.rm(record(dir, accelerated), { force: true });
}
async function install(dir, accelerated, signal, tell) {
  const info = status(dir, accelerated);
  if (!info.available) throw Error("PyTorch unavailable");
  if (info.ready) return;
  await fs.promises.mkdir(dir, { recursive: true });
  if (fs.lstatSync(dir).isSymbolicLink()) throw Error("ELOOP");
  const disk = fs.statfsSync(dir);
  if (disk.bavail * disk.bsize < info.peak) throw Error("ENOSPC");
  await remove(dir, accelerated);
  const root = await fs.promises.mkdtemp(path.join(dir, "torch-"));
  const file = record(dir, accelerated);
  const opts = { cwd: root, signal, windowsHide: true, timeout: 3600000, maxBuffer: 8 * 1024 ** 2,
    env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root, PIP_CONFIG_FILE: windows ? "NUL" : "/dev/null" } };
  try {
    const target = path.join(root, "python.tar.gz");
    await download(archive, target, signal, loaded => tell({ torch: true, loaded, total: archive.size }));
    tell({ torch: true, extracting: true, loaded: 0, total: info.download });
    const tar = windows ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar";
    await exec(tar, ["-xzf", target], opts);
    await fs.promises.unlink(target);
    await fs.promises.unlink(target + ".ok");
    const backend = accelerated ? "cu128" : "cpu";
    const suffix = mac ? "" : "+" + backend;
    await exec(python(root), ["-I", "-B", "-m", "pip", "--isolated", "--disable-pip-version-check", "install",
      "--only-binary=:all:", "--no-cache-dir", "--no-compile", "--progress-bar", "off",
      ...(!mac ? ["--extra-index-url", "https://download.pytorch.org/whl/" + backend] : []),
      "torch==2.8.0" + suffix, "torchvision==0.23.0" + suffix, ...packages], opts);
    const { stdout } = await exec(python(root), ["-I", "-B", "-c",
      "import torch, spandrel, safetensors.torch, pathlib; print(sum(p.stat().st_size for p in pathlib.Path('python').rglob('*') if p.is_file()))"], opts);
    signal.throwIfAborted();
    fs.writeFileSync(file + ".tmp", JSON.stringify({ name: path.basename(root), size: Number(stdout.trim()) }));
    fs.renameSync(file + ".tmp", file);
  } catch (error) {
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 4 });
    signal.throwIfAborted();
    throw Error("PyTorch · " + (error.stderr?.trim().split("\n").pop() || error.message));
  }
}
function start(dir, gpu, safe) {
  const { root } = read(dir, !!gpu);
  const args = ["-I", "-B", "-c", fs.readFileSync(path.join(__dirname, "upscale-torch.py"), "utf8")];
  if (safe) args.push("safe");
  if (gpu) args.push("cuda");
  const env = { ...process.env, CUDA_VISIBLE_DEVICES: gpu?.uuid || "", PYTORCH_ENABLE_MPS_FALLBACK: "1" };
  return bridge(spawn(python(root), args, { cwd: root, windowsHide: true, env }), { torch: true });
}
module.exports = { status, install, remove, start };
