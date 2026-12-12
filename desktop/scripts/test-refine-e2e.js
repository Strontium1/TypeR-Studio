// Pass --pi-local to exercise the installed Pi SDK with a loopback provider. Live providers are opt-in.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { _electron } = require("playwright-core");
const { normalizeReviewFocus } = require("../src/pi-review");
const desktop = path.resolve(__dirname, "..");
const chatgptPi = process.argv.includes("--pi-chatgpt");
const livePi = chatgptPi || process.argv.includes("--pi-live");
const localPi = process.argv.includes("--pi-local");
assert(!(localPi && livePi), "Choose either local or live Pi");
const simulatedPi = !livePi && !localPi;
const route = localPi ? { provider: "typer-local", model: "studio-fixture", effort: "low" }
  : { provider: chatgptPi ? "openai" : "opencode-go", model: "gpt-6-luna", effort: "low" };
const executable = process.argv.slice(2).find(arg => !arg.startsWith("--"));
const work = fs.mkdtempSync(path.join(desktop, "dist", "refine-check-"));
const evidenceDir = fs.mkdtempSync(path.join(desktop, "dist", "refine-evidence-"));
const choiceLabels = ["Minimal edit", "Natural", "Shorter", "Looser"];
const choiceIds = ["minimal", "natural", "shorter", "looser"];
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
  "For a format review of the split dialogue, offer a changed, valid tagged block so the page draft can be exercised.",
  "For wording, use the four requested labels. Any previous-set exclusions take precedence over these fixture rules."].join("\n"));
