// Drives the real Solo menu, PSD writer, chapter pager and script panel with an isolated profile.
// Run after npm run content, or pass a packaged executable. Keep fixtures writable on Windows.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const electron = require("electron");

const desktop = path.resolve(__dirname, "..");
const executable = process.argv[2] && path.resolve(process.argv[2]);
const dist = path.join(desktop, "dist");
fs.mkdirSync(dist, { recursive: true });
const work = fs.mkdtempSync(path.join(dist, "solo-spread-"));
const folder = path.join(work, "chapter");
fs.mkdirSync(folder);
const resultPath = path.join(folder, "003-004.psd");
const sourceNames = ["003.psd", "004.psd", "005.psd"];
let app;
let page;

async function launch() {
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: path.join(work, "profile"), TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9" };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: executable || electron, args: executable ? [] : [desktop], env });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error(error));
  await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted);
  if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
  await page.waitForFunction(() => window.TypeRApp?.booted);
  await page.evaluate(() => {
    localStorage.setItem("typer.web.flowOffered", "1");
    window.TypeRApp.setWorkspace("solo");
  });
}

async function stop() {
  if (!app) return;
  await page.evaluate(() => window.TypeRSession.flush()).catch(() => {});
  await app.close();
  app = null;
}

const names = () => page.evaluate(() => window.TypeRApp.chapter()?.pages.map((entry) => entry.name));
const waitForPage = (name) => page.waitForFunction((wanted) => window.TypeRPhotoshop.app.doc?.name === wanted, name);
const modal = () => page.locator("#modal[open]");
async function preview() {
  await page.getByRole("menuitem", { name: "Image", exact: true }).click();
  await page.getByRole("menuitem", { name: "Join with Next Page…", exact: true }).click();
  await modal().locator("canvas").waitFor();
}
const saveSpread = () => modal().getByRole("button", { name: "Save Spread" }).click();
const script = () => page.frameLocator("#panel-frame");
const selectLine = (number) => script().locator(".text-line", { hasText: `Dialogue ${number}` }).locator(".text-line-select svg");
async function openChapter(target) {
  // Route the native folder drop through the chapter entry point used for ordinary folder drops.
  await page.evaluate(() => Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} }));
  await app.evaluate((_, directory) => global.typerTest.openPaths([directory]), target);
}

async function makeSource(name, index) {
  const bytes = await page.evaluate(async ({ name, index }) => {
    const { ops, newCanvas } = window.TypeRPhotoshop;
    const colors = ["#c03020", "#2060c0", "#20a050"];
    const canvas = newCanvas(index === 1 ? 92 : 80, index === 1 ? 72 : 90);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = colors[index];
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const doc = ops.imageDocument(canvas, name, `test://${name}`);
    if (index === 0) {
      ops.newText(36, 46, "Editable");
      ops.groupLayers("Lettering");
      const pixels = newCanvas(14, 14);
      const pixelsCtx = pixels.getContext("2d");
      pixelsCtx.fillStyle = "#ffff00";
      pixelsCtx.fillRect(0, 0, 14, 14);
      const mask = newCanvas(7, 14);
      const maskCtx = mask.getContext("2d");
      maskCtx.fillStyle = "#fff";
      maskCtx.fillRect(0, 0, mask.width, mask.height);
      const layer = ops.newLayer("Unlinked mask", null, { bitmap: pixels, left: 10, top: 4 });
      ops.setLayerProps(layer.id, { mask: { canvas: mask, left: 10, top: 4, defaultColor: 0, unlinked: true } });
    }
    if (index === 1) {
      const pixels = newCanvas(8, 3);
      const overhang = pixels.getContext("2d");
      overhang.fillStyle = "#ff00ff";
      overhang.fillRect(0, 0, 8, 3);
      ops.newLayer("Outside the page", null, { bitmap: pixels, left: 92, top: 1 });
    }
    if (index < 2) {
      const id = "20953ddb-9391-11ec-b4f1-c15674f50bc4";
      const bitmap = newCanvas(8, 8);
      const art = bitmap.getContext("2d");
      art.fillStyle = index === 0 ? "#20a050" : "#20c0c0";
      art.fillRect(0, 0, 8, 8);
      const lib = await window.TypeRPSD.library();
      const data = lib.writePsdUint8Array({ width: 8, height: 8, canvas: bitmap, children: [{ name: `Art ${index}`, canvas: bitmap }] });
      const placedLayer = { id, type: "raster", width: 8, height: 8, transform: [8, 26, 16, 26, 16, 34, 8, 34] };
      ops.newLayer(`Embedded ${index}`, null, {
        bitmap, left: 8, top: 26, raw: { canvas: bitmap, left: 8, top: 26, right: 16, bottom: 34, placedLayer },
      });
      doc.psd = { source: { linkedFiles: [{ id, name: `art-${index}.psd`, data }] } };
    }
    const data = Array.from(await window.TypeRPSD.write(doc, name));
    ops.closeDoc(doc);
    return data;
  }, { name, index });
  const data = Buffer.from(bytes);
  fs.writeFileSync(path.join(folder, name), data);
  return data;
}

