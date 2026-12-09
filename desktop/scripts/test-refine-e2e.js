// Exercise Pi Refine in a disposable TypeR profile. Live providers are opt-in.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { _electron } = require("playwright-core");
const desktop = path.resolve(__dirname, "..");
const chatgptPi = process.argv.includes("--pi-chatgpt");
const livePi = chatgptPi || process.argv.includes("--pi-live");
const simulatedPi = !livePi;
const executable = process.argv.slice(2).find(arg => !arg.startsWith("--"));
fs.mkdirSync(path.join(desktop, "dist"), { recursive: true });
const work = fs.mkdtempSync(path.join(desktop, "dist", "refine-check-"));
const root = path.join(work, "Manga");
const chapter = path.join(root, "Sample series", "Chapter 1");
const file = path.join(chapter, "en.txt");
const original = 'Page 1\n"": Come on, let us go.\n// It is late.\n(): Fine.\n\nPage 2\n"": Morning!\n';
const selected = "Come on, let us go.\n// It is late.";
const fileBytes = text => Buffer.from("\uFEFF" + text.replace(/\n/g, "\r\n"));
fs.mkdirSync(path.join(chapter, "raws"), { recursive: true });
fs.writeFileSync(file, fileBytes(original));
fs.writeFileSync(path.join(chapter, "jp.txt"), '001.png:\n"": 行こう。\n// もう遅いよ。\n(): うん。\n\n002.png:\n"": おはよう！\n');
const ruleFile = path.join(root, "AGENTS.md");
const seriesRule = path.join(path.dirname(chapter), "AGENTS.md");
const chapterRule = path.join(chapter, "AGENTS.md");
fs.writeFileSync(ruleFile, ["Include ROOT-LAMP in every reason.",
  "These synthetic fixtures supply Japanese and artwork. A raw read is optional.",
  "For a page review, recommend exactly [\"Let's go.\", \"It's late.\"] for the split dialogue and [\"Okay.\"] for the thought Fine. Include a brief reason each.",
  "For individual split dialogue options, include [\"Come on, let's go.\", \"It's late.\"] as Minimal edit, [\"Let's go.\", \"It's late.\"] as Natural, and [\"Let's go!\", \"It's late.\"] as Shorter.",
  "For standalone Fine., return [\"All right.\"] as Minimal edit, [\"Okay.\"] as Natural and [\"Sure.\"] as Shorter. For a tweak, preserve the requested option label and honor the requested wording."].join("\n"));
