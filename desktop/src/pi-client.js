const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

const installError = () => new Error("Refine needs a valid managed Pi installation. Check Pi, then reopen Refine.");

async function discoverPi(home = path.join(os.homedir(), ".pi", "agent")) {
  const root = path.join(home, "install");
  try {
    const version = (await fs.readFile(path.join(root, "current-version"), "utf8")).trim();
    // Match Pi's managed release names so current-version stays a single path component.
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) throw installError();
    const pkg = path.join(root, "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
    const manifest = JSON.parse(await fs.readFile(path.join(pkg, "package.json"), "utf8"));
    if (manifest.name !== "@earendil-works/pi-coding-agent" || manifest.version !== version) throw installError();
    const sdk = path.join(pkg, "dist", "index.js");
    if (!(await fs.stat(sdk)).isFile()) throw installError();
    return { version, sdk, config: process.env.PI_CODING_AGENT_DIR || home };
  } catch { throw installError(); }
}

async function runPi(request, { signal, onProgress, installation } = {}) {
  signal?.throwIfAborted();
  const install = installation || await discoverPi();
  const worker = await fs.readFile(path.join(__dirname, "pi-worker.js"), "utf8");
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    // Evaluate the packaged worker source so external Node never needs to open app.asar.
    const child = spawn("node", ["--input-type=commonjs", "-e", worker], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
    let terminal, stop;
    const abort = () => {
      child.stdin.end('{"cancel":true}\n');
      stop = setTimeout(() => child.kill(), 1800);
      stop.unref();
    };
    const deadline = setTimeout(() => {
      terminal = { error: "Pi timed out. Check the provider and try again." };
      child.kill();
    }, request.action === "catalog" ? 25000 : 180000);
    deadline.unref();
    signal?.addEventListener("abort", abort, { once: true });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.progress) onProgress?.(message.progress);
      else if (message.result || message.error) terminal ||= message;
    });
    child.stdin.on("error", () => {});
    child.once("error", () => { terminal = { error: "Could not launch Pi's Node.js runtime. Put Node.js on PATH and restart TypeR." }; });
    child.once("close", () => {
      lines.close();
      clearTimeout(stop);
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) reject(new Error("Pi review cancelled."));
      else if (terminal?.result) resolve(terminal.result);
      else reject(new Error(terminal?.error || "Pi closed before completing the request."));
    });
    child.stdin.write(JSON.stringify({ ...request, install }) + "\n");
    if (signal?.aborted) abort();
  });
}

module.exports = { discoverPi, runPi };