async function run() {
  await launch();
  const sources = [];
  for (const [index, name] of sourceNames.entries()) sources.push(await makeSource(name, index));
  await openChapter(folder);
  await waitForPage("003.psd");
  await page.evaluate(() => window.TypeRApp.importScript({ name: "Spread test", text: "Page 3\nDialogue 3\n\nPage 4\nDialogue 4\n\nPage 5\nDialogue 5" }));
  await selectLine(3).waitFor();
  await page.evaluate(() => window.TypeRApp.linkPages());
  await page.evaluate(() => window.TypeRPhotoshop.ops.newText(35, 65, "Unsaved text"));

  await preview();
  await modal().getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(await names(), sourceNames);
  assert.equal(fs.existsSync(resultPath), false);

  await preview();
  const collision = Buffer.from("existing spread file");
  fs.writeFileSync(resultPath, collision);
  await saveSpread();
  await page.getByText(/There is already a page named 003-004\.psd/).waitFor();
  assert.deepEqual(fs.readFileSync(resultPath), collision);
  assert.deepEqual(await names(), sourceNames);
  fs.unlinkSync(resultPath);

  await preview();
  await page.evaluate(() => {
    const original = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function (options) {
      if (this.name === "003-004.psd") {
        FileSystemFileHandle.prototype.createWritable = original;
        throw new Error("Test write refused");
      }
      return original.call(this, options);
    };
  });
  await saveSpread();
  await page.getByText(/Test write refused/).waitFor();
  assert.equal(fs.existsSync(resultPath), false);
  assert.deepEqual(await names(), sourceNames);

  await preview();
  const side = modal().getByRole("checkbox", { name: "First page on the right" });
  await side.uncheck();
  await modal().getByText(/Left: 003 · Right: 004/).waitFor();
  await side.check();
  await modal().getByLabel("Right page: horizontal offset (px)").fill("-2");
  await modal().getByLabel("Right page: vertical offset (px)").fill("5");
  await saveSpread();
  await waitForPage("003-004.psd");
  assert.deepEqual(await names(), ["003-004.psd", "005.psd"]);
  sourceNames.forEach((name, index) => assert.deepEqual(fs.readFileSync(path.join(folder, name)), sources[index]));
  const result = await page.evaluate(async () => {
    const PS = window.TypeRPhotoshop;
    const original = PS.app.docs.find((doc) => doc.name === "003.psd");
    const file = await PS.app.doc.handle.getFile();
    const doc = await PS.ops.readDetached(file, file.name);
    const ctx = PS.newCanvas(doc.width, doc.height).getContext("2d");
    PS.paintDoc(doc, ctx);
    const color = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    const text = doc.state.layers.find((layer) => layer.kind === "text" && layer.params.layerText.textKey === "Editable");
    const lettering = doc.state.layers.find((layer) => layer.id === text.group);
    const objects = doc.state.layers.filter((layer) => layer.raw?.placedLayer).map((layer) => [layer.name, layer.raw.placedLayer]);
    const contents = new Map(doc.psd.source.linkedFiles.map((entry) => [entry.id, entry.name]));
    return {
      size: [doc.width, doc.height], left: color(12, 12), right: color(156, 12),
      maskVisible: color(102, 10), maskHidden: color(110, 10), beyondLeftPage: color(94, 2),
      hierarchy: [lettering.name, doc.state.layers.find((layer) => layer.id === lettering.group).name],
      embedded: objects.map(([name, placed]) => [name, contents.get(placed.id), placed.transform.slice(0, 2)]),
      originalDirty: PS.isDirty(original), copiedUnsaved: doc.state.layers.some((layer) => layer.params?.layerText?.textKey === "Unsaved text"),
    };
  });
  assert.deepEqual(result, {
    size: [170, 95], left: [32, 96, 192, 255], right: [192, 48, 32, 255],
    maskVisible: [255, 255, 0, 255], maskHidden: [192, 48, 32, 255], beyondLeftPage: [0, 0, 0, 0],
    hierarchy: ["Lettering", "003"], originalDirty: true, copiedUnsaved: true,
    embedded: [["Embedded 1", "art-1.psd", [8, 26]], ["Embedded 0", "art-0.psd", [98, 31]]],
  });
  console.log("ok editable PSD round-trip, offsets, nested group, unlinked mask, and untouched originals");

  await page.locator("#pager-next").click();
  await waitForPage("005.psd");
  for (const number of [3, 4]) {
    await selectLine(5).click();
    await waitForPage("005.psd");
    await selectLine(number).click();
    await waitForPage("003-004.psd");
  }
  await page.waitForFunction(() => window.TypeRApp.chapter()?.pages.length === 2);
  await stop();
  await launch();
  await page.waitForFunction(() => window.TypeRApp.chapter()?.pages.length === 2);
  assert.deepEqual(await names(), ["003-004.psd", "005.psd"]);
  await selectLine(5).click();
  await waitForPage("005.psd");
  await selectLine(4).click();
  await waitForPage("003-004.psd");
  await page.evaluate(() => window.TypeRApp.setPages([]));
  await openChapter(folder);
  await page.waitForFunction(() => window.TypeRApp.chapter()?.pages.length === 2);
  assert.deepEqual(await names(), ["003-004.psd", "005.psd"]);
  console.log("ok Solo Next Page, both script headings, restart, and reopening the folder with the originals");
}

run().then(stop).then(() => fs.rmSync(work, { recursive: true, force: true })).catch(async (error) => {
  console.error(error);
  console.error(`Test files kept at ${work}`);
  await stop().catch(() => {});
  process.exitCode = 1;
});
