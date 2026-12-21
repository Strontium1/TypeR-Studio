// node scripts/test-script-sync.js --chapter-switch [packaged executable]
// Real editor, store and disk handles. Only the file chooser result is supplied by the test.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ work, manage, waitText, session }) => {
  const { app, page, frame } = session();
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    canvas.getContext("2d").fillRect(0, 0, 32, 32);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const { ops } = window.TypeRPhotoshop;
    const doc = await ops.openBlob(new File([blob], "fixture.png"), "fixture.png");
    const psd = await window.TypeRPSD.write(doc, "fixture.psd");
    ops.closeDoc(doc);
    return [Array.from(new Uint8Array(await blob.arrayBuffer())), Array.from(new Uint8Array(psd))];
  });
  const [png, psd] = bytes.map(bytes => Buffer.from(bytes));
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
  const a = chapter("Series A", psd, "psd");
  await pick(a);
  await manage("Choose TXT…");
  await waitText(a.text);
  await manage("Link work folder…");
  await onPage("001.psd");
  await page.evaluate(() => {
    window.showDirectoryPicker = async options => {
      window.pickerStart = options.startIn;
      throw new DOMException("Cancelled", "AbortError");
    };
  });
  await manage("Change work folder…");
  await page.waitForFunction(() => window.pickerStart);
  assert.equal(await page.evaluate(() => window.pickerStart.isSameEntry(window.picked.find(h => h.kind === "file"))), true);
  await onPage("001.psd");
  assert.equal(await frame.evaluate(() => window.testStore.getState().text), a.text);
  console.log("ok work folder picker starts beside the linked TXT and cancellation preserves the chapter");

  const select = index => frame.evaluate(index => window.testStore.dispatch({ type: "setCurrentLineIndex", index }), index);
  const autoClose = async value => {
    await frame.evaluate(value => window.testStore.dispatch({ type: "setAutoClosePSD", value }), value);
    await frame.waitForFunction(value => window.testStore.getState().autoClosePSD === value, value);
  };
  const tabs = () => page.evaluate(() => window.TypeRPhotoshop.app.docs.map(doc => doc.name));
  const trace = () => page.evaluate(() => {
    window.stopTrace?.();
    window.pageTrace = [];
    window.stopTrace = window.TypeRPhotoshop.on((type, doc) => {
      if (type === "document" && doc) window.pageTrace.push(doc.name);
    });
  });
  const onlyShown = async name => {
    await onPage(name);
    await page.waitForFunction(() => {
      const panel = document.querySelector("iframe").contentWindow;
      return panel.testStore.getState().lastOpenedImagePath === window.TypeRPhotoshop.app.doc.path;
    });
    assert.deepEqual(await page.evaluate(() => [...new Set(window.pageTrace)]), [name]);
  };
  const raw = chapter("Raw");
  await autoClose(false);
  await select(28);
  await onPage("010.psd");
  await pick(raw);
  await trace();
  await manage("Change work folder…");
  await onlyShown("010.png");
  assert.equal(await frame.evaluate(() => window.testStore.getState().currentLineIndex), 28);
  assert.ok((await tabs()).includes("010.psd"));
  console.log("ok relinking a PSD chapter to PNG pages opens the selected page directly");

  // Close a previously matched tab during a later comparison. A released document
  // must be decoded again even if its old path and handle are still a match.
  await pick(a);
  await page.evaluate(() => {
    const proto = FileSystemFileHandle.prototype;
    const same = proto.isSameEntry;
    window.oldId = window.TypeRPhotoshop.app.docs.find(doc => doc.name === "010.psd").id;
    proto.isSameEntry = async function (other) {
      const result = await same.call(this, other);
      if (result && this.name === "010.psd") {
        proto.isSameEntry = same;
        await new Promise(resolve => { window.finishMatch = resolve; });
      }
      return result;
    };
  });
  await manage("Change work folder…");
  await page.waitForFunction(() => window.finishMatch);
  await page.locator('.tab[title="010.psd"] .tab__close').click();
  await page.waitForFunction(() => !window.TypeRPhotoshop.app.docs.some(d => d.id === window.oldId));
  await trace();
  await page.evaluate(() => window.finishMatch());
  await onlyShown("010.psd");
  assert.equal(await page.evaluate(() => window.TypeRPhotoshop.app.doc.id === window.oldId), false);
  console.log("ok closing a tab during folder matching never revives its released document");

  const empty = path.join(work, "Empty");
  fs.mkdirSync(empty);
  await pick({ folder: empty, script: a.script });
  await manage("Change work folder…");
  await page.locator("#toast").filter({ hasText: "There is no PSD" }).waitFor();
  await onPage("010.psd");
  await select(31);
  await onPage("011.psd");
  console.log("ok an empty folder leaves the old work folder and navigation intact");
};
