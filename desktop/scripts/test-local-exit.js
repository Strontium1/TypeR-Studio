// Windows only. Exercise real process lifetimes without touching an installed
// application, profile or model. node scripts/test-local-exit.js <profile> <exe or --dev>
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");
const { newProfile, clean, copyModels, launch, boot } = require("./local-model-fixture");
const source = process.argv[2];
const exe = process.argv[3] === "--dev" ? undefined : process.argv[3];
const flux = "flux2-klein-4b";
const log = (...args) => console.log(new Date().toISOString(), ...args);
const until = async (predicate) => {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await wait(50);
  }
  throw Error("Timed out waiting for the test engine marker");
};

// Pre-open the handles and verify both the test executable and engine identity.
// The Electron launcher can have a different PID than the actual desktop process.
const observe = async (app, profile, record, action) => {
  const main = await app.evaluate(({ app, BrowserWindow }) => ({
    pid: process.pid, exe: process.execPath, dir: app.getPath("userData"),
    renderer: BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),
  }));
  assert.equal(path.resolve(main.dir), profile);
  const child = record ? "engine" : "renderer";
  if (record) {
    assert.equal(main.pid, record.owner);
    assert.equal(record.exe, path.join(profile, "local-ai", "engine", "sd-server.exe"));
  } else {
    assert.equal(action, "forced");
    record = { pid: main.renderer, exe: main.exe, created: "" };
  }
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$appProc = Get-Process -Id ([int]$env:TEST_OWNER)",
    "$engine = Get-Process -Id ([int]$env:TEST_ENGINE)",
    "$null = $appProc.Handle",
    "$null = $engine.Handle",
    "if ($appProc.Path -ne $env:TEST_EXE -or $engine.Path -ne $env:TEST_SERVER -or ($env:TEST_STARTED -and $engine.StartTime.ToUniversalTime().Ticks.ToString() -ne $env:TEST_STARTED)) { throw 'Unexpected test process' }",
    "[Console]::WriteLine('verified')",
    "$timer = [Diagnostics.Stopwatch]::StartNew()",
    "if ($env:TEST_CLOSURE -eq 'forced') { Stop-Process -InputObject $appProc -Force }",
    "if ($env:TEST_CLOSURE -eq 'crash') { Stop-Process -InputObject $engine -Force }",
    "if ($env:TEST_CLOSURE -ne 'crash' -and !$appProc.WaitForExit(15000)) { throw 'TypeR is still running' }",
    "if (!$engine.WaitForExit(12000)) { if ($env:TEST_STARTED) { Stop-Process -InputObject $engine -Force }; throw 'Child survived its parent' }",
    "[Console]::WriteLine($timer.ElapsedMilliseconds)",
  ].join("\n");
  const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", command], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TEST_OWNER: String(main.pid), TEST_EXE: main.exe, TEST_ENGINE: String(record.pid),
      TEST_SERVER: record.exe, TEST_STARTED: record.created, TEST_CLOSURE: action },
  });
  let output = "", error = "";
  const done = once(ps, "close");
  ps.stdout.on("data", chunk => { output += chunk; });
  ps.stderr.on("data", chunk => { error += chunk; });
  if (action === "normal") {
    await until(() => output.includes("verified") || ps.exitCode !== null);
    await app.close();
  }
  const [code] = await done;
  assert.equal(code, 0, error);
  assert.match(output, /verified\s+\d+/);
  log(action, child, record.pid, "exited in", output.trim().split(/\s+/).at(-1), "ms");
};

