// Run the real local detector through Detect Text, batch review and Prepare CLRD. Run after npm run content.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const desktop = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const executable = args.find(arg => arg !== "--cpu");
const cpuOnly = args.includes("--cpu");
const profile = fs.mkdtempSync(path.join(desktop, "dist/text-mask-test-"));

async function main() {
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  let electron, child;
  try {
    const switches = ["--host-resolver-rules=MAP * ~NOTFOUND", "--no-proxy-server"];
    if (cpuOnly) switches.push("--disable-gpu");
    electron = await _electron.launch({ executablePath: executable || require("electron"), args: executable ? switches : [desktop, ...switches], env });
    child = electron.process();
    await electron.evaluate(({ BrowserWindow, protocol, session }) => {
      BrowserWindow.prototype.show = function () {};
      BrowserWindow.prototype.showInactive = function () {};
      BrowserWindow.getAllWindows().forEach(win => {
        win.webContents.setBackgroundThrottling(false);
        win.hide();
      });
      global.textTest = { outside: [], missing: false, model: 0 };
      protocol.unhandle("typer");
      protocol.handle("typer", request => {
        if (request.url.endsWith("/comictextdetector.pt.onnx")) {
          global.textTest.model++;
          if (global.textTest.missing) return new Response("", { status: 404 });
        }
        return global.typerTest.serve(request);
      });
      session.defaultSession.webRequest.onBeforeRequest((details, reply) => {
        if (/^https?:/.test(details.url)) {
          global.textTest.outside.push(details.url);
          reply({ cancel: true });
          return;
        }
        reply({});
      });
    });
    const page = await electron.firstWindow();
    page.setDefaultTimeout(cpuOnly ? 600000 : 180000);
    const errors = [];
    let failure;
    let device;
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", event => {
      if (event.text().includes("Detect Text failed")) failure = event.text();
      const completed = event.text().match(/local text detection finished.*\((WebGPU|CPU)\)/);
      if (completed) device = completed[1];
      if (event.text().includes("local text detection") || failure === event.text()) console.log(event.text());
    });
    const poll = { polling: 100 };
    await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"), null, poll);
    await page.evaluate(() => document.querySelector("dialog.onboard .onboard__skip")?.click());
    await page.waitForFunction(() => window.TypeRApp?.booted, null, poll);
    console.log("TypeR started with external requests blocked");
    await page.evaluate(async () => {
      // Simulate an older configuration and ensure its remote URL is ignored.
      localStorage.setItem("typer.web.textmask", JSON.stringify({ url: "http://127.0.0.1:18790", confidence: 0.2 }));
      const canvas = document.createElement("canvas");
      canvas.width = 900;
      canvas.height = 1100;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "black";
      ctx.font = "42px Yu Gothic, sans-serif";
      ctx.fillText("今日もいい天気ですね。", 110, 325);
      const vertical = ["日本語の漫画", "縦書きの文章"];
      for (let col = 0; col < vertical.length; col++) {
        [...vertical[col]].forEach((letter, row) => ctx.fillText(letter, 700 - col * 52, 520 + 46 * row));
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await TypeRApp.openFiles([new File([blob], "Japanese detector fixture.png", { type: "image/png" })]);
    });
    const detect = () => page.evaluate(() => TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.id === "Select: Text").action());
    const check = async () => {
      await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.selection, null, poll);
      assert(!failure, failure);
      const totals = await page.evaluate(() => {
        const { ops, app } = TypeRPhotoshop;
        const source = ops.reshapePage();
        const mask = ops.selectionFullMask(app.doc.state.selection);
        const counts = (x0, x1, y0, y1) => {
          let ink = 0;
          let selected = 0;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const index = y * source.width + x;
              if (source.data[index * 4] > 100) continue;
              ink++;
              if (mask[index]) selected++;
            }
          }
          return selected / ink;
        };
        return {
          horizontal: counts(100, 680, 260, 350),
          vertical: counts(620, 770, 465, 790),
          outside: mask.slice(0, source.width * 150).some(Boolean)
        };
      });
      assert(totals.horizontal > 0.90, JSON.stringify(totals));
      assert(totals.vertical > 0.90, JSON.stringify(totals));
      assert.equal(totals.outside, false);
      console.log("Text ink coverage", totals);
    };

    await detect();
    await check();
    console.log("ok Select > Text with local inference");
    // Optional private regression fixture: Joou Heika, chapter 16, raw page 026.
    if (process.env.TYPER_TEST_JOOU_026) {
      const bytes = fs.readFileSync(process.env.TYPER_TEST_JOOU_026).toString("base64");
      const counts = await page.evaluate(async encoded => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))]));
        const { width, height } = bitmap;
        if (width !== 1740 || height !== 2476) throw Error("Expected the original 1740 x 2476 page 026");
        const ctx = new OffscreenCanvas(width, height).getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const { mask } = await TypeRTextMask.detect(ctx.getImageData(0, 0, width, height));
        // Hand-marked dialogue runs, in 1024-long-edge coordinates.
        const boxes = [[580,285,665,485], [240,536,317,736], [130,670,228,878], [476,705,615,927]];
        const hits = boxes.map(() => 0);
        let outside = 0;
        for (let i = 0; i < mask.length; i++) {
          if (!mask[i]) continue;
          const x = i % width * 1024 / height, y = Math.floor(i / width) * 1024 / height;
          const k = boxes.findIndex(([l,t,r,b]) => x >= l && x < r && y >= t && y < b);
          if (k < 0) outside++; else hits[k]++;
        }
        return { hits, outside };
      }, bytes);
      const baseline = [19351, 21942, 26752, 37917];
      assert(counts.hits.every((n, i) => n >= baseline[i] * 0.99), JSON.stringify(counts));
      assert(counts.outside < 100, JSON.stringify(counts));
      console.log("ok page 026 dialogue and art", counts);
    }
    if (cpuOnly) {
      assert.equal(device, "CPU");
      assert.deepEqual(errors, []);
      return;
    }

    await page.evaluate(() => TypeRPhotoshop.ops.rectangle(98, 270, 665, 341, "new"));
    await detect();
    const crop = await page.evaluate(() => {
      const { app, ops } = TypeRPhotoshop;
      const source = ops.reshapePage();
      const selection = app.doc.state.selection;
      const mask = ops.selectionFullMask(selection);
      let ink = 0, selected = 0, outside = 0;
      for (let i = 0; i < mask.length; i++) {
        const x = i % source.width, y = Math.floor(i / source.width);
        if (x < 98 || x >= 665 || y < 270 || y >= 341) outside += mask[i];
        else if (source.data[i * 4] < 100) { ink++; selected += mask[i]; }
      }
      return { source: selection.source, coverage: selected / ink, outside };
    });
    assert.equal(crop.source, "text");
    assert(crop.coverage > 0.90, JSON.stringify(crop));
    assert.equal(crop.outside, 0);
    console.log("ok local crop selects one text run and excludes other lettering", crop);

    await page.evaluate(() => {
      localStorage.setItem("typer.web.textBatch", JSON.stringify({ which: "plain" }));
      TypeRPhotoshop.ops.quietSelection(null, "Clear");
      TypeRApp.startTextBatch();
    });
    await page.waitForSelector(".tbatch");
    await page.getByRole("button", { name: "Review Page by Page" }).click();
    await page.locator(".reviewbar .btn--main").waitFor();
    await check();
    await page.locator(".reviewbar [title='Stop']").click();
    await page.waitForSelector(".reviewbar", { state: "hidden" });
    console.log("ok batch review uses the same offline mask");

    const batchCLRD = async (withMask) => {
      await page.evaluate(async (withMask) => {
        const { app } = TypeRPhotoshop;
        const doc = app.doc;
        const root = await navigator.storage.getDirectory();
        const target = await root.getDirectoryHandle(withMask ? "clrd-detected" : "clrd-fallback", { create: true });
        let source, input, originalBytes;
        if (withMask) {
          localStorage.setItem("typer.web.batchSave", JSON.stringify({ formats: { psd: false, png: true } }));
        } else {
          source = await root.getDirectoryHandle("clrd-originals", { create: true });
          input = await source.getFileHandle(doc.name.replace(/\.png$/, ".psd"), { create: true });
          originalBytes = new Uint8Array(await TypeRPSD.write(doc, input.name));
          const writer = await input.createWritable();
          await writer.write(originalBytes);
          await writer.close();
        }
        window.clrdTest = { doc, state: doc.state, historyIndex: doc.historyIndex, savedId: doc.savedId, handle: doc.handle, name: doc.name, target, input, originalBytes };
        window.showDirectoryPicker = async ({ id }) => id === "typer-batch-source" ? source : target;
        TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.label === "Batch Save…").action();
      }, withMask);
      const dialog = page.locator(".modal--batch");
      const sections = dialog.locator(".bsave__step");
      const picker = { name: "Choose a folder…" };
      const action = dialog.getByRole("combobox", { name: "Action" });
      const save = dialog.getByRole("button", { name: "Save", exact: true });
      if (withMask) {
        await dialog.getByLabel("Run an action first").check();
        await action.selectOption({ label: "Prepare CLRD" });
        await sections.nth(1).getByRole("button", picker).click();
        assert(await save.isDisabled(), "Prepare CLRD must require PSD");
        await dialog.getByRole("checkbox", { name: "PSD", exact: true }).check();
      } else {
        assert.equal(await action.locator("option:checked").textContent(), "Prepare CLRD", "selected action persists");
        await dialog.getByRole("button", { name: "A folder", exact: true }).click();
        await sections.nth(0).getByRole("button", picker).click();
        await dialog.getByRole("button", { name: "Another folder", exact: true }).click();
        await sections.nth(1).getByRole("button", picker).click();
      }
      await save.click();
      await page.getByText(withMask ? /Images saved: 1\./ : /Could not detect text for the CLRD mask on:/).first().waitFor();
      const result = await page.evaluate(async () => {
        const { doc, state, historyIndex, savedId, handle, name, target, input, originalBytes } = window.clrdTest;
        const psd = await target.getDirectoryHandle("PSD");
        const output = await (await psd.getFileHandle(name.replace(/\.png$/, ".psd"))).getFile();
        const copy = await TypeRPhotoshop.ops.readDetached(output, output.name);
        try {
          const png = await target.getDirectoryHandle("PNG");
          const [base, group] = copy.state.layers;
          const sourceAfter = input && new Uint8Array(await (await input.getFile()).arrayBuffer());
          return {
            originalUnchanged: TypeRPhotoshop.app.doc === doc && doc.state === state && doc.historyIndex === historyIndex && doc.savedId === savedId && doc.handle === handle && doc.name === name,
            sourceUnchanged: !sourceAfter || sourceAfter.length === originalBytes.length && sourceAfter.every((byte, at) => byte === originalBytes[at]),
            png: (await png.getFileHandle(name)).name,
            layers: copy.state.layers.map(({ name, kind }) => [name, kind]),
            mask: group.mask ? {
              backdrop: group.mask.defaultColor,
              revealed: group.mask.canvas.getContext("2d").getImageData(0, 0, group.mask.canvas.width, group.mask.canvas.height).data.some((value, index) => index % 4 === 0 && value === 255),
            } : null,
            basePixel: [...base.bitmap.getContext("2d").getImageData(0, 0, 1, 1).data],
          };
        } finally {
          TypeRPhotoshop.ops.dropDetached(copy);
        }
      });
      assert.deepEqual(result, {
        originalUnchanged: true,
        sourceUnchanged: true,
        png: "Japanese detector fixture.png",
        layers: [["Base Image", "raster"], ["CLRD", "group"]],
        mask: withMask ? { backdrop: 0, revealed: true } : null,
        basePixel: [255, 255, 255, 255],
      });
    };
    await batchCLRD(true);
    console.log("ok Batch Save writes masked CLRD PSD and PNG copies without changing the tab");

    // Cancel while the worker is active, then verify a cold worker reports missing assets.
    const abort = await page.evaluate(async () => {
      const controller = new AbortController();
      const job = TypeRTextMask.detect(TypeRPhotoshop.ops.reshapePage(), { signal: controller.signal });
      setTimeout(() => controller.abort(), 40);
      try {
        await job;
        return "completed";
      } catch (error) {
        return error.name;
      }
    });
    assert.equal(abort, "AbortError");
    await electron.evaluate(() => { global.textTest.missing = true; });
    await page.evaluate(() => {
      TypeRPhotoshop.ops.quietSelection(null, "Clear");
      localStorage.setItem("typer.web.textmask", JSON.stringify({ localConfidence: 0.51 }));
    });
    await detect();
    await page.getByText(/The text detection didn't go through/).first().waitFor();
    assert.match(failure, /Couldn't read the local Comic Text Detector model/);
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.state.selection), null);
    await batchCLRD(false);
    console.log("ok Batch Save reports a failed detection and still saves unmasked CLRD");
    await electron.evaluate(() => { global.textTest.missing = false; });
    failure = undefined;
    await detect();
    await check();

    await checkSelectionEngines(page);

    // Optional private check: the two patterned bubbles on Chapter 37, page 009.
    if (process.env.TYPER_TEST_PATTERNED_PSD) {
      const bytes = fs.readFileSync(process.env.TYPER_TEST_PATTERNED_PSD).toString("base64");
      const counts = await page.evaluate(async encoded => {
        const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
        localStorage.removeItem("typer.web.textmask");
        localStorage.setItem("typer.web.flowOffered", "1");
        await TypeRApp.openFiles([new File([bytes], "009.psd", { type: "image/vnd.adobe.photoshop" })]);
        const { app, ops } = TypeRPhotoshop;
        const source = ops.reshapePage();
        if (app.doc.name !== "009.psd" || source.width !== 1742 || source.height !== 2476) throw Error("Expected Chapter 37 page 009");
        const { mask: whole } = await TypeRTextMask.detect(source);
        const action = TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.id === "Select: Text").action;
        const totals = [];
        for (const [left, top, right, bottom] of [[137, 590, 281, 973], [1225, 182, 1412, 474]]) {
          ops.rectangle(left, top, right, bottom, "new");
          await action();
          const selection = app.doc.state.selection;
          const local = ops.selectionFullMask(selection);
          let baseline = 0, shared = 0, selected = 0, outside = 0;
          for (let i = 0; i < local.length; i++) {
            const x = i % source.width, y = Math.floor(i / source.width);
            if (x < left || x >= right || y < top || y >= bottom) outside += local[i];
            else {
              selected += local[i];
              if (whole[i] && source.data[i * 4] < 100) { baseline++; shared += local[i]; }
            }
          }
          totals.push({ source: selection.source, baseline, shared, outside, fraction: selected / ((right - left) * (bottom - top)) });
        }
        return totals;
      }, bytes);
      for (const result of counts) {
        assert.equal(result.source, "text");
        assert(result.baseline > 4000 && result.shared / result.baseline > 0.97, JSON.stringify(result));
        assert.equal(result.outside, 0);
        assert(result.fraction < 0.70, JSON.stringify(result));
      }
      console.log("ok both patterned balloons are selected independently", counts);
    }
    const { outside, model } = await electron.evaluate(() => global.textTest);
    assert(model >= 2, "expected the original and restarted workers to load the local model");
    assert(!outside.some(url => /temizle|127\.0\.0\.1:18790/.test(url)), outside.join("\n"));
    assert.deepEqual(errors, []);
    console.log("ok cancellation, missing model, recovery, and zero detector network requests");
  } finally {
    if (electron && child?.exitCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      await electron.evaluate(({ app }) => app.exit(0)).catch(() => child.kill());
      await exited;
    }
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
// Exercise the real menu, preprocessing, PNG encoder, block filters and margin changes.
// Only inference and the remote service are simulated. A solid answer forces clipping
// at the edges and inside the hole, even when the cleanup margin grows.
async function checkSelectionEngines(page) {
  const results = await page.evaluate(async () => {
    const { app, ops } = TypeRPhotoshop;
    const command = label => TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.label === label).action();
    const page = ops.reshapePage();
    const worker = window.Worker, request = window.fetch;
    const settings = TypeRGenerative.load(), prefs = localStorage.getItem("typer.web.textmask");
    const inputs = [], results = [];
    const inspect = ({ data, width, height }) => {
      let ink = 0, hidden = 0;
      for (let i = 0; i < width * height; i++) {
        const x = i % width, y = Math.floor(i / width);
        if (data[4 * i] < 100) ink++;
        if (x >= 90 && x < 180 && y >= 20 && y < 90 && data[4 * i] !== 255) hidden++;
      }
      inputs.push({ width, height, ink, hidden });
    };
    window.Worker = class {
      constructor(url, options) { this.engine = options.name; }
      terminate() {}
      postMessage(input) {
        inspect(input);
        const { width, height } = input;
        const mask = new Uint8Array(width * height).fill(1);
        const blocks = [{ left: 0, top: 0, right: width, bottom: height, type: 0, mask }];
        if (width === 580) blocks.push({ left: 100, top: 30, right: 160, bottom: 70, type: 1 });
        this.onmessage({ data: this.engine === "typer" ? { blocks } : { mask } });
      }
    };
    window.fetch = async (url, options) => {
      if (String(url).endsWith("/health")) return Response.json({ status: "ok" });
      if (!String(url).includes("/v1/mask?")) return request(url, options);
      const bitmap = await createImageBitmap(options.body.get("file"));
      const { width, height } = bitmap;
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      inspect(ctx.getImageData(0, 0, width, height));
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, width, height);
      return new Response(await canvas.convertToBlob());
    };
    try {
      for (const engine of ["typer", "safink", "online"]) {
        localStorage.setItem("typer.web.textmask", JSON.stringify({ engine, url: "http://127.0.0.1:18790" }));
        TypeRGenerative.save({ ...settings, service: "gemini", oneGeneration: false });
        ops.quietSelection(null, "Clear");
        await command("Text");
        const whole = inputs.pop();
        ops.rectangle(80, 250, 660, 370, "new");
        ops.rectangle(170, 270, 260, 340, "subtract");
        const allowed = ops.selectionFullMask(app.doc.state.selection);
        const check = () => {
          const selection = app.doc.state.selection;
          if (selection?.source !== "text") return false;
          const selected = ops.selectionFullMask(selection);
          return selected.some(Boolean) && !selected.some((v, i) => v && !allowed[i]);
        };
        await command("Text");
        const crop = inputs.pop();
        const clipped = check();
        command("One Generation");
        const margin = TypeRGenerative.load().oneGeneration && check();
        let filtered = true, positioned = true;
        if (engine === "typer") {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const frames = document.querySelectorAll(".text-block");
          const [x, y] = TypeRApp.toScreen(80, 250);
          positioned = frames.length === 1 && Math.abs(parseFloat(frames[0].style.left) - x) < 1 &&
            Math.abs(parseFloat(frames[0].style.top) - y) < 1;
          const toggle = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "1", code: "Digit1", altKey: true, bubbles: true }));
          toggle();
          filtered = !app.doc.state.selection;
          toggle();
          filtered &&= check();
        }
        results.push({ engine, whole, crop, clipped, margin, filtered, positioned });
      }
    } finally {
      window.Worker = worker;
      window.fetch = request;
      TypeRGenerative.save(settings);
      localStorage.setItem("typer.web.textmask", prefs);
    }
    return { results, width: page.width, height: page.height };
  });
  for (const result of results.results) {
    const { whole, crop, engine } = result;
    assert.deepEqual([whole.width, whole.height], [results.width, results.height]);
    assert(crop && crop.width === 580 && crop.height === 120 && crop.ink && !crop.hidden, JSON.stringify(result));
    assert(result.clipped && result.margin && result.filtered && result.positioned, JSON.stringify(result));
    console.log("ok", engine, "selection input, clipping and margin changes");
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