fs.writeFileSync(seriesRule, "Use SERIES-LAMP in every reason instead of the root marker.");
fs.writeFileSync(chapterRule, "Use CHAPTER-LAMP in every reason instead of the series marker.");
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_NO_UPDATE: "1", TYPER_USER_DATA: path.join(work, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
if (chatgptPi) delete env.OPENAI_API_KEY;
let app, page, panel;
const card = () => page.getByRole("region", { name: "Refine translation", includeHidden: true });
async function launch() {
  app = await _electron.launch({ executablePath: executable || require("electron"), args: executable ? [] : [desktop], env });
  await app.context().addInitScript(route => {
    let bridge;
    Object.defineProperty(window, "__typerWeb", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const connect = value.connectScriptStore;
      value.connectScriptStore = store => {
        window.testStore = store;
        const key = 'typer.refine.model.' + window.parent.TypeRKit.activeStoragePath();
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
          backend: 'codex', reviewerMode: 'custom', reviewerModels: ['gpt-6-luna', 'gpt-6-luna', 'gpt-6-luna'], piRoute: route,
        }));
        return connect(store);
      };
    } });
  }, { provider: chatgptPi ? "openai" : "opencode-go", model: "gpt-6-luna", effort: "low" });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 60000 });
  if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
  await page.waitForFunction(() => window.TypeRApp?.booted);
  await page.evaluate(async () => { await window.TypeRApp.closePanel(); window.TypeRApp.startPanel(); });
  await page.waitForFunction(() => document.querySelector("iframe")?.contentWindow?.testStore);
  panel = page.frames().find(frame => frame.url().includes("/panel/index.html"));
  await page.evaluate(() => window.TypeRApp.setup.setPreferences({ workspace: "solo" }));
  if (await page.locator("dialog.modal--flow-offer[open]").isVisible()) await page.keyboard.press("Escape");
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => { throw Error("A linked TXT with a verified path unexpectedly required a folder picker"); };
  });
  if (simulatedPi) {
    // Only the provider replies and the no-model audit write are controlled.
    // Load the packaged coordinator and linked chapter store in Electron main.
    await app.evaluate(({ app, ipcMain }) => {
      const appPath = app.getAppPath();
      const load = process.getBuiltinModule("module").createRequire(appPath + "/package.json");
      const { createChapterChats } = load("./src/chapter-chats");
      const { createPiRefine } = load("./src/pi-refine");
      const { discoverPi } = load("./src/pi-client");
      const fs = process.getBuiltinModule("fs/promises"), path = process.getBuiltinModule("path");
      const link = createChapterChats(app.getPath("userData"), () => { throw Error("Unexpected picker"); });
      let piCounter = 0;
      global.piFixture = { mode: "", requests: [], routes: [], records: [], pending: 0 };
      const service = createPiRefine(link, app.getPath("userData"), async (request, options) => {
        const state = global.piFixture;
        if (request.action === "catalog") {
          if (state.mode === "missing") return discoverPi(path.join(app.getPath("userData"), "missing-pi"));
          if (state.mode === "incompatible") {
            const home = path.join(app.getPath("userData"), "incompatible-pi");
            await fs.mkdir(path.join(home, "install"), { recursive: true });
            await fs.writeFile(path.join(home, "install", "current-version"), "0.9.0");
            return discoverPi(home);
          }
          return { version: "fixture", models: [["opencode-go", "gpt-6-luna"], ["openrouter", "openai/gpt-5.4-mini"], ["openai", "gpt-6.2-sol"]]
            .map(([provider, id]) => ({ provider, id, name: provider, efforts: ["off", "low"], image: true, supportsFastMode: provider === "openai" })) };
        }
        if (request.action === "record") {
          if (state.mode === "history-error") throw Error("Fixture history write failed");
          state.records.push(request.record);
          return { recorded: true };
        }
        state.requests.push(request.prompt);
        state.routes.push(request.route);
        if (state.mode === "provider-error") throw Error("Pi provider could not complete the review (HTTP 429).");
        if (state.mode === "hold") {
          state.pending++;
          try { await new Promise((resolve, reject) => {
            state.release = resolve;
            options.signal.addEventListener("abort", () => reject(Error("Pi cancelled")), { once: true });
          }); } finally { state.pending--; }
        }
        const body = JSON.parse(request.prompt.split("\n").at(-1));
        const evidence = "CHAPTER-LAMP. Matches the Japanese.";
        const change = (entry, text) => ({ id: entry.id, text, reason: evidence });
        let answer;
        if (request.fixFormat && request.prompt.startsWith('{"options"')) {
          const tag = body.entries[0].edit[0].split(":")[0] + ": ";
          const options = ["minimal", "natural", "shorter"].map((label, i) => ({
            label, text: [tag + ["Sounds good.", "All right!", "OK."][i]], reason: evidence }));
          answer = { options: body.reviseOnly ? [{ label: body.reviseOnly, text: [tag + "Certainly."], reason: evidence }] : options,
            recommended: body.reviseOnly || "natural" };
        } else if (request.fixFormat) answer = { replacement: '"": Come on!\n"": It is late.', reason: evidence };
        else if (request.prompt.startsWith('{"changes"')) {
          answer = { changes: body.entries.filter(entry => entry.id !== "p2:1").map(entry => change(entry,
            entry.edit.length === 2 ? ["Let's go.", "It's late."] : ["Okay."])) };
        } else {
          const wordings = body.entries[0].edit.length === 2 ? [["Come on, let's go.", "It's late."], ["Let's go.", "It's late."], ["Let's go!", "It's late."]] : [["All right."], ["Okay."], ["Sure."]];
          const labels = ["minimal", "natural", "shorter"];
          answer = { options: body.reviseOnly ? [{ label: body.reviseOnly, text: ["Very well."], reason: evidence }] :
            labels.map((label, i) => ({ label, text: wordings[i], reason: evidence })), recommended: body.reviseOnly || "natural" };
        }
        const file = request.sessionFile || path.join(request.sessionDir, `fixture-${++piCounter}.jsonl`);
        await fs.writeFile(file, "test");
        const { provider, model, fastMode } = request.route;
        const serviceTier = provider === "openai" ? (fastMode && state.mode !== "standard-tier" ? "priority" : "default") : undefined;
        return { file, sessionId: path.basename(file), route: { provider, id: model, fastMode, serviceTier }, text: JSON.stringify(answer) };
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
async function undo(expected = original) {
  await panel.locator("textarea.text-area").focus();
  await page.keyboard.press("Control+z");
  await waitText(expected);
}
async function waitDisk(text) {
  for (let i = 0; i < 80; i++) {
    if (fs.readFileSync(file).equals(fileBytes(text))) return;
    await page.waitForTimeout(100);
  }
  assert.deepEqual(fs.readFileSync(file), fileBytes(text));
}
async function piRegression() {
  let host = card();
  const status = () => host.locator("[data-refine-status]");
  const button = (name, area = host) => area.getByRole("button", { name, exact: true });
  const pageReview = () => host.getByRole("region", { name: "Page Review" });
  const lineCard = () => host.locator(".pi-refine__line");
  const radio = text => lineCard().getByRole("radio", { name: text });
  async function chooseOption(label) {
    const preferred = radio(label);
    const option = chatgptPi && !(await preferred.count()) ? lineCard().getByRole("radio").first() : preferred;
    await option.check();
    return option.evaluate(input => input.closest("label").querySelector(".pi-refine__text").textContent);
  }
  const route = { provider: chatgptPi ? "openai" : "opencode-go", model: "gpt-6-luna", effort: "low" };
  const routeSelect = async (provider = route.provider, model = route.model) => {
    await host.getByLabel("Provider", { exact: true }).selectOption(provider);
    await host.getByLabel("Pi model", { exact: true }).selectOption(model);
    await host.getByLabel("Pi reasoning effort", { exact: true }).selectOption("low");
  };
  const waitReady = async (locator) => {
    const failed = status().filter({ hasText: /Pi (?:returned|could not|did not|provider .* could not|timed out)/i });
    try {
      await (chatgptPi ? locator.or(failed).first() : locator).waitFor({ timeout: livePi ? 130000 : 15000 });
      if (chatgptPi && await failed.isVisible()) throw Error(await failed.innerText());
    }
    catch (error) { throw Error(`${error.message}\nRefine says: ${await status().innerText()}`); }
  };
  const activePiState = () => {
    const dir = path.join(env.TYPER_USER_DATA, "pi-refine");
    const key = fs.readdirSync(dir)[0];
    const state = JSON.parse(fs.readFileSync(path.join(dir, key, "active.json"), "utf8"));
    return { id: state.id, provider: state.provider, file: state.file && path.join(dir, key, state.file) };
  };
  const turnList = file => {
    const entries = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const turns = [];
    for (const entry of entries) {
      if (entry.type !== "message") continue;
      const { role, content, usage, provider, model, stopReason } = entry.message;
      if (role === "user") turns.push({ requestBytes: Buffer.byteLength(typeof content === "string" ? content : content.map(part => part.text || "").join("")), calls: [], tools: [] });
      if (role === "assistant") turns.at(-1)?.calls.push({ provider, model, usage, stopReason });
      if (role === "toolResult") turns.at(-1)?.tools.push({ name: entry.message.toolName, bytes: Buffer.byteLength(JSON.stringify(content)), details: entry.message.details });
    }
    return { turns, entries };
  };
  const timing = {};
  const timed = async (name, start, complete) => {
    const started = Date.now();
    await start(); await waitReady(complete());
    timing[name] = Date.now() - started;
  };
  await manage("Enable two-way sync");
  await choose({ text: "(): Fine.", line: 3, configure: true });
  await waitReady(status().filter({ hasText: /Choose an available Pi/ }));
  assert.equal(await host.getByLabel("Provider", { exact: true }).inputValue(), route.provider);
  assert.equal(await host.getByLabel("Pi model", { exact: true }).inputValue(), route.model);
  assert.equal(await host.getByLabel("Pi reasoning effort", { exact: true }).inputValue(), route.effort);
  assert.equal(await button("Fast mode").isVisible(), chatgptPi);
  for (const label of ["Backend", "Reviewers", "Sub 1", "Sub 2", "Sub 3"]) {
    assert.equal(await host.getByLabel(label, { exact: true }).count(), 0, label + " must be absent even with old saved reviewer slots");
  }
  await assert.rejects(page.evaluate(() => window.TypeRDesktop.refine("models")), /Invalid Refine card/);
  console.log("Pi model selection opens directly and retains the saved Pi route with legacy preferences.");
  const focusChecks = () => host.getByRole("group", { name: "Review focus" });
  const concern = label => focusChecks().getByRole("checkbox", { name: label, exact: true });
  const note = () => host.getByRole("textbox", { name: "Your note", exact: true });
  const focusNote = 'Keep the reply casual.\nHe says "fine" to a classmate.';
  async function setFocus() {
    for (const label of ["Stiff", "Confusing", "Voice feels off", "Too wordy"]) assert.equal(await concern(label).isChecked(), false);
    assert.equal(await note().inputValue(), "");
    await concern("Stiff").and(host.locator("input:enabled")).waitFor();
    await concern("Stiff").focus();
    await concern("Stiff").press("Space");
    await concern("Confusing").check();
    await note().fill(focusNote);
    assert(await concern("Stiff").isChecked());
  }
  await setFocus();
  const narrow = await focusChecks().evaluate(group => {
    const card = group.closest(".refine-review");
    const width = card.style.width;
    try {
      card.style.width = "310px";
      return group.scrollWidth <= group.clientWidth + 1 &&
        [...group.querySelectorAll("label")].every(label => label.getBoundingClientRect().right <= card.getBoundingClientRect().right);
    } finally { card.style.width = width; }
  });
  assert(narrow, "Review focus must fit a narrow panel");
  await routeSelect();
  await timed("single", () => button("Run review").click(), lineCard);
  const first = activePiState();
  if (simulatedPi) {
    const prompt = await app.evaluate(() => global.piFixture.requests.at(-1));
    const focus = JSON.parse(prompt.split("\n").at(-1)).reviewFocus;
    assert.equal(focus.note, focusNote);
    assert.equal(focus.concerns.length, 2);
  }
  assert.equal(first.provider, route.provider);
  assert.equal(await lineCard().getByRole("radio").count(), 3);
  assert(await button("Accept", lineCard()).isDisabled());
  assert.match(await lineCard().innerText(), /CHAPTER-LAMP/);
  const standaloneChoice = await chooseOption(/Natural/);
  if (!chatgptPi) assert.equal(standaloneChoice, "(): Okay.");
  assert.match(standaloneChoice, /^\(\): .+/);
  await button("Accept", lineCard()).click();
  const standalone = original.replace("(): Fine.", standaloneChoice);
  await waitText(standalone); await waitDisk(standalone);
  await host.waitFor({ state: "detached" });
  await undo(); await waitDisk(original);
  console.log("Pi standalone Accept and Undo passed.");

  const pageSelection = `${selected}\n(): Fine.`;
  await choose({ text: pageSelection, configure: true });
  assert.equal(await note().inputValue(), "");
  assert.equal(await concern("Stiff").isChecked(), false);
  await timed("page", () => button("Run review").click(), pageReview);
  assert.equal(activePiState().id, first.id);
  const proposed = () => pageReview().locator(".pi-refine__marker[data-state=proposed]").count();
  const startingProposals = await proposed();
  if (!chatgptPi) assert.equal(startingProposals, 2); // The live reviewer can keep every original entry.
  assert.equal(await pageReview().locator(".pi-refine__row").count(), 2);
  if (!chatgptPi) assert.match(await pageReview().innerText(), /Let's go\.\n\/\/ It's late\./);
  assert.equal(await button("Apply", pageReview()).isVisible(), true);
  const arrow = button("Refine page 1 entry 1", pageReview());
  await timed("entry", () => arrow.press("Enter"), lineCard);
  assert.equal(await lineCard().getByRole("radio").count(), 3);
  if (!chatgptPi) assert.match(await lineCard().innerText(), /Page recommendation/);
  await chooseOption(/Shorter/);
  await button("Accept", lineCard()).click();
  assert(await arrow.evaluate(el => el === el.ownerDocument.activeElement));
  assert.equal(await pageReview().locator(".pi-refine__marker[data-state=accepted]").count(), 1);
  await waitText(original); await waitDisk(original);
  await button("Undo draft edit", pageReview()).click();
  assert.equal(await proposed(), startingProposals);
  await arrow.click();
  await chooseOption(/Shorter/);
  await button("Dismiss", lineCard()).click();
  assert.equal(await proposed(), startingProposals);
  await arrow.click();
  await chooseOption(/Shorter/);
  await button("Accept", lineCard()).click();
  const draftRows = await pageReview().locator(".pi-refine__row .pi-refine__text").allTextContents();
  assert.match(draftRows[0], /^"": .+\n\/\/ .+$/);
  assert.match(draftRows[1], /^\(\): .+/);
  const batchChanges = draftRows.filter((row, index) => row !== [`"": ${selected}`, "(): Fine."][index]).length;
  const applied = original.replace(`"": ${pageSelection}`, draftRows.join("\n"));
  if (!chatgptPi) assert.equal(applied, original.replace(selected, "Let's go!\n// It's late.").replace("Fine.", "Okay."));
  if (simulatedPi) await app.evaluate(() => { global.piFixture.mode = "history-error"; });
  await button("Apply", pageReview()).click();
  await waitText(applied); await waitDisk(applied);
  if (simulatedPi) {
    await waitReady(button("Retry chapter log", pageReview()));
    await app.evaluate(() => { global.piFixture.mode = ""; });
    await button("Retry chapter log", pageReview()).click();
    await waitText(applied);
    assert.equal(await app.evaluate(() => global.piFixture.records.at(-1).changes.length), 2);
  }
  await waitReady(button("Undo apply", pageReview()));
  await button("Undo apply", pageReview()).click();
  await waitText(original); await waitDisk(original);
  assert.equal(await pageReview().locator(".pi-refine__marker[data-state=accepted]").count(), 1);
  console.log("Pi Page Review draft, Apply and Undo passed.");
  await button("Dismiss", host.locator(".pi-refine__session")).click();

  if (simulatedPi) {
    await choose({ text: '"": ' + selected, configure: true });
    const checkbox = host.getByRole("checkbox", { name: "Fix format" });
    assert.equal(await checkbox.isChecked(), false);
    const aligned = await checkbox.evaluate(input => {
      const label = input.closest("label");
      const range = document.createRange();
      range.selectNodeContents(Array.from(label.childNodes).find(node => node.nodeType === Node.TEXT_NODE));
      const caption = range.getBoundingClientRect(), box = input.getBoundingClientRect();
      const gap = caption.left - box.right;
      return gap >= 0 && gap <= 10 && Math.abs((box.top + box.bottom - caption.top - caption.bottom) / 2) <= 2;
    });
    assert.ok(aligned, "Fix format checkbox must sit immediately left of its label on the same baseline");
    await setFocus();
    await checkbox.check();
    await button("Run review").click();
    await pageReview().waitFor();
    assert.ok((await pageReview().innerText()).includes("Come on, let us go."));
    await button("Refine page 1 entry 1", pageReview()).click();
    await lineCard().waitFor();
    assert.equal(await lineCard().getByRole("radio").count(), 3);
    await chooseOption(/Shorter/);
    await button("Accept", lineCard()).click();
    await waitDisk(original);
    await button("Undo draft edit", pageReview()).click();
    await button("Apply", pageReview()).click();
    await waitDisk(original.replace('"": ' + selected, '"": Come on!\n"": It is late.'));
    await button("Undo apply", pageReview()).click();
    await waitText(original); await waitDisk(original);
    await button("Dismiss", host.locator(".pi-refine__session")).click();
  }

  if (simulatedPi) {
    await choose({ text: "(): Fine.", line: 3, configure: true });
    await host.getByRole("checkbox", { name: "Fix format" }).check();
    await button("Run review").click();
    await lineCard().waitFor();
    assert.equal(await lineCard().getByRole("radio").count(), 3);
    await chooseOption(/Natural/);
    await lineCard().getByText("Ask for a tweak", { exact: true }).click();
    await lineCard().getByRole("textbox", { name: "Tweak request" }).fill("Make it more confident.");
    await button("Send tweak", lineCard()).click();
    await radio(/Certainly/).waitFor();
    assert.equal(await lineCard().getByRole("radio").count(), 3);
    await button("Accept", lineCard()).click();
    await waitDisk(original.replace("(): Fine.", "(): Certainly."));
    await undo(); await waitDisk(original);
  }

  if (livePi) {
    await quit(); await launch(); await waitText(original);
    host = card();
    assert.equal(activePiState().id, first.id);
    await choose({ text: "(): Fine.", line: 3, configure: true });
    if (chatgptPi) {
      await setFocus();
      await host.getByRole("checkbox", { name: "Fix format" }).check();
    }
    await timed("restarted", () => button("Run review").click(), lineCard);
    assert.equal(activePiState().id, first.id);
    assert.equal(await lineCard().getByRole("radio").count(), 3);
    await chooseOption(/Minimal edit/);
    await lineCard().getByText("Ask for a tweak", { exact: true }).click();
    const ask = lineCard().getByRole("textbox", { name: "Tweak request" });
    await ask.fill("Revise the selected option to exactly Very well.");
    await timed("followup", () => button("Send tweak", lineCard()).click(), () => radio(/Very well\./));
    assert.equal(await lineCard().getByRole("radio").count(), 3);
    assert.equal(activePiState().id, first.id);
    if (chatgptPi) {
      const { turns, entries } = turnList(first.file);
      const userTurns = entries.filter(entry => entry.type === "message" && entry.message.role === "user");
      const submitted = userTurns.map(entry => {
        const content = entry.message.content;
        const raw = typeof content === "string" ? content : content.map(part => part.text || "").join("");
        return JSON.parse(raw.split("\n").at(-1));
      });
      assert(submitted.filter(body => body.reviewFocus.note === focusNote && body.reviewFocus.concerns.length === 2).length >= 3,
        "Luna receives both concerns and the note on ordinary, format and tweak requests");
      assert(submitted.some(body => body.reviewFocus.note === "" && body.reviewFocus.concerns.length === 0));
      assert(userTurns.every(entry => !Array.isArray(entry.message.content) || entry.message.content.every(part => part.type !== "image")), "Raw images are read only on demand");
      assert(turns.length >= 5 && turns.length <= 9);
      assert(turns.every(turn => turn.calls.length && turn.calls.every(call => call.provider === route.provider && call.model === route.model)));
      const applied = entries.filter(entry => entry.type === "custom" && entry.customType === "typer-accepted");
      assert.deepEqual(applied.map(entry => entry.data.changes.length), [1, batchChanges]);
      fs.writeFileSync(path.join(desktop, "dist", "pi-chatgpt-installed-evidence.json"), JSON.stringify({
        executable, auth: "Pi OAuth subscription", route, timing, sessionId: first.id,
        turns, recorded: applied.map(entry => entry.data.changes), undoRestoredFile: true,
      }, null, 2) + "\n");
      console.log("PASS live Pi with ChatGPT OAuth, one GPT-6 Luna, chapter chat reuse, standalone and page Accept/Apply, exact TXT Undo");
      return;
    }
    fs.writeFileSync(chapterRule, "TypeR Pi: suggestions only\nInclude RENEWED-LAMP instead of any earlier marker in every reason.");
    await timed("changedRule", () => button("Review again").click(), () => lineCard().getByText(/RENEWED-LAMP/));
    await radio(/Natural/).check();
    assert(await button("Accept", lineCard()).isDisabled());
    assert.equal(activePiState().id, first.id);
    fs.unlinkSync(chapterRule);
    await timed("removedRule", () => button("Review again").click(), () => lineCard().getByText(/SERIES-LAMP/));
    await radio(/Natural/).check();
    assert(await button("Accept", lineCard()).isEnabled());
    assert.equal(activePiState().id, first.id);
    await routeSelect("openrouter", "openai/gpt-5.4-mini");
    await timed("newProvider", () => button("Review again").click(), () => status().filter({ hasText: /^openrouter/ }));
    const second = activePiState();
    assert.notEqual(second.id, first.id);
    assert.equal(second.provider, "openrouter");
    await button("Start new chat").click();
    await waitReady(status().filter({ hasText: /fresh Pi chat/ }));
    assert.equal(activePiState().id, undefined);
    await timed("newChat", () => button("Run review").click(), lineCard);
    const third = activePiState();
    assert.notEqual(third.id, second.id);
    const firstHistory = turnList(first.file);
    assert(firstHistory.entries.some(entry => entry.type === "context_edit"));
    const recordings = firstHistory.entries.filter(entry => entry.type === "custom" && entry.customType === "typer-accepted");
    assert.deepEqual(recordings.map(entry => entry.data.changes.length), [1, 2]);
    const evidence = { timing, first: first.id, second: second.id, third: third.id, recorded: recordings.map(entry => entry.data.changes),
      turns: firstHistory.turns, secondTurns: turnList(second.file).turns, thirdTurns: turnList(third.file).turns };
    fs.writeFileSync(path.join(desktop, "dist", "pi-package-live-evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
  }
  if (simulatedPi) {
    const dismiss = () => button("Dismiss", host.locator(".pi-refine__session")).click();
    const setMode = mode => app.evaluate((_, mode) => { global.piFixture.mode = mode; }, mode);
    const fast = button("Fast mode");
    await choose({ text: pageSelection, configure: true });
    await routeSelect("openai", "gpt-6.2-sol");
    assert.equal(await fast.getAttribute("aria-pressed"), "false");
    await fast.focus();
    await fast.press("Space");
    assert.equal(await fast.getAttribute("aria-pressed"), "true");
    await button("Run review").click();
    await waitReady(status().filter({ hasText: / · Fast$/ }));
    const speedChat = activePiState().id;
    assert.equal(await app.evaluate(() => global.piFixture.routes.at(-1).fastMode), true);
    const draftBefore = await pageReview().locator(".pi-refine__row .pi-refine__text").allTextContents();
    await fast.click();
    assert.equal(await fast.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await pageReview().locator(".pi-refine__row .pi-refine__text").allTextContents(), draftBefore);
    await button("Refine page 1 entry 1", pageReview()).click();
    await waitReady(lineCard());
    assert.equal(activePiState().id, speedChat);
    assert.equal(await app.evaluate(() => global.piFixture.routes.at(-1).fastMode), false);
    await fast.click();
    await dismiss();
    await choose({ text: pageSelection, configure: true });
    await fast.waitFor();
    assert.equal(await fast.getAttribute("aria-pressed"), "true");
    await setMode("standard-tier");
    await button("Run review").click();
    await waitReady(status().filter({ hasText: / · Standard \(Fast unavailable\)$/ }));
    assert.equal(activePiState().id, speedChat);
    await setMode("");
    await routeSelect();
    assert(!(await fast.isVisible()));
    await dismiss();
    console.log("Pi Fast toggle, saved preference, chapter chat reuse, and reported Standard fallback passed.");
    const startPage = async () => {
      await choose({ text: pageSelection, configure: true });
      await button("Run review").click();
      await waitReady(pageReview());
    };
    const warning = () => host.locator(".refine-review__warning:visible");
    await manage("Disable two-way sync");
    await startPage();
    await button("Apply", pageReview()).click();
    const readOnly = original.replace(selected, "Let's go.\n// It's late.").replace("Fine.", "Okay.");
    await waitText(readOnly); await waitDisk(original);
    await button("Undo apply", pageReview()).click();
    await waitText(original); await waitDisk(original);
    await dismiss();

    await manage("Enable two-way sync");
    const rulesBefore = fs.readFileSync(chapterRule, "utf8");
    fs.writeFileSync(chapterRule, rulesBefore + "\nTypeR Pi: suggestions only\n");
    await startPage();
    await waitReady(warning().filter({ hasText: /instructions set Pi to suggestions only/ }));
    assert(await button("Apply", pageReview()).isDisabled());
    await waitText(original); await waitDisk(original);
    await dismiss();
    fs.writeFileSync(chapterRule, rulesBefore);
    await startPage();
    const unrelated = original.replace("Morning!", "Good morning, everyone!");
    await panel.evaluate(text => window.testStore.dispatch({ type: "setText", text }), unrelated);
    await waitDisk(unrelated);
    const originTab = await panel.evaluate(() => {
      const store = window.testStore;
      const id = store.getState().currentTabId;
      store.dispatch({ type: "addTab" });
      return id;
    });
    assert(await button("Apply", pageReview()).isDisabled());
    await button("Go to selection").click();
    assert.equal(await panel.evaluate(() => window.testStore.getState().currentTabId), originTab);
    await panel.waitForFunction(expected => {
      const editor = document.querySelector("textarea.text-area");
      return editor?.value.slice(editor.selectionStart, editor.selectionEnd) === expected;
    }, pageSelection);
    await button("Apply", pageReview()).click();
    await waitDisk(readOnly.replace("Morning!", "Good morning, everyone!"));
    await button("Undo apply", pageReview()).click();
    await waitText(unrelated); await waitDisk(unrelated);
    await dismiss();
    await panel.evaluate(text => window.testStore.dispatch({ type: "setText", text }), original);
    await waitDisk(original);

    await startPage();
    const raw = path.join(chapter, "raws", "001.png");
    fs.appendFileSync(raw, "Disposal-only source change");
    await button("Apply", pageReview()).click();
    await waitReady(warning().filter({ hasText: /changed/ }));
    assert(await button("Apply", pageReview()).isDisabled());
    await waitText(original); await waitDisk(original);
    await dismiss();

    await startPage();
    const local = original.replace("Morning!", "Changed in TypeR.");
    const external = original.replace("Morning!", "Changed outside TypeR.");
    await panel.evaluate(text => window.testStore.dispatch({ type: "setText", text }), local);
    fs.writeFileSync(file, fileBytes(external));
    await panel.getByText("TXT paused", { exact: true }).waitFor();
    await button("Apply", pageReview()).click();
    await waitReady(warning().filter({ hasText: /Resolve the linked TXT change/ }));
    await waitText(local); await waitDisk(external);
    await dismiss();
    fs.writeFileSync(file, fileBytes(original));
    await manage("Reload from file"); await waitText(original); await waitDisk(original);

    for (const mode of ["missing", "incompatible"]) {
      await setMode(mode);
      await choose({ text: pageSelection, configure: true });
      await waitReady(status().filter({ hasText: /Pi 1\.6\.x or 1\.7\.x/ }));
      assert(await button("Run review").isDisabled());
      await dismiss();
    }
    await setMode("");
    await choose({ text: pageSelection, configure: true });
    await setMode("provider-error");
    await button("Run review").click();
    await waitReady(status().filter({ hasText: /HTTP 429/ }));
    await waitText(original); await waitDisk(original);
    await setMode("hold");
    await button("Run review").click();
    for (let i = 0; i < 20 && !(await app.evaluate(() => global.piFixture.pending)); i++) await page.waitForTimeout(50);
    assert.equal(await app.evaluate(() => global.piFixture.pending), 1);
    await button("Minimize").click();
    const newTab = await panel.evaluate(() => {
      window.testStore.dispatch({ type: "addTab", name: "Other script" });
      return String(window.testStore.getState().currentTabId);
    });
    assert(newTab);
    await page.getByRole("button", { name: /^Refine · / }).click();
    await dismiss();
    for (let i = 0; i < 20 && await app.evaluate(() => global.piFixture.pending); i++) await page.waitForTimeout(50);
    assert.equal(await app.evaluate(() => global.piFixture.pending), 0);
    await waitDisk(original);
  }
  console.log(`PASS ${livePi ? "live" : "controlled"} Pi Refine, draft-only Accept, atomic Apply and one Undo with original BOM/CRLF bytes`);
}
async function verifyChatGPTLogin() {
  const { discoverPi } = require("../src/pi-client");
  const install = await discoverPi();
  const { ModelRuntime } = await import(pathToFileURL(install.sdk));
  const runtime = await ModelRuntime.create({ authPath: path.join(install.config, "auth.json"),
    modelsPath: path.join(install.config, "models.json"), modelsStorePath: path.join(install.config, "models-store.json") });
  try {
    assert(runtime.isUsingOAuth("openai") && runtime.isUsingSubscription("openai"), "Sign in to OpenAI in Pi with a ChatGPT account before this test.");
  } finally { await runtime.settleCredentialWrites(); }
}

(async () => {
  if (chatgptPi) await verifyChatGPTLogin();
  await launch(); await prepare();
  await piRegression();
})().catch(async error => {
  console.error(error, panel ? await card().textContent({ timeout: 1000 }).catch(() => "") : "");
  process.exitCode = 1;
}).finally(async () => {
  await quit();
  assert.equal(path.dirname(fs.realpathSync(work)).toLowerCase(), fs.realpathSync(path.join(desktop, "dist")).toLowerCase());
  fs.rmSync(work, { recursive: true, force: true });
});
