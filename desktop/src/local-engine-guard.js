// FLUX lives outside Electron. Hold a handle to this instance in a separate process
// so a forced exit also frees its weights. A stale pid alone never authorizes a kill.
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");
const run = promisify(execFile);
const windows = process.platform === "win32";
const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// Get-Process and WaitForExit use the same retained handle. Paths and process IDs
// are passed as data. No model names or paths are interpolated into a command.
const windowsGuard = `
$ErrorActionPreference = 'Stop'
$engine = Get-Process -Id ([int]$env:TYPER_ENGINE_PID) -ErrorAction SilentlyContinue
if (!$engine) { 'gone'; exit }
$null = $engine.Handle
if ($engine.Path -ne $env:TYPER_ENGINE_PATH) { 'unverified'; exit }
$created = $engine.StartTime.ToUniversalTime().Ticks.ToString()
if ($env:TYPER_ENGINE_CREATED) {
  if ($created -ne $env:TYPER_ENGINE_CREATED) { 'unverified'; exit }
} else {
  $parent = Get-Process -Id ([int]$env:TYPER_PARENT_PID) -ErrorAction SilentlyContinue
  if ($parent) { $null = $parent.Handle }
  if ($parent -and $parent.StartTime -le $engine.StartTime) {
    [Console]::WriteLine($created)
    while (!$engine.HasExited) {
      if ($parent.WaitForExit(2000)) { break }
    }
  }
}
if (!$engine.HasExited) {
  $engine.Kill()
  if (!$engine.WaitForExit(5000)) { throw 'Engine did not exit.' }
}
'gone'
`;
const windowsArgs = ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", windowsGuard];
const guardEnv = (pid, exe, created = "") => ({
  ...process.env, TYPER_ENGINE_PID: String(pid), TYPER_ENGINE_PATH: exe,
  TYPER_ENGINE_CREATED: created, TYPER_PARENT_PID: String(process.pid),
});

// The Mac build has ps but no Windows process handles. Recheck path and start
// time in the watcher immediately before signalling the server.
function unixIdentity(pid, exe) {
  const { execFileSync } = require("node:child_process");
  const ps = (field) => execFileSync("/bin/ps", ["-ww", "-p", String(pid), "-o", field + "="],
    { encoding: "utf8", env: { LC_ALL: "C" } }).trim();
  const actual = process.platform === "linux" ? require("node:fs").readlinkSync("/proc/" + pid + "/exe") : ps("comm");
  return actual === exe ? ps("lstart") : "";
}
function unixWatch(identity) {
  const pid = Number(process.env.TYPER_ENGINE_PID);
  const exe = process.env.TYPER_ENGINE_PATH;
  const created = identity(pid, exe);
  if (!created) process.exit(1);
  console.log(created);
  setInterval(() => {
    try { process.kill(pid, 0); } catch { process.exit(0); }
    try { process.kill(Number(process.env.TYPER_PARENT_PID), 0); } catch {
      if (identity(pid, exe) === created) process.kill(pid);
      process.exit(0);
    }
  }, 2000);
}

const watch = (proc, exe, onLost) => new Promise((resolve, reject) => {
  const env = guardEnv(proc.pid, exe);
  if (!windows) env.ELECTRON_RUN_AS_NODE = "1";
  const child = spawn(windows ? powershell : process.execPath,
    windows ? windowsArgs : ["-e", "(" + unixWatch + ")(" + unixIdentity + ")"],
    // Windows PowerShell can relaunch itself without the pipe handles in a new
    // console. A hidden process with unref() survives the parent without one.
    { env, windowsHide: true, detached: !windows, stdio: ["ignore", "pipe", "pipe"] });
  let started = false;
  let text = "";
  let detail = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { detail = (detail + chunk).slice(-500); });
  const timeout = setTimeout(() => {
    reject(new Error("The engine watchdog did not start."));
    child.kill();
  }, 15000);
  child.once("error", (error) => {
    clearTimeout(timeout);
    reject(error);
  });
  child.once("close", () => {
    clearTimeout(timeout);
    if (!started) reject(new Error("The engine watchdog could not verify the process. " + (detail || text).trim()));
    else if (proc.exitCode === null && !proc.signalCode) onLost(new Error("The engine watchdog stopped."));
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    text += chunk;
    if (started || !text.includes("\n")) return;
    clearTimeout(timeout);
    const created = text.split("\n")[0].trim();
    if (!created || (windows && !/^\d+$/.test(created))) return reject(new Error("Unknown engine process."));
    started = true;
    child.unref();
    child.stdout.unref();
    child.stderr.unref();
    resolve({ pid: proc.pid, owner: process.pid, exe, created });
  });
});

const alive = (pid) => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
};
const valid = (pid) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff;
const recover = async (record, exe) => {
  const pid = typeof record === "number" ? record : record?.pid;
  if (!valid(pid)) return "unverified";
  if (!alive(pid)) return "gone";
  if (!valid(record.owner) || record.exe !== exe || typeof record.created !== "string" || !record.created) return "unverified";
  if (alive(record.owner)) return "owned";
  if (windows) {
    const { stdout } = await run(powershell, windowsArgs,
      { env: guardEnv(pid, exe, record.created), windowsHide: true, timeout: 12000 });
    return stdout.trim() === "gone" ? "gone" : "unverified";
  }
  if (unixIdentity(pid, exe) !== record.created) return "unverified";
  process.kill(pid);
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  return alive(pid) ? "owned" : "gone";
};

module.exports = { watch, recover };
