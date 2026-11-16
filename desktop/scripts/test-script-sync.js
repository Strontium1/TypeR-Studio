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
};
const exit = async () => {
  await page.waitForTimeout(800); // panel's normal settings persistence
  const stopped = new Promise(resolve => app.process().once("exit", resolve));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await stopped; app = null;
};
const text = () => frame.evaluate(() => window.testStore.getState().text);
const waitText = expected => frame.waitForFunction(expected => window.testStore.getState().text === expected, expected);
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
  await manage("Reload from file");
  await waitText(original);
  console.log("ok panel edits pause sync until explicit reload; source stays read-only");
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
  fs.writeFileSync(file, original);
  await waitText(original);
  console.log("ok real TXT handle and sync survive restart");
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
