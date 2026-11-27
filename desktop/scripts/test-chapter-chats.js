// Real Electron restarts and local Codex threads, using a disposable TypeR profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { _electron } = require("playwright-core");
const { withCodex } = require("../src/codex-chat");
const desktop = path.resolve(__dirname, "..");
const executable = process.argv.slice(2).find(value => !value.startsWith("--"));
const dist = path.join(desktop, "dist");
const work = fs.mkdtempSync(path.join(dist, "chapter-chats-"));
const chapters = ["First series", "Second series"].map(series => path.join(work, series, "Chapter 1"));
for (const chapter of chapters) {
  fs.mkdirSync(chapter, { recursive: true });
  fs.writeFileSync(path.join(chapter, "en.txt"), 'Page 1\n"": See you at dawn.\n');
}
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_NO_UPDATE: "1", TYPER_USER_DATA: path.join(work, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
const ids = new Set();
let app, page, frame;
async function launch() {
  app = await _electron.launch({ executablePath: executable || require("electron"), args: executable ? [] : [desktop], env });
  await app.context().addInitScript(() => {
    let bridge;
    Object.defineProperty(window, "__typerWeb", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const connect = value.connectScriptStore;
      value.connectScriptStore = store => { window.testStore = store; return connect(store); };
    } });
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 60000 });
  if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
  await page.waitForFunction(() => window.TypeRApp?.booted);
  await page.evaluate(async () => { await window.TypeRApp.closePanel(); window.TypeRApp.startPanel(); });
  await page.waitForFunction(() => document.querySelector("iframe")?.contentWindow?.testStore);
  frame = page.frames().find(f => f.url().includes("/panel/index.html"));
  if (await page.locator("dialog.modal--flow-offer[open]").isVisible()) await page.keyboard.press("Escape");
  // Return only the directory queued by this test. An unexpected fallback is a failure.
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => {
      if (global.chapterPicker === undefined) throw new Error("Unexpected chapter picker");
      const answer = global.chapterPicker;
      delete global.chapterPicker;
      return answer ? { canceled: false, filePaths: [answer] } : { canceled: true, filePaths: [] };
    };
  });
}
async function quit() {
  await page.waitForTimeout(1000); // allow normal panel tab persistence
  await app.close();
  app = null;
}
const open = () => frame.click('[data-tour="sync-txt"]');
const click = label => frame.locator("dialog[open]").getByRole("button", { name: label, exact: true }).click();
const pick = folder => app.evaluate((_, value) => { global.chapterPicker = value; }, folder);
const tab = () => frame.evaluate(() => window.testStore.getState().currentTabId);
const switchTab = id => frame.evaluate(id => window.testStore.dispatch({ type: "switchTab", id }), id);
async function addTab() {
  await frame.evaluate(() => window.testStore.dispatch({ type: "addTab" }));
  return tab();
}
async function linked(folder, previous) {
  const section = frame.locator('dialog section[data-thread-id]');
  try {
    await frame.waitForFunction(({ folder, previous }) => {
      const s = document.querySelector("dialog section[data-thread-id]");
      return s?.dataset.threadId && s.dataset.threadId !== previous && s.textContent.includes(folder);
    }, { folder, previous }, { timeout: 60000 });
  } catch (err) { throw new Error("Missing chapter association: " + await section.textContent({ timeout: 1000 }).catch(() => err.message)); }
  const id = await section.getAttribute("data-thread-id");
  ids.add(id);
  return id;
}
async function importTxt(chapter) {
  const file = path.join(chapter, "en.txt");
  await page.evaluate(() => {
    Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} });
    window.testHandle = null;
    window.addEventListener("drop", async event => {
      event.preventDefault(); event.stopImmediatePropagation();
      window.testHandle = await event.dataTransfer.items[0].getAsFileSystemHandle();
    }, { capture: true, once: true });
  });
  await app.evaluate((_, file) => global.typerTest.openPaths([file]), file);
  await page.waitForFunction(() => window.testHandle);
  await frame.evaluate(() => { window.showOpenFilePicker = async () => [window.parent.testHandle]; });
  await open();
  const again = await frame.getByRole("button", { name: "Choose another TXT…", exact: true }).count();
  await click(again ? "Choose another TXT…" : "Choose TXT…");
  await frame.waitForFunction(text => window.testStore.getState().text === text, fs.readFileSync(file, "utf8"));
}
async function history(id, directory) {
  return withCodex(async rpc => {
    const { thread } = await rpc("thread/resume", { threadId: id, cwd: directory, sandbox: "read-only", approvalPolicy: "never" });
    assert.equal(thread.id, id);
    return (await rpc("thread/read", { threadId: id, includeTurns: true })).thread.turns;
  });
}
async function seedTurn(id) {
  await withCodex(async rpc => {
    await rpc("thread/resume", { threadId: id, sandbox: "read-only", approvalPolicy: "never" });
    const { turn } = await rpc("turn/start", { threadId: id, input: [{ type: "text", text: "Disposable TypeR continuity check. Reply only: Dawn.", text_elements: [] }] });
    const end = Date.now() + 90000;
    while (Date.now() < end) {
      const { thread } = await rpc("thread/read", { threadId: id, includeTurns: true });
      const saved = thread.turns.find(t => t.id === turn.id);
      if (saved?.status === "completed") return;
      if (saved?.status === "failed") throw new Error("Test model turn failed");
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    throw new Error("Test turn timed out");
  });
}

(async () => {
  await launch();
  const firstTab = await tab();
  await importTxt(chapters[0]);
  await open(); await click("Link chapter chat");
  const first = await linked(chapters[0]);
  await pick(work); await click("Choose instructions root…");
  await frame.locator("dialog section").getByText("Rules: " + work + " · Chat", { exact: false }).waitFor();
  await click("Close");
  if (process.argv.includes("--live-turn")) await seedTurn(first);
  const sharedTab = await addTab();
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "A pasted script" }));
  await open(); await pick(chapters[0]); await click("Choose chapter folder…");
  assert.equal(await linked(chapters[0]), first); await click("Close");
  const otherTab = await addTab();
  await open(); await pick(chapters[1]); await click("Choose chapter folder…");
  const other = await linked(chapters[1]); assert.notEqual(other, first); await click("Close");
  console.log("ok real TXT parent, pasted tab, shared chapter and same-name chapter isolation");
  await switchTab(firstTab); await quit(); await launch();
  assert.equal(await tab(), firstTab);
  await open(); assert.equal(await linked(chapters[0]), first);
  assert.ok((await frame.locator("dialog section").textContent()).includes("Rules: " + work + " · Chat"));
  await pick(null); await click("Change chapter folder…");
  await frame.getByRole("button", { name: "Start new chat" }).waitFor();
  assert.equal(await linked(chapters[0]), first);
  const before = await history(first, chapters[0]);
  if (process.argv.includes("--live-turn")) assert.equal(before.length, 1);
  await click("Start new chat"); const fresh = await linked(chapters[0], first);
  assert.equal((await history(fresh, chapters[0])).length, 0);
  assert.deepEqual((await history(first, chapters[0])).map(t => t.id), before.map(t => t.id));
  await click("Close"); await switchTab(sharedTab); await open();
  assert.equal(await linked(chapters[0]), fresh); await click("Close"); await quit(); await launch();
  assert.equal(await tab(), sharedTab); await open(); assert.equal(await linked(chapters[0]), fresh); await click("Close");
  await switchTab(otherTab); await open(); assert.equal(await linked(chapters[1]), other); await click("Close");
  assert.equal((await history(fresh, chapters[0])).length, 0);
  await switchTab(firstTab); await open(); assert.equal(await linked(chapters[0]), fresh); await click("Close");
  await importTxt(chapters[1]);
  // A grant on an ancestor directory can hide the specific TXT's native path.
  await page.evaluate(() => { window.TypeRApp.whereIs = async () => null; });
  await open(); await pick(chapters[1]); await click("Link chapter chat");
  assert.equal(await linked(chapters[1]), other);
  await click("Close"); await quit();
  // Simulate the saved mapping after a Codex chat was deleted, without deleting
  // any chats. Codex itself must return the missing-rollout error for this ID.
  const stateFile = path.join(env.TYPER_USER_DATA, "chapter-chats.json");
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const key = Object.keys(state.chapters).find(key => state.chapters[key] === other);
  assert.ok(key);
  const missing = randomUUID();
  state.chapters[key] = missing;
  fs.writeFileSync(stateFile, JSON.stringify(state));
  await launch(); await open();
  await frame.locator("dialog section[data-thread-id]").getByText(new RegExp(missing.slice(-8))).waitFor();
  await pick(chapters[1]); await click("Change chapter folder…");
  const recovered = await linked(chapters[1], missing);
  assert.notEqual(recovered, other);
  assert.equal((await history(recovered, chapters[1])).length, 0);
  const after = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.deepEqual(after.chapters, { ...state.chapters, [key]: recovered });
  assert.deepEqual(after.tabs, state.tabs);
  console.log("ok relinking a missing Codex chat creates a resumable replacement for that chapter only");
  console.log("ok two full restarts, canceled relink, chapter-wide fresh chat, previous history preserved (" + before.length + " turns), unresolved TXT folder picker and reassignment");
})().catch(async e => {
  console.error(e, page?.url(), await page?.locator("body").innerText({ timeout: 1000 }).then(s => s.slice(0, 400)).catch(() => ""));
  process.exitCode = 1;
}).finally(async () => {
  if (app) await app.close().catch(() => {});
  if (ids.size) await withCodex(async rpc => {
    for (const id of ids) await rpc("thread/archive", { threadId: id });
  });
  assert.equal(path.dirname(fs.realpathSync(work)).toLowerCase(), fs.realpathSync(dist).toLowerCase());
  fs.rmSync(work, { recursive: true, force: true });
});
