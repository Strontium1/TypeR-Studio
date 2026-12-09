// Real file handles and multiple launches, always in an isolated profile. A folder
// under dist avoids Windows' protected temporary-folder restriction for disk writes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const DESKTOP = path.resolve(__dirname, "..");
const WORK = fs.mkdtempSync(path.join(DESKTOP, "dist", "chapter-session-"));
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: path.join(WORK, "profile"), TYPER_NO_UPDATE: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const exe = process.argv[2] || require("electron");
const args = process.argv[2] ? [] : [DESKTOP];
let app, page;
const launch = async (executable = exe) => {
  const start = Date.now();
  app = await _electron.launch({ executablePath: executable, args, env });
  page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 45000 });
  if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
  await page.waitForFunction(() => window.TypeRApp?.booted, null, { timeout: 45000 });
  return Date.now() - start;
};
const exit = async () => {
  await page.evaluate(() => window.TypeRSession.lastChapter()); // wait for the metadata transaction
  await page.waitForFunction(() => window.TypeRPhotoshop.app.docs.every(window.TypeRSession.isKept));
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("typer-web-documents");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("documents", "readonly");
      const count = tx.objectStore("documents").count();
      tx.oncomplete = () => { db.close(); resolve(count.result === window.TypeRPhotoshop.app.docs.length); };
    };
  }));
  const stopped = new Promise(resolve => app.process().once("exit", resolve));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await stopped;
  app = null;
};
const open = async (name, close = false) => {
  const reply = await page.evaluate(({ name, close }) => new Promise(resolve =>
    window.TypeRPhotoshop.evalScript(`openFile(${JSON.stringify("web-file://" + name)}, ${close})`, resolve)
  ), { name, close });
  assert.equal(JSON.parse(reply).ok, true, reply);
};
const snapshot = () => page.evaluate(() => ({
  chapter: window.TypeRApp.chapter()?.pages.map(p => p.name) || null,
  docs: window.TypeRPhotoshop.app.docs.map(d => ({ name: d.name, dirty: window.TypeRPhotoshop.isDirty(d) })),
  files: window.TypeRPhotoshop.app.files.size,
}));

