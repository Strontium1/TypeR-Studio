// Real desktop controls, disposable profile, no network access.
// node scripts/test-local-model-ui.js [path to packaged executable]
const assert = require("node:assert/strict");
const { newProfile, clean, launch } = require("./local-model-fixture");

async function main() {
  const profile = newProfile();
  let app;
  try {
    const run = await launch(profile, process.argv[2]);
    app = run.app;
    const { page } = run;
    page.setDefaultTimeout(25000);
    await app.evaluate(({ BrowserWindow, dialog }) => {
      BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
      dialog.showMessageBoxSync = () => 0;
    });
    const status = page.locator("#status-local");
    const popup = page.locator("#local-model-popup");
    const models = popup.locator("select");
    const action = popup.locator(".local-model__action");
    assert.equal(await status.isVisible(), true, "local status on the start screen");
    assert.equal(await status.textContent(), "No model loaded");
    assert.equal(await status.evaluate(el => el.previousElementSibling.id), "status-doc");
    const saved = await page.evaluate(() => window.TypeRGenerative.load());
    await status.focus();
    assert.ok(await page.locator("#local-model-tip").isVisible());
    await status.press("Enter");
    assert.ok(await popup.isVisible());
    assert.equal(await models.locator("option").count(), 3);
    await models.selectOption("flux3-klein");
    await page.waitForFunction(() => document.querySelector("#local-model-popup .local-model__action")?.textContent === "Download");
    assert.equal(await action.isEnabled(), true);
    assert.equal(await status.textContent(), "No model loaded");
    await models.press("Escape");
    assert.equal(await popup.isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), "status-local");
    await status.press("Space");
    assert.ok(await popup.isVisible());
    assert.equal(await models.inputValue(), "flux3-klein", "remember the last local choice without changing the cloud provider");
    await status.click();
    assert.equal(await popup.isVisible(), false);
    await status.click();
    await page.locator("#start h1").click();
    assert.equal(await popup.isVisible(), false);
    assert.deepEqual(await page.evaluate(() => window.TypeRGenerative.load()), saved, "browsing preserves the cloud provider");
    console.log("ok start screen, status placement, focus details, Enter, Escape, Space, outside click, no provider change");

    // Controlled worker transport in the real editor. No model data or network.
    await page.evaluate(() => {
      const actual = window.Worker;
      const state = window.fakeInpaint = { installed: false, fills: 0, loads: 0, released: 0 };
      const original = window.caches.open.bind(window.caches);
      window.caches.open = async name => name === window.TypeRLamaFiles.cache
        ? { match: async () => state.installed ? new Response() : undefined } : original(name);
      window.Worker = class {
        constructor(url, options) {
          if (!String(url).includes("lama-worker.js")) return new actual(url, options);
        }
        postMessage({ id, task, image }) {
          const reply = payload => this.onmessage({ data: { id, ...payload } });
          if (task === "download") {
            reply({ progress: { phase: "download", loaded: 1, total: 2 } });
            state.finishDownload = () => { state.installed = true; reply({ done: true }); };
          } else if (task === "load") {
            state.loads++;
            state.crash = () => this.onerror({ message: "Out of memory" });
            state.ready = () => reply({ device: "wasm" });
          } else if (task === "release") {
            state.released++;
            reply({ done: true });
          } else {
            state.fills++;
            state.ack = () => reply({ image, device: "wasm", ms: 10 });
          }
        }
        terminate() {}
      };
    });
    const waitAction = text => page.waitForFunction(text => document.querySelector("#local-model-popup .local-model__action")?.textContent === text, text);
    await status.click();
    await models.selectOption("lama-manga");
    await waitAction("Download");
    await action.click();
    await waitAction("Downloading…");
    assert.ok(await action.isDisabled());
    await models.press("Escape");
    await status.press("Enter");
    assert.equal(await models.inputValue(), "lama-manga");
    await waitAction("Downloading…");
    assert.equal(await popup.locator("progress").evaluate(p => p.value), 0.5);
    await page.evaluate(() => window.fakeInpaint.finishDownload());
    await waitAction("Load Model");
    assert.equal(await status.textContent(), "No model loaded");
    await action.click();
    await waitAction("Loading…");
    await page.evaluate(() => window.fakeInpaint.crash());
    await waitAction("Load Model");
    assert.equal(await status.textContent(), "LaMa Manga failed");
    assert.match(await page.locator("#local-model-tip").textContent(), /Out of memory/);
    await action.click();
    await waitAction("Loading…");
    await page.evaluate(() => window.fakeInpaint.ready());
    await waitAction("Unload Model");
    assert.match(await page.locator("#local-model-tip").textContent(), /CPU \(WASM\).*Loaded/);
    assert.equal(await page.evaluate(() => window.fakeInpaint.loads), 2);
    await models.press("Escape");
    console.log("ok simulated download and progress reconnect, failed load, retry, CPU details");

    await page.evaluate(async () => {
      const gen = window.TypeRGenerative;
      gen.save({ ...gen.load(), service: "local", models: { local: "lama-manga" } });
      window.testPage = async name => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 768;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 768, 768);
        ctx.fillStyle = "black";
        for (let i = 0; i < 768; i += 20) ctx.fillRect(0, i, 768, 2);
        ctx.fillRect(350, 350, 61, 48);
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        await window.TypeRApp.openFiles([new File([blob], name + ".png", { type: "image/png" })]);
        const { ops } = window.TypeRPhotoshop;
        ops.quietSelection(ops.maskSelection(new Uint8ClampedArray(160 * 160).fill(255), 160, 160, 304, 304), "Synthetic selection");
      };
      await window.testPage("First");
    });
    const toolbar = page.locator("#ctxbar");
    const toolAction = toolbar.locator(".local-model__action");
    await toolbar.getByRole("button", { name: "Generative Fill", exact: true }).click();
    await toolbar.locator(".btn--main").click();
    await page.waitForFunction(() => window.fakeInpaint.fills === 1).catch(async error => {
      console.error(await page.evaluate(() => ({ state: window.TypeRGenerative.localState(), tray: document.querySelector(".gentray")?.innerText,
        loads: window.fakeInpaint.loads, fills: window.fakeInpaint.fills, layers: window.TypeRPhotoshop.app.doc?.state.layers.map(l => l.name),
        toolbar: document.querySelector("#ctxbar").innerText, service: window.TypeRGenerative.load().service })), run.errors);
      throw error;
    });
    await page.evaluate(() => window.testPage("Second"));
    assert.ok(await toolAction.isDisabled());
    await toolbar.locator(".btn--main").click();
    await page.waitForFunction(() => document.querySelector(".gentray__job.is-waiting"));
    await page.evaluate(() => { const { app, ops } = window.TypeRPhotoshop; ops.closeDoc(app.doc); });
    await page.waitForFunction(() => !document.querySelector(".gentray__job.is-waiting"));
    await page.evaluate(() => { const { app, ops } = window.TypeRPhotoshop; ops.closeDoc(app.doc); });
    assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().busy), true);
    await page.evaluate(() => window.fakeInpaint.ack());
    await page.waitForFunction(() => !window.TypeRGenerative.localState().busy);
    assert.equal(await page.evaluate(() => window.fakeInpaint.fills), 1);
    assert.equal(await status.textContent(), "LaMa Manga");
    await status.click();
    await waitAction("Unload Model");
    await action.click();
    await waitAction("Load Model");
    assert.equal(await page.evaluate(() => window.fakeInpaint.released), 1);
    console.log("ok real editor closed both queued and active synthetic pages, deferred release until the fake tile completed");

    await models.press("Escape");
    await page.evaluate(async () => {
      const detect = window.TypeRTextMask;
      detect.available = () => true;
      window.detections = [];
      detect.detect = pixels => new Promise(resolve => {
        const mask = new Uint8ClampedArray(pixels.width * pixels.height);
        for (let y = 304; y < 464; y++) mask.fill(255, pixels.width * y + 304, pixels.width * y + 464);
        window.detections.push(() => resolve({ mask }));
      });
      await window.testPage("Batch 1");
      await window.testPage("Batch 2");
      window.TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.label === "Remove Text on Several Pages…").action();
    });
    await page.locator(".modal--tbatch .modal__foot .btn--main").click();
    await page.waitForFunction(() => window.detections.length);
    assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().busy), true, "batch reserves local files during detection");
    await page.evaluate(() => {
      const gen = window.TypeRGenerative;
      gen.save({ ...gen.load(), models: { local: "flux3-klein" } });
      window.detections.shift()();
    });
    for (let index = 0; index < 2; index++) {
      if (index) {
        await page.waitForFunction(() => window.detections.length);
        await page.evaluate(() => window.detections.shift()());
      }
      await page.waitForFunction(n => window.fakeInpaint.fills === n, 2 + index);
      await page.evaluate(() => window.fakeInpaint.ack());
    }
    await page.waitForFunction(() => !window.TypeRGenerative.localState().busy);
    assert.equal(await page.evaluate(() => window.TypeRGenerative.localState().model), "lama-manga");
    assert.equal(await page.evaluate(() => window.fakeInpaint.fills), 3);
    console.log("ok a two-page Remove Text batch retains the chosen model while detection and fills are pending");
    assert.deepEqual(run.errors, []);
  } finally {
    if (app) await app.close();
    clean(profile);
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
