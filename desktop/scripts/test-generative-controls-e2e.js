// Real settings, toolbar, and canvas pipeline; synthetic generation only. No real profile or pages.
// Run after `npm run content`. Optional first argument tests a packaged executable.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");

const desktop = path.resolve(__dirname, "..");
fs.mkdirSync(path.join(desktop, "dist"), { recursive: true });
const profile = fs.mkdtempSync(path.join(desktop, "dist", "generative-controls-"));

async function main() {
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9" };
  delete env.ELECTRON_RUN_AS_NODE;
  let electron, child;
  try {
    electron = await _electron.launch({ executablePath: process.argv[2] || require("electron"), args: process.argv[2] ? [] : [desktop], env });
    child = electron.process();
    await electron.evaluate(({ BrowserWindow }) => {
      BrowserWindow.prototype.show = function () {};
      BrowserWindow.prototype.showInactive = function () {};
      BrowserWindow.prototype.focus = function () {};
      BrowserWindow.getAllWindows().forEach(window => window.hide());
    });
    const page = await electron.firstWindow();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**/*", route => route.abort());
    const boot = async () => {
      await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"));
      await page.evaluate(() => document.querySelector("dialog.onboard .onboard__skip")?.click());
      await page.waitForFunction(() => window.TypeRApp?.booted);
    };
    await boot();
    assert.equal(await page.evaluate(() => window.TypeRGenerative.load().alignResult), true);
    await page.evaluate(() => {
      const Gen = window.TypeRGenerative;
      Gen.save({ service: "google", keys: { google: "synthetic-never-sent" }, models: { google: "gemini-nano-banana-2.1" }, custom: {}, quality: {}, matchTones: true });
    });
    assert.equal(await page.evaluate(() => window.TypeRGenerative.load().alignResult), true);

    const controls = async (align, tones) => {
      await page.evaluate(() => { window.TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.label === "Settings…").action(); });
      await page.waitForSelector(".gensettings", { state: "attached" });
      const before = await page.evaluate(({ align, tones }) => {
        Array.from(document.querySelectorAll(".settings__nav button")).find(button => button.textContent.trim() === "Generative Fill").click();
        const checkbox = text => Array.from(document.querySelectorAll(".gensettings .set__label")).find(label => label.textContent === text).closest("label").querySelector('input[type="checkbox"]');
        const alignment = checkbox("Align generated results"), matching = checkbox("Match the page's tones");
        const before = { align: alignment.checked, tones: matching.checked };
        alignment.checked = align; matching.checked = tones;
        document.querySelector(".modal__foot .btn--main").click();
        return before;
      }, { align, tones });
      await page.waitForFunction(({ align, tones }) => {
        const saved = window.TypeRGenerative.load();
        return saved.alignResult === align && saved.matchTones === tones;
      }, { align, tones });
      return before;
    };
    assert.deepEqual(await controls(false, false), { align: true, tones: true });
    await page.reload(); await boot();
    assert.deepEqual(await page.evaluate(() => { const saved = window.TypeRGenerative.load(); return [saved.alignResult, saved.matchTones]; }), [false, false]);
    assert.deepEqual(await controls(false, false), { align: false, tones: false });
    console.log("ok settings: alignment defaults on for old profiles, both switches save and survive reload");

    // The toolbar must forward the saved switches, not just direct operation calls.
    await page.evaluate(async () => {
      const { app, ops } = window.TypeRPhotoshop;
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 768;
      const ctx = canvas.getContext("2d"); ctx.fillStyle = "white"; ctx.fillRect(0, 0, 768, 768);
      ctx.fillStyle = "black"; ctx.fillRect(350, 0, 4, 768);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await window.TypeRApp.openFiles([new File([blob], "Synthetic raw generation.png", { type: "image/png" })]);
      window.auditOriginal = ctx.getImageData(0, 0, 768, 768).data;
      window.auditWorkers = 0;
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url, options) { if (String(url).includes("align-worker")) window.auditWorkers++; super(url, options); }
      };
      window.TypeRGenerative.generate = async ({ canvas }) => {
        const out = document.createElement("canvas"); out.width = canvas.width; out.height = canvas.height;
        const context = out.getContext("2d"), pixels = context.createImageData(out.width, out.height);
        for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) pixels.data.set([70 + x % 160, 80 + y % 150, 110 + (x + y) % 130, 255], (y * out.width + x) * 4);
        context.putImageData(pixels, 0, 0);
        window.auditExpected = context.getImageData(128, 128, 320, 320).data;
        return createImageBitmap(out);
      };
      const generate = ops.generativeFill;
      ops.generativeFill = async function (options, ...rest) {
        window.auditOptions = { align: options.align, matchTones: options.matchTones };
        window.auditResult = await generate.call(this, options, ...rest);
        return window.auditResult;
      };
      ops.quietSelection(ops.maskSelection(new Uint8ClampedArray(320 * 320).fill(255), 320, 320, 224, 224), "Synthetic selection");
    });
    await page.waitForFunction(() => document.querySelector("#ctxbar .ctxbar__gen"));
    await page.evaluate(() => document.querySelector("#ctxbar .ctxbar__gen").click());
    await page.waitForFunction(() => document.querySelector("#ctxbar .ctxbar__prompt"));
    await page.evaluate(() => {
      const input = document.querySelector("#ctxbar .ctxbar__prompt"); input.value = "Synthetic result"; input.dispatchEvent(new Event("input"));
      Array.from(document.querySelectorAll("#ctxbar button")).find(button => button.textContent.trim() === "Generate").click();
    });
    await page.waitForFunction(() => window.auditResult);
    const raw = await page.evaluate(() => {
      const { app, paintDoc } = window.TypeRPhotoshop, doc = app.doc;
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 768;
      const ctx = canvas.getContext("2d"); paintDoc(doc, ctx);
      const actual = ctx.getImageData(224, 224, 320, 320).data;
      const whole = ctx.getImageData(0, 0, 768, 768).data;
      let selectedDifferences = 0, outsideDifferences = 0;
      for (let i = 0; i < actual.length; i++) if (actual[i] !== window.auditExpected[i]) selectedDifferences++;
      for (let y = 0; y < 768; y++) for (let x = 0; x < 768; x++) {
        if (x >= 224 && x < 544 && y >= 224 && y < 544) continue;
        for (let c = 0; c < 4; c++) { const i = (y * 768 + x) * 4 + c; if (whole[i] !== window.auditOriginal[i]) outsideDifferences++; }
      }
      return { options: window.auditOptions, workers: window.auditWorkers, selectedDifferences, outsideDifferences, placement: window.auditResult.how };
    });
    assert.deepEqual(raw, { options: { align: false, matchTones: false }, workers: 0, selectedDifferences: 0, outsideDifferences: 0, placement: "as is" });
    console.log("ok both off: toolbar result retains every returned RGBA value, skips alignment workers, and clips to the selection");

    // Re-enable alignment and use a known global shift as a positive control.
    assert.deepEqual(await controls(true, false), { align: false, tones: false });
    const aligned = await page.evaluate(async () => {
      const { app, ops } = window.TypeRPhotoshop;
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 768;
      const ctx = canvas.getContext("2d"); ctx.fillStyle = "white"; ctx.fillRect(0, 0, 768, 768);
      ctx.fillStyle = "black"; ctx.fillRect(358, 0, 4, 768);
      for (let i = 0; i < 20; i++) { ctx.fillStyle = i % 2 ? "#707070" : "#202020"; ctx.fillRect(120 + (i * 83) % 510, 110 + (i * 127) % 520, 9 + (i * 7) % 24, 7 + (i * 11) % 29); }
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await window.TypeRApp.openFiles([new File([blob], "Synthetic global shift.png", { type: "image/png" })]);
      const result = await ops.generativeFill({ doc: app.doc, selection: ops.maskSelection(new Uint8ClampedArray(320 * 320).fill(255), 320, 320, 224, 224), align: true, matchTones: false, draw: async image => {
        const out = document.createElement("canvas"); out.width = image.width; out.height = image.height;
        const context = out.getContext("2d"); context.fillStyle = "white"; context.fillRect(0, 0, out.width, out.height); context.drawImage(image, 12, 0);
        return createImageBitmap(out);
      } });
      return { placement: result.how, error: result.error, workers: window.auditWorkers };
    });
    assert.notEqual(aligned.placement, "as is");
    assert.ok(aligned.error < 1);
    assert.ok(aligned.workers > 0);
    console.log("ok alignment on: existing registration still corrects a 12-pixel global shift");
    assert.deepEqual(await controls(false, true), { align: true, tones: false });
    assert.deepEqual(await page.evaluate(() => { const saved = window.TypeRGenerative.load(); return [saved.alignResult, saved.matchTones]; }), [false, true]);

    const blankFill = async (service, mixed, expected) => {
      const backgrounds = await page.evaluate(async ({ service, mixed }) => {
        const { ops } = window.TypeRPhotoshop;
        const Gen = window.TypeRGenerative;
        Gen.save({ ...Gen.load(), service });
        const canvas = document.createElement("canvas");
        const size = canvas.width = canvas.height = 384;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, size, size);
        ctx.fillStyle = "black";
        ctx.fillRect(86, 86, 6, 12);
        if (mixed) {
          for (let x = 206; x < 344; x += 8) ctx.fillRect(x, 206, 4, 138);
        }
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        await window.TypeRApp.openFiles([new File([blob], `Synthetic ${service} ${mixed ? "mixed" : "plain"}.png`, { type: "image/png" })]);
        const full = new Uint8ClampedArray(size * size);
        for (const [left, top] of mixed ? [[78, 78], [258, 258]] : [[78, 78]]) {
          for (let y = top; y < top + 24; y++) full.fill(255, y * size + left, y * size + left + 24);
        }
        window.auditFills = { generated: [], plain: 0, done: 0 };
        Gen.generate = async ({ settings, prompt, canvas }) => {
          window.auditFills.generated.push([Gen.modelOf(settings), prompt]);
          return createImageBitmap(canvas);
        };
        if (!window.auditFillHooks) {
          const { generativeFill, fillPlain } = ops;
          ops.generativeFill = async function (...args) {
            const result = await generativeFill.apply(this, args);
            if (result.outcome === "done") window.auditFills.done++;
            return result;
          };
          ops.fillPlain = function (doc, areas, ...args) {
            window.auditFills.plain += areas.length;
            return fillPlain.call(this, doc, areas, ...args);
          };
          window.auditFillHooks = true;
        }
        ops.quietSelection(ops.fullMaskSelection(full, "mask"), "Synthetic selection");
        return window.TypeRTextMask.areasOf(full, ctx.getImageData(0, 0, size, size).data, size, size, 1, 2)
          .map(area => Boolean(area.plain));
      }, { service, mixed });
      assert.deepEqual(backgrounds, mixed ? [true, false] : [true]);
      await page.evaluate(() => window.TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.label === "Generative Fill…").action());
      await page.waitForFunction(() => document.querySelector("#ctxbar .ctxbar__prompt"));
      await page.evaluate(service => {
        const input = document.querySelector("#ctxbar .ctxbar__prompt");
        if (input.disabled !== (service === "local")) throw Error("Unexpected prompt state");
        input.value = "";
        input.dispatchEvent(new Event("input"));
        Array.from(document.querySelectorAll("#ctxbar button")).find(button => button.textContent.trim() === "Generate").click();
      }, service);
      await page.waitForFunction(({ done, plain }) => window.auditFills.done + window.auditFills.plain >= done + plain, expected);
      assert.deepEqual(await page.evaluate(() => window.auditFills), expected);
    };
    await blankFill("local", false, { generated: [["lama-manga", ""]], plain: 0, done: 1 });
    await blankFill("local", true, { generated: [["lama-manga", ""], ["lama-manga", ""]], plain: 0, done: 2 });
    await blankFill("google", false, { generated: [], plain: 1, done: 0 });
    console.log("ok blank prompt: LaMa inpaints plain and mixed selections; Google still cleans a plain background directly");
    assert.deepEqual(errors, []);
    console.log("ok controls remain independent; no renderer errors");
  } finally {
    if (electron && child?.exitCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      await electron.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await exited;
    }
    const resolved = fs.realpathSync(profile);
    if (path.dirname(resolved).toLowerCase() !== fs.realpathSync(path.join(desktop, "dist")).toLowerCase()) throw Error("Unexpected test profile path");
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