(async () => {
  // An optional second executable creates the chapter using the previous installed version.
  await launch(process.argv[3] || exe);
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 32;
    canvas.getContext("2d").fillRect(0, 0, 32, 32);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const { ops } = window.TypeRPhotoshop;
    const doc = await ops.openBlob(new File([blob], "fixture.png"), "fixture.png");
    const data = new Uint8Array(await window.TypeRPSD.write(doc, "01.psd"));
    ops.closeDoc(doc);
    return Array.from(data);
  });
  const folder = path.join(WORK, "pages"); fs.mkdirSync(folder);
  for (const name of ["01.psd", "02.psd", "03.psd"]) fs.writeFileSync(path.join(folder, name), Buffer.from(bytes));
  await page.evaluate(() => Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} }));
  await app.evaluate((_, folder) => global.typerTest.openPaths([folder]), folder);
  await page.waitForFunction(() => window.TypeRApp.chapter()?.pages.length === 3);
  await page.waitForFunction(() => window.TypeRPhotoshop.app.doc?.name === "01.psd");
  // Saving changes the cached File's size/date. Repeated automatic closes and
  // script reopens must retain the handle for that new snapshot, too.
  for (let cycle = 0; cycle < 6; cycle++) {
    await page.evaluate(cycle => window.TypeRPhotoshop.ops.newLayer("Switch cycle " + cycle), cycle);
    assert.equal(await page.evaluate(() => window.TypeRApp.save()), true);
    await open("02.psd", true);
    await open("01.psd", true);
    assert.equal(await page.evaluate(() => !!window.TypeRPhotoshop.app.doc.handle), true,
      "saved page lost its writable handle after auto-close and panel reopen");
  }
  console.log("ok six Save/auto-close/page-return cycles retain the original Save destination");
  await open("02.psd", true);
  await page.evaluate(() => window.TypeRPhotoshop.ops.newLayer("Unsaved session layer"));
  await exit();

  const startupMs = await launch();
  const restored = await snapshot();
  assert.deepEqual(restored.chapter, ["01.psd", "02.psd", "03.psd"]);
  assert.deepEqual(restored.docs, [{ name: "02.psd", dirty: true }]);
  assert.equal(restored.files, 0, "unopened chapter pages must not be loaded at startup");
  console.log("ok folder restored with unsaved document; no chapter Files loaded at startup", { startupMs });
  await page.waitForFunction(() => document.querySelector('iframe')?.contentDocument?.querySelector('[data-tour="import-pages-input"]'));
  const relinked = await page.evaluate(async () => {
    const input = document.querySelector("iframe").contentDocument.querySelector('[data-tour="import-pages-input"]');
    const paths = new Promise(resolve => input.addEventListener("change", () => {
      resolve(Array.from(input.files, file => file.path));
    }, { capture: true, once: true }));
    window.TypeRApp.linkPages();
    return paths;
  });
  assert.deepEqual(relinked, restored.chapter.map(name => "web-file://" + name));
  assert.equal((await snapshot()).files, 0, "relinking script pages must not cache empty Files");
  await page.evaluate(() => {
    window.chapterReads = [];
    const getFile = FileSystemFileHandle.prototype.getFile;
    FileSystemFileHandle.prototype.getFile = function (...args) {
      window.chapterReads.push(this.name);
      return getFile.apply(this, args);
    };
  });
  // Autosave can read the dirty page for disk checks and to refresh its saved file.
  await open("03.psd");
  await page.waitForFunction(() => !window.TypeRPhotoshop.app.docs.some(doc => doc.name === "02.psd"));
  const reads = await page.evaluate(() => window.chapterReads);
  assert.deepEqual(reads.filter(name => name !== "02.psd"), ["03.psd"], "only the requested page is loaded");
  const savedName = "02.psd";
  const savedLayers = await page.evaluate(async ({ name, bytes }) => {
    const data = new Uint8Array(bytes);
    const psd = await window.TypeRPSD.read(data, name, new File([data], name));
    return psd.layers.map(layer => layer.name);
  }, { name: savedName, bytes: Array.from(fs.readFileSync(path.join(folder, savedName))) });
  assert.ok(savedLayers.includes("Unsaved session layer"), "navigation must save the dirty edit to the original PSD");
  console.log("ok navigation auto-saves and closes the dirty page without loading unrelated pages");
  const before = fs.statSync(path.join(folder, "03.psd"));
  assert.equal(await page.evaluate(async () => {
    window.TypeRPhotoshop.ops.newLayer("Saved after restart");
    return window.TypeRApp.save();
  }), true);
  assert.ok(fs.statSync(path.join(folder, "03.psd")).mtimeMs > before.mtimeMs);
  console.log("ok lazy page open and Save over original PSD after restart");

  // Exercise the panel's actual picker bridge: it must recover the handles before
  // setPages receives bare File copies, and replace the previous three-page list.
  await page.waitForFunction(() => document.querySelector('iframe')?.contentDocument?.querySelector('[data-tour="import-pages-input"]'));
  await page.evaluate(async () => {
    const handles = (await window.TypeRSession.lastChapter()).pages.slice(0, 2).map(p => p.handle);
    const frame = document.querySelector('iframe').contentWindow;
    frame.showOpenFilePicker = async () => handles;
    frame.document.querySelector('[data-tour="import-pages-input"]').click();
  });
  await page.waitForFunction(() => window.TypeRApp.chapter()?.pages.length === 2);
  const stored = await page.evaluate(async () => {
    const stored = await window.TypeRSession.lastChapter();
    return { count: stored.pages.length, handlesOnly: stored.pages.every(p => p.handle?.kind === "file" && !p.file) };
  });
  assert.equal(stored.count, 2);
  assert.ok(stored.handlesOnly);
  await exit();
  await launch();
  assert.deepEqual((await snapshot()).chapter, ["01.psd", "02.psd"]);
  console.log("ok Sync PSD selection replaces the last-session record and survives restart");

  // No open documents: remember the last page and load only that page on startup.
  await page.evaluate(() => {
    const { app, ops } = window.TypeRPhotoshop;
    for (const doc of app.docs.slice()) ops.closeDoc(doc);
    window.TypeRSession.chapterPage("02.psd");
    window.TypeRSession.flush();
  });
  await exit();
  await launch();
  assert.deepEqual((await snapshot()).docs, [{ name: "02.psd", dirty: false }]);
  console.log("ok last page reopens when no document snapshot remains");

  await page.evaluate(() => window.TypeRApp.setPages(null));
  assert.equal(await page.evaluate(() => window.TypeRSession.lastChapter()), null);
  await exit();
  await launch();
  assert.equal((await snapshot()).chapter, null);
  console.log("ok unlink stays cleared after restart");
  await exit();
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (app) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  // WORK is created by mkdtempSync strictly under the fixed dist parent above.
  await fs.promises.rm(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
