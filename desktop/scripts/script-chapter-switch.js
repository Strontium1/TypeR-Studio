// node scripts/test-script-sync.js --chapter-switch [packaged executable]
// Real editor, store and disk handles. Only the file chooser result is supplied by the test.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ work, manage, waitText, session }) => {
  const { app, page, frame } = session();
  const png = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    canvas.getContext("2d").fillRect(0, 0, 32, 32);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }));
  const chapter = (name, data = png, ext = "png") => {
    const folder = path.join(work, name);
    fs.mkdirSync(folder);
    const text = Array.from({ length: 12 }, (_, i) => {
      fs.writeFileSync(path.join(folder, String(i + 1).padStart(3, "0") + "." + ext), data);
      return `Page ${i + 1}\n"": ${name} ${i + 1}\n`;
    }).join("\n");
    const script = path.join(folder, "en.txt");
    fs.writeFileSync(script, text);
    return { folder, script, text };
  };
  const pick = async ({ folder, script }) => {
    await page.evaluate(() => {
      Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} });
      window.picked = null;
      window.addEventListener("drop", async event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        window.picked = await Promise.all(Array.from(event.dataTransfer.items, item => item.getAsFileSystemHandle()));
      }, { capture: true, once: true });
    });
    await app.evaluate((_, paths) => global.typerTest.openPaths(paths), [folder, script]);
    await page.waitForFunction(() => window.picked?.length === 2);
    await page.evaluate(() => { delete window.TypeRDesktopOpening; });
    await frame.evaluate(() => {
      const handles = window.parent.picked;
      window.showOpenFilePicker = async () => [handles.find(handle => handle.kind === "file")];
      window.parent.showDirectoryPicker = async () => handles.find(handle => handle.kind === "directory");
    });
  };
  const onPage = name => page.waitForFunction(name => {
    const panel = document.querySelector("iframe").contentWindow;
    return !panel.__typerWeb.switchingPages() && panel.testStore.getState().images.length === 12 &&
      window.TypeRPhotoshop.app.doc?.name === name;
  }, name);
  const a = chapter("Series A");
  await pick(a);
  await manage("Choose TXT…");
  await waitText(a.text);
  await manage("Link work folder…");
  await onPage("001.png");
  await page.evaluate(() => {
    window.showDirectoryPicker = async options => {
      window.pickerStart = options.startIn;
      throw new DOMException("Cancelled", "AbortError");
    };
  });
  await manage("Change work folder…");
  await page.waitForFunction(() => window.pickerStart);
  assert.equal(await page.evaluate(() => window.pickerStart.isSameEntry(window.picked.find(h => h.kind === "file"))), true);
  await onPage("001.png");
  assert.equal(await frame.evaluate(() => window.testStore.getState().text), a.text);
  console.log("ok work folder picker starts beside the linked TXT and cancellation preserves the chapter");
};
