// Run after npm run content. Pass a packaged executable to test it with an isolated PSD and profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");

const desktop = path.resolve(__dirname, "..");
const work = path.join(desktop, "dist");
const executable = process.argv[2];

async function main() {
  fs.mkdirSync(work, { recursive: true });
  const profile = fs.mkdtempSync(path.join(work, "color-mode-"));
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9" };
  delete env.ELECTRON_RUN_AS_NODE;
  let electron;
  try {
    electron = await _electron.launch({ executablePath: executable || require("electron"), args: executable ? [] : [desktop], env });
    const page = await electron.firstWindow();
    page.setDefaultTimeout(10000);
    await page.route("https://**/*", (route) => route.abort());
    await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"));
    await page.evaluate(() => document.querySelector("dialog.onboard .onboard__skip")?.click());
    await page.waitForFunction(() => window.TypeRApp?.booted);

    await page.evaluate(async () => {
      const lib = await window.TypeRPSD.library();
      const { ops, newCanvas } = window.TypeRPhotoshop;
      const picture = (color) => {
        const canvas = newCanvas(32, 24);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 32, 24);
        return canvas;
      };
      const bytes = lib.writePsdUint8Array({ width: 32, height: 24, children: [
        { name: "Red paper", canvas: picture("#f00") },
        { name: "Hidden green", hidden: true, canvas: picture("#0f0"), mask: { canvas: picture("#888"), defaultColor: 255 } },
      ] }, { noBackground: true });
      const folder = await navigator.storage.getDirectory();
      const handle = await folder.getFileHandle("Color mode.psd", { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      await ops.openBlob(await handle.getFile(), handle.name, undefined, handle);
      const text = ops.newText(16, 12, "Test");
      ops.setTextStyle([text.id], { color: { red: 0, green: 0, blue: 255 } });
    });

    const modeMenu = async () => {
      await page.getByRole("menuitem", { name: "Image", exact: true }).click();
      await page.getByRole("menuitem", { name: /^Mode/ }).press("ArrowRight");
    };
    const inspect = () => page.evaluate(() => {
      const { app, colorModeOf } = window.TypeRPhotoshop;
      const [paper, hidden, text] = app.doc.state.layers;
      const pixel = (canvas) => Array.from(canvas.getContext("2d").getImageData(0, 0, 1, 1).data);
      return { mode: colorModeOf(app.doc), paper: pixel(paper.bitmap), hidden: pixel(hidden.bitmap), text: text.params.layerText.textStyleRange[0].textStyle.color, mask: pixel(hidden.mask.canvas) };
    });
    const original = await inspect();
    await modeMenu();
    await page.getByRole("menuitem", { name: /^Grayscale$/ }).click();
    const gray = await inspect();
    assert.deepEqual(gray, { mode: 1, paper: [76, 76, 76, 255], hidden: [150, 150, 150, 255], text: { red: 29, green: 29, blue: 29 }, mask: original.mask });
    assert.ok(await page.evaluate(() => window.TypeRPhotoshop.ops.undo()));
    assert.deepEqual(await inspect(), original);
    assert.ok(await page.evaluate(() => window.TypeRPhotoshop.ops.redo()));
    assert.deepEqual(await inspect(), gray);

    const save = async (mode) => {
      assert.equal(await page.evaluate(() => window.TypeRApp.save()), true);
      const read = await page.evaluate(async () => {
        const file = await window.TypeRPhotoshop.app.doc.handle.getFile();
        const bytes = await file.arrayBuffer();
        const mode = new DataView(bytes).getUint16(24);
        const doc = await window.TypeRPSD.read(bytes, file.name, file);
        const [paper, hidden, text] = doc.layers;
        const pixel = (canvas) => Array.from(canvas.getContext("2d").getImageData(0, 0, 1, 1).data);
        return { mode, kinds: doc.layers.map((layer) => layer.kind), paper: pixel(paper.bitmap), hidden: pixel(hidden.bitmap), text: text.params.layerText.textStyleRange[0].textStyle.color, mask: pixel(hidden.mask.canvas), hiddenVisible: hidden.visible };
      });
      assert.deepEqual(read, { ...gray, mode, kinds: ["raster", "raster", "text"], hiddenVisible: false });
    };
    await save(1);
    await modeMenu();
    await page.getByRole("menuitem", { name: /^RGB Color$/ }).click();
    assert.deepEqual(await inspect(), { ...gray, mode: 3 });
    await save(3);
    console.log("ok Image > Mode converts layered PSDs, preserves text and masks, and supports Undo and Redo");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    const child = electron?.process();
    if (child?.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      await electron.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await exited;
    }
    const resolved = fs.realpathSync(profile);
    assert.equal(path.dirname(resolved), fs.realpathSync(work));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
