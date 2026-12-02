// Real Electron restarts and Pi chapter links in a disposable TypeR profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { _electron } = require("playwright-core");
const desktop = path.resolve(__dirname, "..");
const executable = process.argv.slice(2).find(value => !value.startsWith("--"));
const dist = path.join(desktop, "dist");
fs.mkdirSync(dist, { recursive: true });
const work = fs.mkdtempSync(path.join(dist, "chapter-chats-"));
const chapters = ["First series", "Second series"].map(series => path.join(work, series, "Chapter 1"));
for (const chapter of chapters) {
  fs.mkdirSync(chapter, { recursive: true });
  fs.writeFileSync(path.join(chapter, "en.txt"), 'Page 1\n"": See you at dawn.\n');
}
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_NO_UPDATE: "1", TYPER_USER_DATA: path.join(work, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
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
const chatSection = () => frame.locator('dialog section[data-thread-id]');
async function linked(folder, id = "") {
  await frame.waitForFunction(({ folder, id }) => {
    const section = document.querySelector('dialog section[data-thread-id]');
    return section?.dataset.threadId === id && section.textContent.includes(folder) &&
      section.textContent.includes(id ? "Pi chat " + id.slice(-8) : "Fresh Pi chat");
  }, { folder, id });
}
async function seedPi(directory, instructions = directory) {
  const profile = await frame.evaluate(() => window.parent.TypeRKit.activeStoragePath());
  const key = createHash("sha256").update(JSON.stringify([profile, fs.realpathSync(directory), fs.realpathSync(instructions)])).digest("hex");
  const history = path.join(env.TYPER_USER_DATA, "pi-refine", key);
  const id = randomUUID();
  const file = id + ".jsonl";
  fs.mkdirSync(history, { recursive: true });
  fs.writeFileSync(path.join(history, file), JSON.stringify({ type: "session", id }) + "\n");
  fs.writeFileSync(path.join(history, "active.json"), JSON.stringify({ id, file, provider: "openai" }));
  return { id, file: path.join(history, file) };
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

(async () => {
  await launch();
  const firstTab = await tab();
  await importTxt(chapters[0]);
  await open(); await click("Link chapter chat");
  await linked(chapters[0]);
  await pick(work); await click("Choose instructions root…");
  await chatSection().getByText("Rules: " + work + " · Fresh Pi chat", { exact: false }).waitFor();
  await click("Close");
  const first = await seedPi(chapters[0], work);
  const stateFile = path.join(env.TYPER_USER_DATA, "chapter-chats.json");
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  state.chapters = { [JSON.stringify([await frame.evaluate(() => window.parent.TypeRKit.activeStoragePath()), chapters[0].toLowerCase()])]: randomUUID() };
  fs.writeFileSync(stateFile, JSON.stringify(state));
  await open(); await linked(chapters[0], first.id); await click("Close");

  const sharedTab = await addTab();
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "A pasted script" }));
  await open(); await pick(chapters[0]); await click("Choose chapter folder…");
  await linked(chapters[0], first.id); await click("Close");
  const otherTab = await addTab();
  const other = await seedPi(chapters[1]);
  await open(); await pick(chapters[1]); await click("Choose chapter folder…");
  await linked(chapters[1], other.id); await click("Close");
  console.log("ok native TXT parent, pasted tab, shared Pi chat and same-name chapter isolation");

  await switchTab(firstTab); await quit(); await launch();
  assert.equal(await tab(), firstTab);
  await open(); await linked(chapters[0], first.id);
  assert.ok((await chatSection().textContent()).includes("Rules: " + work + " · Pi chat"));
  await pick(null); await click("Change chapter folder…");
  await frame.getByRole("button", { name: "Start new chat" }).waitFor();
  await linked(chapters[0], first.id);
  await click("Start new chat"); await linked(chapters[0]);
  assert(fs.existsSync(first.file), "reset keeps the previous Pi history");
  await click("Close"); await switchTab(sharedTab); await open();
  await linked(chapters[0]); await click("Close"); await quit(); await launch();
  assert.equal(await tab(), sharedTab); await open(); await linked(chapters[0]); await click("Close");
  await switchTab(otherTab); await open(); await linked(chapters[1], other.id); await click("Close");
  await switchTab(firstTab); await importTxt(chapters[1]);
  // The directory picker handles a TXT grant without a usable native path.
  await page.evaluate(() => { window.TypeRApp.whereIs = async () => null; });
  await open(); await pick(chapters[1]); await click("Link chapter chat");
  await linked(chapters[1], other.id); await click("Close");
  fs.unlinkSync(other.file);
  await open(); await linked(chapters[1]); await click("Close");
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, "utf8")).chapters, state.chapters);
  console.log("ok existing bindings and rules survive restart, new Pi chat, missing history, and folder picker fallback");
})().catch(async e => {
  console.error(e, page?.url(), await page?.locator("body").innerText({ timeout: 1000 }).then(s => s.slice(0, 400)).catch(() => ""));
  process.exitCode = 1;
}).finally(async () => {
  if (app) await app.close().catch(() => {});
  assert.equal(path.dirname(fs.realpathSync(work)).toLowerCase(), fs.realpathSync(dist).toLowerCase());
  fs.rmSync(work, { recursive: true, force: true });
});