fs.writeFileSync(seriesRule, "Use SERIES-LAMP in every reason instead of the root marker.");
fs.writeFileSync(chapterRule, "Use CHAPTER-LAMP in every reason instead of the series marker.");
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_NO_UPDATE: "1", TYPER_USER_DATA: path.join(work, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
if (chatgptPi) delete env.OPENAI_API_KEY;
let app, page, panel, localServer;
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
  }, route);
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
    await app.evaluate(({ app, ipcMain }, labels) => {
      const appPath = app.getAppPath();
      const load = process.getBuiltinModule("module").createRequire(appPath + "/package.json");
      const { createChapterChats } = load("./src/chapter-chats");
      const { createPiRefine } = load("./src/pi-refine");
      const { discoverPi, runPi } = load("./src/pi-client");
      const fs = process.getBuiltinModule("fs/promises"), path = process.getBuiltinModule("path");
      const link = createChapterChats(app.getPath("userData"), () => { throw Error("Unexpected picker"); });
      let piCounter = 0;
      global.piFixture = { mode: "", requests: [], routes: [], records: [], ipc: [], catalogs: 0, pending: 0, aborted: 0, resumedLegacy: false };
      const service = createPiRefine(link, app.getPath("userData"), async (request, options) => {
        const state = global.piFixture;
        if (request.action === "catalog") {
          state.catalogs++;
          if (state.mode === "missing") return discoverPi(path.join(app.getPath("userData"), "missing-pi"));
          if (state.mode === "incompatible") {
            const config = app.getPath("userData");
            const sdk = path.join(config, "incompatible-pi.mjs");
            await fs.writeFile(sdk, "export {};");
            return runPi(request, { installation: { version: "0.9.0", sdk, config } });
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
        if (state.mode === "hold" || state.mode === "late") {
          state.pending++;
          try { await new Promise((resolve, reject) => {
            state.release = resolve;
            options.signal.addEventListener("abort", () => {
              state.aborted++;
              if (state.mode !== "late") reject(Error("Pi cancelled"));
            }, { once: true });
          }); } finally { state.pending--; delete state.release; }
        }
        const body = JSON.parse(request.prompt.split("\n").at(-1));
        const retry = /^The previous response failed validation\./m.test(request.prompt);
        const fresh = body.freshSet === true;
        const evidence = "CHAPTER-LAMP. Matches the Japanese.";
        const change = (entry, text) => ({ id: entry.id, text, reason: evidence });
        let answer;
        const shape = request.prompt;
        if (request.fixFormat && shape.includes('{"replacement"')) {
          answer = { replacement: '"": Come on!\n"": It is late.', reason: evidence };
        } else if (shape.includes('{"changes":[{"id":')) {
          answer = { changes: body.entries.filter(entry => entry.id !== "p2:1").map(entry => change(entry,
            entry.edit.length === 2 ? ["Let's go.", "It's late."] : ["Okay."])) };
        } else {
          if (body.reviseOnly ? !shape.includes("label equals reviseOnly") : !shape.includes("Return exactly four distinct alternatives")) {
            throw Error("Unexpected wording prompt for the simulated Pi request.");
          }
          const edit = body.entries[0].edit;
          const split = request.fixFormat ? edit[0].includes("\n//") : edit.length === 2;
          const duplicate = state.mode === "repeat" || (state.mode === "repair" && !retry);
          const base = fresh && !duplicate
            ? (split ? ["Time to head out.", "We'd better leave.", "Let's move.", "We should get going."] : ["Works for me.", "I'm fine with that.", "Yep.", "If you say so."])
            : (split ? ["Come on, let's go.", "Let's go.", "Let's go!", "We'd better get going."] : ["All right.", "Okay.", "Sure.", "Sounds good to me."]);
          const tag = request.fixFormat ? edit[0].match(/^.*?: /)[0] : "";
          const wording = (text, second = "It's late.") => request.fixFormat
            ? [tag + text + (split ? "\n// " + second : "")] : split ? [text, second] : [text];
          const options = labels.map((label, i) => ({
            label, text: duplicate && fresh ? body.priorOptions[i].text : wording(base[i]), reason: evidence,
          }));
          if (body.reviseOnly) {
            const index = labels.indexOf(body.reviseOnly);
            answer = { options: [{ label: body.reviseOnly, text: wording(["Certainly.", "I agree.", "Fine by me.", "That works."][index]), reason: evidence }], recommended: body.reviseOnly };
          } else answer = { options, recommended: "natural" };
          if (state.mode === "missing-fourth") answer.options.pop();
          if (state.mode === "duplicate-id") answer.options[3].label = "minimal";
          if (state.mode === "duplicate-text") answer.options[3].text = answer.options[0].text;
          if (state.mode === "missing-reason") delete answer.options[3].reason;
          if (state.mode === "bad-recommendation") answer.recommended = "unreturned";
          if (state.mode === "illegal-tag") answer.options[3].text = ["Page 99\nOT: Wrong."];
        }
        const file = request.sessionFile || path.join(request.sessionDir, `fixture-${++piCounter}.jsonl`);
        if (request.sessionFile && !state.resumedLegacy) {
          const history = await fs.readFile(file, "utf8");
          state.resumedLegacy = history.includes('"legacyOptions":["minimal","natural","shorter"]');
        }
        await fs.appendFile(file, JSON.stringify({ type: "mock-reply", answer }) + "\n");
        const { provider, model, fastMode } = request.route;
        const serviceTier = provider === "openai" ? (fastMode && state.mode !== "standard-tier" ? "priority" : "default") : undefined;
        const usage = { input: 23, output: 11, totalTokens: 34 };
        return { file, sessionId: path.basename(file), route: { provider, id: model, fastMode, serviceTier },
          text: JSON.stringify(answer), calls: [{ provider, model, usage }], requestBytes: Buffer.byteLength(request.prompt), latencyMs: 5 };
      });
      ipcMain.removeHandler("chapter-refine");
      ipcMain.handle("chapter-refine", async (event, action, request) => {
        const call = { action, request };
        global.piFixture.ipc.push(call);
        try {
          const result = await service.run(action, request, progress => {
            if (!event.sender.isDestroyed()) event.sender.send("refine-progress", progress);
          });
          if (result?.usage) call.usage = result.usage;
          return result;
        } catch (error) {
          call.error = error.message;
          throw error;
        }
      });
      app.on("before-quit", service.close);
    }, choiceIds);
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
async function linkTxt(filename) {
  await page.evaluate(() => {
    Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} });
    window.testHandle = null;
    window.addEventListener("drop", async event => {
      event.preventDefault(); event.stopImmediatePropagation();
      window.testHandle = await event.dataTransfer.items[0].getAsFileSystemHandle();
    }, { capture: true, once: true });
  });
  await app.evaluate((_, filename) => global.typerTest.openPaths([filename]), filename);
  await page.waitForFunction(() => window.testHandle);
  await panel.evaluate(() => { window.showOpenFilePicker = async () => [window.parent.testHandle]; });
  await manage("Choose TXT…");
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
  await linkTxt(file);
  await waitText(original);
}
const waitText = text => panel.waitForFunction(text => window.testStore.getState().text === text, text);
async function selectText({ text = selected, line = 1 } = {}) {
  const editor = panel.locator("textarea.text-area");
  const row = panel.locator(`.text-line[data-line-index="${line}"] .text-line-text`);
  const editorAlreadyFocused = await editor.evaluate(node => node === node.ownerDocument.activeElement);
  if (!editorAlreadyFocused && await row.count()) {
    await row.scrollIntoViewIfNeeded();
    // Click the visible script exactly as a user entering in-panel edit mode.
    const bounds = await row.boundingBox();
    if (bounds?.height && bounds.width) await page.mouse.click(bounds.x + Math.min(12, bounds.width / 2), bounds.y + bounds.height / 2);
  }
  try {
    await panel.waitForFunction(text => {
      const node = document.querySelector("textarea.text-area");
      return node?.value.includes(text) && node.value === window.testStore.getState().text;
    }, text, { timeout: 5000 });
  } catch (error) {
    const state = await editor.evaluate(node => ({ editor: node.value, store: window.testStore.getState().text }));
    throw Error(error.message + "\nSelection " + JSON.stringify(text) + " missing from " + JSON.stringify(state));
  }
  const selection = await editor.evaluate(async (el, text) => {
    el.focus();
    // Let the panel finish restoring the caret after its tab or focus changes.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const start = el.value.indexOf(text);
    if (start < 0) throw Error("Selection missing");
    el.parentElement.scrollTop = 0;
    el.scrollTop = 0;
    el.setSelectionRange(start, start);
    const parts = text.split("\n");
    return { lines: parts.length, last: parts.at(-1).length, endsAtLineEnd: [undefined, "\n"].includes(el.value[start + text.length]) };
  }, text);
  if (selection.endsAtLineEnd) {
    for (let i = 1; i < selection.lines; i++) await editor.press("Shift+ArrowDown");
    await editor.press("Shift+End");
  } else {
    for (let i = 0; i < selection.last; i++) await editor.press("Shift+ArrowRight");
  }
  assert.equal(await editor.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), text);
  const toolbar = panel.locator(".text-format-toolbar:visible");
  const refine = toolbar.getByRole("button", { name: "Refine", exact: true });
  try { await refine.waitFor({ timeout: 5000 }); }
  catch (error) {
    const state = await editor.evaluate(el => ({
      focus: document.activeElement?.className, documentFocused: document.hasFocus(),
      range: [el.selectionStart, el.selectionEnd], editor: el.className,
      toolbar: document.querySelector(".text-format-toolbar")?.outerHTML,
      editorRect: el.getBoundingClientRect().toJSON(), parentRect: el.parentElement.getBoundingClientRect().toJSON(),
      scroll: [el.scrollTop, el.parentElement.scrollTop], markdown: window.testStore.getState().interpretMarkdown,
    }));
    throw Error(error.message + "\n" + JSON.stringify(state));
  }
  assert.equal(await refine.count(), 1);
  assert.equal(await toolbar.getByRole("button", { name: "Refine options", exact: true }).count(), 0);
  return refine;
}
async function choose({ key, ...options } = {}) {
  const refine = await selectText(options);
  try {
    if (key) {
      await tabTo(refine, await panel.locator(".text-format-toolbar:visible").getByRole("button").count());
      await page.keyboard.press(key);
    }
    else await refine.click({ timeout: 8000 });
    await card().waitFor({ timeout: 8000 });
  }
  catch (error) {
    const info = await panel.evaluate(() => {
      const editor = document.querySelector("textarea.text-area"), state = window.testStore.getState();
      return { focus: document.activeElement?.outerHTML?.slice(0, 240), editor: editor.className, range: [editor.selectionStart, editor.selectionEnd],
        editorRect: editor.getBoundingClientRect().toJSON(), parent: editor.parentElement.getBoundingClientRect().toJSON(),
        selectedLine: state.currentLineIndex, markdown: state.interpretMarkdown, scroll: editor.parentElement.scrollTop,
        toolbar: document.querySelector(".text-format-toolbar")?.outerHTML || null, page: window.parent.TypeRApp.chapter?.()?.at,
        notices: document.querySelector('[role="alert"]')?.textContent };
    });
    throw new Error(error.message + " " + JSON.stringify(info));
  }
}

async function tabTo(control, maxTabs = 1) {
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press("Tab");
    if (await control.evaluate(node => node === node.ownerDocument.activeElement)) return;
  }
  assert.fail("Tab did not reach " + await control.evaluate(node => node.getAttribute("aria-label") || node.textContent));
}

