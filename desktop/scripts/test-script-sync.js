// Uses real local TXT handles, the real panel reducer, and an isolated profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const DESKTOP = path.resolve(__dirname, "..");
const work = fs.mkdtempSync(path.join(DESKTOP, "dist", "script-sync-"));
const file = path.join(work, "en.txt");
const original = 'Page 1\n"": Hello!\n\nPage 2\n(): A thought.\n';
fs.writeFileSync(file, "\uFEFF" + original.replace(/\n/g, "\r\n"));
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: path.join(work, "profile"), TYPER_NO_UPDATE: "1" };
delete env.ELECTRON_RUN_AS_NODE;
let app, page, frame;
const launch = async () => {
  app = await _electron.launch({ executablePath: process.argv[2] || require("electron"), args: process.argv[2] ? [] : [DESKTOP], env });
  const context = app.context();
  await context.addInitScript(() => {
    let bridge;
    Object.defineProperty(window, "__typerWeb", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const connect = value.connectScriptStore;
      value.connectScriptStore = (store) => { window.testStore = store; return connect(store); };
    } });
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 45000 });
  if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
  await page.waitForFunction(() => window.TypeRApp?.booted, null, { timeout: 45000 });
  // Reload once so the store probe is installed even on very fast startups.
  await page.evaluate(async () => { await window.TypeRApp.closePanel(); window.TypeRApp.startPanel(); });
  await page.waitForFunction(() => document.querySelector("iframe")?.contentWindow?.testStore);
  frame = page.frames().find(f => /\/panel\/index.html/.test(f.url()));
  await frame.waitForSelector('[data-tour="sync-txt"]');
  if (await page.locator("dialog.modal--flow-offer[open]").isVisible()) await page.keyboard.press("Escape");
};
const exit = async () => {
  await page.waitForTimeout(800); // panel's normal settings persistence
  const stopped = new Promise(resolve => app.process().once("exit", resolve));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await stopped; app = null;
};
const text = () => frame.evaluate(() => window.testStore.getState().text);
const waitText = expected => frame.waitForFunction(expected => window.testStore.getState().text === expected, expected);
const waitFile = async expected => {
  const deadline = Date.now() + 15000;
  while (fs.readFileSync(file, "utf8") !== expected) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for TXT write-back: " + await frame.locator('[data-tour="sync-txt"]').getAttribute("title") + "; disk=" + JSON.stringify(fs.readFileSync(file, "utf8")));
    await page.waitForTimeout(100);
  }
};
const manage = async label => {
  await frame.click('[data-tour="sync-txt"]');
  await frame.getByRole("button", { name: label, exact: true }).click();
};
(async () => {
  await launch();
  await page.evaluate(() => Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} }));
  // The OS drag grants a real handle. Capture it before the image importer sees it.
  await page.evaluate(() => window.addEventListener("drop", event => {
    event.preventDefault(); event.stopImmediatePropagation();
    window.testHandleReady = event.dataTransfer.items[0].getAsFileSystemHandle().then(handle => { window.testHandle = handle; });
  }, { capture: true, once: true }));
  await app.evaluate((_, file) => global.typerTest.openPaths([file]), file);
  await page.waitForFunction(() => window.testHandle);
  await frame.evaluate(() => { window.showOpenFilePicker = async () => [window.parent.testHandle]; });
  await manage("Choose TXT…");
  await waitText(original);
  assert.equal(await frame.locator('[data-tour="sync-txt"]').textContent(), "en.txt");
  console.log("ok file picker imports UTF-8 BOM/CRLF en.txt through the real panel reducer");
  await manage("Enable two-way sync");
  const panelEdit = original.replace("Hello!", "Edited in TypeR!");
  await frame.evaluate(text => window.testStore.dispatch({ type: "setText", text }), panelEdit);
  await waitFile("\uFEFF" + panelEdit.replace(/\n/g, "\r\n"));
  await page.waitForTimeout(1200);
  assert.equal(await text(), panelEdit);
  assert.equal(await frame.locator('[data-tour="sync-txt"]').textContent(), "en.txt");
  console.log("ok two-way sync writes real files, preserves BOM/CRLF, and avoids feedback loops");
  fs.writeFileSync(file, original);
  await waitText(original);
  await frame.evaluate(() => window.testStore.dispatch({ type: "setCurrentLineIndex", index: 4 }));
  const changed = original.replace("Hello!", "Saved outside TypeR!");
  fs.writeFileSync(file, changed);
  await waitText(changed);
  assert.equal(await frame.evaluate(() => window.testStore.getState().currentLineIndex), 4);
  console.log("ok saved external edits appear without resetting the selected line");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "My unsaved panel edit" }));
  fs.writeFileSync(file, original);
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "TXT paused");
  assert.equal(await text(), "My unsaved panel edit");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  await manage("Reload from file");
  await waitText(original);
  console.log("ok simultaneous edits preserve both copies until explicit reload");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "Keep the TypeR version" }));
  fs.writeFileSync(file, changed);
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "TXT paused");
  await manage("Save TypeR to file");
  await waitFile("Keep the TypeR version");
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "en.txt");
  fs.writeFileSync(file, original);
  await waitText(original);
  console.log("ok conflict can also be resolved explicitly by keeping TypeR's text");
  // Delay a real writable stream before commit to exercise races, not just
  // changes discovered by the next polling tick.
  const holdWrites = () => frame.evaluate(() => {
    window.writerPrototype = Object.getPrototypeOf(window.parent.testHandle);
    window.originalCreateWritable = window.writerPrototype.createWritable;
    window.writePending = false;
    window.writerPrototype.createWritable = async function (...args) {
      const writer = await window.originalCreateWritable.apply(this, args);
      return {
        write: async data => { await writer.write(data); window.writePending = true; await new Promise(resolve => { window.releaseWrite = resolve; }); },
        close: () => writer.close(), abort: () => writer.abort()
      };
    };
  });
  const releaseWrite = () => frame.evaluate(() => {
    window.writerPrototype.createWritable = window.originalCreateWritable;
    window.releaseWrite();
  });
  await holdWrites();
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "A pending write" }));
  await frame.waitForFunction(() => window.writePending, null, { timeout: 15000 });
  fs.writeFileSync(file, changed);
  await releaseWrite();
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "TXT paused");
  assert.equal(fs.readFileSync(file, "utf8"), changed);
  assert.equal(await text(), "A pending write");
  await manage("Reload from file");
  await waitText(changed);
  console.log("ok an external edit during write-back aborts the temporary write");
  await holdWrites();
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "A write across a tab switch" }));
  await frame.waitForFunction(() => window.writePending, null, { timeout: 15000 });
  await frame.evaluate(() => { window.raceTab = window.testStore.getState().currentTabId; window.testStore.dispatch({ type: "addTab" }); });
  await releaseWrite();
  await page.waitForTimeout(1400);
  assert.equal(fs.readFileSync(file, "utf8"), changed);
  assert.equal(await text(), "");
  await frame.evaluate(() => window.testStore.dispatch({ type: "switchTab", id: window.raceTab }));
  await waitFile("A write across a tab switch");
  fs.writeFileSync(file, original);
  await waitText(original);
  console.log("ok a tab switch aborts an in-flight write and resuming saves the correct tab");
  await frame.evaluate(() => {
    const prototype = Object.getPrototypeOf(window.parent.testHandle);
    window.originalCreateWritable = prototype.createWritable;
    prototype.createWritable = async () => { throw new DOMException("Test write denied", "NotAllowedError"); };
    window.testStore.dispatch({ type: "setText", text: "Preserve this failed save" });
  });
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "TXT paused");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(await text(), "Preserve this failed save");
  await frame.evaluate(() => { Object.getPrototypeOf(window.parent.testHandle).createWritable = window.originalCreateWritable; });
  await manage("Save TypeR to file");
  await waitFile("Preserve this failed save");
  fs.writeFileSync(file, original);
  await waitText(original);
  console.log("ok a refused write preserves both copies and can be retried explicitly");
  await frame.evaluate(() => { window.firstTab = window.testStore.getState().currentTabId; window.testStore.dispatch({ type: "addTab" }); });
  await frame.waitForFunction(() => window.testStore.getState().currentTabId !== window.firstTab);
  fs.writeFileSync(file, changed);
  await page.waitForTimeout(1300);
  assert.equal(await text(), "");
  await frame.evaluate(() => window.testStore.dispatch({ type: "switchTab", id: window.firstTab }));
  await waitText(changed);
  console.log("ok switching tabs isolates linked scripts");
  await exit();
  await launch();
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "en.txt");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "Two-way after restart" }));
  await waitFile("Two-way after restart");
  fs.writeFileSync(file, original);
  await waitText(original);
  console.log("ok real TXT handle and two-way mode survive restart");
  // Atomic replacement is the common save behavior of external editors.
  fs.writeFileSync(file + ".new", changed);
  fs.renameSync(file + ".new", file);
  await waitText(changed);
  console.log("ok atomic file replacement is read correctly");
  await frame.evaluate(() => { window.showOpenFilePicker = async () => { throw new DOMException("Cancelled", "AbortError"); }; });
  await manage("Choose another TXT…");
  assert.equal(await text(), changed);
  assert.equal(await frame.locator('[data-tour="sync-txt"]').textContent(), "en.txt");
  fs.renameSync(file, file + ".away");
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "TXT paused");
  assert.equal(await text(), changed);
  fs.renameSync(file + ".away", file);
  await manage("Reload from file");
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "en.txt");
  console.log("ok cancelled picker keeps the link; missing file pauses safely and reconnects");
  await manage("Disable two-way sync");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "Read-only panel edit" }));
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "TXT paused");
  assert.equal(fs.readFileSync(file, "utf8"), changed);
  await manage("Reload from file");
  await waitText(changed);
  console.log("ok read-only mode still protects the source file");
  await frame.click('[data-tour="sync-txt"]');
  await page.screenshot({ path: path.join(DESKTOP, "dist", "script-sync-preview.png") });
  await frame.getByRole("button", { name: "Close", exact: true }).click();
  await manage("Disconnect");
  await frame.waitForFunction(() => document.querySelector('[data-tour="sync-txt"]').textContent === "Sync TXT");
  fs.writeFileSync(file, original);
  await page.waitForTimeout(1300);
  assert.equal(await text(), changed);
  await exit();
  await launch();
  assert.equal(await frame.locator('[data-tour="sync-txt"]').textContent(), "Sync TXT");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  console.log("ok disconnect survives restart and source file remains unchanged");
  await exit();
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (app) await app.close().catch(() => {});
  fs.rmSync(work, { recursive: true, force: true });
});
