// Real engines on synthetic inputs in a disposable profile. No external requests.
// node scripts/test-local-competing.js <profile> <exe or --dev>
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { newProfile, clean, copyModels, launch } = require("./local-model-fixture");
const source = process.argv[2];
const exe = process.argv[3] === "--dev" ? undefined : process.argv[3];
const lama = "lama-manga", flux = "flux2-klein-4b", other = "flux3-klein";
async function main() {
  assert.ok(source && process.argv[3]);
  const profile = newProfile();
  const marker = path.join(profile, "local-ai", "server.pid");
  let app;
  try {
    copyModels(source, profile, [lama, flux, other]);
    const run = await launch(profile, exe);
    app = run.app;
    const { page } = run;
    await page.evaluate(() => {
      const gen = window.TypeRGenerative;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const c = canvas.getContext("2d");
      c.fillStyle = "white";
      c.fillRect(0, 0, 256, 256);
      c.fillStyle = "black";
      for (let i = 0; i < 256; i += 24) c.fillRect(i, 0, 3, 256);
      const mask = document.createElement("canvas");
      mask.width = mask.height = 256;
      const m = mask.getContext("2d");
      m.fillStyle = "white";
      m.fillRect(0, 0, 256, 256);
      m.fillStyle = "black";
      m.fillRect(100, 100, 56, 56);
      window.fillTestModel = async (model, signal, onProgress) => {
        const bitmap = await gen.generate({ settings: { ...gen.load(), service: "local", models: { local: model } },
          canvas, mask, prompt: "Continue the lines.", signal, onProgress });
        if (bitmap.width !== 256) throw Error("Unexpected replacement size");
        bitmap.close();
      };
    });
    const result = await page.evaluate(async ({ lama, flux }) => {
      const gen = window.TypeRGenerative;
      const trace = [];
      const completed = [];
      let fault = "";
      window.addEventListener("typer-local-model", ({ detail: state }) => {
        const e = state.phase + " " + (state.model || "");
        if (trace.at(-1) !== e) trace.push(e);
        if (state.phase === "error") fault = state.error;
      });
      const jobs = [lama, flux, lama].map((model, index) => window.fillTestModel(model).then(() => completed.push(index)));
      const blocked = await Promise.allSettled([gen.localUnload(lama), gen.localRemove(flux), gen.localLoad(flux)]);
      await Promise.all(jobs);
      return { trace, fault, completed, blocked: blocked.map(({ status }) => status), state: gen.localState() };
    }, { lama, flux });
    assert.equal(result.fault, "");
    assert.deepEqual(result.completed, [0, 1, 2]);
    assert.deepEqual(result.blocked, ["rejected", "rejected", "rejected"]);
    assert.deepEqual(result.trace.filter(s => s.startsWith("loading ")), ["loading " + lama, "loading " + flux, "loading " + lama]);
    assert.deepEqual(result.trace.filter(s => s.startsWith("unloading ")), ["unloading " + lama, "unloading " + flux]);
    assert.equal(result.state.busy, false);
    assert.equal(result.state.model, lama);
    assert.equal(fs.existsSync(marker), false);
    console.log("ok mixed real queue, blocked disruptive actions", result.trace.join(" / "));

    // Remove only one of two FLUX installations in our copy while LaMa is in use.
    await page.evaluate(id => window.TypeRGenerative.localRemove(id), other);
    const files = await page.evaluate(() => window.TypeRGenerative.localStatus());
    assert.equal(files.models[flux].installed, true);
    assert.equal(files.models[other].installed, false);
    assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().model), lama);
    console.log("ok removal preserves the other FLUX model, its shared files and active LaMa session");
    const aborted = await page.evaluate(async id => {
      const controller = new AbortController();
      try {
        await window.fillTestModel(id, controller.signal, step => { if (step.phase === "start") controller.abort(); });
      } catch (error) { return error.name; }
    }, flux);
    assert.equal(aborted, "AbortError");
    assert.ok(!fs.existsSync(marker), "startup cancellation releases the partially started engine");
    await page.evaluate(id => window.TypeRGenerative.localLoad(id), flux);
    const server = JSON.parse(fs.readFileSync(marker, "utf8"));
    // Read the controls as soon as the engine acknowledges the request. A
    // hidden window can wait several seconds between animation frames.
    await page.locator("#status-local").hover();
    const observed = await page.evaluate(async id => {
      const controller = new AbortController();
      const gen = window.TypeRGenerative;
      const check = {};
      const observe = (step) => {
        if (step.phase !== "engine") return;
        check.tip = document.querySelector("#local-model-tip").textContent;
        document.querySelector("#status-local").click();
        const action = document.querySelector("#local-model-popup .local-model__action");
        check.button = action.textContent;
        check.disabled = action.disabled;
        check.busy = gen.localState().busy;
        controller.abort();
      };
      try {
        await window.fillTestModel(id, controller.signal, observe);
      } catch (error) {
        check.outcome = error.name;
      }
      return check;
    }, flux);
    assert.match(observed.tip, /Generating/);
    assert.equal(observed.button, "Unload Model");
    assert.ok(observed.disabled && observed.busy);
    assert.equal(observed.outcome, "AbortError");
    const current = await page.evaluate(() => window.TypeRGenerative.localState());
    assert.equal(current.busy, false);
    assert.ok(["ready", "idle"].includes(current.phase), current.error || current.phase);
    if (current.phase === "ready") assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).pid, server.pid);
    await page.evaluate(id => window.TypeRGenerative.localRemove(id), flux);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(server.exe), false);
    assert.equal(await page.evaluate(() => window.TypeRGenerative.localReady()), true);
    assert.deepEqual(run.errors, []);
    console.log("ok actual generation hover and busy UI, cancellation, removing last FLUX files in test profile");
  } finally {
    if (app) await app.close();
    clean(profile);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