async function checkLayout(locator, name, children, width, scrollTo) {
  const priorStyle = width && await locator.getAttribute("style");
  const scroller = scrollTo && locator.locator(".refine-review__body");
  const priorScroll = scroller && await scroller.evaluate(node => node.scrollTop);
  try {
    if (width) await locator.evaluate((node, px) => { node.style.width = px + "px"; node.style.boxSizing = "border-box"; }, width);
    if (scroller) await scroller.evaluate((node, selector) => {
      const target = node.querySelector(selector);
      node.scrollTop += target.getBoundingClientRect().top - node.getBoundingClientRect().top - 8;
    }, scrollTo);
    const geometry = await locator.evaluate((node, selector) => {
      const bounds = node.getBoundingClientRect();
      const visible = [...node.querySelectorAll(selector)].filter(child => child.getClientRects().length);
      function clippedHorizontally(child) {
        const rect = child.getBoundingClientRect();
        if (rect.left < 0 || rect.right > innerWidth + 1) return true;
        for (let parent = child.parentElement; parent; parent = parent.parentElement) {
          if (parent !== node && getComputedStyle(parent).overflowX === "visible") continue;
          const ancestor = parent.getBoundingClientRect();
          const left = ancestor.left + parent.clientLeft;
          if (rect.left < left - 1 || rect.right > left + parent.clientWidth + 1) return true;
        }
        return child.scrollWidth > child.clientWidth + 1;
      }
      return {
        width: bounds.width,
        overflow: node.scrollWidth - node.clientWidth,
        controls: visible.length,
        clipped: visible.filter(clippedHorizontally).map(child => child.getAttribute("aria-label") || child.textContent.trim()),
      };
    }, children);
    if (width) assert.equal(Math.round(geometry.width), width, name);
    assert(geometry.controls > 0 && geometry.overflow <= 1, name + " layout " + JSON.stringify(geometry));
    assert.deepEqual(geometry.clipped, [], name + " clipped controls");
    await locator.screenshot({ path: path.join(evidenceDir, name + ".png") });
  } finally {
    if (width) await locator.evaluate((node, style) => {
      if (style === null) node.removeAttribute("style");
      else node.setAttribute("style", style);
    }, priorStyle);
    if (scroller) await scroller.evaluate((node, top) => { node.scrollTop = top; }, priorScroll);
  }
}
async function moveReviewAside(control) {
  const review = card();
  const head = review.getByRole("group", { name: "Move review with arrow keys" });
  const [bounds, target, drag, viewport] = await Promise.all([
    review.boundingBox(), control.boundingBox(), head.boundingBox(),
    page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
  ]);
  assert(bounds && target && drag);
  const overlaps = bounds.x < target.x + target.width && bounds.x + bounds.width > target.x &&
    bounds.y < target.y + target.height && bounds.y + bounds.height > target.y;
  if (!overlaps) return;
  const positions = [
    { x: target.x - bounds.width - 12, y: bounds.y },
    { x: target.x + target.width + 12, y: bounds.y },
    { x: bounds.x, y: target.y + target.height + 12 },
    { x: bounds.x, y: target.y - bounds.height - 12 },
  ];
  const position = positions.find(({ x, y }) => x >= 12 && y >= 12 &&
    x + bounds.width <= viewport.width - 12 && y + bounds.height <= viewport.height - 12);
  assert(position, "No room to move Refine away from the script tab");
  const start = { x: drag.x + 18, y: drag.y + drag.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + position.x - bounds.x, start.y + position.y - bounds.y, { steps: 6 });
  await page.mouse.up();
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
  const radio = label => lineCard().getByRole("radio", { name: new RegExp("^" + label) });
  const footer = page.locator("#layers-foot");
  const reopen = footer.getByRole("button", { name: "Reopen review", exact: true });
  const refresh = () => button("Try other wording", lineCard());
  const dismiss = async () => {
    await button("Dismiss", host.locator(".pi-refine__session")).click();
    await host.waitFor({ state: "hidden" });
  };
  const fixFormat = () => host.getByRole("checkbox", { name: "Fix format", exact: true });
  const draftRows = () => pageReview().locator(".pi-refine__row .pi-refine__text").allTextContents();
  const setMode = mode => app.evaluate((_, mode) => { global.piFixture.mode = mode; }, mode);
  const fixture = () => app.evaluate(() => global.piFixture);
  const requestBody = prompt => JSON.parse(prompt.split("\n").at(-1));
  const lastRequest = async () => requestBody((await fixture()).requests.at(-1));
  const waitFixture = async predicate => {
    let state;
    for (let i = 0; i < 100; i++) {
      state = await fixture();
      if (predicate(state)) return state;
      await page.waitForTimeout(50);
    }
    assert.fail("Pi fixture did not reach the expected state: " + JSON.stringify({
      mode: state.mode, pending: state.pending, aborted: state.aborted, calls: state.requests.length,
      recentIpc: state.ipc.slice(-12).map(call => call.action),
    }));
  };
  async function wordings() {
    await lineCard().waitFor();
    assert.equal(await lineCard().getByRole("radio").count(), choiceLabels.length);
    const values = {};
    for (const label of choiceLabels) values[label] = await radio(label).evaluate(input =>
      input.closest("label").querySelector(".pi-refine__text").textContent);
    assert.equal(new Set(Object.values(values).map(text => text.trim())).size, choiceLabels.length);
    return values;
  }
  async function chooseOption(label) {
    const option = radio(label);
    await option.check();
    return option.evaluate(input => input.closest("label").querySelector(".pi-refine__text").textContent);
  }
  const routeSelect = async (provider = route.provider, model = route.model) => {
    await host.getByLabel("Provider", { exact: true }).selectOption(provider);
    await host.getByLabel("Pi model", { exact: true }).selectOption(model);
    await host.getByLabel("Pi reasoning effort", { exact: true }).selectOption("low");
  };
  const waitReady = async (locator) => {
    try { await locator.waitFor({ timeout: livePi ? 180000 : 15000 }); }
    catch (error) { throw Error(`${error.message}\nRefine says: ${await status().innerText({ timeout: 1000 }).catch(() => "")}`); }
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
  const standaloneSelection = "(): Fine.";
  const pageSelection = selected + "\n" + standaloneSelection;
  const formatSelection = '"": ' + selected;
  const focusNames = ["Stiff", "Confusing", "Voice feels off", "Too wordy"];
  const focusIds = ["stiff", "confusing", "voice", "wordy"];
  const focusChecks = () => host.getByRole("group", { name: "Review focus" });
  const concern = label => focusChecks().getByRole("checkbox", { name: label, exact: true });
  const note = () => host.getByRole("textbox", { name: "Your note", exact: true });
  const focusNote = 'Keep the reply casual.\nHe says "fine" to a classmate.';
  const focus = { concerns: ["stiff", "confusing"], note: focusNote };
  const tweak = () => lineCard().getByRole("textbox", { name: "Tweak request" });
  const runReview = () => button("Run review").or(button("Review again"));
  const enabled = control => control.and(host.locator("button:enabled")).waitFor();
  const decide = (message, accept) => new Promise((resolve, reject) => {
    page.once("dialog", async dialog => {
      try {
        assert.match(dialog.message(), message);
        if (accept) await dialog.accept();
        else await dialog.dismiss();
        resolve();
      } catch (error) {
        await dialog.dismiss().catch(() => {});
        reject(error);
      }
    });
  });
  const usage = async (before, count, action) => {
    const next = await waitFixture(state => {
      const call = state.ipc.filter(call => call.action === action).at(-1);
      return call?.error || (state.requests.length >= before + count && call?.usage);
    });
    const call = next.ipc.filter(call => call.action === action).at(-1);
    assert.equal(call.error, undefined, action + " failed: " + call.error);
    assert.equal(next.requests.length - before, count);
    assert.equal(call.usage.calls.length, count);
    assert.equal(call.usage.calls.reduce((n, entry) => n + entry.usage.totalTokens, 0), 34 * count);
    assert.equal(call.usage.requestBytes, next.requests.slice(before).reduce((n, prompt) => n + Buffer.byteLength(prompt), 0));
    return call;
  };
  const highlightGone = () => panel.locator("textarea.text-area").evaluate(node => {
    node.setSelectionRange(node.selectionEnd, node.selectionEnd);
    node.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    if (node.selectionStart !== node.selectionEnd) throw Error("Highlight still present");
  });
  const assertFresh = (body, previous, expectedFocus) => {
    assert.equal(body.freshSet, true);
    assert.deepEqual(body.reviewFocus, normalizeReviewFocus(expectedFocus));
    assert.deepEqual(body.priorOptions.map(option => option.label).sort(), [...choiceIds].sort());
    assert.deepEqual(body.priorOptions.map(option => option.text.join("\n")).sort(), [...previous].sort());
    assert(body.sources.includes("jp.txt"), "The chapter Japanese is available to Pi");
    assert(body.sourceRevision);
    assert(!Object.hasOwn(body, "draft"), "Refresh must not use a wording as the preferred draft");
  };
  const assertDistinct = (before, after) => {
    assert.equal(Object.keys(after).length, choiceIds.length);
    assert(!Object.values(after).some(text => Object.values(before).some(old => old.trim() === text.trim())));
  };
  const layout = async (locator, name, children) => {
    const mode = localPi ? "local-sdk" : livePi ? (chatgptPi ? "luna-chatgpt" : "luna-opencode") : "controlled";
    const scrollTo = name.endsWith("-wording") ? ".pi-refine__line-head" : null;
    await checkLayout(locator, mode + "-" + name + "-standard", children, null, scrollTo);
    if (locator === host) await checkLayout(locator, mode + "-" + name + "-310px", children, 310, scrollTo);
  };
  const assertAlignment = async () => {
    for (const width of [null, 310]) {
      const details = await fixFormat().evaluate((input, width) => {
        const card = input.closest(".refine-review");
        const previous = card.style.cssText;
        try {
          if (width) { card.style.width = width + "px"; card.style.boxSizing = "border-box"; }
          const label = input.closest("label");
          const range = document.createRange();
          range.selectNodeContents([...label.childNodes].find(node => node.nodeType === Node.TEXT_NODE));
          const caption = range.getBoundingClientRect(), box = input.getBoundingClientRect();
          return { gap: caption.left - box.right, offset: Math.abs((box.top + box.bottom - caption.top - caption.bottom) / 2) };
        } finally { card.style.cssText = previous; }
      }, width);
      assert(details.gap >= 0 && details.gap <= 10 && details.offset <= 2,
        "Fix format checkbox alignment at " + (width || "standard") + ": " + JSON.stringify(details));
    }
  };
  await reopen.waitFor();
  assert(await reopen.isDisabled());
  assert.equal(await reopen.getAttribute("title"), "Reopen review");
  assert.equal(await reopen.getAttribute("aria-label"), "Reopen review");
  await layout(footer, "layers-empty", "button");
  const toolbar = panel.locator(".text-format-toolbar:visible");
  await selectText({ text: standaloneSelection, line: 3 });
  await layout(toolbar, "selection-toolbar", "button");
  await choose({ text: standaloneSelection, line: 3, key: "Enter" });
  await enabled(runReview());
  assert.equal(await host.getByLabel("Provider", { exact: true }).inputValue(), route.provider);
  assert.equal(await host.getByLabel("Pi model", { exact: true }).inputValue(), route.model);
  assert.equal(await host.getByLabel("Pi reasoning effort", { exact: true }).inputValue(), route.effort);
  assert.equal(await button("Fast mode").isVisible(), chatgptPi);
  for (const label of ["Backend", "Reviewers", "Sub 1", "Sub 2", "Sub 3"]) {
    assert.equal(await host.getByLabel(label, { exact: true }).count(), 0, label + " must be absent with legacy preferences");
  }
  await concern("Stiff").press("Space");
  await concern("Confusing").check();
  await note().fill(focusNote);
  await assertAlignment();
  await layout(host, "review-settings", ".pi-refine__settings > *, .pi-refine__focus label, .pi-refine__session button");
  if (simulatedPi) {
    assert.equal((await fixture()).requests.length, 0);
    assert((await fixture()).catalogs > 0);
  }
  await timed("single", () => runReview().click(), lineCard);
  const first = activePiState();
  assert.equal(first.provider, route.provider);
  const firstSet = await wordings();
  assert(await button("Accept", lineCard()).isDisabled());
  assert.match(await lineCard().innerText(), /CHAPTER-LAMP/);
  if (simulatedPi) {
    assert.deepEqual((await usage(0, 1, "pi-review")).request.reviewFocus, focus);
    assert.deepEqual((await lastRequest()).reviewFocus, normalizeReviewFocus(focus));
    fs.appendFileSync(first.file, JSON.stringify({ legacyOptions: choiceIds.slice(0, 3) }) + "\n");
  }
  await button("Go to selection").click();
  await panel.waitForFunction(expected => {
    const input = document.querySelector("textarea.text-area");
    return input?.value.slice(input.selectionStart, input.selectionEnd) === expected;
  }, standaloneSelection);

  // Dismiss, Escape, Minimize and reopening a visible card all reuse the result.
  await chooseOption("Natural");
  await lineCard().getByText("Ask for a tweak", { exact: true }).click();
  await tweak().fill("This is an unsent tweak.");
  await tweak().focus();
  const scroll = await host.locator(".refine-review__body").evaluate(node => {
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  });
  await dismiss();
  await highlightGone();
  await layout(footer, "layers-reopen", "button");
  assert.equal(await reopen.evaluate(node => node === [...node.parentNode.children].find(child => child.getClientRects().length)), true);
  await reopen.click();
  await host.waitFor();
  assert.deepEqual(await wordings(), firstSet);
  assert(await radio("Natural").isChecked());
  assert.equal(await tweak().inputValue(), "This is an unsent tweak.");
  assert.equal(await host.locator(".refine-review__body").evaluate(node => node.scrollTop), scroll);
  // The floating card can overlap the footer. Its keyboard action still focuses the visible card.
  await reopen.press("Enter");
  assert(await tweak().evaluate(node => node === node.ownerDocument.activeElement));
  await tweak().press("Escape");
  await host.waitFor({ state: "hidden" });
  await choose({ text: standaloneSelection, line: 3, key: "Space" });
  assert.deepEqual(await wordings(), firstSet);
  await button("Minimize").click();
  await host.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /^Refine · / }).press("Enter");
  await host.waitFor();
  assert.deepEqual(await wordings(), firstSet);
  if (simulatedPi) assert.equal((await fixture()).requests.length, 1);

  await enabled(refresh());
  assert.equal(await refresh().getAttribute("title"), "Try other wording");
  assert.equal(await refresh().getAttribute("aria-label"), "Try other wording");
  assert.equal((await refresh().textContent()).trim(), "");
  assert.equal(await refresh().locator("svg[aria-hidden='true']").count(), 1);
  await layout(host, "standalone-wording", ".pi-refine__line-head button, .pi-refine__option, .pi-refine__tweak");
  if (simulatedPi) await setMode("repair");
  await lineCard().locator(".pi-refine__line-head strong").focus();
  await tabTo(refresh());
  await page.keyboard.press("Enter");
  await enabled(refresh());
  const freshSet = await wordings();
  assertDistinct(firstSet, freshSet);
  assert.equal(await lineCard().locator('input[type="radio"]:checked').count(), 0);
  assert(await button("Accept", lineCard()).isDisabled());
  if (simulatedPi) {
    const call = await usage(1, 2, "pi-line");
    assert((await fixture()).resumedLegacy);
    assert.equal(call.request.freshSet, true);
    assert.equal(call.request.text.slice(call.request.start, call.request.end), standaloneSelection);
    const [prompt, retry] = (await fixture()).requests.slice(-2);
    const prior = Object.values(firstSet).map(text => text.replace(/^\(\): /, ""));
    assertFresh(requestBody(prompt), prior, focus);
    assert.deepEqual(requestBody(retry), requestBody(prompt));
    assert.match(prompt, /Japanese again.*verbs, idioms, or clause structures/);
    assert.match(retry, /^The previous response failed validation\./);
    assert.equal(requestBody(prompt).selected, standaloneSelection);
    assert.deepEqual(requestBody(prompt).entries.map(entry => entry.id), ["p1:2"]);
    await setMode("");
  }
  assert.equal(activePiState().id, first.id);
  await waitText(original); await waitDisk(original);
  const standaloneChoice = await chooseOption("Natural");
  await button("Accept", lineCard()).click();
  const standalone = original.replace(standaloneSelection, standaloneChoice);
  await waitText(standalone); await waitDisk(standalone);
  await host.waitFor({ state: "hidden" });
  await undo(); await waitDisk(original);
  console.log("Standalone review, reopen and refresh passed.");

  await choose({ text: pageSelection });
  assert.equal(await note().inputValue(), "");
  assert.equal(await concern("Stiff").isChecked(), false);
  await timed("page", () => runReview().click(), pageReview);
  assert.equal(activePiState().id, first.id);
  const arrow = entry => button("Refine page 1 entry " + entry, pageReview());
  const accepted = () => pageReview().locator(".pi-refine__marker[data-state=accepted]");
  assert.equal(await pageReview().locator(".pi-refine__row").count(), 2);
  await timed("entry", () => arrow(1).press("Enter"), lineCard);
  const entrySet = await wordings();
  if (simulatedPi) assert.match(await lineCard().innerText(), /Page recommendation/);
  await chooseOption("Shorter");
  await button("Accept", lineCard()).click();
  assert(await arrow(1).evaluate(el => el === el.ownerDocument.activeElement));
  assert.equal(await accepted().count(), 1);
  await waitText(original); await waitDisk(original);
  await button("Undo draft edit", pageReview()).click();
  assert.equal(await accepted().count(), 0);
  await arrow(1).click();
  await chooseOption("Shorter");
  await button("Dismiss", lineCard()).click();
  assert.equal(await accepted().count(), 0);
  await arrow(1).click();
  await chooseOption("Shorter");
  await button("Accept", lineCard()).click();
  const staged = await draftRows();
  assert.match(staged[0], /^"": .+\n\/\/ .+$/);
  assert.match(staged[1], /^\(\): .+/);

  if (simulatedPi) {
    await arrow(1).click();
    let before = (await fixture()).requests.length;
    await refresh().press("Space");
    await enabled(refresh());
    assertDistinct(entrySet, await wordings());
    const pageFresh = await usage(before, 1, "pi-line");
    assert.equal(pageFresh.request.freshSet, true);
    assert(pageFresh.request.selection.length > 0);
    assert((await lastRequest()).draftContext.length > 0);
    assert.deepEqual(await draftRows(), staged);
    assert.equal(await lineCard().getByText("Page recommendation", { exact: true }).count(), 0);
    await button("Dismiss", lineCard()).click();
    await arrow(2).click();
    const neighbor = await wordings();
    before = (await fixture()).requests.length;
    await refresh().click();
    await enabled(refresh());
    assertDistinct(neighbor, await wordings());
    await usage(before, 1, "pi-line");
    assert.deepEqual(await draftRows(), staged);
    assert.equal(await accepted().count(), 1);
    await chooseOption("Looser");
    await lineCard().getByText("Ask for a tweak", { exact: true }).click();
    await tweak().fill("Keep my neighboring-entry note.");
    await dismiss();
    await choose({ text: standaloneSelection, line: 3 });
    assert.equal(await note().inputValue(), "");
    assert.equal(await concern("Stiff").isChecked(), false);
    assert(!await fixFormat().isChecked());
    await dismiss();
    await reopen.click();
    assert(await radio("Looser").isChecked());
    assert.equal(await tweak().inputValue(), "Keep my neighboring-entry note.");
    assert.deepEqual(await draftRows(), staged);
    assert(await button("Undo draft edit", pageReview()).isEnabled());
  }
  await waitText(original); await waitDisk(original);
  const applied = original.replace('"": ' + pageSelection, staged.join("\n"));
  if (simulatedPi) await setMode("history-error");
  await enabled(button("Apply", pageReview()));
  await button("Apply", pageReview()).click();
  await waitText(applied); await waitDisk(applied);
  if (simulatedPi) {
    await waitReady(button("Retry chapter log", pageReview()));
    await dismiss();
    const before = (await fixture()).requests.length;
    await choose({ text: "Morning!", line: 6 });
    const declined = decide(/pending chapter-log retry/i, false);
    await Promise.all([runReview().click(), declined]);
    assert.equal((await fixture()).requests.length, before);
    await dismiss();
    await reopen.click();
    await setMode("");
    await button("Retry chapter log", pageReview()).click();
    assert.equal((await waitFixture(state => state.records.length >= 2)).records.at(-1).changes.length, 2);
  }
  await waitReady(button("Undo apply", pageReview()));
  await dismiss();
  await reopen.press("Space");
  await enabled(button("Undo apply", pageReview()));
  await button("Undo apply", pageReview()).click();
  await waitText(original); await waitDisk(original);
  assert.equal(await accepted().count(), 1);
  await dismiss();

  await choose({ text: formatSelection });
  await enabled(runReview());
  await fixFormat().check();
  await concern("Stiff").check();
  await concern("Confusing").check();
  await note().fill(focusNote);
  if (simulatedPi) {
    const before = (await fixture()).requests.length;
    const declined = decide(/staged edits/i, false);
    await Promise.all([runReview().click(), declined]);
    assert.equal((await fixture()).requests.length, before);
  }
  await timed("format-page", () => Promise.all([runReview().click(), decide(/staged edits/i, true)]), pageReview);
  await timed("format-entry", () => arrow(1).click(), lineCard);
  const formatSet = await wordings();
  assert(Object.values(formatSet).every(text => /^(?:""|OT|FT|NR|\(\)|\[\]):/.test(text)));
  await layout(host, "format-wording", ".pi-refine__line-head button, .pi-refine__option, .pi-refine__format button");
  if (simulatedPi) {
    const before = (await fixture()).requests.length;
    await refresh().click();
    await enabled(refresh());
    assertDistinct(formatSet, await wordings());
    await usage(before, 1, "pi-line");
    assert((await lastRequest()).priorOptions.every(option => option.text.length === 1 && option.text[0].startsWith('"": ')));
    await chooseOption("Looser");
    await button("Accept", lineCard()).click();
    await waitDisk(original);
    await button("Undo draft edit", pageReview()).click();
    await enabled(button("Apply", pageReview()));
    await button("Apply", pageReview()).click();
    await waitDisk(original.replace(formatSelection, '"": Come on!\n"": It is late.'));
    await button("Undo apply", pageReview()).click();
    await waitText(original); await waitDisk(original);
  }

  if (!simulatedPi) {
    const { turns, entries } = turnList(activePiState().file);
    const submitted = entries.filter(entry => entry.type === "message" && entry.message.role === "user").map(entry => {
      const content = entry.message.content;
      assert(!Array.isArray(content) || content.every(part => part.type !== "image"), "Raw images are read on demand");
      const prompt = typeof content === "string" ? content : content.map(part => part.text || "").join("");
      return { retry: /^The previous response failed validation\./m.test(prompt), prompt, body: requestBody(prompt) };
    });
    const firstAttempts = submitted.filter(turn => !turn.retry);
    assert.equal(firstAttempts.length, 6, "Ordinary, fresh, page, entry, format page and format entry generations");
    assert(submitted.length <= firstAttempts.length * 2);
    const fresh = firstAttempts.find(turn => turn.body.freshSet);
    assertFresh(fresh.body, Object.values(firstSet).map(text => text.replace(/^\(\): /, "")), focus);
    assert.equal(fresh.body.selected, standaloneSelection);
    assert.equal(firstAttempts.at(-1).body.selected, formatSelection);
    assert.deepEqual(firstAttempts.at(-1).body.reviewFocus, normalizeReviewFocus(focus));
    assert.match(firstAttempts.at(-1).prompt, /text array contains one string holding the complete tagged block/);
    assert(turns.every(turn => turn.calls.length && turn.calls.every(call => call.provider === route.provider && call.model === route.model)));
    const recordings = entries.filter(entry => entry.type === "custom" && entry.customType === "typer-accepted");
    assert.deepEqual(recordings.map(entry => entry.data.changes.length), [1, staged.filter((row, index) => row !== [formatSelection, standaloneSelection][index]).length]);
    if (localPi) assert.deepEqual(turns.flatMap(turn => turn.tools.map(tool => tool.name)), ["read_chapter_source"]);
    fs.writeFileSync(path.join(evidenceDir, localPi ? "local-sdk.json" : "luna.json"), JSON.stringify({
      executable, route, timing, sessionId: first.id, submitted, turns,
      choices: { ordinary: firstSet, fresh: freshSet, pageEntry: entrySet, formatEntry: formatSet },
      repeatedWordings: [], generations: firstAttempts.length, providerTurns: submitted.length,
      modelCalls: turns.reduce((count, turn) => count + turn.calls.length, 0), undoRestoredFile: true,
    }, null, 2) + "\n");
    console.log("PASS", localPi ? "managed Pi with loopback replies" : "live GPT-6 Luna",
      "with four choices, a distinct refresh, format entry, chapter history and exact TXT Undo");
    return;
  }
  await dismiss();
  console.log("Page and format drafts, chapter-log recovery and exact TXT Undo passed.");

  // Route controls retain their existing behavior with the new review panel.
  await choose({ text: pageSelection });
  await routeSelect("openai", "gpt-6.2-sol");
  const fast = button("Fast mode");
  assert.equal(await fast.getAttribute("aria-pressed"), "false");
  await fast.press("Space");
  await runReview().click();
  await waitReady(status().filter({ hasText: / · Fast$/ }));
  const fastSession = activePiState().id;
  assert.equal((await fixture()).routes.at(-1).fastMode, true);
  const fastDraft = await draftRows();
  await dismiss();
  await reopen.click();
  assert.equal(await fast.getAttribute("aria-pressed"), "true");
  assert.deepEqual(await draftRows(), fastDraft);
  await setMode("standard-tier");
  await runReview().click();
  await waitReady(status().filter({ hasText: / · Standard \(Fast unavailable\)$/ }));
  assert.equal(activePiState().id, fastSession);
  await setMode("");
  await routeSelect();
  await dismiss();
  const warning = () => host.locator(".refine-review__warning:visible");
  const availableReopen = () => reopen.and(footer.locator("button:enabled")).waitFor();
  const unavailableReopen = () => reopen.and(footer.locator("button:disabled")).waitFor();
  const startPage = async () => {
    await choose({ text: pageSelection });
    if (await fixFormat().isChecked()) await fixFormat().uncheck();
    await runReview().click();
    await enabled(runReview());
    await pageReview().waitFor();
  };
  const refreshFailure = async (mode, attempts, message) => {
    const previous = await wordings();
    const checked = await lineCard().locator('input[type="radio"]:checked').evaluate(node =>
      node.closest("label").querySelector(".pi-refine__text").textContent);
    const before = (await fixture()).requests.length;
    await setMode(mode);
    await refresh().click();
    await waitReady(status().filter({ hasText: message }));
    const state = await fixture();
    assert.equal(state.requests.length - before, attempts);
    assert.deepEqual(await wordings(), previous);
    assert.equal(await lineCard().locator('input[type="radio"]:checked').evaluate(node =>
      node.closest("label").querySelector(".pi-refine__text").textContent), checked);
    assert.equal(await tweak().inputValue(), "Leave this unsent.");
    if (attempts === 2) assert.deepEqual(requestBody(state.requests.at(-2)), requestBody(state.requests.at(-1)));
    await setMode("");
  };

  await choose({ text: standaloneSelection, line: 3 });
  await enabled(runReview());
  await runReview().click();
  await enabled(runReview());
  const initial = await wordings();
  await chooseOption("Looser");
  await lineCard().getByText("Ask for a tweak", { exact: true }).click();
  await tweak().fill("Leave this unsent.");
  await refreshFailure("repeat", 2, /distinct new set/i);
  await refreshFailure("provider-error", 1, /HTTP 429/);

  for (const [mode, attempts, message] of [
    ["missing-fourth", 2, /four distinct/i],
    ["duplicate-id", 2, /four distinct/i],
    ["duplicate-text", 2, /four distinct/i],
    ["missing-reason", 2, /four distinct/i],
    ["bad-recommendation", 1, /invalid line alternatives/i],
    ["illegal-tag", 1, /invalid wording/i],
  ]) {
    const before = (await fixture()).requests.length;
    await setMode(mode);
    await runReview().click();
    await waitReady(status().filter({ hasText: message }));
    assert.equal((await fixture()).requests.length - before, attempts, mode);
    assert.deepEqual(await wordings(), initial, mode);
  }
  await setMode("");
  let previous = initial;
  for (const [index, label] of choiceLabels.entries()) {
    await chooseOption(label);
    await tweak().fill("Revise " + label + " only.");
    const before = (await fixture()).requests.length;
    await tweak().press("Enter");
    await enabled(runReview());
    const updated = await wordings();
    const call = await usage(before, 1, "pi-line");
    assert.equal(call.request.focus, choiceIds[index]);
    assert.equal(call.request.freshSet, undefined);
    const body = await lastRequest();
    assert.equal(body.reviseOnly, choiceIds[index]);
    assert.equal(body.otherWordings.length, 3);
    assert.notEqual(updated[label], previous[label]);
    assert(await radio(label).isChecked());
    for (const other of choiceLabels.filter(other => other !== label)) assert.equal(updated[other], previous[other]);
    previous = updated;
  }
  await dismiss();
  console.log("Malformed replies and four targeted tweaks passed.");

  // Exercise every concern mask with and without a note, in both format modes.
  await choose({ text: standaloneSelection, line: 3 });
  await enabled(runReview());
  let matrixRuns = 0;
  for (const format of [false, true]) {
    await fixFormat().setChecked(format);
    for (let mask = 0; mask < 16; mask++) {
      for (const entered of ["", "Keep this understated."]) {
        const concerns = focusIds.filter((_, i) => mask & (1 << i));
        const before = (await fixture()).requests.length;
        for (const [i, label] of focusNames.entries()) await concern(label).setChecked(concerns.includes(focusIds[i]));
        await note().fill(entered);
        assert.equal((await fixture()).requests.length, before);
        await runReview().click();
        await enabled(runReview());
        await wordings();
        const call = await usage(before, 1, "pi-review");
        assert.equal(call.request.fixFormat, format);
        assert.deepEqual(call.request.reviewFocus, { concerns, note: entered });
        assert.deepEqual((await lastRequest()).reviewFocus, normalizeReviewFocus({ concerns, note: entered }));
        matrixRuns++;
      }
    }
  }
  await dismiss();
  console.log("The 64 Review focus combinations passed.");

  // Discovery failures do not spend a generation and can recover on a fresh setup.
  for (const [mode, text, message] of [
    ["missing", pageSelection, /valid managed Pi installation/],
    ["incompatible", formatSelection, /Pi 0\.9\.0 .*SDK.*Refine/],
  ]) {
    const before = (await fixture()).requests.length;
    await setMode(mode);
    await choose({ text });
    await waitReady(status().filter({ hasText: message }));
    assert(await button("Run review").isDisabled());
    assert.equal((await fixture()).requests.length, before);
    await dismiss();
  }
  await setMode("");
  await startPage();

  // Only the pending request reopens while busy. Its previous card survives a failure.
  await dismiss();
  const lastGood = await (async () => {
    await reopen.click();
    const draft = await draftRows();
    await dismiss();
    return draft;
  })();
  await choose({ text: "Morning!", line: 6 });
  await enabled(runReview());
  await setMode("provider-error");
  let before = (await fixture()).requests.length;
  await runReview().click();
  await waitReady(status().filter({ hasText: /HTTP 429/ }));
  assert.deepEqual(await draftRows(), lastGood);
  assert.equal((await fixture()).requests.length - before, 1);
  await dismiss();

  await choose({ text: "Morning!", line: 6 });
  await enabled(runReview());
  await setMode("hold");
  before = (await fixture()).requests.length;
  await runReview().dblclick();
  await waitFixture(state => state.pending === 1);
  assert(await runReview().isDisabled());
  await dismiss();
  assert.equal((await fixture()).pending, 1);
  await reopen.press("Enter");
  await button("Cancel request").waitFor();
  await dismiss();
  await app.evaluate(() => global.piFixture.release());
  await waitFixture(state => state.pending === 0 && state.ipc.filter(call => call.action === "pi-review").at(-1)?.usage);
  await reopen.click();
  await wordings();
  assert.equal((await fixture()).requests.length - before, 1);
  await setMode("");

  // Explicit cancel aborts one request. A provider that ignores abort must not publish its late reply.
  const priorWording = await wordings();
  await chooseOption("Looser");
  for (const mode of ["hold", "late"]) {
    const current = await fixture();
    await setMode(mode);
    await refresh().dblclick();
    await waitFixture(state => state.pending === 1);
    assert(await refresh().isDisabled());
    await button("Cancel request").click();
    const cancelled = await waitFixture(state => state.aborted === current.aborted + 1);
    if (mode === "late") {
      assert.equal(cancelled.pending, 1);
      await app.evaluate(() => global.piFixture.release());
    }
    await waitReady(status().filter({ hasText: /Request cancelle?d|Request canceled/i }));
    assert.equal((await fixture()).requests.length - current.requests.length, 1);
    assert.deepEqual(await wordings(), priorWording);
    assert(await radio("Looser").isChecked());
    await setMode("");
  }
  before = (await fixture()).requests.length;
  await refresh().click();
  await enabled(refresh());
  assertDistinct(priorWording, await wordings());
  await usage(before, 1, "pi-line");
  const originWords = await wordings();
  await dismiss();
  console.log("Discovery, failed replacement, busy reopen, cancellation and late reply passed.");

  // Each tab has a separate recoverable card and its own linked TXT binding.
  const otherChapter = path.join(root, "Other series", "Chapter 1");
  fs.mkdirSync(otherChapter, { recursive: true });
  const otherFile = path.join(otherChapter, "second-en.txt");
  fs.writeFileSync(otherFile, fileBytes(original));
  fs.copyFileSync(path.join(chapter, "jp.txt"), path.join(otherChapter, "jp.txt"));
  await panel.evaluate(() => {
    const store = window.testStore;
    store.dispatch({ type: "renameTab", id: store.getState().currentTabId, name: "Refine original" });
  });
  const scriptTab = name => panel.locator(".tab-bar-tab").filter({ hasText: name });
  await panel.locator(".tab-bar-add").click();
  await unavailableReopen();
  await panel.evaluate(() => {
    const store = window.testStore;
    store.dispatch({ type: "renameTab", id: store.getState().currentTabId, name: "Refine second" });
  });
  await linkTxt(otherFile);
  await waitText(original);
  // Some panel builds use the linked file's name for a new tab.
  const secondTab = panel.locator(".tab-bar-tab.m-active");
  const secondName = (await secondTab.innerText()).trim();
  assert(secondName && secondName !== "Refine original");
  await choose({ text: standaloneSelection, line: 3 });
  await enabled(runReview());
  await setMode("hold");
  before = (await fixture()).requests.length;
  await runReview().click();
  await waitFixture(state => state.pending === 1);
  await dismiss();
  await scriptTab("Refine original").click();
  await availableReopen();
  await reopen.click();
  assert.deepEqual(await wordings(), originWords);
  await dismiss();
  await app.evaluate(() => global.piFixture.release());
  await waitFixture(state => state.pending === 0 && state.ipc.filter(call => call.action === "pi-review").at(-1)?.usage);
  await scriptTab(secondName).click();
  await availableReopen();
  await reopen.click();
  const secondWords = await wordings();
  assert.notDeepEqual(secondWords, originWords);
  await moveReviewAside(scriptTab("Refine original"));
  await scriptTab("Refine original").click();
  await host.waitFor({ state: "hidden" });
  await reopen.click();
  assert.deepEqual(await wordings(), originWords);
  assert.equal((await fixture()).requests.length - before, 1);
  await dismiss();
  await setMode("");

  await scriptTab(secondName).click();
  await manage("Disconnect");
  await unavailableReopen();
  await linkTxt(file);
  await unavailableReopen();
  await scriptTab("Refine original").click();
  await reopen.click();
  assert.deepEqual(await wordings(), originWords);
  await dismiss();

  // Refresh the active chapter session explicitly, then check the tab-close release path.
  await choose({ text: "Morning!", line: 6 });
  await button("Start new chat").click();
  await host.waitFor({ state: "hidden" });
  await unavailableReopen();
  await startPage();
  await dismiss();
  const closed = (await fixture()).ipc.filter(call => call.action === "pi-review").at(-1).request;
  await panel.evaluate(() => {
    const store = window.testStore;
    store.dispatch({ type: "deleteTab", id: store.getState().currentTabId });
  });
  await unavailableReopen();
  await waitFixture(state => state.ipc.some(call => call.action === "pi-cancel" && call.request.reviewId === closed.reviewId));
  console.log("Independent tabs, relink, chat reset and tab disposal passed.");

  // Use the still-linked second tab for guarded Apply and Undo checks.
  await waitText(original);
  await startPage();
  await dismiss();
  const changed = original.replace("(): Fine.", "(): Something else.").replace('"": Morning!', "(): Fine.");
  await panel.evaluate(text => window.testStore.dispatch({ type: "setText", text }), changed);
  await reopen.click();
  await waitReady(warning().filter({ hasText: /changed|fresh|run refine again/i }));
  assert(await button("Apply", pageReview()).isDisabled());
  assert.deepEqual(await draftRows(), lastGood);
  await waitText(changed); await waitDisk(original);
  await dismiss();
  await panel.evaluate(text => window.testStore.dispatch({ type: "setText", text }), original);
  await waitText(original);

  const rulesBefore = fs.readFileSync(chapterRule, "utf8");
  fs.writeFileSync(chapterRule, rulesBefore + "\nTypeR Pi: suggestions only\n");
  await startPage();
  await waitReady(warning().filter({ hasText: /instructions set Pi to suggestions only/ }));
  assert(await button("Apply", pageReview()).isDisabled());
  await waitText(original); await waitDisk(original);
  await dismiss();
  fs.writeFileSync(chapterRule, rulesBefore);
  await startPage();
  await enabled(button("Apply", pageReview()));
  await button("Apply", pageReview()).click();
  const readOnly = original.replace(selected, "Let's go.\n// It's late.").replace("Fine.", "Okay.");
  await waitText(readOnly); await waitDisk(original);
  await button("Undo apply", pageReview()).click();
  await waitText(original); await waitDisk(original);
  await dismiss();

  await manage("Enable two-way sync");
  await startPage();
  await dismiss();
  fs.appendFileSync(path.join(chapter, "jp.txt"), "\n");
  await reopen.click();
  await waitReady(warning().filter({ hasText: /changed/i }));
  assert(await button("Apply", pageReview()).isDisabled());
  await waitText(original); await waitDisk(original);
  await dismiss();

  await page.reload();
  await page.waitForFunction(() => window.TypeRApp?.booted);
  await unavailableReopen();
  assert.equal(await reopen.count(), 1);
  await page.evaluate(() => {
    const { ops } = window.TypeRPhotoshop;
    ops.newDocument({ name: "Footer fixture.psd", width: 72, height: 72 });
    ops.newText(24, 24, "Footer fixture");
  });
  const fx = footer.getByRole("button", { name: "Add a layer style", exact: true });
  const layerStyleMenu = page.locator(".menu__list--context").getByRole("menuitem", { name: /^Drop Shadow/ });
  try {
    for (const key of [null, "Enter"]) {
      if (key) await fx.press(key);
      else await fx.click();
      await layerStyleMenu.waitFor({ timeout: 5000 }).catch(error => {
        throw Error("Layer style menu did not open via " + (key || "mouse") + "\n" + error.message);
      });
      await page.keyboard.press("Escape");
      await layerStyleMenu.waitFor({ state: "hidden" });
    }
  } finally {
    await page.evaluate(() => {
      const { app, ops } = window.TypeRPhotoshop;
      const doc = app.docs.find(doc => doc.name === "Footer fixture.psd");
      if (doc) ops.closeDoc(doc);
    });
  }
  const controls = await fixture();
  fs.writeFileSync(path.join(evidenceDir, "controlled.json"), JSON.stringify({
    matrixRuns, generations: controls.requests.length, catalogs: controls.catalogs, aborted: controls.aborted,
    applyRecords: controls.records.length, requestCounts: Object.fromEntries([...new Set(controls.ipc.map(call => call.action))]
      .map(action => [action, controls.ipc.filter(call => call.action === action).length])),
    undoRestoredFile: true,
  }, null, 2) + "\n");
  console.log("PASS controlled Pi Refine, four choices, exact usage, focus matrix, draft recovery, and linked TXT Undo");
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
  if (localPi) {
    env.PI_CODING_AGENT_DIR = path.join(work, "pi");
    localServer = await require("./refine-local-provider")(env.PI_CODING_AGENT_DIR, route);
  }
  if (chatgptPi) await verifyChatGPTLogin();
  await launch(); await prepare();
  await piRegression();
})().catch(async error => {
  console.error(error, panel ? await card().textContent({ timeout: 1000 }).catch(() => "") : "");
  process.exitCode = 1;
}).finally(async () => {
  localServer?.close();
  console.log("Refine evidence:", evidenceDir);
  await quit();
  assert.equal(path.dirname(fs.realpathSync(work)).toLowerCase(), fs.realpathSync(path.join(desktop, "dist")).toLowerCase());
  fs.rmSync(work, { recursive: true, force: true });
});
