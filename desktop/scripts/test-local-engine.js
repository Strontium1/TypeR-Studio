// Disposable Electron shell and IPC checks. Run after npm run content.
// node scripts/test-local-engine.js [path to packaged executable]
const assert = require("node:assert/strict");
const { newProfile, clean, launch } = require("./local-model-fixture");

async function main() {
  const profile = newProfile();
  let app;
  try {
    const run = await launch(profile, process.argv[2]);
    app = run.app;
    const state = await run.page.evaluate(async () => {
      const ai = window.TypeRDesktop.localAI;
      const first = await ai.status();
      const missing = await ai.load("1", "flux2-klein-4b");
      const invalid = await ai.load("2", "constructor");
      const invalidFill = await ai.generate("3", { model: "__proto__", width: 128, height: 128,
        image: new Uint8Array(1), mask: new Uint8Array(1) });
      const unloaded = await ai.unload("4", "flux2-klein-4b");
      return { first, missing, invalid, invalidFill, unloaded, last: await ai.status() };
    });
    assert.equal(state.first.runtime.phase, "idle");
    assert.equal(state.first.runtime.model, null);
    assert.equal(state.missing.ok, false);
    assert.equal(state.missing.kind, "notinstalled");
    assert.equal(state.invalid.ok, false);
    assert.equal(state.invalidFill.ok, false);
    assert.equal(state.unloaded.ok, true);
    assert.equal(state.unloaded.value.busy, false, "unload response must reflect the drained queue");
    assert.deepEqual(state.unloaded.runtime, state.last.runtime);
    assert.equal(state.missing.runtime.busy, false);
    assert.equal(state.last.runtime.model, null);
    assert.deepEqual(run.errors, []);
    console.log("ok local IPC starts idle, rejects unknown models, does not download on load, and permits repeat unload");
  } finally {
    if (app) await app.close();
    clean(profile);
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
