// Windows live timing and retention checks. Uses copies of already downloaded models.
// node scripts/test-local-live.js <TypeR profile> <exe or --dev> [--quick] [model ID]
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const { newProfile, clean, copyModels, launch } = require("./local-model-fixture");
const source = process.argv[2];
const exe = process.argv[3] === "--dev" ? undefined : process.argv[3];
const all = ["lama-manga", "flux2-klein-4b", "flux3-klein"];
const models = process.argv.filter(value => all.includes(value));
if (!models.length) models.push(...all);
const quick = process.argv.includes("--quick");
const log = (...args) => console.log(new Date().toISOString(), ...args);
const gpuMemory = () => {
  try {
    return Number.parseInt(execFileSync("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { encoding: "utf8", windowsHide: true }), 10);
  } catch { return null; }
};

async function main() {
  assert.ok(source && process.argv[3], "Specify a source profile and executable path or --dev");
  const profile = newProfile();
  let app;
  const pidPath = path.join(profile, "local-ai", "server.pid");
  const pid = () => fs.existsSync(pidPath) ? JSON.parse(fs.readFileSync(pidPath, "utf8")).pid : null;
  try {
    log("preparing a temporary profile", profile, models);
    copyModels(source, profile, models);
    const run = await launch(profile, exe);
    app = run.app;
    const { page } = run;
    let workers = 0;
    page.on("worker", worker => { if (worker.url().includes("lama-worker.js")) workers++; });
    page.on("console", message => { if (/LaMa Manga drew|LaMa Manga failed/.test(message.text())) log(message.text()); });
    assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().model), null);
    for (const model of models) {
      const available = await page.evaluate(id => window.TypeRGenerative.localModelStatus(id), model);
      assert.ok(available?.installed && available.available, "Missing model " + model);
    }
    const measure = async (label, model, action) => {
      const info = await page.evaluate(async ({ model, action }) => {
        const gen = window.TypeRGenerative;
        const canvas = document.createElement("canvas");
        const mask = document.createElement("canvas");
        for (const c of [canvas, mask]) {
          c.width = c.height = 512;
          const g = c.getContext("2d");
          g.fillStyle = "white";
          g.fillRect(0, 0, 512, 512);
          g.fillStyle = "black";
          if (c === canvas) {
            for (let j = 0; j < 510; j += 18) g.fillRect(0, j, 512, 2);
            g.fillRect(235, 235, 40, 43);
          } else g.fillRect(210, 210, 92, 92);
        }
        const progress = {};
        const start = performance.now();
        const record = step => { progress[step.phase] ??= Math.round(performance.now() - start); };
        if (action === "load") await gen.localLoad(model);
        if (action === "unload") await gen.localUnload(model);
        if (action === "generate") {
          const out = await gen.generate({ settings: { ...gen.load(), service: "local", models: { local: model } }, canvas, mask,
            prompt: "Continue the horizontal black lines on a white page.", signal: AbortSignal.timeout(600000), onProgress: record });
          if (out.width !== 512 || out.height !== 512) throw Error("Unexpected model output size");
          out.close();
        }
        return { ms: Math.round(performance.now() - start), progress, ...gen.localState() };
      }, { model, action });
      const server = pid();
      if (action === "unload") await wait(1200);
      const memory = await app.evaluate(({ app }) => Math.round(app.getAppMetrics().reduce((n, proc) => n + proc.memory.workingSetSize, 0) / 1024));
      const engineMiB = server ? Number(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
        "-Command", "[math]::Round((Get-Process -Id " + Number(server) + ").WorkingSet64 / 1MB)"], { encoding: "utf8", windowsHide: true }).trim()) : 0;
      log(label, JSON.stringify({ target: model, ...info, workers, server, engineMiB, appWorkingSetMiB: memory, systemGpuMiB: gpuMemory() }));
      const ready = action === "load" || action === "generate";
      assert.equal(info.phase, ready ? "ready" : "idle");
      assert.equal(info.model, ready ? model : null);
      assert.equal(info.busy, false);
      assert.equal(!!server, ready && model.startsWith("flux"));
      return { workers, server };
    };
    for (const model of models) {
      const before = await measure("baseline", model, "none");
      const cold = await measure("cold", model, "generate");
      if (model === "lama-manga") assert.equal(cold.workers, before.workers + 1);
      await measure("released", model, "unload");
      const initial = await measure("explicit load", model, "load");
      assert.notDeepEqual(initial, cold);
      if (model === "lama-manga") assert.equal(initial.workers, cold.workers + 1);
      assert.deepEqual(await measure("first after load", model, "generate"), initial);
      assert.deepEqual(await measure("immediate", model, "generate"), initial);
      if (!quick) {
        log("idle for 310 seconds", model);
        await wait(310000);
        assert.deepEqual(await measure("after break", model, "generate"), initial);
      }
      await measure("unload", model, "unload");
      const restarted = await measure("after unload", model, "generate");
      assert.notDeepEqual(restarted, initial);
      await measure("end", model, "unload");
    }
    assert.deepEqual(run.errors, []);
    log("passed", models, quick ? "without idle check" : "including real idle check");
  } finally {
    if (app) await app.close();
    clean(profile);
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
