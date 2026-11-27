// Chapter management uses local stdio RPCs. Starting or reopening a chat never submits a model turn.
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { createInterface } = require("node:readline");
const { promisify } = require("node:util");

async function findCodex() {
  const windows = process.platform === "win32";
  const name = windows ? "codex.exe" : "codex";
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    if ((await fs.stat(file).catch(() => null))?.isFile()) return file;
  }
  if (windows) {
    // A shortcut-launched TypeR may not inherit the Codex desktop app's private PATH.
    const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const { stdout } = await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation"], { windowsHide: true, timeout: 12000 }).catch(() => ({ stdout: "" }));
    const location = stdout.trim();
    if (path.isAbsolute(location)) {
      const file = path.join(location, "app/resources", name);
      if ((await fs.stat(file).catch(() => null))?.isFile()) return file;
    }
  }
  throw new Error("Codex CLI could not be found. Install Codex or add its executable to PATH.");
}

async function withCodex(run, { onNotification, onDisconnected } = {}) {
  const proc = spawn(await findCodex(), ["app-server", "--stdio"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: proc.stdout });
  const pending = new Map();
  let seq = 0, failure;
  function fail(error) {
    if (failure) return;
    failure = error;
    try { onDisconnected?.(error); } catch { /* disconnect observers cannot block cleanup */ }
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  }
  proc.on("error", fail);
  proc.stdin.on("error", fail);
  const exited = new Promise(resolve => proc.once("close", code => {
    fail(new Error("Codex closed the connection (" + code + ")."));
    resolve();
  }));
  const send = message => proc.stdin.write(JSON.stringify(message) + "\n");
  lines.on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { fail(new Error("Codex returned an invalid reply.")); return; }
    if (message.method && message.id != null) {
      send({ id: message.id, error: { code: -32601, message: "Unsupported in chapter management" } });
      return;
    }
    if (message.method && message.id == null) {
      try { onNotification?.(message); } catch { /* progress observers cannot break RPC */ }
      return;
    }
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message));
    else call.resolve(message.result);
  });
  const rpc = async (method, params) => {
    if (failure) throw failure;
    const id = ++seq;
    const timer = setTimeout(() => fail(new Error("Timed out waiting for Codex: " + method)), 45000);
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    } finally { clearTimeout(timer); }
  };
  try {
    await rpc("initialize", { clientInfo: { name: "typer_studio", title: "TypeR Studio", version: "1" } });
    send({ method: "initialized" });
    return await Promise.race([
      Promise.resolve().then(() => run(rpc)),
      exited.then(() => { throw failure || new Error("Codex closed the connection."); }),
    ]);
  } finally {
    proc.stdin.end();
    const timer = setTimeout(() => proc.kill(), 2500);
    await exited;
    clearTimeout(timer);
  }
}

class MissingChapterThread extends Error {
  constructor(id, cause) {
    super("The saved chapter chat is missing in Codex.", { cause });
    this.threadId = id;
  }
}

async function resumeChapterThread(rpc, options, id) {
  try {
    return await rpc("thread/resume", { ...options, threadId: id, excludeTurns: true });
  } catch (error) {
    if (error?.message?.trim() === `no rollout found for thread id ${id}`) throw new MissingChapterThread(id, error);
    throw error;
  }
}

async function chapterThread(directory, id) {
  return withCodex(async rpc => {
    const options = { cwd: directory, sandbox: "read-only", approvalPolicy: "never" };
    let result;
    let fresh = !id;
    if (id) {
      try { result = await resumeChapterThread(rpc, options, id); }
      catch (error) {
        if (!(error instanceof MissingChapterThread)) throw error;
        fresh = true;
      }
    }
    if (fresh) result = await rpc("thread/start", options);
    if (!result?.thread?.id || (!fresh && result.thread.id !== id) || result.sandbox?.type !== "readOnly") {
      throw new Error("Codex did not open the requested read-only chapter chat.");
    }
    if (fresh) {
      // The server drops an empty thread on exit. A local context item makes it
      // resumable before the first selection, without generating an assistant reply.
      await rpc("thread/inject_items", { threadId: result.thread.id, items: [{
        type: "message", role: "developer",
        content: [{ type: "input_text", text: "This chapter chat was opened in TypeR Studio." }],
      }] });
    }
    return result.thread.id;
  });
}

module.exports = { chapterThread, resumeChapterThread, MissingChapterThread, withCodex };
