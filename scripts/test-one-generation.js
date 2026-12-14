// node scripts/test-one-generation.js
// Run the normal editor pipeline. Only the detector and desktop Gemini bridge are simulated.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ profile: "once-" + process.pid });
  try {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem("typer.web.generative", JSON.stringify({ service: "gemini", matchTones: false }));
      window.requests = [];
      window.bytes = async (canvas) => new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer());
      window.TypeRDesktop = { gemini: {
        status: async () => ({ connected: true }), onState(callback) { window.googleState = callback; },
        async generate(id, { image, model, prompt }) {
          const input = await createImageBitmap(new Blob([image]));
          const { width, height } = input;
          const canvas = Object.assign(document.createElement("canvas"), { width, height });
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(input, 0, 0);
          input.close();
          const sample = (x, y) => ctx.getImageData(x, y, 1, 1).data[0];
          requests.push({ width, height, model, prompt, corner: sample(2, 2), text: sample(80, 80) });
          // A different resolution, with every single pixel changed, even outside the mask.
          canvas.width = Math.ceil(width / 2);
          canvas.height = Math.ceil(height / 2);
          ctx.fillStyle = "#888";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          return { ok: true, value: await bytes(canvas) };
        },
      } };
    });
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    page.setDefaultTimeout(15000);
    await page.evaluate(async () => {
      const { ops, app } = TypeRPhotoshop;
      window.fixture = async (name, width = 620, height = 840, flat = false) => {
        const canvas = Object.assign(document.createElement("canvas"), { width, height });
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "#222";
        ctx.fillRect(0, 0, 12, 12);
        // A white balloon plus a coloured caption or screentone. The scan has just one detection.
        ctx.fillStyle = "#dcb45a";
        ctx.fillRect(140, 150, 100, 110);
        if (!flat) {
          ctx.fillStyle = "#333";
          for (let x = 0; x < 100; x += 4) {
            ctx.fillRect(140 + x, 150, 2, 110);
            if (width === 1689) ctx.fillRect(30 + x, 30, 2, 100);
          }
        }
        ctx.fillStyle = "#000";
        ctx.fillRect(74, 74, 12, 12);
        ctx.fillRect(184, 200, 16, 16);
        await ops.openBlob(new File([await bytes(canvas)], name), name);
        TypeRApp.setTool("lasso");
      };
      window.remember = () => {
        window.original = ops.reshapePage().data.slice();
        window.mask = ops.selectionFullMask(app.doc.state.selection);
      };
      window.verify = () => {
        const current = ops.reshapePage().data;
        let outside = 0, inside = 0;
        for (let i = 0; i < mask.length; i++) {
          const k = i * 4;
          if (mask[i]) inside += current[k] !== original[k];
          else for (let c = 0; c < 4; c++) outside += current[k + c] !== original[k + c];
        }
        if (outside || inside < 100) throw Error(JSON.stringify({ outside, inside }));
      };
      window.verifyFlat = () => {
        const { doc } = app;
        if (doc.state.layers.some(layer => layer.paint?.some(op => op.t === "patch"))) throw Error("Unexpected generated layer");
        const clean = doc.state.layers.find(layer => layer.clean);
        if (clean?.paint.length !== 2) throw Error("Expected both fills on TypeR Clean");
        const data = ops.reshapePage().data;
        const rgb = (x, y) => Array.from(data.slice((y * doc.width + x) * 4, (y * doc.width + x) * 4 + 3));
        return [rgb(80, 80), rgb(190, 208)];
      };
      TypeRTextMask.detect = async ({ width, height }) => {
        if (width === 1689) {
          // TypeR returns blocks with the detector's usual margin already included.
          return { blocks: [{ type: 2, left: 74, top: 74, right: 90, bottom: 90,
            x: 67, y: 67, w: 30, h: 30, mask: new Uint8Array(900).fill(1) }] };
        }
        const mask = new Uint8Array(width * height);
        if (width !== 700) for (const [x, y] of [[74,74], [184,200]]) {
          for (let j = y; j < y + 16; j++) mask.fill(1, j * width + x, j * width + x + 16);
        }
        return { mask };
      };
      await fixture("manual.png");
      ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
      ops.lasso([[75,75],[85,75],[85,85],[75,85]], "subtract");
      ops.lasso([[180,190],[210,190],[210,220],[180,220]], "add");
      remember();
    });
    const button = name => page.locator("#ctxbar").getByRole("button", { name, exact: true });
    const toggle = page.locator("#ctxbar .ctxbar__once input");
    const settings = page.locator("dialog.modal--settings");
    const advanced = settings.locator(".gensettings__advanced");
    const prompt = advanced.locator("textarea");
    const defaultPrompt = await page.evaluate(() => TypeRGenerative.GEMINI_DEFAULT_PROMPT);
    const custom = "Remove all lettering and sound effects.\nPreserve the original screentone.";
    const openSettings = async () => {
      await page.keyboard.press("ControlOrMeta+k");
      await settings.locator(".settings__nav").getByRole("button", { name: "Generative Fill" }).click();
    };
    const saveSettings = () => settings.locator(".modal__foot .btn--main").click();
    const done = () => page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.some(layer => layer.paint?.some(op => op.t === "patch")));
    await button("Generative Fill").click();
    assert.equal(await toggle.isChecked(), true, "Gemini defaults to one generation per page");
    assert.match(await toggle.locator("..").getAttribute("title"), /Save credits/);
    assert.match(defaultPrompt, /sound effects \(SFX\).*outlined lettering/);
    assert.ok(defaultPrompt.split(/\s+/).length < 60);
    await button("Generate").click();
    await done();
    const [request] = await page.evaluate(() => { verify(); return requests; });
    assert.equal(await page.evaluate(() => requests.length), 1);
    assert.deepEqual([request.model, request.width, request.height, request.corner, request.text], ["nano-banana", 620, 840, 34, 0]);
    assert.equal(request.prompt, defaultPrompt);
    await openSettings();
    assert.equal(await prompt.isVisible(), false);
    await advanced.locator("summary").click();
    assert.equal(await prompt.getAttribute("placeholder"), defaultPrompt);
    await advanced.getByRole("button", { name: "Edit default prompt" }).click();
    assert.equal(await prompt.inputValue(), defaultPrompt);
    await prompt.fill(custom.split("\n")[0]);
    await prompt.press("Enter");
    await page.keyboard.insertText(custom.split("\n")[1]);
    await saveSettings();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGenerationPrompt), custom);
    await openSettings();
    assert.match(await advanced.locator("summary").innerText(), /Custom prompt/);
    await advanced.locator("summary").click();
    assert.equal(await prompt.inputValue(), custom);
    await advanced.getByRole("button", { name: "Reset to Default" }).click();
    assert.equal(await prompt.inputValue(), "");
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGenerationPrompt), custom);
    await page.evaluate(async () => {
      TypeRPhotoshop.ops.undo();
      if (TypeRPhotoshop.ops.reshapePage().data.some((v, i) => original[i] !== v)) throw Error("Undo left changes");
      await fixture("detected.png", 640, 960);
    });
    await button("Detect Text").click();
    await button("Remove Text").waitFor();
    assert.equal(await toggle.isChecked(), true);
    const left = () => page.evaluate(() => TypeRPhotoshop.app.doc.state.selection.bounds.left);
    assert.equal(await left(), 68, "3 px detection margin plus 3 px for One Generation");
    await toggle.uncheck();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGeneration), false);
    assert.equal(await left(), 71);
    await toggle.check();
    assert.equal(await left(), 68, "toggling does not accumulate extra dilation");
    await page.evaluate(() => remember());
    await button("Remove Text").click();
    await done();
    assert.equal(await page.evaluate(() => { verify(); return requests.length; }), 2);
    assert.equal(await page.evaluate(() => TypeRPhotoshop.ops.reshapePage().data[(80 * 640 + 80) * 4]), 255,
      "Remove Text preserves white paper even if Gemini draws grey over the caption");
    await page.evaluate(async () => {
      await fixture("scan.png", 1689, 2400);
      await fixture("balloons.png", 660, 880, true);
      await fixture("empty.png", 700, 800);
      await fixture("long.png", 600, 4800);
      TypeRApp.startTextBatch(TypeRPhotoshop.app.docs.slice(-4));
    });
    const modal = page.locator("dialog.modal--tbatch");
    assert.equal(await modal.getByLabel("One Generation").isChecked(), true);
    await modal.getByRole("button", { name: "Start Now" }).click();
    await done();
    const batch = await page.evaluate(() => requests.slice(2).map(r => [r.width, r.height]));
    assert.deepEqual(batch, [[1689, 2400], [512, 4096]]);
    assert.deepEqual(await page.evaluate(() => requests.slice(1).map(r => r.prompt)), [custom, custom, custom]);
    assert.equal(await page.evaluate(() => {
      const scan = TypeRPhotoshop.app.docs.find(doc => doc.width === 1689);
      return scan.state.layers.find(layer => layer.paint?.some(op => op.t === "patch")).paint[0].clip.x;
    }), 64, "automatic batch uses the same extra margin on TypeR blocks");
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.docs.find(doc => doc.width === 660).state.layers.find(layer => layer.clean)?.paint.length), 2);

    // Both colours are recovered locally even when Google is disconnected.
    const localDone = () => page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.some(layer => layer.clean && layer.paint?.length));
    const checkLocal = async () => {
      await localDone();
      assert.deepEqual(await page.evaluate(() => verifyFlat()), [[255, 255, 255], [220, 180, 90]]);
      assert.equal(await page.evaluate(() => requests.length), 4);
    };
    await page.evaluate(async () => {
      googleState({ connected: false });
      await fixture("flat-detected.png", 620, 840, true);
    });
    await button("Detect Text").click();
    await button("Remove Text").waitFor();
    await page.evaluate(() => remember());
    await button("Remove Text").click();
    await checkLocal();
    await page.evaluate(async () => {
      verify();
      const { ops } = TypeRPhotoshop;
      ops.undo();
      if (ops.reshapePage().data.some((v, i) => original[i] !== v)) throw Error("Undo left local fills");
      await fixture("flat-manual.png", 620, 840, true);
      ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
      ops.lasso([[170,185],[210,185],[210,230],[170,230]], "add");
      remember();
    });
    await button("Generative Fill").click();
    await button("Generate").click();
    await checkLocal();
    await page.evaluate(async () => {
      verify();
      await fixture("flat-batch.png", 620, 840, true);
      TypeRApp.startTextBatch([TypeRPhotoshop.app.doc]);
    });
    await modal.getByRole("button", { name: "Start Now" }).click();
    await checkLocal();
    // A custom request still uses the model, even on an entirely plain page.
    await page.evaluate(async () => {
      googleState({ connected: true });
      await fixture("flat-prompt.png", 620, 840, true);
      TypeRPhotoshop.ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
    });
    await page.locator("#ctxbar .ctxbar__prompt").fill("Paint it blue");
    await button("Generate").click();
    await done();
    assert.equal(await page.evaluate(() => requests.length), 5);
    assert.match(await page.evaluate(() => requests[4].prompt), /Paint it blue/);
    assert.ok(!(await page.evaluate(() => requests[4].prompt)).includes(custom));
    // Turn the mode off. With an explicit prompt, both parts should get separate crops again.
    await page.evaluate(async () => {
      await fixture("normal.png");
      const { ops } = TypeRPhotoshop;
      ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
      ops.lasso([[180,190],[210,190],[210,220],[180,220]], "add");
    });
    await page.keyboard.press("Alt+Shift+g");
    await page.waitForFunction(() => !TypeRGenerative.load().oneGeneration);
    await openSettings();
    assert.equal(await advanced.isVisible(), false);
    await saveSettings();
    await page.locator("#ctxbar .ctxbar__prompt").fill("Paint it blue");
    await button("Generate").click();
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.filter(l => l.paint?.some(op => op.t === "patch")).length === 2);
    assert.deepEqual(await page.evaluate(() => requests.slice(5).map(r => r.prompt.includes("Paint it blue") && r.height < 840)), [true, true]);
    // A disconnected batch can still clean a flat page following one that needs art.
    await page.keyboard.press("Alt+Shift+g");
    await page.waitForFunction(() => TypeRGenerative.load().oneGeneration);
    await page.evaluate(async () => {
      googleState({ connected: false });
      await fixture("retry.png", 680, 840);
      await fixture("offline.png", 620, 840, true);
      TypeRApp.startTextBatch(TypeRPhotoshop.app.docs.slice(-2));
    });
    await modal.getByRole("button", { name: "Start Now" }).click();
    await localDone();
    assert.deepEqual(await page.evaluate(() => verifyFlat()), [[255, 255, 255], [220, 180, 90]]);
    assert.equal(await page.evaluate(() => requests.length), 7);
    const failed = page.locator(".gentray__job.is-failed");
    assert.match(await failed.innerText(), /Reconnect to Google/);
    await page.evaluate(() => googleState({ connected: true }));
    await failed.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => TypeRPhotoshop.app.docs.find(doc => doc.width === 680).state.layers.some(l => l.paint?.some(op => op.t === "patch")));
    assert.deepEqual(await page.evaluate(() => requests.slice(7).map(r => r.width)), [680]);
    assert.equal(await page.evaluate(() => requests[7].prompt), custom);
    await openSettings();
    await advanced.locator("summary").click();
    await advanced.getByRole("button", { name: "Reset to Default" }).click();
    await saveSettings();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGenerationPrompt), "");
    console.log("One Generation OK: local white and colour fills without Google, mixed pages, original pixels, manual mask with a hole, detection, undo, batch, custom prompt, shortcut and normal crops");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