async function main() {
  assert.ok(source && process.argv[3] && process.platform === "win32");
  const profile = newProfile();
  const marker = path.join(profile, "local-ai", "server.pid");
  const read = () => JSON.parse(fs.readFileSync(marker, "utf8"));
  let app;
  try {
    copyModels(source, profile, ["lama-manga"]);
    // A software-only desktop must show the CPU actually used. Stop the test
    // parent and verify its renderer (owner of the worker) exits too.
    const cpu = await launch(profile, exe, ["--disable-gpu", "--disable-webgpu"]);
    app = cpu.app;
    const state = await cpu.page.evaluate(() => window.TypeRGenerative.localLoad("lama-manga"));
    assert.equal(state.device, "wasm");
    assert.match(await cpu.page.locator("#local-model-tip").textContent(), /CPU \(WASM\)/);
    log("LaMa CPU loaded");
    await observe(app, profile, null, "forced");
    app = null;
    await wait(900);
    if (process.argv.includes("--cpu-only")) return;
    copyModels(source, profile, [flux]);
    for (const scenario of ["loading", "idle", "generating", "normal"]) {
      log("checking", scenario);
      const run = await launch(profile, exe);
      app = run.app;
      const { page } = run;
      await until(() => !fs.existsSync(marker));
      assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().model), null);
      assert.ok((await page.evaluate(id => window.TypeRGenerative.localModelStatus(id), flux)).installed);
      if (scenario === "loading") {
        await page.evaluate(id => { window.TypeRGenerative.localLoad(id).catch(() => {}); }, flux);
        await until(() => fs.existsSync(marker));
        assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().phase), "loading");
      } else {
        await page.evaluate(id => window.TypeRGenerative.localLoad(id), flux);
        assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().phase), "ready");
      }
      if (scenario === "generating") {
        await page.evaluate(id => {
          const gen = window.TypeRGenerative;
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 512;
          canvas.getContext("2d").fillRect(0, 0, 512, 512);
          gen.generate({ settings: { ...gen.load(), service: "local", models: { local: id } },
            canvas, prompt: "Continue the lines.", onProgress: step => { window.testPhase = step.phase; } })
            .then(bitmap => bitmap.close()).catch(() => {});
        }, flux);
        await page.waitForFunction(() => ["engine", "step"].includes(window.testPhase));
        await wait(800);
        assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().busy), true);
      }
      if (scenario === "normal") {
        const original = read();
        await page.reload();
        await boot(page);
        await page.waitForFunction(id => window.TypeRGenerative.localState().model === id, flux);
        assert.deepEqual(read(), original);
        log("reconnected to", original.pid);
        await observe(app, profile, original, "crash");
        await page.waitForFunction(() => document.querySelector("#status-local").dataset.phase === "error");
        assert.match(await page.locator("#status-local").textContent(), /FLUX.*failed/);
        await page.locator("#status-local").click();
        const action = page.locator("#local-model-popup .local-model__action");
        await page.locator("#local-model-popup select").selectOption(flux);
        await page.waitForFunction(() => document.querySelector("#local-model-popup .local-model__action").textContent === "Load Model");
        await action.click();
        await page.waitForFunction(() => window.TypeRGenerative.localState().phase === "ready", undefined, { timeout: 200000 });
        assert.notEqual(read().pid, original.pid);
        const retried = read();
        await page.evaluate(() => {
          window.preventTestClose = event => { event.preventDefault(); event.returnValue = ""; };
          window.addEventListener("beforeunload", window.preventTestClose);
        });
        await app.evaluate(({ BrowserWindow, dialog }) => {
          global.testCloseCount = 0;
          dialog.showMessageBoxSync = () => { global.testCloseCount++; return 1; };
          BrowserWindow.getAllWindows()[0].close();
        });
        await wait(800);
        assert.equal(await app.evaluate(() => global.testCloseCount), 1);
        await page.evaluate(() => window.removeEventListener("beforeunload", window.preventTestClose));
        assert.deepEqual(read(), retried);
        assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().phase), "ready");
        log("cancelled close preserved", retried.pid);
        await observe(app, profile, retried, "normal");
        assert.ok(!fs.existsSync(marker));
      } else {
        await observe(app, profile, read(), "forced");
        assert.ok(fs.existsSync(marker), "forced exit should leave a marker for recovery");
      }
      app = null;
      assert.deepEqual(run.errors, []);
      await wait(700);
    }
    log("passed forced cleanup, stale recovery, reload, crash, retry, cancelled and normal close");
  } finally {
    if (app) await app.close().catch(() => {});
    clean(profile);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
