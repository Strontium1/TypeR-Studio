// Exercise the packaged panel, file handles, IPC, and ordinary editor Undo in a
// fresh desktop profile. --live uses the installed CLI and signed-in provider.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const { withCodex } = require("../src/codex-chat");
const desktop = path.resolve(__dirname, "..");
const live = process.argv.includes("--live");
const disconnect = process.argv.includes("--disconnect");
const executable = process.argv.slice(2).find(arg => !arg.startsWith("--"));
const work = fs.mkdtempSync(path.join(desktop, "dist", "refine-check-"));
const root = path.join(work, "Manga");
const chapter = path.join(root, "Sample series", "Chapter 1");
const file = path.join(chapter, "en.txt");
const original = 'Page 1\n"": Come on, let us go.\n// It is late.\n(): Fine.\n\nPage 2\n"": Morning!\n';
const selected = "Come on, let us go.\n// It is late.";
const first = "Let's go.\n// It's late.";
const second = "Let's go.\n// It's getting late.";
const fileBytes = text => Buffer.from("\uFEFF" + text.replace(/\n/g, "\r\n"));
fs.mkdirSync(path.join(chapter, "raws"), { recursive: true });
fs.writeFileSync(file, fileBytes(original));
fs.writeFileSync(path.join(chapter, "jp.txt"), '001.png:\n"": 行こう。\n// もう遅いよ。\n(): うん。\n\n002.png:\n"": おはよう！\n');
const ruleFile = path.join(root, "AGENTS.md");
fs.writeFileSync(ruleFile, [
  "For every review and follow-up, obtain one independent review from gpt-6-luna with high reasoning effort via the native subagent tool. Continue that reviewer for follow-ups. Pass the raw page path, Japanese, context, and the current user question and rules to the reviewer.",
  "The editor and reviewer must both approve the exact replacement before it may be accepted. Report the reviewer by full model ID. Disclose any missing review.",
  "The English style sheet for this fixture renders 行こう。 as \"Let's go.\" and もう遅いよ。 as \"It's late.\". A follow-up may request a more idiomatic alternate for the second section. Keep the original section markers and use straight apostrophes.",
].join("\n"));
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_NO_UPDATE: "1", TYPER_USER_DATA: path.join(work, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
let app, page, panel, threadId;
const ids = new Set();
const card = () => panel.getByRole("region", { name: "Refine translation" });
const accept = () => card().getByRole("button", { name: "Accept", exact: true });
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
  panel = page.frames().find(frame => frame.url().includes("/panel/index.html"));
  if (await page.locator("dialog.modal--flow-offer[open]").isVisible()) await page.keyboard.press("Escape");
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => { throw Error("A linked TXT with a verified path unexpectedly required a folder picker"); };
  });
  if (!live && !disconnect) {
    // Only the provider replies and the no-model audit write are controlled.
    // Load the packaged coordinator and linked chapter store in Electron main.
    await app.evaluate(({ app, ipcMain }) => {
      const appPath = app.getAppPath();
      const load = process.getBuiltinModule("module").createRequire(appPath + "/package.json");
      const { createChapterChats } = load("./src/chapter-chats");
      const { createRefine } = load("./src/refine");
      const { MissingChapterThread } = load("./src/codex-chat");
      const link = createChapterChats(app.getPath("userData"), () => { throw Error("Unexpected picker"); });
      global.refineChecks = { mode: "", accepted: [], pending: 0, requests: [], attempts: [] };
      const checks = global.refineChecks;
      const service = createRefine(link, {
        async models() {
          return { defaultModel: "fixture-astra", defaultEffort: "high", models: [
            { id: "fixture-astra", name: "Fixture Astra", defaultEffort: "medium", efforts: ["medium", "high", "xhigh"] },
            { id: "fixture-luna", name: "Fixture Luna", defaultEffort: "low", efforts: ["low", "medium"] },
          ] };
        },
        async review({ question, signal, passage, modelOptions, threadId }) {
          checks.requests.push(modelOptions);
          const attempt = { threadId, question, sent: false };
          checks.attempts.push(attempt);
          if (checks.mode === "missing") {
            checks.mode = "";
            throw new MissingChapterThread(threadId);
          }
          if (checks.mode === "providerError") throw Error("Codex provider is unavailable");
          attempt.sent = true;
          checks.pending++;
          try {
            if (checks.mode === "hold") await new Promise((_, reject) => {
              checks.release = () => reject(Error("Disconnected test reply"));
              signal.addEventListener("abort", () => reject(Error("Review cancelled")), { once: true });
            });
            const candidate = checks.mode === "badTag" ? 'OT: That’s fine.' : passage.selected === '(): Fine.' ? 'That’s fine.' :
              question ? "Let's go.\n// It's getting late." : "Let's go.\n// It's late.";
            if (!passage.images.length) throw Error("Missing image");
            return { candidate, summary: "Synthetic review", approved: true, reviewers: [
              { model: "fixture", vote: "APPROVE", suggestion: candidate, reason: "Matches the fixture." }], missing: [] };
          } finally { checks.pending--; }
        },
        async record({ passage, result, replacement }) {
          if (checks.mode === "auditFailure") throw Error("Test audit connection closed");
          checks.accepted.push([passage.selected, replacement]);
          checks.lastVote = result.candidate;
        },
      });
      ipcMain.removeHandler("chapter-refine");
      ipcMain.handle("chapter-refine", (_event, action, request) => service.run(action, request));
      app.on("before-quit", service.close);
    });
  }
}
async function quit() {
  if (!app) return;
  await app.close();
  app = null;
}
async function manage(label) {
  await panel.click('[data-tour="sync-txt"]');
  await panel.getByRole("button", { name: label, exact: true }).click();
}
async function prepare() {
  const png = lines => page.evaluate(lines => {
    const canvas = document.createElement("canvas");
    canvas.width = 560; canvas.height = 245;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, 560, 245);
    ctx.fillStyle = "black"; ctx.font = '36px "Yu Gothic", sans-serif';
    lines.forEach((line, i) => ctx.fillText(line, 32, 65 + 64 * i));
    return canvas.toDataURL("image/png").split(",")[1];
  }, lines);
  fs.writeFileSync(path.join(chapter, "raws", "001.png"), Buffer.from(await png(["行こう。", "もう遅いよ。", "うん。"]), "base64"));
  fs.writeFileSync(path.join(chapter, "raws", "002.png"), Buffer.from(await png(["おはよう！"]), "base64"));
  await page.evaluate(() => {
    Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} });
    window.addEventListener("drop", async event => {
      event.preventDefault(); event.stopImmediatePropagation();
      window.testHandle = await event.dataTransfer.items[0].getAsFileSystemHandle();
    }, { capture: true, once: true });
  });
  await app.evaluate((_, file) => global.typerTest.openPaths([file]), file);
  await page.waitForFunction(() => window.testHandle);
  await panel.evaluate(() => { window.showOpenFilePicker = async () => [window.parent.testHandle]; });
  await manage("Choose TXT…");
  await waitText(original);
}
const waitText = text => panel.waitForFunction(text => window.testStore.getState().text === text, text);
async function choose({ text = selected, configure = false, line = 1 } = {}) {
  const row = panel.locator(`.text-line[data-line-index="${line}"] .text-line-text`);
  if (await row.count()) {
    await row.scrollIntoViewIfNeeded();
    // Click the visible script exactly as a user entering in-panel edit mode.
    const bounds = await row.boundingBox();
    if (bounds?.height && bounds.width) await page.mouse.click(bounds.x + Math.min(12, bounds.width / 2), bounds.y + bounds.height / 2);
  }
  await panel.locator("textarea.text-area").evaluate(async (el, text) => {
    el.focus();
    // Let the panel finish restoring the caret after its tab or focus changes.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const start = el.value.indexOf(text);
    if (start < 0) throw Error("Selection missing");
    el.setSelectionRange(start, start + text.length);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, text);
  const control = configure ? "Refine options" : "Refine";
  try { await panel.locator(".text-format-toolbar").getByRole("button", { name: control, exact: true }).click({ timeout: 8000 }); }
  catch (error) {
    const info = await panel.evaluate(() => {
      const editor = document.querySelector("textarea.text-area"), state = window.testStore.getState();
      return { focus: document.activeElement?.className, editor: editor.className, range: [editor.selectionStart, editor.selectionEnd],
        editorRect: editor.getBoundingClientRect().toJSON(), parent: editor.parentElement.getBoundingClientRect().toJSON(),
        selectedLine: state.currentLineIndex, markdown: state.interpretMarkdown, scroll: editor.parentElement.scrollTop,
        toolbar: document.querySelector(".text-format-toolbar")?.outerHTML || null, page: window.parent.TypeRApp.chapter?.()?.at };
    });
    throw new Error(error.message + " " + JSON.stringify(info));
  }
  await card().waitFor();
}
async function approved(candidate) {
  const deadline = Date.now() + (live ? 12 * 60000 : 15000);
  while (Date.now() < deadline) {
    if (await accept().isEnabled() && (await card().locator("[data-refine-result]").innerText()).includes(candidate)) return;
    const status = await card().locator("[role=status]").innerText();
    if (/failed|needs a follow-up|could not|ambiguous|invalid|did not|Error invoking/i.test(status)) break;
    await page.waitForTimeout(250);
  }
  throw Error("Expected an approved candidate. Card reads " + await card().innerText());
}
async function undo() {
  await panel.locator("textarea.text-area").focus();
  await page.keyboard.press("Control+z");
  await waitText(original);
}
async function waitDisk(text) {
  for (let i = 0; i < 80; i++) {
    if (fs.readFileSync(file).equals(fileBytes(text))) return;
    await page.waitForTimeout(100);
  }
  assert.deepEqual(fs.readFileSync(file), fileBytes(text));
}
async function chatId() {
  const state = JSON.parse(fs.readFileSync(path.join(env.TYPER_USER_DATA, "chapter-chats.json"), "utf8"));
  [threadId] = Object.values(state.chapters);
  ids.add(threadId);
  assert.ok(threadId);
}
async function setMode(mode) { await app.evaluate((_, mode) => { global.refineChecks.mode = mode; }, mode); }
async function simulated() {
  await choose(); await approved(first); await chatId();
  console.log("ok one-click review from a synced tab");
  await page.keyboard.press("Escape"); await card().waitFor({ state: "detached" }); await waitText(original);
  await choose(); await approved(first);
  await panel.evaluate(() => window.testStore.dispatch({ type: "setCurrentLineIndex", index: 6 }));
  assert.ok(!await card().count() || await accept().isDisabled());
  if (await card().count()) await card().getByRole("button", { name: "Dismiss" }).click();
  await panel.evaluate(() => window.testStore.dispatch({ type: "setCurrentLineIndex", index: 1 }));
  await choose(); await approved(first);
  fs.appendFileSync(ruleFile, "\nFresh instructions.");
  await accept().click();
  await card().getByText(/instructions changed/i).first().waitFor(); await waitText(original);
  await card().getByRole("button", { name: "Dismiss" }).click();
  await choose(); await approved(first);
  await setMode("auditFailure");
  await accept().evaluate(el => { el.click(); el.click(); });
  const retryAudit = card().getByRole("button", { name: "Retry chapter log" });
  await retryAudit.waitFor(); await waitText(original.replace(selected, first));
  await setMode(""); await retryAudit.click();
  await card().waitFor({ state: "detached" }); await waitText(original.replace(selected, first));
  await page.waitForTimeout(1400);
  assert.deepEqual(fs.readFileSync(file), fileBytes(original));
  assert.deepEqual(await app.evaluate(() => global.refineChecks.accepted), [[selected, first]]);
  await undo();

  const taggedLine = { text: "(): Fine.", line: 3 };
  await setMode("badTag"); await choose(taggedLine);
  const validation = card().getByRole("status");
  await validation.filter({ hasText: /Replacement changes a tag/ }).waitFor();
  assert.doesNotMatch(await validation.innerText(), /remote method/);
  assert.ok(await accept().isDisabled());
  await setMode("");
  await card().getByRole("button", { name: "Review again" }).click();
  await approved("(): That’s fine.");
  await accept().click(); await card().waitFor({ state: "detached" });
  await waitText(original.replace(taggedLine.text, "(): That’s fine."));
  assert.equal(await app.evaluate(() => global.refineChecks.lastVote), "That’s fine.");
  await undo();

  await manage("Enable two-way sync");
  const beforeOptions = await app.evaluate(() => global.refineChecks.requests.length);
  await choose({ configure: true });
  const model = card().getByLabel("Model", { exact: true });
  const effort = card().getByLabel("Reasoning effort", { exact: true });
  await card().getByRole("status").filter({ hasText: /Choose the model/ }).waitFor();
  assert.equal(await app.evaluate(() => global.refineChecks.requests.length), beforeOptions);
  await model.selectOption("fixture-astra"); await effort.selectOption("xhigh");
  await card().getByRole("button", { name: "Run review" }).click(); await approved(first);
  assert.deepEqual(await app.evaluate(() => global.refineChecks.requests.at(-1)), { model: "fixture-astra", effort: "xhigh" });
  await model.selectOption("fixture-luna");
  assert.equal(await effort.inputValue(), "");
  assert.equal(await effort.locator('option[value="xhigh"]').count(), 0);
  await effort.selectOption("medium");
  await card().getByRole("textbox").fill("Make only the second section say It's getting late.");
  await card().getByRole("textbox").press("Enter"); await approved(second);
  assert.deepEqual(await app.evaluate(() => global.refineChecks.requests.at(-1)), { model: "fixture-luna", effort: "medium" });
  await accept().click(); await card().waitFor({ state: "detached" }); await waitDisk(original.replace(selected, second));
  await undo(); await waitDisk(original);
  await setMode("hold"); await choose();
  await page.waitForTimeout(350);
  const beforeTab = await panel.evaluate(() => window.testStore.getState().currentTabId);
  await panel.evaluate(() => window.testStore.dispatch({ type: "addTab" }));
  await card().waitFor({ state: "detached" });
  await panel.evaluate(id => window.testStore.dispatch({ type: "switchTab", id }), beforeTab);
  await waitText(original); await choose(); await page.waitForTimeout(350);
  assert.equal(await app.evaluate(() => global.refineChecks.pending), 1);
  await quit(); await launch();
  await waitText(original); assert.equal(await card().count(), 0);
  const saved = threadId; await chatId(); assert.equal(threadId, saved);
  await choose(); await approved(first);
  assert.deepEqual(await app.evaluate(() => global.refineChecks.requests.at(-1)), { model: "fixture-luna", effort: "medium" });

  await card().getByRole("button", { name: "Dismiss" }).click();
  await setMode("missing"); await choose(); await approved(first);
  await chatId(); assert.notEqual(threadId, saved);
  assert.deepEqual(await app.evaluate(() => global.refineChecks.attempts.slice(-2)), [
    { threadId: saved, question: "", sent: false }, { threadId, question: "", sent: true },
  ]);
  await waitText(original); await waitDisk(original);

  const recovered = threadId;
  await setMode("providerError");
  await card().getByRole("button", { name: "Review again" }).click();
  await card().getByRole("status").filter({ hasText: /provider is unavailable/ }).waitFor();
  await chatId(); assert.equal(threadId, recovered);
  await setMode(""); await card().getByRole("button", { name: "Review again" }).click(); await approved(first);
  const followup = "Make the last line shorter.";
  const attemptsBefore = await app.evaluate(() => global.refineChecks.attempts.length);
  await setMode("missing");
  await card().getByRole("textbox").fill(followup);
  await card().getByRole("textbox").press("Enter");
  await card().getByRole("status").filter({ hasText: /A fresh chat is linked/ }).waitFor();
  await chatId(); assert.notEqual(threadId, recovered);
  assert.equal(await card().getByRole("textbox").inputValue(), followup);
  assert.ok(await accept().isDisabled());
  assert.ok(await card().getByRole("button", { name: "Send follow-up" }).isDisabled());
  assert.deepEqual(await app.evaluate((_, before) => global.refineChecks.attempts.slice(before), attemptsBefore), [
    { threadId: recovered, question: followup, sent: false },
  ]);
  await card().getByRole("button", { name: "Run review" }).click(); await approved(first);
  await waitText(original); await waitDisk(original);
  console.log("ok deleted chat recovery, one initial turn, unsent follow-up preserved, unrelated errors keep the chat");
  await panel.evaluate(() => { const store = window.testStore; store.dispatch({ type: "setText", text: store.getState().text + "QC: Test edit\n" }); });
  assert.ok(!await card().count() || await accept().isDisabled());
  console.log("PASS one-click Refine, tagged selection, exact replacement and Undo, picker and compatible efforts, follow-up and restart preferences, two-way bytes, stale selection and chapter instructions");
}
async function liveReview() {
  await choose();
  await card().getByRole("status").filter({ hasText: /Review complete|needs a follow-up/ }).waitFor({ timeout: 600000 });
  await chatId();
  const suggestion = () => card().locator("[data-refine-result] p").first().innerText();
  const initialCandidate = await suggestion();
  const firstPart = initialCandidate.split("\n// ")[0];
  assert.ok(initialCandidate.includes("\n// "));
  console.log("first review", threadId, (await card().locator("details").textContent()).slice(0, 500));
  // Independent reviewers can legitimately reject the stylesheet. Exercise
  // that outcome too, then seek agreement on the second section in context.
  const alternate = initialCandidate.endsWith("It's already late.") ? "It's late already." : "It's already late.";
  await card().getByRole("textbox").fill("Both people are checking the time before leaving. Keep the first section exactly as it stands. For the second section, use “" + alternate + "” to preserve もう. This follow-up supersedes the original style sheet wording for that section. Have the same reviewer vote on the exact result.");
  await card().getByRole("textbox").press("Enter");
  const finalCandidate = firstPart + "\n// " + alternate;
  await approved(finalCandidate);
  console.log("follow-up approved", (await card().locator("details").textContent()).slice(0, 500));
  await accept().click(); await card().waitFor({ state: "detached", timeout: 60000 });
  await waitText(original.replace(selected, finalCandidate)); await undo(); await waitDisk(original);
  const thread = await withCodex(async rpc => (await rpc("thread/read", { threadId, includeTurns: true })).thread);
  const turns = thread.turns;
  assert.equal(turns.filter(turn => turn.status === "completed").length, 2);
  const children = turns.map(turn => [...new Set(turn.items.flatMap(item =>
    item.agentThreadId ? [item.agentThreadId] : item.receiverThreadIds || []))]);
  assert.equal(children[0].length, 1, "One real reviewer in the fixture");
  assert.deepEqual(children[1], children[0], "Reused the same reviewer for the follow-up");
  for (const id of children.flat()) ids.add(id);
  // The acceptance item is local chat history and consumes no third model turn.
  const rollout = fs.readFileSync(thread.path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const audit = rollout.flatMap(row => row.payload?.content || [])
    .map(item => { try { return JSON.parse(item.text); } catch { return null; } })
    .find(item => item?.type === "TypeR accepted translation review");
  assert.ok(audit, "Exact acceptance recorded in the disposable Codex history");
  assert.equal(audit.before, selected); assert.equal(audit.after, finalCandidate);
  assert.equal(audit.location[0].page, 1); assert.equal(audit.location[0].entry, 1);
  assert.equal(audit.parentTurnId, turns[1].id);
  console.log("PASS real app-server turns", turns.map(turn => turn.id), "reviewer threads", [...ids].slice(1), "Accepted", JSON.stringify(finalCandidate), "and one Undo");
}
async function disconnected() {
  // Link first, so the only stdio process we terminate belongs to the review.
  await manage("Link chapter chat");
  await panel.getByRole("button", { name: "Start new chat" }).waitFor({ timeout: 60000 });
  await panel.locator("dialog[open]").getByRole("button", { name: "Close", exact: true }).click();
  await chatId();
  await choose();
  await card().getByRole("status").filter({ hasText: /^Reviewing/ }).waitFor();
  const terminated = await app.evaluate(async () => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const child = process._getActiveHandles().find(item =>
        item.constructor.name === "ChildProcess" && /[\\/]codex(?:\.exe)?$/i.test(item.spawnfile) &&
        item.spawnargs.includes("app-server") && item.spawnargs.includes("--stdio"));
      if (child) return child.kill();
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    return false;
  });
  assert.ok(terminated, "Stopped the disposable app's own Codex process");
  await card().getByRole("status").filter({ hasText: /closed|connection|EPIPE|disconnected|pipe/i }).waitFor();
  assert.ok(await accept().isDisabled()); await waitText(original); await waitDisk(original);
  console.log("PASS real Codex process disconnect, no accepted edit");
}
(async () => {
  await launch(); await prepare();
  if (live) await liveReview();
  else if (disconnect) await disconnected();
  else await simulated();
})().catch(async error => {
  console.error(error, panel ? await card().textContent({ timeout: 1000 }).catch(() => "") : "");
  process.exitCode = 1;
}).finally(async () => {
  await quit();
  if (fs.existsSync(path.join(env.TYPER_USER_DATA, "chapter-chats.json"))) await chatId();
  if (ids.size) await withCodex(async rpc => {
    const { thread } = await rpc("thread/read", { threadId, includeTurns: true }).catch(() => ({}));
    for (const turn of thread?.turns || []) for (const item of turn.items || []) {
      if (item.agentThreadId) ids.add(item.agentThreadId);
      for (const id of item.receiverThreadIds || []) ids.add(id);
    }
    for (const id of [...ids].reverse()) await rpc("thread/archive", { threadId: id }).catch(e => console.warn("archive", id, e.message));
  });
  assert.equal(path.dirname(fs.realpathSync(work)).toLowerCase(), fs.realpathSync(path.join(desktop, "dist")).toLowerCase());
  fs.rmSync(work, { recursive: true, force: true });
});
