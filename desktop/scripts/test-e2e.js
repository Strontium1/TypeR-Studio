// Drives the real app, from its sources, through what makes it an app: opening files from the
// system, saving over them, coming back after a restart, the menus, closing with unsaved work,
// offline, and following the site's updates. Native file pickers aren't driven here.

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { _electron } = require("playwright-core");
const electronPath = require("electron");
const { describe, REPO } = require("./site-files");

const DESKTOP = path.resolve(__dirname, "..");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "typer-studio-test-"));
const results = [];
const step = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const booted = () => window.TypeRApp && window.TypeRApp.booted;
const launch = async (profile, env = {}, args = [], ready = booted) => {
  const started = Date.now();
  const clean = { ...process.env };
  delete clean.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [DESKTOP, ...args],
    env: { ...clean, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9", ...env },
  });
  const page = await app.firstWindow();
  const problems = [];
  page.on("console", (message) => { if (message.type() === "error") problems.push(message.text().slice(0, 200)); });
  page.on("pageerror", (error) => problems.push(String(error).slice(0, 200)));
  page.on("requestfailed", (request) => problems.push(`failed ${request.url()}`));
  page.on("response", (response) => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });
  // A new profile meets the setup assistant first: skipped, unless the test is about it
  if (ready === booted) {
    await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || (window.TypeRApp && window.TypeRApp.booted), null, { timeout: 30000 });
    if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
  }
  await page.waitForFunction(ready, null, { timeout: 30000 });
  return { app, page, problems, bootMs: Date.now() - started };
};
const close = async ({ app, page }) => {
  await page.evaluate(() => window.TypeRSession.flush && window.TypeRSession.flush()).catch(() => {});
  await wait(400);
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
  await wait(300);
};
const docCount = (page) => page.evaluate(() => window.TypeRPhotoshop.app.docs.length);
const waitDocs = (page, count) => page.waitForFunction((wanted) => window.TypeRPhotoshop.app.docs.length === wanted, count, { timeout: 20000 });

const makePng = async (page, file) => {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 1200;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 800, 1200);
    context.fillStyle = "#c33";
    context.fillRect(100, 100, 300, 300);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  fs.writeFileSync(file, Buffer.from(data, "base64"));
};

const main = async () => {
  /* ---------------------------- first launch, no connection --------------------------- */
  const profile = path.join(WORK, "profile");
  // Two Photoshops to choose from: the test notes what they're asked to open, nothing starts
  const photoshops = [{ path: path.join(WORK, "Adobe Photoshop 2025.app"), name: "Adobe Photoshop 2025", version: "26.0" }, { path: path.join(WORK, "Adobe Photoshop 2026.app"), name: "Adobe Photoshop 2026", version: "27.0" }];
  const exchange = path.join(WORK, "exchange");
  let run = await launch(profile, { TYPER_TEST_PHOTOSHOP: JSON.stringify(photoshops), TYPER_EXCHANGE_DIR: exchange });
  step("starts with no connection, from its own copy", true, `${run.bootMs} ms to ready`);
  const page = run.page;
  const facts = await page.evaluate(async () => ({
    url: location.href,
    pickers: [typeof showOpenFilePicker, typeof showSaveFilePicker, typeof showDirectoryPicker, typeof queryLocalFonts],
    node: [typeof window.require, typeof window.process, typeof window.cep_node],
    frame: document.getElementById("panel-frame").src,
    title: document.querySelector(".mbar__title").textContent,
    workers: navigator.serviceWorker.controller ? 1 : 0,
    fontState: (await navigator.permissions.query({ name: "local-fonts" })).state,
    secure: isSecureContext,
    desktopClass: document.documentElement.className,
  }));
  step("served from the app's own address", facts.url.startsWith("typer://app/web/"), facts.url);
  step("browser file and font tools are all there", facts.pickers.every((kind) => kind === "function"), facts.pickers.join());
  step("no Node in the page", facts.node.every((kind) => kind === "undefined"));
  step("the panel started", /panel\/index\.html/.test(facts.frame));
  step("no service worker", facts.workers === 0);
  step("installed fonts need no question", facts.fontState === "granted");
  step("the title is the app's", facts.title === "TypeR Studio", facts.title);
  const listed = await page.evaluate(async () => (await window.queryLocalFonts()).length);
  step("installed fonts are listed", listed > 0, `${listed}`);
  await wait(800);
  step("nothing failed while starting", run.problems.length === 0, run.problems.slice(0, 5).join(" | "));

  /* --------------------------- opening from the system, saving ------------------------ */
  const chapter = path.join(WORK, "chapter");
  fs.mkdirSync(chapter);
  const png = path.join(chapter, "page 1.png");
  await makePng(page, png);
  await run.app.evaluate((_, file) => global.typerTest.openPaths([file]), png);
  await waitDocs(page, 1);
  const opened = await page.evaluate(() => {
    const { doc } = window.TypeRPhotoshop.app;
    return { name: doc.name, kind: doc.handle && doc.handle.constructor.name };
  });
  step("a PNG opens from the system with a real file handle", opened.kind === "FileSystemFileHandle", JSON.stringify(opened));

  // Makes a real PSD with the app's own writer, then opens it from the system
  const psd = path.join(chapter, "page 2.psd");
  const psdData = await page.evaluate(async () => {
    const bytes = new Uint8Array(await window.TypeRPSD.write(window.TypeRPhotoshop.app.doc, "page 2.psd"));
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  });
  fs.writeFileSync(psd, Buffer.from(psdData, "base64"));
  await run.app.evaluate((_, file) => global.typerTest.openPaths([file]), psd);
  await waitDocs(page, 2);
  step("a PSD opens as a new page beside the first", (await page.evaluate(() => window.TypeRPhotoshop.app.doc.name)) === "page 2.psd");

  const before = fs.statSync(psd);
  await page.evaluate(() => {
    const { ops } = window.TypeRPhotoshop;
    ops.newLayer("From the test");
  });
  const saved = await page.evaluate(() => window.TypeRApp.save());
  await wait(300);
  const after = fs.statSync(psd);
  step("Save writes over the same file, with no question", saved === true && (after.mtimeMs > before.mtimeMs), `${before.size} -> ${after.size} bytes`);
  step("no temporary file left beside it", fs.readdirSync(chapter).every((name) => !name.endsWith(".crswap")), fs.readdirSync(chapter).join(", "));
  const reread = await page.evaluate(async () => {
    const file = await window.TypeRPhotoshop.app.doc.handle.getFile();
    return { size: file.size, dirty: window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc) };
  });
  step("the saved page is clean", !reread.dirty && reread.size === after.size);

  // Changed in Photoshop, then opened here again: its own tab takes the file as it is now
  const changedOnDisk = async (layerName) => {
    const data = await page.evaluate(async (name) => {
      const { ops, app } = window.TypeRPhotoshop;
      const doc = app.doc;
      const at = doc.historyIndex;
      ops.newLayer(name);
      const bytes = new Uint8Array(await window.TypeRPSD.write(doc, doc.name));
      ops.rollbackHistory(at);
      let text = "";
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(text);
    }, layerName);
    fs.writeFileSync(psd, Buffer.from(data, "base64"));
  };
  const tabState = () => page.evaluate(() => {
    const { app, isDirty } = window.TypeRPhotoshop;
    return { count: app.docs.length, at: app.docs.indexOf(app.doc), name: app.doc.name, layers: app.doc.state.layers.map((layer) => layer.name), dirty: isDirty(app.doc) };
  });
  const tabBefore = await tabState();
  await changedOnDisk("From Photoshop");
  await run.app.evaluate((_, file) => global.typerTest.openPaths([file]), psd);
  await page.waitForFunction(() => window.TypeRPhotoshop.app.doc.state.layers.some((layer) => layer.name === "From Photoshop"), null, { timeout: 15000 }).catch(() => {});
  const tabAfter = await tabState();
  step("a PSD changed elsewhere and opened again comes back in its own tab, as it is now", tabAfter.count === tabBefore.count && tabAfter.at === tabBefore.at && tabAfter.name === "page 2.psd" && tabAfter.layers.includes("From Photoshop") && !tabAfter.dirty, JSON.stringify({ tabBefore, tabAfter }));
  await changedOnDisk("From Photoshop again");
  await page.evaluate(() => window.TypeRPhotoshop.ops.newLayer("Not saved here"));
  await run.app.evaluate((_, file) => global.typerTest.openPaths([file]), psd);
  const askedReload = await page.waitForSelector("#modal[open] .modal__foot .btn--main", { timeout: 10000 }).then(() => true, () => false);
  if (askedReload) await page.click("#modal[open] .modal__foot .btn--main");
  await page.waitForFunction(() => window.TypeRPhotoshop.app.doc.state.layers.some((layer) => layer.name === "From Photoshop again"), null, { timeout: 15000 }).catch(() => {});
  const tabReloaded = await tabState();
  step("with changes not saved here, it asks first, then the tab takes the new version", askedReload && tabReloaded.count === tabBefore.count && tabReloaded.at === tabBefore.at && tabReloaded.layers.includes("From Photoshop again") && !tabReloaded.layers.includes("Not saved here") && !tabReloaded.dirty, JSON.stringify(tabReloaded));

  /* ---------------------------------- Open in Photoshop -------------------------------- */
  const listed2 = await page.evaluate(() => window.TypeRDesktop.photoshop.list());
  step("the Photoshops installed are found, the newest first", listed2.map((one) => one.name).join() === "Adobe Photoshop 2026,Adobe Photoshop 2025", JSON.stringify(listed2));
  const beforePs = fs.statSync(psd).mtimeMs;
  await page.evaluate(() => window.TypeRPhotoshop.ops.newLayer("Before Photoshop"));
  const sending = page.evaluate(() => window.TypeRApp.openInPhotoshop());
  await page.waitForSelector("#modal[open] select", { timeout: 5000 });
  const psAsked = await page.evaluate(() => Array.from(document.querySelectorAll("#modal[open] select")).map((select) => Array.from(select.options).map((option) => option.textContent)));
  // Which Photoshop: the two found, then Locate Photoshop… where there is a Photoshop to locate
  const canLocate = process.platform === "darwin" || process.platform === "win32";
  step("Open in Photoshop asks for this page or all of them, and which Photoshop", psAsked.length === 2 && psAsked[0].length === 2 && psAsked[1].length === (canLocate ? 3 : 2), JSON.stringify(psAsked));
  await page.selectOption("#modal[open] select >> nth=0", "one");
  await page.selectOption("#modal[open] select >> nth=1", listed2[1].id);
  await page.click("#modal[open] .modal__foot .btn--main");
  await sending;
  const sent = await run.app.evaluate(() => global.typerPhotoshopOpened || []);
  const sentFiles = sent.length === 1 ? sent[0].files.map((file) => fs.realpathSync(file)) : [];
  step("the page is saved first, then its own PSD opens in the Photoshop chosen", sent.length === 1 && sent[0].app === listed2[1].id && sentFiles.join() === fs.realpathSync(psd) && fs.statSync(psd).mtimeMs > beforePs, JSON.stringify(sent));
  const psRefused = await page.evaluate((id) => window.TypeRDesktop.photoshop.open(id, ["/etc/hosts", "/tmp/elsewhere.psd"]), listed2[0].id);
  step("only the files of open pages can be sent to Photoshop", psRefused && psRefused.ok === false && (await run.app.evaluate(() => global.typerPhotoshopOpened.length)) === 1, JSON.stringify(psRefused));
  // Import the script: the panel's open tab goes with the pages, for TypeR in Photoshop
  await page.evaluate(async () => {
    const path = window.TypeRKit.activeStoragePath();
    const frame = document.getElementById("panel-frame");
    const bridge = frame && frame.contentWindow && frame.contentWindow.__typerWeb;
    const data = JSON.parse((bridge ? bridge.getFile(path) : window.TypeRKit.read(path)) || "{}");
    const tab = { id: "e2e-script", name: "Chapter 12", text: "Hello\r\nWorld", images: [], currentLineIndex: 0 };
    data.tabs = (data.tabs || []).concat([tab]);
    data.currentTabId = tab.id;
    if (bridge) bridge.setFile(path, JSON.stringify(data));
    else await window.TypeRKit.keep(path, JSON.stringify(data));
  });
  const sendingScript = page.evaluate(() => window.TypeRApp.openInPhotoshop());
  await page.waitForSelector("#modal[open] input[type=checkbox]", { timeout: 5000 });
  await page.check("#modal[open] input[type=checkbox]");
  await page.click("#modal[open] .modal__foot .btn--main");
  await sendingScript;
  const sentScript = await run.app.evaluate(() => global.typerPhotoshopScript || null);
  // The panel's own button to the other app is the app's Open in Photoshop
  const panelButton = page.frameLocator("#panel-frame").locator(".footer-actions button[aria-label='Ouvrir dans Photoshop']");
  const panelHasButton = await panelButton.waitFor({ timeout: 15000 }).then(() => true, () => false);
  if (panelHasButton) {
    await panelButton.click();
    await page.waitForSelector("#modal[open] select", { timeout: 5000 }).catch(() => {});
  }
  const panelAsks = await page.evaluate(() => Boolean(document.querySelector("#modal[open] select")) && document.querySelector("#modal[open] .modal__head, #modal[open] h2, #modal[open]").textContent.includes("Photoshop"));
  step("the panel's Open in Photoshop button opens the app's dialog", panelHasButton && panelAsks);
  if (panelAsks) await page.click("#modal[open] .modal__foot .btn:not(.btn--main)");
  step("Import the script sends the panel's script with the pages", sentScript && sentScript.name === "Chapter 12" && sentScript.text === "Hello\nWorld" && sentScript.files.length === 1, JSON.stringify(sentScript));
  // Already open in Photoshop: opened again as it is now only when it changed since it was sent
  const reloads = await run.app.evaluate(() => global.typerPhotoshopReloaded || []);
  step("a PSD sent to Photoshop again is opened anew there only when it changed since", reloads.length === 1 && reloads[0].files.length === 1 && fs.realpathSync(reloads[0].files[0]) === fs.realpathSync(psd) && !reloads[0].replace, JSON.stringify(reloads));
  // With changes not saved in Photoshop: asked first, then replaced
  await run.app.evaluate(() => { global.typerPhotoshopUnsaved = ["page 2.psd"]; });
  await page.evaluate(() => window.TypeRPhotoshop.ops.newLayer("For Photoshop again"));
  const sentBefore = await run.app.evaluate(() => global.typerPhotoshopOpened.length);
  const sendingAgain = page.evaluate(() => window.TypeRApp.openInPhotoshop());
  await page.waitForSelector("#modal[open] select", { timeout: 5000 });
  await page.selectOption("#modal[open] select >> nth=0", "one");
  await page.click("#modal[open] .modal__foot .btn--main");
  const askedReplace = await page.waitForFunction(() => {
    const modal = document.querySelector("#modal[open]");
    return Boolean(modal && !modal.querySelector("select") && modal.textContent.includes("page 2.psd"));
  }, null, { timeout: 10000 }).then(() => true, () => false);
  if (askedReplace) await page.click("#modal[open] .modal__foot .btn--main");
  await sendingAgain;
  const replaced = await run.app.evaluate(() => ({ reloads: global.typerPhotoshopReloaded, opened: global.typerPhotoshopOpened.length }));
  await run.app.evaluate(() => { global.typerPhotoshopUnsaved = []; });
  step("changes not saved in Photoshop are asked about before the page replaces them", askedReplace && replaced.opened === sentBefore + 1 && replaced.reloads.slice(-2).map((one) => one.replace).join() === "false,true", JSON.stringify(replaced));
  // A page from a folder opened whole holds the folder's permission, not its own: its PSD still opens
  const folderPages = path.join(WORK, "folder chapter");
  fs.mkdirSync(folderPages);
  fs.copyFileSync(psd, path.join(folderPages, "01.psd"));
  // Dropped on the window as from the Finder, not opened by the system, which takes files only
  await page.evaluate(() => Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set: () => {} }));
  await run.app.evaluate((_, folder) => global.typerTest.openPaths([folder]), folderPages);
  await waitDocs(page, 3);
  await page.evaluate(() => {
    window.typerPickedFolder = false;
    window.showDirectoryPicker = async () => {
      window.typerPickedFolder = true;
      throw new DOMException("refused by the test", "AbortError");
    };
  });
  const sendingFolder = page.evaluate(() => window.TypeRApp.openInPhotoshop());
  await page.waitForSelector("#modal[open] select", { timeout: 5000 });
  await page.selectOption("#modal[open] select >> nth=0", "one");
  await page.click("#modal[open] .modal__foot .btn--main");
  await sendingFolder;
  const sentFolder = await run.app.evaluate(() => (global.typerPhotoshopOpened || []).slice(-1)[0] || null);
  const pickedFolder = await page.evaluate(async () => {
    delete window.TypeRDesktopOpening;
    await window.TypeRApp.closeDoc();
    return window.typerPickedFolder;
  });
  await waitDocs(page, 2);
  step("a PSD of a folder opened whole opens in Photoshop, with no folder to choose", !pickedFolder && sentFolder && sentFolder.files.length === 1 && fs.realpathSync(sentFolder.files[0]) === fs.realpathSync(path.join(folderPages, "01.psd")), JSON.stringify({ pickedFolder, sentFolder }));

  /* -------------------------------- Locate Photoshop… -------------------------------- */
  if (canLocate) {
    // A Photoshop the search doesn't find, as a copy somewhere else would be, and a program that
    // isn't Photoshop. The system's dialog answers what the test says.
    const isMacHere = process.platform === "darwin";
    const fakeApp = (bundle, id) => {
      fs.mkdirSync(path.join(bundle, "Contents"), { recursive: true });
      fs.writeFileSync(path.join(bundle, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>27.1</string></dict></plist>
`);
    };
    const portable = isMacHere ? path.join(WORK, "Elsewhere", "My Photoshop.app") : path.join(WORK, "PhotoshopPortable", "Photoshop.exe");
    const other = isMacHere ? path.join(WORK, "Elsewhere", "Other.app") : path.join(WORK, "Elsewhere", "Other.exe");
    const portableLabel = isMacHere ? "My Photoshop (27.1)" : "PhotoshopPortable";
    if (isMacHere) {
      fakeApp(portable, "com.adobe.Photoshop");
      fakeApp(other, "com.example.other");
    } else {
      [portable, other].forEach((file) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "MZ");
      });
    }
    await run.app.evaluate(({ dialog, shell }) => {
      process.env.TYPER_TEST_PHOTOSHOP = "[]";
      global.typerPick = null;
      dialog.showOpenDialog = async () => ({ canceled: !global.typerPick, filePaths: global.typerPick ? [global.typerPick] : [] });
      global.typerShown = [];
      shell.showItemInFolder = (file) => { global.typerShown.push(file); };
    });
    const pick = (file) => run.app.evaluate((_, given) => { global.typerPick = given; }, file);
    const setEnding = (ending) => run.app.evaluate((_, given) => {
      if (given) process.env.TYPER_TEST_PHOTOSHOP_EXIT = given;
      else delete process.env.TYPER_TEST_PHOTOSHOP_EXIT;
    }, ending);
    const openedCount = () => run.app.evaluate(() => (global.typerPhotoshopOpened || []).length);
    const modalButtons = () => page.evaluate(() => Array.from(document.querySelectorAll("#modal[open] .modal__foot .btn")).map((button) => button.textContent));
    const clickButton = (text) => page.evaluate((wanted) => Array.from(document.querySelectorAll("#modal[open] .modal__foot .btn")).find((button) => button.textContent === window.TypeRApp.T(wanted)).click(), text);
    // The interface's words, in the language the app is in
    const says = {};
    for (const text of ["No Photoshop was found on this computer.", "Locate Photoshop…", "Forget the Located Photoshop", "Show Log File"]) says[text] = await page.evaluate((english) => window.TypeRApp.T(english), text);
    // The chooser: this page, in the Photoshop shown
    const chooseThisPage = async () => {
      await page.waitForSelector("#modal[open] select", { timeout: 5000 });
      await page.selectOption("#modal[open] select >> nth=0", "one");
      await page.click("#modal[open] .modal__foot .btn--main");
    };
    await page.evaluate(() => {
      const { app } = window.TypeRPhotoshop;
      window.TypeRPhotoshop.setActiveDoc(app.docs.find((one) => one.name === "page 2.psd"));
    });

    await pick(other);
    const wrong = await page.evaluate(() => window.TypeRDesktop.photoshop.locate());
    step("Locate Photoshop… refuses a program that isn't Photoshop", wrong && wrong.ok === false && wrong.notPhotoshop === true && !fs.existsSync(path.join(profile, "photoshop.json")), JSON.stringify(wrong));

    // None found: the dialog offers Locate Photoshop…, then asks as usual, with the one picked
    await pick(portable);
    const sentBeforeLocate = await openedCount();
    const locating = page.evaluate(() => window.TypeRApp.openInPhotoshop());
    const noneAsked = await page.waitForFunction((found) => {
      const modal = document.querySelector("#modal[open]");
      return Boolean(modal && !modal.querySelector("select") && modal.textContent.includes(found));
    }, says["No Photoshop was found on this computer."], { timeout: 5000 }).then(() => true, () => false);
    const noneButtons = await modalButtons();
    if (noneAsked) await page.click("#modal[open] .modal__foot .btn--main");
    await page.waitForSelector("#modal[open] select", { timeout: 5000 });
    const offered = await page.evaluate(() => Array.from(document.querySelectorAll("#modal[open] select")[1].options).map((option) => [option.value, option.textContent]));
    const withLocated = await modalButtons();
    await chooseThisPage();
    await locating;
    const listedLocated = await page.evaluate(() => window.TypeRDesktop.photoshop.list());
    const sentLocated = await run.app.evaluate(() => (global.typerPhotoshopOpened || []).slice(-1)[0] || null);
    step("with no Photoshop found, Locate Photoshop… adds the one picked, and the page opens in it", noneAsked && noneButtons.includes(says["Locate Photoshop…"]) && offered.length === 2 && offered[0][1] === portableLabel && offered[1][0] === "locate" && withLocated.includes(says["Forget the Located Photoshop"]) && listedLocated.length === 1 && listedLocated[0].located === true && (await openedCount()) === sentBeforeLocate + 1 && sentLocated.app === listedLocated[0].id, JSON.stringify({ noneButtons, offered, listedLocated, sentLocated }));

    // A Photoshop that closes right after starting: said, with its reason, the log and Locate Photoshop…
    await setEnding("3");
    const sentBeforeFail = await openedCount();
    const failing = page.evaluate(() => window.TypeRApp.openInPhotoshop());
    await chooseThisPage();
    const failedText = await page.waitForFunction(() => {
      const modal = document.querySelector("#modal[open]");
      return modal && !modal.querySelector("select") && modal.textContent.includes("exit code 3") ? modal.querySelector(".modal__body").textContent : null;
    }, null, { timeout: 10000 }).then((handle) => handle.jsonValue(), () => null);
    const failButtons = await modalButtons();
    if (failedText) await clickButton("Show Log File");
    await failing;
    const shownLog = await run.app.evaluate(() => global.typerShown);
    const logPath = path.join(profile, "logs", "main.log");
    const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
    step("a Photoshop that closes right after starting is reported, not taken for opened", Boolean(failedText) && failButtons.includes(says["Locate Photoshop…"]) && failButtons.includes(says["Show Log File"]) && (await openedCount()) === sentBeforeFail, JSON.stringify({ failedText, failButtons }));
    step("Show Log File shows the log, which says what failed", shownLog.length === 1 && shownLog[0] === logPath && /Open in Photoshop \((My Photoshop|PhotoshopPortable)\)/.test(logText) && /exit code 3/.test(logText) && /^.*TypeR Studio \d/m.test(logText), JSON.stringify({ shownLog, log: logText.split("\n").slice(-4) }));
    // One that hands the pages to a Photoshop already open and leaves with 0, or that stays: opened
    for (const ending of ["0", "stay"]) {
      await setEnding(ending);
      const sentBefore = await openedCount();
      const opening = page.evaluate(() => window.TypeRApp.openInPhotoshop());
      await chooseThisPage();
      await opening;
      const opened = await page.evaluate((name) => window.TypeRApp.T("Opening {name} in {app}…").replace("{name}", "page 2.psd").replace("{app}", name), isMacHere ? "My Photoshop" : "PhotoshopPortable");
      const after = await page.evaluate(() => ({ modal: Boolean(document.querySelector("#modal[open]")), toast: document.getElementById("toast").textContent }));
      step(`a Photoshop that ${ending === "0" ? "leaves at once with 0" : "keeps running"} is taken for opened`, !after.modal && after.toast === opened && (await openedCount()) === sentBefore + 1, JSON.stringify(after));
    }
    // One already open, which takes the pages from the one started here: opened, whatever code that one leaves with
    {
      await setEnding("3");
      await run.app.evaluate(() => { process.env.TYPER_TEST_PHOTOSHOP_RUNNING = "1"; });
      const sentBefore = await openedCount();
      const opening = page.evaluate(() => window.TypeRApp.openInPhotoshop());
      await chooseThisPage();
      await opening;
      const after = await page.evaluate(() => Boolean(document.querySelector("#modal[open]")));
      step("a Photoshop already open that takes the pages is taken for opened, without an error", !after && (await openedCount()) === sentBefore + 1);
      await run.app.evaluate(() => { delete process.env.TYPER_TEST_PHOTOSHOP_RUNNING; });
    }
    await setEnding(null);

    // With Photoshops found too: the one located is listed with them, and can be forgotten
    await run.app.evaluate((_, list) => { process.env.TYPER_TEST_PHOTOSHOP = list; }, JSON.stringify(photoshops));
    const forgetting = page.evaluate(() => window.TypeRApp.openInPhotoshop());
    await page.waitForSelector("#modal[open] select", { timeout: 5000 });
    const allOffered = await page.evaluate(() => document.querySelectorAll("#modal[open] select")[1].options.length);
    await clickButton("Forget the Located Photoshop");
    const forgotten = await page.waitForFunction(() => {
      const select = document.querySelectorAll("#modal[open] select")[1];
      return Boolean(select && select.options.length === 3);
    }, null, { timeout: 5000 }).then(() => true, () => false);
    const afterForget = await modalButtons();
    await clickButton("Cancel");
    await forgetting;
    const listedAfterForget = await page.evaluate(() => window.TypeRDesktop.photoshop.list());
    step("Forget the Located Photoshop takes it off the list", allOffered === 4 && forgotten && !afterForget.includes(says["Forget the Located Photoshop"]) && listedAfterForget.length === 2 && !listedAfterForget.some((one) => one.located) && !fs.existsSync(path.join(profile, "photoshop.json")), JSON.stringify({ allOffered, afterForget, listedAfterForget }));

    // Located again, then gone from the disk: gone from the list, and can't be opened
    const again = await page.evaluate(() => window.TypeRDesktop.photoshop.locate());
    fs.rmSync(isMacHere ? portable : path.dirname(portable), { recursive: true, force: true });
    const listedGone = await page.evaluate(() => window.TypeRDesktop.photoshop.list());
    const openGone = await page.evaluate((id) => window.TypeRDesktop.photoshop.open(id, []), again && again.id);
    step("a located Photoshop no longer there is no longer listed", again && again.ok && again.list.length === 3 && listedGone.length === 2 && openGone.ok === false, JSON.stringify({ listedGone, openGone }));
    await page.evaluate(() => window.TypeRDesktop.photoshop.forget());
    await run.app.evaluate(() => { global.typerPick = null; });
  }

  // The other process that the system starts when the app is already open
  const clean = { ...process.env };
  delete clean.ELECTRON_RUN_AS_NODE;
  const png2 = path.join(chapter, "page 3.png");
  fs.copyFileSync(png, png2);
  spawnSync(electronPath, [DESKTOP, png2], { env: { ...clean, TYPER_TEST: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1" }, timeout: 15000 });
  await waitDocs(page, 3).then(() => step("a second launch hands its file to the open window", true)).catch(() => step("a second launch hands its file to the open window", false));

  // TypeR for Photoshop's Open in TypeR Studio: a request in the folder both apps share, then
  // typer-studio://open, which carries nothing itself
  fs.mkdirSync(exchange, { recursive: true });
  const request = path.join(exchange, "open.json");
  const png4 = path.join(chapter, "page 4.png");
  fs.copyFileSync(png, png4);
  const sendFromPhotoshop = (name) => {
    fs.writeFileSync(request, JSON.stringify({ from: "TypeR", version: 1, sent: Date.now(), files: [png4, "/etc/hosts"], script: { name, text: "One\r\nTwo" } }));
    return run.app.evaluate((_, link) => global.typerTest.openLinks([link]), "typer-studio://open");
  };
  const scriptTabs = () => page.evaluate(() => {
    const data = JSON.parse(window.TypeRKit.read(window.TypeRKit.activeStoragePath()) || "null") || {};
    const tabs = (data.tabs || []).filter((tab) => tab.text === "One\nTwo");
    return { count: tabs.length, current: tabs.some((tab) => tab.id === data.currentTabId), names: tabs.map((tab) => tab.name) };
  });
  await sendFromPhotoshop("From Photoshop");
  const fromPhotoshop = await waitDocs(page, 4).then(() => true, () => false);
  step("typer-studio://open opens the files TypeR for Photoshop left, only those, once", fromPhotoshop && !fs.existsSync(request), await page.evaluate(() => window.TypeRPhotoshop.app.docs.map((doc) => doc.name).join(", ")));
  await page.waitForFunction(() => {
    const data = JSON.parse(window.TypeRKit.read(window.TypeRKit.activeStoragePath()) || "null") || {};
    return (data.tabs || []).some((tab) => tab.text === "One\nTwo" && tab.id === data.currentTabId);
  }, null, { timeout: 10000 }).catch(() => {});
  const firstTabs = await scriptTabs();
  step("its script becomes the panel's open tab", firstTabs.count === 1 && firstTabs.current && firstTabs.names[0] === "From Photoshop", JSON.stringify(firstTabs));
  await sendFromPhotoshop("Again");
  await wait(2500);
  const againTabs = await scriptTabs();
  step("the same script again goes back to its tab, with no copy", againTabs.count === 1 && againTabs.current && !fs.existsSync(request), JSON.stringify(againTabs));

  /* ------------------------------ Batch Save's format folders ----------------------------- */
  // A folder of two pages, given to the page as a real folder of the disk: dropped on the window,
  // its handle kept by the test, then handed out by the folder picker
  const batchFolder = path.join(WORK, "batch");
  fs.mkdirSync(batchFolder);
  await makePng(page, path.join(batchFolder, "01.png"));
  await makePng(page, path.join(batchFolder, "02.png"));
  await page.evaluate(() => {
    Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set: () => {} });
    window.typerDropped = null;
    const swallow = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const grab = (event) => {
      swallow(event);
      window.typerDropped = event.dataTransfer.items[0].getAsFileSystemHandle();
      window.removeEventListener("dragenter", swallow, true);
      window.removeEventListener("dragover", swallow, true);
      window.removeEventListener("drop", grab, true);
    };
    window.addEventListener("dragenter", swallow, true);
    window.addEventListener("dragover", swallow, true);
    window.addEventListener("drop", grab, true);
  });
  await run.app.evaluate((_, folder) => global.typerTest.openPaths([folder]), batchFolder);
  await page.waitForFunction(() => window.typerDropped, null, { timeout: 10000 });
  await page.evaluate(async () => {
    delete window.TypeRDesktopOpening;
    window.typerBatchFolder = await window.typerDropped;
    window.typerPickerBefore = window.showDirectoryPicker;
    window.showDirectoryPicker = async () => window.typerBatchFolder;
    // The images of a folder, as JPEG and PSD, next to them; the rest as a new user has it
    localStorage.setItem("typer.web.batchSave", JSON.stringify({ source: "folder", target: "same", formats: { jpeg: true, psd: true } }));
  });
  const card = (at) => `#modal[open] .bsave__format >> nth=${at}`;
  const JPEG = 0;
  const PNG = 1;
  const WEBP = 2;
  const PSD = 3;
  // Batch Save from its dialog: the folder chosen, what `change` does, Save, and Replace if asked
  const batchRun = async (change) => {
    const going = page.evaluate(() => window.TypeRApp.batchSave());
    let finished = false;
    going.then(() => { finished = true; }, () => { finished = true; });
    await page.waitForSelector("#modal[open].modal--batch", { timeout: 5000 });
    await page.click("#modal[open] .bsave__folder button >> nth=0");
    await page.waitForSelector("#modal[open] .modal__foot .btn--main:not([disabled])", { timeout: 5000 });
    const seen = change ? await change() : null;
    await page.click("#modal[open] .modal__foot .btn--main");
    let replaced = false;
    for (let tries = 0; tries < 300 && !finished; tries++) {
      if (await page.$("#modal[open] .batch ul")) {
        replaced = true;
        await page.click("#modal[open] .modal__foot .btn--main");
      }
      await wait(100);
    }
    await going;
    return { seen, replaced };
  };
  const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => !name.startsWith(".")).sort() : []);
  const startsWith = (file, bytes) => fs.existsSync(file) && fs.readFileSync(file).subarray(0, bytes.length).equals(Buffer.from(bytes));
  const isJpeg = (file) => startsWith(file, [0xff, 0xd8, 0xff]);
  const isPng = (file) => startsWith(file, [0x89, 0x50, 0x4e, 0x47]);
  const isWebp = (file) => startsWith(file, [0x52, 0x49, 0x46, 0x46]);
  const isPsd = (file) => startsWith(file, [0x38, 0x42, 0x50, 0x53]);
  const pageBytes = fs.readFileSync(path.join(batchFolder, "01.png"));

  // As before: a JPEG/ and a PSD/ folder
  const asBefore = await batchRun(() => page.evaluate(() => ({
    on: document.querySelector("#modal[open] .bsave__step:nth-child(2) .bsave__check input").checked,
    names: [...document.querySelectorAll("#modal[open] .bsave__sub")].map((label) => (label.hidden ? null : label.querySelector("input").value)),
  })));
  step("Batch Save puts each format in its own subfolder by default, JPEG/ and PSD/, each named in its format's line", asBefore.seen.on && asBefore.seen.names.join() === "JPEG,,,PSD" && filesIn(batchFolder).join() === "01.png,02.png,JPEG,PSD" && filesIn(path.join(batchFolder, "JPEG")).join() === "01.jpg,02.jpg" && filesIn(path.join(batchFolder, "PSD")).join() === "01.psd,02.psd" && isJpeg(path.join(batchFolder, "JPEG", "01.jpg")) && isPsd(path.join(batchFolder, "PSD", "02.psd")), JSON.stringify({ seen: asBefore.seen, files: filesIn(batchFolder) }));

  // Named: what a file name can't hold isn't typed, an empty name or one Windows keeps for itself
  // is the format's own, and two formats named alike share a folder
  const named = await batchRun(async () => {
    await page.click(`${card(PNG)} >> .bsave__name input`);
    await page.click(`${card(WEBP)} >> .bsave__name input`);
    await page.fill(`${card(JPEG)} >> .bsave__sub input`, "  Ex:port  ");
    const typed = await page.$eval(`${card(JPEG)} >> .bsave__sub input`, (input) => ({ value: input.value, said: input.validationMessage }));
    await page.fill(`${card(PNG)} >> .bsave__sub input`, "export");
    await page.fill(`${card(WEBP)} >> .bsave__sub input`, "");
    await page.press(`${card(WEBP)} >> .bsave__sub input`, "Tab");
    await page.fill(`${card(PSD)} >> .bsave__sub input`, "  nul.  ");
    const empty = await page.$eval(`${card(WEBP)} >> .bsave__sub input`, (input) => input.value);
    return { typed, empty };
  });
  const batchKept = await page.evaluate(() => JSON.parse(localStorage.getItem("typer.web.batchSave")));
  step("Batch Save's subfolders take the names given, trimmed, without : and the like, a name left empty or reserved by Windows being the format's own", named.seen.typed.value === "  Export  " && named.seen.typed.said !== "" && named.seen.empty === "WebP" && named.replaced && filesIn(batchFolder).join() === "01.png,02.png,Export,JPEG,PSD,WebP" && filesIn(path.join(batchFolder, "Export")).join() === "01.jpg,01.png,02.jpg,02.png" && filesIn(path.join(batchFolder, "WebP")).join() === "01.webp,02.webp" && isPng(path.join(batchFolder, "Export", "01.png")) && isWebp(path.join(batchFolder, "WebP", "01.webp")) && isPsd(path.join(batchFolder, "PSD", "01.psd")), JSON.stringify({ seen: named.seen, replaced: named.replaced, files: filesIn(batchFolder), exported: filesIn(path.join(batchFolder, "Export")) }));
  step("Batch Save remembers the subfolders' names", batchKept.formatFolders === true && JSON.stringify(batchKept.folderNames) === JSON.stringify({ jpeg: "Export", png: "export", webp: "WebP", psd: "PSD" }), JSON.stringify(batchKept.folderNames));

  // No subfolder: page 01.psd next to 01.jpg, in the folder itself
  const flat = await batchRun(async () => {
    const names = await page.$$eval("#modal[open] .bsave__sub input", (inputs) => inputs.map((input) => input.value));
    await page.click(`${card(PNG)} >> .bsave__name input`);
    await page.click(`${card(WEBP)} >> .bsave__name input`);
    await page.click("#modal[open] .bsave__step:nth-child(2) .bsave__check input >> nth=0");
    const shown = await page.$$eval("#modal[open] .bsave__sub", (labels) => labels.filter((label) => !label.hidden).length);
    return { names, shown };
  });
  const keptFlat = await page.evaluate(() => JSON.parse(localStorage.getItem("typer.web.batchSave")));
  step("Batch Save without subfolders puts every file in the chosen folder, and remembers it", flat.seen.names.join() === "Export,export,WebP,PSD" && flat.seen.shown === 0 && !flat.replaced && filesIn(batchFolder).join() === "01.jpg,01.png,01.psd,02.jpg,02.png,02.psd,Export,JPEG,PSD,WebP" && isJpeg(path.join(batchFolder, "01.jpg")) && isPsd(path.join(batchFolder, "02.psd")) && fs.readFileSync(path.join(batchFolder, "01.png")).equals(pageBytes) && keptFlat.formatFolders === false, JSON.stringify({ seen: flat.seen, replaced: flat.replaced, files: filesIn(batchFolder) }));
  // With the subfolders included, the format folders made before, by any name, aren't taken for pages
  const going = page.evaluate(() => window.TypeRApp.batchSave());
  await page.waitForSelector("#modal[open].modal--batch", { timeout: 5000 });
  await page.click("#modal[open] .bsave__folder button >> nth=0");
  await page.waitForSelector("#modal[open] .modal__foot .btn--main:not([disabled])", { timeout: 5000 });
  await page.click("#modal[open] .bsave__step:nth-child(1) .bsave__check input");
  await page.waitForFunction(() => /·\s*\d/.test(document.querySelector("#modal[open] .bsave__said").textContent), null, { timeout: 5000 });
  const scanned = await page.$eval("#modal[open] .bsave__said", (said) => said.textContent);
  await page.click("#modal[open] .modal__foot .btn:not(.btn--main)");
  await going;
  step("Batch Save leaves out the format folders it made, by their names, when it includes subfolders", /·\D*6(\D|$)/.test(scanned), scanned);
  await page.evaluate(() => {
    window.showDirectoryPicker = window.typerPickerBefore;
    localStorage.removeItem("typer.web.batchSave");
  });

  /* ------------------------------------ the menus ------------------------------------- */
  if (process.platform === "darwin") {
    await wait(400);
    const menu = await run.app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((item) => ({ label: item.label, count: item.submenu ? item.submenu.items.length : 0 })));
    step("the Mac's menu bar has the app's menus", menu.length >= 9 && menu.some((item) => item.count > 15), menu.map((item) => item.label).join(", "));
    const layers = () => page.evaluate(() => window.TypeRPhotoshop.app.doc.state.layers.length);
    const count = await layers();
    await run.app.evaluate(({ Menu }, names) => {
      const find = (items, label) => items.find((item) => item.label === label);
      const app = Menu.getApplicationMenu().items;
      const layer = app.find((item) => item.submenu && find(item.submenu.items, names.item));
      find(layer.submenu.items, names.item).click();
    }, { item: await page.evaluate(() => window.TypeRApp.T("New Layer")) });
    await wait(300);
    step("a command of the Mac's menu bar acts on the page", (await layers()) === count + 1);
    const shortcuts = await run.app.evaluate(({ Menu }) => {
      const out = {};
      for (const top of Menu.getApplicationMenu().items) for (const item of (top.submenu ? top.submenu.items : [])) if (item.accelerator) out[item.accelerator] = item.registerAccelerator;
      return out;
    });
    step("Photoshop's keys are shown, and left to the page", shortcuts["CmdOrCtrl+T"] === false && shortcuts["Shift+CmdOrCtrl+N"] === false && shortcuts["CmdOrCtrl+W"] === false, Object.keys(shortcuts).length + " shortcuts");
  }

  /* --------------------------- text keys, Search, the wheel ---------------------------- */
  {
    const M = process.platform === "darwin" ? "Meta" : "Control";
    const start = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    await page.evaluate(() => {
      window.TypeRPhotoshop.ops.newText(200, 200, "Keys", { width: 300, height: 200 });
      if (document.activeElement) document.activeElement.blur();
    });
    const typed = () => page.evaluate(() => {
      const doc = window.TypeRPhotoshop.app.doc;
      const layer = doc.state.layers.find((one) => one.kind === "text" && doc.state.activeIds.includes(one.id));
      return { align: layer.params.layerText.paragraphStyleRange[0].paragraphStyle.alignment, style: layer.params.layerText.textStyleRange[0].textStyle };
    });
    const before = (await typed()).style;
    await page.keyboard.press(`${M}+Shift+KeyR`);
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Shift+Alt+ArrowUp");
    const after = await typed();
    const auto = Math.round(((before.impliedFontSize || before.size) * 1.2 + 2) * 100) / 100;
    step("Photoshop's keys align a text, step its leading from Auto and its baseline", after.align === "right" && after.style.autoLeading === false && after.style.leading === auto && after.style.baselineShift === 2, JSON.stringify({ align: after.align, leading: after.style.leading, shift: after.style.baselineShift }));
    await page.keyboard.press(`${M}+KeyF`);
    await page.keyboard.type("image size");
    const found = await page.$$eval(".search__item", (rows) => rows.map((row) => row.textContent));
    await page.keyboard.press("Enter");
    const field = await page.waitForSelector("dialog[open] input[type=number]", { timeout: 5000 }).catch(() => null);
    let wheeled = null;
    if (field) {
      const box = await field.boundingBox();
      const was = Number(await field.evaluate((el) => el.value));
      await page.mouse.move(box.x + 8, box.y + box.height / 2);
      await page.mouse.wheel(0, -100);
      await wait(100);
      wheeled = [was, Number(await field.evaluate((el) => el.value))];
      await page.keyboard.press("Escape");
    }
    step("Edit > Search finds a command by its English name and runs it; the wheel steps a dialog's number", found.length > 0 && Boolean(wheeled) && wheeled[1] === wheeled[0] + 1, JSON.stringify({ found: found.slice(0, 2), wheeled }));
    await page.evaluate((index) => {
      while (window.TypeRPhotoshop.app.doc.historyIndex > index) window.TypeRPhotoshop.ops.undo();
    }, start);
  }

  /* ---------------------------- the Smudge and the Blur tools --------------------------- */
  {
    const start = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    // A black half and a white half on a layer of their own, dragged across with the mouse
    const setup = await page.evaluate(() => {
      const { ops, app } = window.TypeRPhotoshop;
      const doc = app.doc;
      const canvas = document.createElement("canvas");
      canvas.width = doc.width;
      canvas.height = doc.height;
      const c = canvas.getContext("2d");
      c.fillStyle = "#fff";
      c.fillRect(0, 0, doc.width, doc.height);
      c.fillStyle = "#000";
      c.fillRect(0, 0, Math.round(doc.width / 2), doc.height);
      const layer = ops.newLayer("Smudged", undefined, { bitmap: canvas });
      app.brush.size = Math.max(20, Math.round(doc.width / 10));
      app.brush.hardness = 0;
      window.TypeRApp.setTool("smudge");
      window.TypeRApp.fitView();
      const stage = document.getElementById("stage").getBoundingClientRect();
      const at = (x, y) => { const [sx, sy] = window.TypeRApp.toScreen(x, y); return [stage.left + sx, stage.top + sy]; };
      return { id: layer.id, width: doc.width, height: doc.height, from: at(doc.width * 0.45, doc.height / 2), to: at(doc.width * 0.8, doc.height / 2), across: [at(doc.width / 2, doc.height * 0.3), at(doc.width / 2, doc.height * 0.7)] };
    });
    const pixels = () => page.evaluate((id) => {
      const { app, visualOf } = window.TypeRPhotoshop;
      const doc = app.doc;
      const visual = visualOf(doc.state.layers.find((one) => one.id === id), doc);
      const canvas = document.createElement("canvas");
      canvas.width = doc.width;
      canvas.height = doc.height;
      const c = canvas.getContext("2d", { willReadFrequently: true });
      c.drawImage(visual.canvas, visual.x, visual.y);
      return Array.from(c.getImageData(0, 0, doc.width, doc.height).data.filter((value, i) => i % 4 === 0));
    }, setup.id);
    const drag = async (points) => {
      await page.mouse.move(points[0][0], points[0][1]);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) await page.mouse.move(points[0][0] + ((points[1][0] - points[0][0]) * i) / 12, points[0][1] + ((points[1][1] - points[0][1]) * i) / 12);
      await page.mouse.up();
    };
    const before = await pixels();
    await drag([setup.from, setup.to]);
    const smudged = await pixels();
    const row = (data, x) => data[Math.round(setup.height / 2) * setup.width + Math.round(setup.width * x)];
    const history = await page.evaluate(() => window.TypeRPhotoshop.app.doc.history.slice(-1)[0].name);
    await page.evaluate(() => window.TypeRPhotoshop.ops.undo());
    const undone = await pixels();
    await page.evaluate(() => window.TypeRPhotoshop.ops.redo());
    const redone = await pixels();
    const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
    // The trail: dark into the white just past the edge, fading further on
    step("the Smudge Tool drags the black into the white, in one step undone and redone exactly", history === "Smudge Tool" && row(smudged, 0.55) < 200 && row(smudged, 0.55) < row(smudged, 0.7) && row(before, 0.55) === 255 && same(undone, before) && same(redone, smudged), JSON.stringify({ history, trail: [0.52, 0.55, 0.6, 0.7, 0.85].map((x) => row(smudged, x)) }));
    await page.evaluate(() => window.TypeRApp.setTool("blur"));
    const edge = (data) => { const y = Math.round(setup.height * 0.36) * setup.width; const x = Math.round(setup.width / 2); return data.slice(y + x - 40, y + x + 40).filter((value) => value > 2 && value < 253).length; };
    await drag(setup.across);
    const once = edge(await pixels());
    await drag(setup.across);
    const twice = edge(await pixels());
    step("the Blur Tool softens an edge a little more at each pass", edge(before) === 0 && once > 0 && twice > once, JSON.stringify({ once, twice }));
    await page.evaluate((index) => {
      while (window.TypeRPhotoshop.app.doc.historyIndex > index) window.TypeRPhotoshop.ops.undo();
      window.TypeRApp.setTool("move");
    }, start);
  }

  /* ------------------------------ the Brush's Opacity and Smoothing ------------------------------ */
  {
    const start = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    const setup = await page.evaluate(() => {
      const { ops, app } = window.TypeRPhotoshop;
      const doc = app.doc;
      const layer = ops.newLayer("Painted");
      app.brush.size = Math.max(8, Math.round(doc.width / 40));
      app.brush.hardness = 100;
      app.fg = { r: 0, g: 0, b: 0 };
      window.TypeRApp.setTool("brush");
      window.TypeRApp.fitView();
      document.getElementById("stage").focus();
      return { id: layer.id, width: doc.width, height: doc.height };
    });
    const W = setup.width;
    const H = setup.height;
    const screen = (points) => page.evaluate((list) => {
      const stage = document.getElementById("stage").getBoundingClientRect();
      return list.map(([x, y]) => { const [sx, sy] = window.TypeRApp.toScreen(x, y); return [stage.left + sx, stage.top + sy]; });
    }, points);
    // The layer's alpha at points of the page
    const alphas = (id, points) => page.evaluate(([id, list]) => {
      const { app, visualOf } = window.TypeRPhotoshop;
      const doc = app.doc;
      const visual = visualOf(doc.state.layers.find((one) => one.id === id), doc);
      if (!visual) return list.map(() => 0);
      const canvas = document.createElement("canvas");
      canvas.width = doc.width;
      canvas.height = doc.height;
      const c = canvas.getContext("2d", { willReadFrequently: true });
      c.drawImage(visual.canvas, visual.x, visual.y);
      const data = c.getImageData(0, 0, doc.width, doc.height).data;
      return list.map(([x, y]) => data[(Math.round(y) * doc.width + Math.round(x)) * 4 + 3]);
    }, [id, points]);
    // How far a stroke along y = `y` strays from it, on average, between x0 and x1; and whether
    // it reaches `end`
    const wander = (id, y, x0, x1, reach, end) => page.evaluate(([id, y, x0, x1, reach, end]) => {
      const { app, visualOf } = window.TypeRPhotoshop;
      const doc = app.doc;
      const visual = visualOf(doc.state.layers.find((one) => one.id === id), doc);
      const canvas = document.createElement("canvas");
      canvas.width = doc.width;
      canvas.height = doc.height;
      const c = canvas.getContext("2d", { willReadFrequently: true });
      c.drawImage(visual.canvas, visual.x, visual.y);
      const data = c.getImageData(0, 0, doc.width, doc.height).data;
      let total = 0;
      let columns = 0;
      for (let x = Math.round(x0); x <= x1; x += 2) {
        let sum = 0;
        let weight = 0;
        for (let py = Math.round(y - reach); py <= y + reach; py++) {
          const a = data[(py * doc.width + x) * 4 + 3];
          sum += a * py;
          weight += a;
        }
        if (!weight) continue;
        total += Math.abs(sum / weight - y);
        columns++;
      }
      return { wander: columns ? total / columns : -1, columns, end: data[(Math.round(end[1]) * doc.width + Math.round(end[0])) * 4 + 3] };
    }, [id, y, x0, x1, reach, end]);
    const drag = async (points, steps = 6) => {
      const on = await screen(points);
      await page.mouse.move(on[0][0], on[0][1]);
      await page.mouse.down();
      for (let k = 1; k < on.length; k++) {
        for (let i = 1; i <= steps; i++) await page.mouse.move(on[k - 1][0] + ((on[k][0] - on[k - 1][0]) * i) / steps, on[k - 1][1] + ((on[k][1] - on[k - 1][1]) * i) / steps);
      }
      await page.mouse.up();
    };
    const field = (id) => page.evaluate((name) => { const input = document.getElementById(name); return input ? Number(input.value) : null; }, id);

    // The number keys, as in Photoshop: 4 then 5 quickly for 45 %, 0 for 100 %, 5 for 50 %
    await page.keyboard.press("4");
    await page.keyboard.press("5");
    const typed45 = await field("paint-opacity");
    await wait(900);
    await page.keyboard.press("0");
    const typed100 = await field("paint-opacity");
    await wait(900);
    await page.keyboard.press("5");
    const typed50 = await field("paint-opacity");
    const layerOpacity = await page.evaluate((id) => window.TypeRPhotoshop.app.doc.state.layers.find((one) => one.id === id).opacity, setup.id);
    step("Brush: the number keys set its Opacity (4 then 5: 45 %, 0: 100 %, 5: 50 %), not the layer's", typed45 === 45 && typed100 === 100 && typed50 === 50 && layerOpacity === 1, JSON.stringify({ typed45, typed100, typed50, layerOpacity }));

    // A stroke at 50 % that goes out and comes back over itself, then a second one across it
    const y1 = Math.round(H * 0.3);
    await drag([[W * 0.2, y1], [W * 0.6, y1], [W * 0.4, y1]]);
    const once = await alphas(setup.id, [[W * 0.3, y1], [W * 0.5, y1]]);
    const snapshot = await page.evaluate((id) => {
      const { app, visualOf } = window.TypeRPhotoshop;
      const visual = visualOf(app.doc.state.layers.find((one) => one.id === id), app.doc);
      window.__brushShot = { data: Array.from(visual.canvas.getContext("2d").getImageData(0, 0, visual.canvas.width, visual.canvas.height).data), x: visual.x, y: visual.y };
      return app.doc.history[app.doc.historyIndex].name;
    }, setup.id);
    await page.evaluate(() => window.TypeRPhotoshop.ops.undo());
    const undone = await alphas(setup.id, [[W * 0.5, y1]]);
    await page.evaluate(() => window.TypeRPhotoshop.ops.redo());
    const replay = await page.evaluate((id) => {
      const { app, visualOf } = window.TypeRPhotoshop;
      const visual = visualOf(app.doc.state.layers.find((one) => one.id === id), app.doc);
      const now = visual.canvas.getContext("2d").getImageData(0, 0, visual.canvas.width, visual.canvas.height).data;
      const shot = window.__brushShot;
      let most = 0;
      if (shot.x !== visual.x || shot.y !== visual.y || shot.data.length !== now.length) return -1;
      for (let i = 0; i < now.length; i++) most = Math.max(most, Math.abs(now[i] - shot.data[i]));
      window.__brushShot = null;
      return most;
    }, setup.id);
    step("Brush at 50 % Opacity: about half covered, and no more where the stroke goes back over itself; undone and redone the same", snapshot === "Brush" && once.every((a) => Math.abs(a - 128) <= 6) && undone[0] === 0 && replay >= 0 && replay <= 2, JSON.stringify({ once, history: snapshot, undone, replay }));
    await drag([[W * 0.5, H * 0.22], [W * 0.5, H * 0.38]]);
    const crossed = await alphas(setup.id, [[W * 0.5, y1], [W * 0.5, H * 0.25]]);
    step("Brush at 50 % Opacity: a second stroke builds up over the first (75 %)", Math.abs(crossed[0] - 191) <= 8 && Math.abs(crossed[1] - 128) <= 6, JSON.stringify({ crossed }));

    // The Eraser has its own Opacity
    await page.evaluate(() => {
      window.TypeRApp.setTool("eraser");
      document.getElementById("stage").focus();
    });
    await page.keyboard.press("3");
    const eraser = await field("paint-opacity");
    await drag([[W * 0.24, y1], [W * 0.34, y1]]);
    const erased = await alphas(setup.id, [[W * 0.3, y1]]);
    await page.evaluate(() => window.TypeRApp.setTool("brush"));
    const brushAgain = await field("paint-opacity");
    step("Eraser at 30 % Opacity takes away 30 %, and the Brush keeps its own Opacity", eraser === 30 && Math.abs(erased[0] - 90) <= 6 && brushAgain === 50, JSON.stringify({ eraser, erased, brushAgain }));

    // Smoothing: the same zig-zag, without, then with 60 %. Drawn through the same input as
    // page.mouse, each move 8 ms after the last, as a mouse or a pen says it: Smoothing goes by
    // time, not by how fast the page takes the moves.
    const smooth = await page.evaluate(() => {
      const layer = window.TypeRPhotoshop.ops.newLayer("Smoothed");
      document.getElementById("stage").focus();
      return layer.id;
    });
    await page.keyboard.press("0");
    await page.evaluate(() => { window.TypeRPhotoshop.app.brush.size = Math.max(4, Math.round(window.TypeRPhotoshop.app.doc.width / 100)); });
    const y2 = Math.round(H * 0.6);
    const zigzag = [];
    for (let i = 0; i <= 24; i++) zigzag.push([W * (0.15 + (0.7 * i) / 24), y2 + (i % 2 ? 1 : -1) * H * 0.03]);
    zigzag[24][1] = y2;
    const reach = Math.round(H * 0.06);
    const zig = async (pointerType) => {
      const cdp = await page.context().newCDPSession(page);
      const on = await screen(zigzag);
      let time = await page.evaluate(() => performance.timeOrigin + performance.now());
      const send = (type, [x, y], buttons) => cdp.send("Input.dispatchMouseEvent", Object.assign({ type, x, y, button: "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1, pointerType, timestamp: (time += 8) / 1000 }, pointerType === "pen" ? { force: 0.6 } : {}));
      await send("mousePressed", on[0], 1);
      for (let k = 1; k < on.length; k++) {
        for (let i = 1; i <= 3; i++) await send("mouseMoved", [on[k - 1][0] + ((on[k][0] - on[k - 1][0]) * i) / 3, on[k - 1][1] + ((on[k][1] - on[k - 1][1]) * i) / 3], 1);
      }
      await send("mouseReleased", on[on.length - 1], 0);
      await cdp.detach();
      const drawn = await wander(smooth, y2, W * 0.25, W * 0.75, reach, zigzag[24]);
      return Object.assign(drawn, { kind: await page.evaluate(() => window.TypeRPhotoshop.app.doc.history[window.TypeRPhotoshop.app.doc.historyIndex].name) });
    };
    let raw = null;
    let steadied = null;
    let pen = null;
    let smoothing = null;
    try {
      raw = await zig("mouse");
      await page.evaluate(() => window.TypeRPhotoshop.ops.undo());
      await page.fill("#paint-smoothing", "60");
      await page.press("#paint-smoothing", "Enter");
      smoothing = await field("paint-smoothing");
      steadied = await zig("mouse");
      // With a pen, at 50 %
      await page.evaluate(() => {
        window.TypeRPhotoshop.ops.undo();
        document.getElementById("stage").focus();
      });
      await page.keyboard.press("5");
      pen = await zig("pen");
    } catch (error) {
      pen = Object.assign({}, pen, { error: String(error).slice(0, 160) });
    }
    step("Brush with 60 % Smoothing: a zig-zag comes out smoother, and the stroke still ends where it was let go", Boolean(raw && steadied) && smoothing === 60 && raw.wander > 10 && steadied.wander >= 0 && steadied.wander < raw.wander * 0.4 && steadied.end > 200, JSON.stringify({ smoothing, raw, steadied }));
    step("Brush with a pen: 50 % Opacity and 60 % Smoothing as with the mouse, ending where the pen was lifted", Boolean(pen && steadied && pen.kind === "Brush") && Math.abs(pen.wander - steadied.wander) < 1 && Math.abs(pen.end - 128) <= 6, JSON.stringify(pen));
    await page.evaluate((index) => {
      while (window.TypeRPhotoshop.app.doc.historyIndex > index) window.TypeRPhotoshop.ops.undo();
      window.TypeRApp.setTool("move");
    }, start);
  }

  /* --------------------------- Free Transform: Cmd + a side skews -------------------------- */
  {
    const start = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    const command = process.platform === "darwin" ? "Meta" : "Control";
    const id = await page.evaluate(() => {
      const { ops, app } = window.TypeRPhotoshop;
      window.TypeRApp.setTool("move");
      const layer = ops.newText(Math.round(app.doc.width / 2), Math.round(app.doc.height / 3), "Skew me");
      ops.setTextStyle([layer.id], { size: Math.max(24, Math.round(app.doc.height / 20)) });
      window.TypeRApp.fitView();
      document.getElementById("stage").focus();
      return layer.id;
    });
    const handles = () => page.evaluate(() => Array.from(document.querySelectorAll("#handles rect.handle")).map((rect) => { const b = rect.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }));
    await page.keyboard.press(`${command}+T`);
    await page.waitForFunction(() => document.querySelectorAll("#handles rect.handle").length === 8, null, { timeout: 5000 }).catch(() => {});
    const top = (await handles())[1];
    await page.keyboard.down(command);
    await page.mouse.move(top[0], top[1]);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(top[0] + 6 * i, top[1]);
    const hud = await page.evaluate(() => document.getElementById("hud").textContent);
    await page.mouse.up();
    await page.keyboard.up(command);
    const shown = await page.evaluate(() => Array.from(document.querySelectorAll("#options input")).map((input) => Number(input.value)));
    await page.keyboard.press("Enter");
    const skewed = await page.evaluate((id) => {
      const { app, ops, turnedFrame } = window.TypeRPhotoshop;
      const layer = app.doc.state.layers.find((one) => one.id === id);
      const frame = turnedFrame(layer, app.doc);
      const hit = ops.hitLayer(frame.center[0], frame.center[1]);
      // In the corner the parallelogram leaves out of the square around it: not the text
      const [a, , , d] = frame.corners;
      const off = ops.hitLayer(Math.min(a[0], d[0]) + 2, Math.min(a[1], d[1]) + 2);
      return { spin: layer.spin, hit: Boolean(hit && hit.id === id), off: Boolean(off && off.id === id), history: app.doc.history[app.doc.historyIndex].name };
    }, id);
    // Free Transform again starts on its own sides: a parallelogram, from 100 % and no skew
    await page.evaluate(() => document.getElementById("stage").focus());
    await page.keyboard.press(`${command}+T`);
    await page.waitForFunction(() => document.querySelectorAll("#handles rect.handle").length === 8 && document.querySelector("#handles .transform-frame"), null, { timeout: 5000 }).catch(() => {});
    const again = await handles();
    const slanted = again.length === 8 && Math.abs(again[0][0] - again[6][0]) > 5;
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.TypeRPhotoshop.ops.undo());
    const undone = await page.evaluate((id) => window.TypeRPhotoshop.app.doc.state.layers.find((one) => one.id === id).spin || null, id);
    const sheared = Boolean(skewed.spin) && Math.abs(skewed.spin[1]) < 1e-9 && skewed.spin[2] < -0.1;
    step("Free Transform: Cmd + the top side skews the text, which stays a text, skewed, picked inside its own frame, undone in one step", /°$/.test(hud) && shown.some((value) => value < -5) && sheared && skewed.hit && !skewed.off && skewed.history === "Free Transform" && slanted && !undone, JSON.stringify({ hud, spin: skewed.spin, hit: skewed.hit, off: skewed.off, slanted, undone }));

    // The same text, turned with one finger. Send touches through Chromium like a real slider drag.
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    const tap = async (target) => {
      const { x, y, width, height } = await target.boundingBox();
      await touch("touchStart", { x: x + width / 2, y: y + height / 2 });
      await touch("touchEnd");
    };
    const previous = await page.evaluate(() => {
      const wish = localStorage.getItem("typer.web.interface");
      window.TypeRShell.prefer("touch");
      return wish;
    });
    try {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      const rotate = await page.evaluate(() => window.TypeRApp.T("Rotate"));
      const button = page.locator(".tctx").getByRole("button", { name: rotate, exact: true });
      await button.waitFor({ timeout: 5000 });
      await tap(button);
      const slider = page.locator("#options input[type=range]");
      await slider.waitFor({ timeout: 5000 });
      const { x, y, width, height } = await slider.boundingBox();
      await touch("touchStart", { x: x + width / 2, y: y + height / 2 });
      await touch("touchMove", { x: x + width * 0.7, y: y + height / 2 });
      await touch("touchEnd");
      const degrees = Number(await slider.inputValue());
      await tap(page.locator("#options .btn--main"));
      const angle = () => page.evaluate((id) => {
        const { app, turnOf } = window.TypeRPhotoshop;
        return turnOf(app.doc.state.layers.find((layer) => layer.id === id)) * 180 / Math.PI;
      }, id);
      const turned = await angle();
      await page.evaluate(() => window.TypeRPhotoshop.ops.undo());
      step("Free Transform: a finger turns the text and one undo restores it", degrees > 0 && Math.abs(turned - degrees) < 0.01 && await angle() === 0);
    } finally {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await cdp.detach();
      await page.evaluate((wish) => {
        window.TypeRShell.prefer(wish || "desktop");
        if (!wish) localStorage.removeItem("typer.web.interface");
      }, previous);
    }
    await page.evaluate((index) => {
      while (window.TypeRPhotoshop.app.doc.historyIndex > index) window.TypeRPhotoshop.ops.undo();
    }, start);
  }

  /* ------------------- Layer Style from the fx button, Filter > Gaussian Blur ------------------- */
  {
    const start = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    const id = await page.evaluate(() => {
      const { ops, app } = window.TypeRPhotoshop;
      app.fg = { r: 30, g: 30, b: 30 };
      const layer = ops.newText(Math.round(app.doc.width / 2), Math.round(app.doc.height / 3), "Blur me");
      return layer.id;
    });
    await page.click("#layers-foot .layers__fxbtn");
    await page.click(`.menu__list--context .menu__item:has-text("${await page.evaluate(() => window.TypeRApp.T("Drop Shadow…"))}")`);
    await page.waitForSelector("dialog.fxdlg[open]");
    const pane = await page.evaluate(() => ({ current: document.querySelector(".fxdlg__item.is-current").dataset.fx, on: document.querySelector('.fxdlg__item[data-fx="dropShadow"] .fxdlg__switch').checked }));
    await page.click(`dialog.fxdlg .modal__foot .btn:has-text("${await page.evaluate(() => window.TypeRApp.T("Cancel"))}")`);
    step("the Layers panel's fx button opens Layer Style on the effect picked, turned on", pane.current === "dropShadow" && pane.on, JSON.stringify(pane));
    // A pixel layer: Photoshop's Radius is the Gaussian's sigma, an edge becomes its curve
    const blurred = await page.evaluate(() => {
      const { ops, app } = window.TypeRPhotoshop;
      const canvas = document.createElement("canvas");
      canvas.width = app.doc.width;
      canvas.height = app.doc.height;
      canvas.getContext("2d").fillRect(0, 0, Math.round(app.doc.width / 2), app.doc.height);
      ops.newLayer("Edge", undefined, { bitmap: canvas });
      ops.gaussianBlur(8);
      const layer = app.doc.state.layers.find((one) => one.name === "Edge");
      const y = Math.round(app.doc.height / 2);
      const x0 = Math.round(app.doc.width / 2);
      const alpha = (dx) => layer.bitmap.getContext("2d").getImageData(x0 + dx - layer.left, y - layer.top, 1, 1).data[3];
      return { history: app.doc.history[app.doc.historyIndex].name, alpha: [-8, -1, 0, 8].map(alpha) };
    });
    // The normal curve at the pixels' centres, 7.5 and 0.5 px either side of the edge: 211, 134, 121, 37
    step("Filter > Gaussian Blur blurs a pixel layer by a true Gaussian of that radius, in one step", blurred.history === "Gaussian Blur" && [211, 134, 121, 37].every((want, i) => Math.abs(blurred.alpha[i] - want) <= 2), JSON.stringify(blurred));
    // A text stays a text, the same blur back from its PSD
    const text = await page.evaluate(async (id) => {
      const { ops, app } = window.TypeRPhotoshop;
      ops.blurText([id], 3);
      const layer = app.doc.state.layers.find((one) => one.id === id);
      const read = await window.TypeRPSD.read(await window.TypeRPSD.write(app.doc, "blur.psd"), "blur.psd");
      const back = read.layers.find((one) => one.kind === "text" && one.name === layer.name);
      return { kind: layer.kind, radius: ops.textBlur(layer), back: back ? ops.textBlur(back) : null, knockout: back && back.effects.dropShadow.knockout };
    }, id);
    step("Gaussian Blur on a text keeps it editable, and its PSD keeps the blur for Photoshop", text.kind === "text" && text.radius > 2.5 && text.back === text.radius && text.knockout === false, JSON.stringify(text));
    await page.evaluate((index) => {
      while (window.TypeRPhotoshop.app.doc.historyIndex > index) window.TypeRPhotoshop.ops.undo();
    }, start);
  }

  /* ------------------- Image > Brightness/Contrast, through its dialog ------------------- */
  {
    const start = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    // The curves the page should get: the app's own (scripts/test-brightness-contrast.js)
    const source = fs.readFileSync(path.join(REPO, "web", "app.js"), "utf8");
    const curves = source.slice(source.indexOf("  /* ---- Image > Brightness/Contrast"), source.indexOf("  // Use Legacy stays as it was last applied"));
    const table = require("vm").runInNewContext(`${curves}; brightnessContrastTable`);
    const SAMPLES = [0, 40, 64, 100, 128, 192, 215, 240, 255];
    // A ramp from black to white, a pixel layer of its own
    await page.evaluate(() => {
      const { ops } = window.TypeRPhotoshop;
      ops.deselect();
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 24;
      const ctx = canvas.getContext("2d");
      for (let v = 0; v < 256; v++) {
        ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
        ctx.fillRect(v, 0, 1, 24);
      }
      ops.newLayer("Ramp", undefined, { bitmap: canvas, left: 0, top: 0 });
    });
    const made = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    const ramp = (samples) => page.evaluate((samples) => {
      const { app } = window.TypeRPhotoshop;
      const layer = app.doc.state.layers.find((one) => one.name === "Ramp");
      const ctx = layer.bitmap.getContext("2d");
      return { values: samples.map((v) => ctx.getImageData(v - (layer.left || 0), 12 - (layer.top || 0), 1, 1).data[0]), history: app.doc.history[app.doc.historyIndex].name, preview: Boolean(app.doc.preview) };
    }, samples);
    const menu = (top, label) => page.evaluate(([top, label]) => {
      const App = window.TypeRApp;
      const item = App.MENUS.find(([name]) => name === top)[1].find((one) => one && one.label === label);
      App.renderMenusState();
      item.row.click();
    }, [top, label]);
    const open = async () => {
      await menu("Image", "Brightness/Contrast…");
      await page.waitForSelector("#modal[open] .bc-props");
      return page.$$("#modal[open] .bc-props input[type=number]");
    };
    let fields = await open();
    await fields[0].fill("40");
    await fields[1].fill("30");
    await page.waitForFunction(() => Boolean(window.TypeRPhotoshop.app.doc.preview), null, { timeout: 5000 }).catch(() => {});
    const previewed = await ramp(SAMPLES);
    await page.click("#modal[open] .modal__foot .btn--main");
    const modern = await ramp(SAMPLES);
    const want = table({ brightness: 40, contrast: 30 });
    step("Image > Brightness/Contrast: the preview shows on the page first; OK keeps black and white, lifts the tones between, in one step", previewed.preview && previewed.values.every((v, i) => v === SAMPLES[i]) && !modern.preview && modern.history === "Brightness/Contrast" && modern.values[0] === 0 && modern.values[SAMPLES.length - 1] === 255 && modern.values.every((v, i) => v === want[SAMPLES[i]] && (i === 0 || i === SAMPLES.length - 1 || v > SAMPLES[i])), JSON.stringify({ previewed, modern, want: SAMPLES.map((v) => want[v]) }));
    // Use Legacy: every value moved as much, what passes white is lost; cancelled, nothing at all
    await page.evaluate(() => window.TypeRPhotoshop.ops.undo());
    fields = await open();
    await page.click("#modal[open] .bc-props__line input[type=checkbox]");
    await fields[0].fill("40");
    await page.click("#modal[open] .modal__foot .btn--main");
    const legacy = await ramp(SAMPLES);
    const before = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    fields = await open();
    const kept = await page.evaluate(() => document.querySelector("#modal[open] .bc-props__line input[type=checkbox]").checked);
    await fields[0].fill("-60");
    await page.keyboard.press("Escape");
    const cancelled = await ramp(SAMPLES);
    const after = await page.evaluate(() => window.TypeRPhotoshop.app.doc.historyIndex);
    step("Brightness/Contrast with Use Legacy adds to every value and clips at white, Use Legacy is kept for next time, Cancel changes nothing", JSON.stringify(legacy.values) === JSON.stringify([40, 80, 104, 140, 168, 232, 255, 255, 255]) && legacy.history === "Brightness/Contrast" && kept && JSON.stringify(cancelled.values) === JSON.stringify(legacy.values) && !cancelled.preview && after === before, JSON.stringify({ legacy, kept, cancelled, steps: after - before }));
    // A selection: only what is in it changes
    await page.evaluate(() => {
      const { ops } = window.TypeRPhotoshop;
      ops.undo();
      ops.rectangle(0, 0, 128, 24);
    });
    fields = await open();
    await page.click("#modal[open] .bc-props__line input[type=checkbox]");
    await fields[0].fill("-50");
    await page.click("#modal[open] .modal__foot .btn--main");
    const selected = await ramp(SAMPLES);
    const down = table({ brightness: -50 });
    step("Brightness/Contrast on a selection changes only what is selected", SAMPLES.every((v, i) => selected.values[i] === (v < 128 ? down[v] : v)) && selected.values[3] < 100, JSON.stringify({ selected: selected.values, want: SAMPLES.map((v) => (v < 128 ? down[v] : v)) }));
    // An action records it as Photoshop's step, and plays it back to the same pixels
    await page.evaluate((index) => {
      const A = window.TypeRActions;
      const ATN = window.TypeRATN;
      while (window.TypeRPhotoshop.app.doc.historyIndex > index) window.TypeRPhotoshop.ops.undo();
      const [set] = A.loadBytes(ATN.write(ATN.file("E2E Brightness", [ATN.action("Clean-up", [])])), "E2E Brightness.atn");
      A.startRecording(set.actions[0]);
    }, made);
    fields = await open();
    await fields[0].fill("25");
    await fields[1].fill("10");
    await page.click("#modal[open] .modal__foot .btn--main");
    const byHand = await ramp(SAMPLES);
    const played = await page.evaluate(async (index) => {
      const A = window.TypeRActions;
      const ATN = window.TypeRATN;
      const { app, ops } = window.TypeRPhotoshop;
      A.stopRecording();
      const set = A.sets.find((one) => one.name === "E2E Brightness");
      const action = set.actions[0];
      const steps = action.items.map((item) => ({ event: item.event, values: ["Brgh", "Cntr", "useLegacy"].map((key) => ATN.value(ATN.get(item.descriptor, key))), playable: A.playable(item) }));
      while (app.doc.historyIndex > index) ops.undo();
      await A.playAction(action);
      const grew = app.doc.historyIndex - index;
      A.sets.splice(A.sets.indexOf(set), 1);
      A.refresh();
      return { steps, grew };
    }, made);
    const replayed = await ramp(SAMPLES);
    step("an action records Brightness/Contrast as Photoshop's step, and plays it to the same pixels", JSON.stringify(played.steps) === JSON.stringify([{ event: "brightnessEvent", values: [25, 10, false], playable: true }]) && played.grew === 1 && JSON.stringify(replayed.values) === JSON.stringify(byHand.values) && byHand.history === "Brightness/Contrast", JSON.stringify({ played, byHand: byHand.values, replayed: replayed.values }));
    await page.evaluate((index) => {
      while (window.TypeRPhotoshop.app.doc.historyIndex > index) window.TypeRPhotoshop.ops.undo();
    }, start);
  }

  /* ------------------- Actions: recorded through the menus, played, saved as .atn ------------------ */
  {
    const front = await page.evaluate(() => window.TypeRPhotoshop.app.doc && window.TypeRPhotoshop.app.doc.id);
    // Two pages of the same picture, the test's own: closed at the end
    const pages = await page.evaluate(async () => {
      const { ops } = window.TypeRPhotoshop;
      const ids = [];
      for (const name of ["actions A.png", "actions B.png"]) {
        const canvas = document.createElement("canvas");
        canvas.width = 300;
        canvas.height = 200;
        const ctx = canvas.getContext("2d");
        const gradient = ctx.createLinearGradient(0, 0, 300, 200);
        gradient.addColorStop(0, "#e0d8c8");
        gradient.addColorStop(1, "#303840");
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, 300, 200);
        ctx.fillStyle = "#111";
        ctx.fillRect(60, 40, 80, 60);
        ids.push((await ops.loadImage(canvas.toDataURL("image/png"), name)).id);
      }
      return ids;
    });
    // As the system's menu bar runs a command (desktop.js): through the page's own menu row
    const menu = (top, label) => page.evaluate(([top, label]) => {
      const App = window.TypeRApp;
      const item = App.MENUS.find(([name]) => name === top)[1].flatMap((one) => (one && one.submenu ? [one, ...one.submenu] : [one])).find((one) => one && one.label === label);
      App.renderMenusState();
      item.row.click();
    }, [top, label]);
    await page.evaluate((id) => window.TypeRApp.switchDoc(window.TypeRPhotoshop.app.docs.find((doc) => doc.id === id)), pages[0]);
    await menu("Window", "Actions");
    const shown = await page.evaluate(() => window.TypeRWorkspace.isVisible("actions") && !document.getElementById("pane-actions").hidden);
    // New Set, New Action (it records), then Levels, Gaussian Blur and Select All as a user does them
    await page.click(".actions__newSet");
    await page.fill("#modal[open] input[type=text]", "E2E Actions");
    await page.click("#modal[open] .modal__foot .btn--main");
    await page.click(".actions__newAction");
    await page.fill("#modal[open] input[type=text]", "Clean-up");
    await page.click("#modal[open] .modal__foot .btn--main");
    const recording = await page.evaluate(() => window.TypeRActions.recording && !document.querySelector(".status__actions").hidden);
    await menu("Image", "Levels…");
    const levels = await page.$$(".levels__values input");
    await levels[0].fill("20");
    await levels[2].fill("230");
    await page.click("#modal[open] .modal__foot .btn--main");
    await menu("Filter", "Gaussian Blur…");
    await page.fill(".blur-props input[type=number]", "1.5");
    await page.click("#modal[open] .modal__foot .btn--main");
    // A dialog cancelled records nothing
    await menu("Image", "Canvas Size…");
    await page.click("#modal[open] .modal__foot .btn:not(.btn--main)");
    await page.evaluate(() => document.getElementById("stage").focus());
    await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+A`);
    await page.click(".actions__stop");
    const recorded = await page.evaluate(() => {
      const A = window.TypeRActions;
      const set = A.sets.find((one) => one.name === "E2E Actions");
      const { app } = window.TypeRPhotoshop;
      const c = window.TypeRApp.flattened(app.doc, "#fff");
      return { events: set.actions[0].items.map((item) => item.event), pixels: Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data.filter((v, i) => i % 97 === 0)) };
    });
    // Played on the second page: the same pixels as by hand, each step a step of its history
    const played = await page.evaluate(async (id) => {
      const A = window.TypeRActions;
      const { app, ops } = window.TypeRPhotoshop;
      window.TypeRApp.switchDoc(app.docs.find((doc) => doc.id === id));
      const start = app.doc.historyIndex;
      const action = A.sets.find((one) => one.name === "E2E Actions").actions[0];
      await A.playAction(action);
      const c = window.TypeRApp.flattened(app.doc, "#fff");
      const pixels = Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data.filter((v, i) => i % 97 === 0));
      const steps = app.doc.historyIndex - start;
      while (app.doc.historyIndex > start) ops.undo();
      return { pixels, steps, back: app.doc.historyIndex === start };
    }, pages[1]);
    const same = recorded.pixels.length === played.pixels.length && recorded.pixels.every((v, i) => v === played.pixels[i]);
    step("Actions (Window, Alt+F9): New Action records Levels, Gaussian Blur and Select All from the menus and keys, not a dialog cancelled; played on another page it gives the same pixels, step by step, undone", shown && recording && recorded.events.join() === "levels,gaussianBlur,set" && same && played.steps === 3 && played.back, JSON.stringify({ shown, recording, events: recorded.events, same, steps: played.steps }));
    // Saved as .atn and loaded back: the same bytes; a step Studio can't play is kept, greyed,
    // and skipped on several pages with one summary
    const files = await page.evaluate(async () => {
      const A = window.TypeRActions;
      const ATN = window.TypeRATN;
      const { app } = window.TypeRPhotoshop;
      const set = A.sets.find((one) => one.name === "E2E Actions");
      const bytes = A.atnBytes(set);
      const [back] = A.loadBytes(bytes, "E2E Actions.atn");
      const again = A.atnBytes(back);
      const mixed = ATN.action("Mixed", [ATN.make.desaturate(), ATN.make.makeLayer({ name: "E2E layer" }), ATN.make.deleteLayer()], { expanded: true });
      set.actions.push(mixed);
      A.choose({ action: mixed });
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const greyed = document.querySelectorAll(".actions__row--step.is-unsupported").length;
      const docs = app.docs.filter((doc) => /^actions [AB]\.png$/.test(doc.name));
      const starts = docs.map((doc) => doc.historyIndex);
      const report = await A.playOnPages(mixed, docs);
      const grew = docs.map((doc, i) => doc.historyIndex - starts[i]);
      return { identical: bytes.length === again.length && bytes.every((v, i) => v === again[i]), greyed, done: report.done, skipped: report.summary.skipped.length, grew, modal: document.getElementById("modal").open };
    });
    step("Actions: Save Actions gives back the bytes loaded; a step Studio can't play is greyed and skipped on all open pages, with no question and one summary", files.identical && files.greyed >= 1 && files.done === 2 && files.skipped === 2 && files.grew.every((n) => n === 2) && !files.modal, JSON.stringify(files));
    // Photoshop's own preset actions, where Photoshop is installed: they load, and saved untouched
    // give their bytes back; Rotate 90 CW plays
    const presets = ["/Applications/Adobe Photoshop 2026/Presets/Actions/Commands.atn", "C:\\Program Files\\Adobe\\Adobe Photoshop 2026\\Presets\\Actions\\Commands.atn"].find((file) => fs.existsSync(file));
    if (presets) {
      const preset = await page.evaluate(async (bytes) => {
        const A = window.TypeRActions;
        const { app } = window.TypeRPhotoshop;
        const [set] = A.loadBytes(new Uint8Array(bytes), "Commands.atn");
        const out = A.atnBytes(set);
        const steps = set.actions.flatMap((action) => action.items);
        const rotate = set.actions.find((action) => /Rotate 90 CW/.test(action.name));
        const start = app.doc.historyIndex;
        await A.playAction(rotate);
        const turned = app.doc.history[app.doc.historyIndex].name;
        while (app.doc.historyIndex > start) window.TypeRPhotoshop.ops.undo();
        A.sets.splice(A.sets.indexOf(set), 1);
        return { identical: out.length === bytes.length && out.every((v, i) => v === bytes[i]), steps: steps.length, playable: steps.filter(A.playable).length, turned };
      }, Array.from(fs.readFileSync(presets)));
      step("Actions: Photoshop's Commands.atn loads, comes back byte for byte, and its Rotate 90 CW plays", preset.identical && preset.playable > 0 && /Rotate|Free Transform/.test(preset.turned), JSON.stringify(preset));
    }
    // Kept for the next visit, then the test's own set and pages go
    const kept = await page.evaluate(async (front) => {
      const A = window.TypeRActions;
      const { app, ops } = window.TypeRPhotoshop;
      await new Promise((resolve) => setTimeout(resolve, 300));
      const stored = JSON.parse(localStorage.getItem("typer.web.actions"));
      const found = stored.sets.some((set) => set.name === "E2E Actions");
      for (let at = A.sets.length - 1; at >= 0; at--) if (A.sets[at].name === "E2E Actions") A.sets.splice(at, 1);
      A.choose({});
      A.refresh();
      app.docs.filter((doc) => /^actions [AB]\.png$/.test(doc.name)).forEach((doc) => ops.closeDoc(doc));
      const back = app.docs.find((doc) => doc.id === front);
      if (back) window.TypeRApp.switchDoc(back);
      window.TypeRWorkspace.setVisible("actions", false);
      return found;
    }, front);
    step("Actions: the sets are kept where the app keeps its presets", kept);
  }

  /* ------------------- what users reported: groups, SFX, sizes, typing, styles ------------------- */
  {
    const M = process.platform === "darwin" ? "Meta" : "Control";
    const front = await page.evaluate(() => window.TypeRPhotoshop.app.doc && window.TypeRPhotoshop.app.doc.id);
    const toolBefore = await page.evaluate(() => window.TypeRPhotoshop.app.tool);
    // The test's own pages, white, closed at the end
    const newPage = (name, width, height, resolution) => page.evaluate(async ([name, width, height, resolution]) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
      const doc = await window.TypeRPhotoshop.ops.loadImage(canvas.toDataURL("image/png"), name, undefined, undefined, resolution);
      window.TypeRApp.fitView();
      return doc.resolution;
    }, [name, width, height, resolution]);
    const menu = (top, label) => page.evaluate(([top, label]) => {
      const App = window.TypeRApp;
      const item = App.MENUS.find(([name]) => name === top)[1].flatMap((one) => (one && one.submenu ? [one, ...one.submenu] : [one])).find((one) => one && one.label === label);
      App.renderMenusState();
      item.row.click();
    }, [top, label]);
    // Where a layer's middle is on the screen
    const screenOf = (id) => page.evaluate((layerId) => {
      const PS = window.TypeRPhotoshop;
      const box = PS.boxOf(PS.app.doc.state.layers.find((layer) => layer.id === layerId), PS.app.doc);
      const rect = document.getElementById("stage").getBoundingClientRect();
      const view = PS.app.doc.view;
      return { x: rect.left + view.x + box.xMid * view.zoom, y: rect.top + view.y + box.yMid * view.zoom, page: box.xMid };
    }, id);
    await newPage("reported.png", 900, 1300);
    await wait(300);

    // A group is duplicated with all it holds (Cmd+J)
    const twin = await page.evaluate(() => {
      const { ops, app } = window.TypeRPhotoshop;
      const start = app.doc.historyIndex;
      const pixels = ops.newLayer("In the group");
      const text = ops.newText(200, 200, "In the group too");
      ops.selectLayer(pixels.id);
      ops.selectLayer(text.id, true);
      const group = ops.groupLayers("Pair");
      const before = app.doc.state.layers.length;
      ops.selectLayer(group.id);
      ops.duplicateLayers();
      const layers = app.doc.state.layers;
      const copy = layers.find((layer) => layer.kind === "group" && layer.name === "Pair copy");
      const out = { grew: layers.length - before, inCopy: copy ? layers.filter((layer) => layer.group === copy.id).length : 0, inFirst: layers.filter((layer) => layer.group === group.id).length, active: Boolean(copy) && app.doc.state.activeIds.join() === String(copy.id) };
      while (app.doc.historyIndex > start) ops.undo();
      return out;
    });
    step("Duplicate Layer (Cmd+J) copies a group with all it holds", twin.grew === 3 && twin.inCopy === 2 && twin.inFirst === 2 && twin.active, JSON.stringify(twin));

    // Smart Paste: each text has the type its own style asks for, else the setting
    const kinds = await page.evaluate(() => {
      const { ops, app, host } = window.TypeRPhotoshop;
      const start = app.doc.historyIndex;
      const model = ops.newText(200, 200, "Model");
      const params = JSON.parse(JSON.stringify(model.params));
      ops.undo();
      const session = (name, pointText) => ({ plan: { selectionBounds: { left: 100, top: 100, right: 400, bottom: 400 } }, text: { params, stroke: null }, layerName: name, pointText });
      const sessions = [session("Own paragraph", false), session("Own point", true), session("Setting", undefined)];
      const reply = JSON.parse(host.smartPasteCommit({ documentId: app.doc.id, pointText: false, sessions }));
      const typeOf = (id) => app.doc.state.layers.find((layer) => layer.id === id).params.layerText.textShape[0].textType;
      const out = (reply.layerIds || []).map(typeOf);
      while (app.doc.historyIndex > start) ops.undo();
      return out;
    });
    step("Smart Paste pastes each text as point or paragraph text from its own style, else from the setting", kinds.join() === "box,point,box", JSON.stringify(kinds));

    // An SFX saved in a PSD and opened again: changed, its letters are replaced, not doubled
    const sfx = await page.evaluate(async () => {
      const { ops, app } = window.TypeRPhotoshop;
      const S = window.TypeRSFX;
      const lettersOf = (doc) => {
        const group = doc.state.layers.find((layer) => layer.kind === "group" && layer.sfx);
        return group ? doc.state.layers.filter((layer) => layer.group === group.id && layer.kind === "text").length : -1;
      };
      await S.newSfx({ at: [400, 500], text: "BOOM" });
      const made = lettersOf(app.doc);
      const bytes = new Uint8Array(await window.TypeRPSD.write(app.doc, "reported sfx.psd"));
      await ops.openBlob(new File([bytes], "reported sfx.psd"), "reported sfx.psd");
      await new Promise((resolve) => setTimeout(resolve, 300));
      const group = app.doc.state.layers.find((layer) => layer.kind === "group" && layer.sfx);
      if (!group) return { made, opened: -1 };
      const opened = lettersOf(app.doc);
      ops.selectLayer(group.id);
      S.edit((recipe) => { recipe.origin = [recipe.origin[0] + 60, recipe.origin[1] + 40]; }, null, "SFX");
      const moved = lettersOf(app.doc);
      S.edit((recipe) => { recipe.chaos = 80; }, null, "SFX");
      return { made, opened, moved, changed: lettersOf(app.doc) };
    });
    step("an SFX opened again from its PSD keeps one layer a letter when it is moved or changed", sfx.made === 4 && sfx.opened === 4 && sfx.moved === 4 && sfx.changed === 4, JSON.stringify(sfx));
    await page.evaluate(() => {
      const { app } = window.TypeRPhotoshop;
      window.TypeRApp.switchDoc(app.docs.find((doc) => doc.name === "reported.png"));
    });

    // The wheel and a drag on Size go by whole numbers, from a size that isn't one
    const texts = await page.evaluate(() => {
      const { ops, app } = window.TypeRPhotoshop;
      window.TypeRApp.setTool("move");
      // Above the page's own layer, not in the SFX's folder
      ops.selectLayer(app.doc.state.layers[0].id);
      const first = ops.newText(450, 300, "First text here");
      const second = ops.newText(450, 800, "Second text here");
      ops.setTextStyle([first.id, second.id], { size: 32.55 });
      ops.selectLayer(first.id);
      document.getElementById("stage").focus();
      return [first.id, second.id];
    });
    const sizeOf = (id) => page.evaluate((layerId) => {
      const style = window.TypeRPhotoshop.app.doc.state.layers.find((layer) => layer.id === layerId).params.layerText.textStyleRange[0].textStyle;
      return style.impliedFontSize || style.size;
    }, id);
    const overSize = async () => {
      await wait(200);
      const box = await (await page.$(".obar .combo input[type=number]")).boundingBox();
      await page.mouse.move(box.x + 10, box.y + box.height / 2);
    };
    await overSize();
    await page.mouse.wheel(0, -100);
    await wait(200);
    const wheeledUp = await sizeOf(texts[0]);
    await page.evaluate((id) => window.TypeRPhotoshop.ops.setTextStyle([id], { size: 32.55 }), texts[0]);
    await overSize();
    await page.mouse.wheel(0, 100);
    await wait(200);
    const wheeledDown = await sizeOf(texts[0]);
    await page.evaluate((id) => window.TypeRPhotoshop.ops.setTextStyle([id], { size: 32.55 }), texts[0]);
    await wait(200);
    const name = await (await page.$(".obar .scrub")).boundingBox();
    await page.mouse.move(name.x + name.width / 2, name.y + name.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(name.x + name.width / 2 + i, name.y + name.height / 2);
    await page.mouse.up();
    await wait(300);
    const dragged = await sizeOf(texts[0]);
    step("the wheel and a drag on a text's Size land on whole numbers: 32.55 goes to 33, 32, then 40", wheeledUp === 33 && wheeledDown === 32 && dragged === 40, JSON.stringify({ wheeledUp, wheeledDown, dragged }));

    // Two texts selected: the Type tool's click in one keeps only that one
    await page.evaluate((ids) => {
      const { ops } = window.TypeRPhotoshop;
      ops.selectLayer(ids[0]);
      ops.selectLayer(ids[1], true);
      window.TypeRApp.setTool("text");
    }, texts);
    const second = await screenOf(texts[1]);
    await page.mouse.click(second.x, second.y);
    await wait(200);
    const clicked = await page.evaluate(() => ({ active: window.TypeRPhotoshop.app.doc.state.activeIds.slice(), editing: window.TypeRApp.isEditing() }));
    step("with two texts selected, the Type tool's click in one selects it alone", clicked.active.join() === String(texts[1]) && clicked.editing, JSON.stringify(clicked));

    // While typing, Cmd or Ctrl + drag inside the text moves it, and the typing goes on
    await page.keyboard.down(M);
    await page.mouse.move(second.x, second.y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(second.x + 6 * i, second.y + 3 * i);
    await page.mouse.up();
    await wait(200);
    const carried = await screenOf(texts[1]);
    await page.mouse.click(carried.x, carried.y);
    await page.keyboard.up(M);
    await wait(200);
    const typing = await page.evaluate((id) => ({ editing: window.TypeRApp.isEditing(), turned: Boolean(window.TypeRPhotoshop.app.doc.state.layers.find((layer) => layer.id === id).rotated) }), texts[1]);
    step("while typing, Cmd (Ctrl) + drag inside the text moves it without turning it, and the typing goes on", Math.abs(carried.x - second.x - 60) < 4 && Math.abs(carried.y - second.y - 30) < 4 && typing.editing && !typing.turned, JSON.stringify({ dx: carried.x - second.x, dy: carried.y - second.y, typing }));
    await page.keyboard.press("Escape");
    await wait(200);

    // A style given with a click leaves the arrows to the layer, and replaces a stroke of its colour
    const styled = await page.evaluate((id) => {
      const { ops, app } = window.TypeRPhotoshop;
      window.TypeRApp.setTool("move");
      const style = window.TypeRStyles.styles.find((one) => one.stroke);
      ops.setLayers(app.doc.state.layers.map((layer) => (layer.id === id ? Object.assign({}, layer, { stroke: Object.assign(JSON.parse(JSON.stringify(style.stroke)), { size: style.stroke.size + 5 }) }) : layer)), "Stroke");
      ops.selectLayer(id);
      return { name: style.name, size: style.stroke.size };
    }, texts[0]);
    const stylesShown = await page.evaluate(() => window.TypeRWorkspace.isVisible("styles"));
    if (!stylesShown) await menu("Window", "Styles");
    await wait(300);
    const tile = await page.evaluate((name) => {
      const item = Array.from(document.querySelectorAll(".styles__item")).find((one) => one.title === name || one.getAttribute("aria-label") === name);
      if (!item) return null;
      item.scrollIntoView({ block: "nearest" });
      const box = item.getBoundingClientRect();
      return [box.left + box.width / 2, box.top + box.height / 2];
    }, styled.name);
    if (tile) await page.mouse.click(tile[0], tile[1]);
    await wait(300);
    const given = await page.evaluate((id) => {
      const layer = window.TypeRPhotoshop.app.doc.state.layers.find((one) => one.id === id);
      return { focus: document.activeElement && document.activeElement.id, stroke: layer.stroke && layer.stroke.size };
    }, texts[0]);
    const beforeArrow = await screenOf(texts[0]);
    await page.keyboard.press("ArrowRight");
    await wait(200);
    const afterArrow = await screenOf(texts[0]);
    step("a style clicked in the Styles panel replaces the layer's stroke and leaves the arrow keys to the layer", Boolean(tile) && given.focus === "stage" && given.stroke === styled.size && Math.abs(afterArrow.page - beforeArrow.page - 1) < 0.01, JSON.stringify({ given, moved: afterArrow.page - beforeArrow.page }));
    if (!stylesShown) await page.evaluate(() => window.TypeRWorkspace.setVisible("styles", false));

    // A style's colour written as unit floats, or out of range, is read as 0 to 255
    const colours = await page.evaluate(() => {
      const style = { textProps: { layerText: { textKey: "", textStyleRange: [{ from: 0, to: 1, textStyle: { fontPostScriptName: "WildjessNormal", fontName: "Wildjess", fontStyleName: "Normal", size: 20, color: { redFloat: 1.02, greenFloat: 0.5, blueFloat: -0.001 } } }], paragraphStyleRange: [{ from: 0, to: 1, paragraphStyle: {} }] } } };
      const params = window.TypeRPhotoshop.paramsFromStyle(style, "Hi", [{ text: "H", textStyle: { color: { red: 300, green: -4, blue: 12.5 } } }, { text: "i" }]);
      return params.layerText.textStyleRange.map((range) => range.textStyle.color);
    });
    step("a style's colour written as unit floats (redFloat…) or out of range is read as 0 to 255", colours.length === 2 && colours[0].red === 255 && colours[0].green === 0 && colours[0].blue === 12.5 && colours[1].red === 255 && colours[1].green === 127.5 && colours[1].blue === 0, JSON.stringify(colours));

    // The SFX bank: a name already taken keeps both, an SFX kept at 600 ppi covers the same
    // part of a page at 300 ppi, and removing one asks first
    const highRes = await newPage("reported 600.png", 1800, 2600, 600);
    await wait(300);
    const spanOf = () => page.evaluate(() => {
      const PS = window.TypeRPhotoshop;
      const group = PS.app.doc.state.layers.filter((layer) => layer.kind === "group" && layer.sfx).pop();
      const letters = PS.app.doc.state.layers.filter((layer) => layer.group === group.id && layer.kind === "text");
      const boxes = letters.map((layer) => PS.boxOf(layer, PS.app.doc));
      return { letters: letters.length, width: Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left)), height: Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top)), stroke: (letters[0].stroke && letters[0].stroke.size) || (group.stroke && group.stroke.size) || 0 };
    });
    await page.evaluate(async () => {
      const S = window.TypeRSFX;
      window.TypeRApp.setTool("sfx");
      await S.newSfx({ at: [900, 1200], line: [[500, 1200], [1300, 1200]], text: "BOOM" });
      S.edit((recipe) => {
        recipe.stroke.enabled = true;
        recipe.stroke.size = 12;
        recipe.chaos = 60;
        recipe.letters[1].o = { dx: 0, dy: -80 };
      }, null, "SFX");
    });
    await wait(300);
    const large = await spanOf();
    const keep = async () => {
      const kept = page.evaluate(() => window.TypeRSFX.keepInBank());
      await page.waitForSelector("#modal[open] input[type=text]", { timeout: 5000 });
      await page.fill("#modal[open] input[type=text]", "E2E Boom");
      await page.click("#modal[open] .modal__foot .btn--main");
      await kept;
      await wait(200);
    };
    await keep();
    await keep();
    const banked = () => page.evaluate(() => (JSON.parse(localStorage.getItem("typer.web.sfx.bank")) || []).filter((item) => /^E2E Boom/.test(item.name)).map((item) => [item.name, item.resolution]));
    const bank = await banked();
    step("the SFX bank keeps both SFX given the same name, the second as “E2E Boom 2”", bank.length === 2 && bank[0][0] === "E2E Boom" && bank[1][0] === "E2E Boom 2" && bank[0][1] === highRes, JSON.stringify(bank));
    await newPage("reported 300.png", 900, 1300, 300);
    await wait(300);
    await page.evaluate(() => window.TypeRApp.setTool("sfx"));
    await wait(300);
    await page.evaluate(() => document.querySelectorAll(".sfx__tab")[1].click());
    await wait(300);
    await page.evaluate(() => Array.from(document.querySelectorAll(".sfx__tile-pick")).find((one) => one.title === "E2E Boom").click());
    await wait(800);
    const small = await spanOf();
    step("an SFX kept in the bank on a page at 600 ppi covers the same part of a page at 300 ppi, its stroke too", small.letters === large.letters && Math.abs(small.width / large.width - 0.5) < 0.03 && Math.abs(small.height / large.height - 0.5) < 0.03 && Math.abs(small.stroke / large.stroke - 0.5) < 0.01, JSON.stringify({ large, small }));
    const remove = async (name, confirm) => {
      await page.evaluate((wanted) => Array.from(document.querySelectorAll(".sfx__tile")).find((one) => one.querySelector(".sfx__tile-pick").title === wanted).querySelector(".sfx__tile-x").click(), name);
      await page.waitForSelector("#modal[open] .modal__foot .btn--main", { timeout: 5000 });
      const asked = await page.evaluate(() => document.querySelector("#modal[open]").textContent);
      await page.click(confirm ? "#modal[open] .modal__foot .btn--main" : "#modal[open] .modal__foot .btn:not(.btn--main)");
      await wait(300);
      return asked;
    };
    const asked = await remove("E2E Boom 2", false);
    const afterCancel = (await banked()).length;
    await remove("E2E Boom 2", true);
    const afterRemove = (await banked()).map((item) => item[0]);
    step("removing an SFX from the bank asks first, and Cancel keeps it", asked.includes("E2E Boom 2") && afterCancel === 2 && afterRemove.join() === "E2E Boom", JSON.stringify({ afterCancel, afterRemove }));
    await remove("E2E Boom", true);

    // The SFX tool's font list: the font under the pointer shows on the SFX at once, only shown
    await newPage("reported fonts.png", 900, 1300);
    await wait(300);
    await page.evaluate(async () => {
      window.TypeRApp.setTool("sfx");
      await window.TypeRSFX.newSfx({ at: [450, 650], line: [[200, 650], [700, 650]], text: "BOOM" });
      // As if just saved: a font only shown doesn't make it changed
      const doc = window.TypeRPhotoshop.app.doc;
      doc.savedId = doc.history[doc.historyIndex].id;
    });
    await page.waitForSelector("#options .sfx__family", { timeout: 5000 });
    await wait(300);
    const sfxFonts = () => page.evaluate(() => {
      const PS = window.TypeRPhotoshop;
      const doc = PS.app.doc;
      const group = doc.state.layers.filter((layer) => layer.kind === "group" && layer.sfx).pop();
      const letters = doc.state.layers.filter((layer) => layer.group === group.id && layer.kind === "text");
      const fontOf = (layer) => layer.params.layerText.textStyleRange[0].textStyle.fontPostScriptName;
      const tried = doc.stylePreview && doc.stylePreview.state === doc.state ? doc.stylePreview.layers : null;
      return {
        font: group.sfx.font.ps,
        letters: Array.from(new Set(letters.map(fontOf))).join(),
        shown: tried ? Array.from(new Set(letters.map((layer) => fontOf(tried.get(layer.id) || layer)))).join() : null,
        steps: doc.history.length,
        at: doc.historyIndex,
        last: doc.history[doc.historyIndex].name,
        dirty: PS.isDirty(doc),
        menu: Boolean(document.querySelector(".font-menu")),
      };
    });
    const openSfxFonts = async () => {
      await page.click("#options .sfx__family");
      await page.waitForSelector(".font-menu .font-menu__item", { timeout: 5000 });
      // The list only holds the rows in view: scrolled to Wildjess
      await page.evaluate(async () => {
        const list = document.querySelector(".font-menu__list");
        const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const row = () => document.querySelector('.font-menu__item[data-family="Wildjess"]');
        for (let top = 0; !row() && top <= list.scrollHeight; top += list.clientHeight) {
          list.scrollTop = top;
          await frames();
        }
        if (row()) row().scrollIntoView({ block: "center" });
        await frames();
        await new Promise((resolve) => setTimeout(resolve, 150));
      });
    };
    const WILDJESS = '.font-menu__item[data-family="Wildjess"]';
    const shownIn = (font) => page.waitForFunction((wanted) => {
      const doc = window.TypeRPhotoshop.app.doc;
      const tried = doc.stylePreview && doc.stylePreview.state === doc.state ? doc.stylePreview.layers : null;
      if (wanted === null) return !tried;
      return Boolean(tried) && Array.from(tried.values()).every((layer) => layer.params.layerText.textStyleRange[0].textStyle.fontPostScriptName === wanted);
    }, font, { timeout: 5000 }).then(() => true, () => false);
    const atStart = await sfxFonts();
    // What the page is told to draw again while the font is only shown
    await page.evaluate(() => {
      window.__sfxRedrawn = [];
      window.__sfxStopRedrawn = window.TypeRPhotoshop.on((type, detail) => { if (type === "render") window.__sfxRedrawn.push(detail ? Object.assign({}, detail) : null); });
    });
    await openSfxFonts();
    await page.hover(WILDJESS);
    const hoverShown = await shownIn("WildjessNormal");
    const hovered = await sfxFonts();
    // Only the SFX's part of the page is drawn again, and it is what drawing the whole page gives
    const redrawn = await page.evaluate(() => {
      const PS = window.TypeRPhotoshop;
      const doc = PS.app.doc;
      const rect = window.__sfxRedrawn.find((item) => item && item.right > item.left) || null;
      const all = window.__sfxRedrawn.some((item) => item === null);
      const paint = (withTried, part) => {
        const canvas = document.createElement("canvas");
        canvas.width = doc.width;
        canvas.height = doc.height;
        const kept = doc.stylePreview;
        if (!withTried) doc.stylePreview = null;
        PS.paintDoc(doc, canvas.getContext("2d"), part ? { rect: part } : {});
        doc.stylePreview = kept;
        return canvas;
      };
      const whole = paint(true);
      const before = paint(false);
      if (rect) before.getContext("2d").drawImage(paint(true, rect), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top);
      const a = whole.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
      const b = before.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
      let differ = 0;
      for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) differ++;
      let changed = 0;
      const plain = paint(false).getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
      for (let i = 0; i < a.length; i += 4) if (a[i] !== plain[i] || a[i + 3] !== plain[i + 3]) changed++;
      return { all, part: rect ? Math.round(((rect.right - rect.left) * (rect.bottom - rect.top) * 100) / (doc.width * doc.height)) : 100, differ, changed };
    });
    // Off the list, the SFX is as it was; back on the font, shown again
    const box = await page.evaluate(() => document.querySelector(".font-menu").getBoundingClientRect().toJSON());
    await page.mouse.move(Math.max(5, box.left - 40), box.top + box.height / 2);
    const leftBack = await shownIn(null);
    const left = await sfxFonts();
    await page.hover(WILDJESS);
    const backShown = await shownIn("WildjessNormal");
    // Escape: the list closes, the SFX as it was
    await page.keyboard.press("Escape");
    const escBack = await shownIn(null);
    const escaped = await sfxFonts();
    // A quick pass over the fonts in view lays the SFX out once, in the last one
    await openSfxFonts();
    const swept = await page.evaluate(async () => {
      const { ops } = window.TypeRPhotoshop;
      const real = ops.previewLayers;
      let laid = 0;
      ops.previewLayers = function (layers, doc) {
        if (layers) laid++;
        return real.call(this, layers, doc);
      };
      const rows = Array.from(document.querySelectorAll(".font-menu__item")).sort((a, b) => a._index - b._index);
      const last = rows.find((row) => row.dataset.family === "Wildjess");
      rows.filter((row) => row !== last).concat([last]).forEach((row) => row.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" })));
      await new Promise((resolve) => setTimeout(resolve, 600));
      ops.previewLayers = real;
      return { rows: rows.length, laid };
    });
    const sweptShown = await shownIn("WildjessNormal");
    // A font of the computer not loaded yet shows once it is (when one is in view)
    const unloaded = await page.evaluate(() => {
      const App = window.TypeRApp;
      const Fonts = window.TypeRFonts;
      const row = Array.from(document.querySelectorAll(".font-menu__item")).find((item) => {
        const face = App.mainFace(App.facesOf(item.dataset.family));
        return face && !face.ready && !Fonts.isMissing(face.postScriptName);
      });
      if (!row) return null;
      const box = row.getBoundingClientRect();
      return { family: row.dataset.family, ps: App.mainFace(App.facesOf(row.dataset.family)).postScriptName, x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    if (unloaded) {
      await page.mouse.move(unloaded.x, unloaded.y);
      unloaded.shown = await shownIn(unloaded.ps);
      unloaded.missing = await page.evaluate((ps) => window.TypeRFonts.isMissing(ps), unloaded.ps);
    }
    // A click keeps it, in one step of history
    await page.hover(WILDJESS);
    await page.click(WILDJESS);
    await page.waitForFunction(() => {
      const group = window.TypeRPhotoshop.app.doc.state.layers.filter((layer) => layer.kind === "group" && layer.sfx).pop();
      return group && group.sfx.font.ps === "WildjessNormal";
    }, null, { timeout: 5000 }).catch(() => {});
    await wait(200);
    const picked = await sfxFonts();
    await page.evaluate(() => window.__sfxStopRedrawn());
    const same = (a, b) => a.steps === b.steps && a.at === b.at && a.dirty === b.dirty && a.font === b.font && a.letters === b.letters;
    step("SFX tool: the font under the pointer in the font list shows on the SFX, only that part of the page drawn again; off the list and with Escape it is as it was, History unchanged",
      atStart.font === "Bangers-Regular" && !atStart.dirty && hoverShown && hovered.shown === "WildjessNormal" && same(hovered, atStart) && !redrawn.all && redrawn.part < 50 && redrawn.differ === 0 && redrawn.changed > 0
        && leftBack && same(left, atStart) && left.menu && backShown && escBack && same(escaped, atStart) && !escaped.menu,
      JSON.stringify({ atStart, hovered, redrawn, left, escaped }));
    step("SFX tool: a quick pass over the font list lays the SFX out once, a font not loaded yet shows once it is, and a click keeps the font in one step of History",
      swept.laid === 1 && sweptShown && (!unloaded || unloaded.shown || unloaded.missing) && picked.font === "WildjessNormal" && picked.letters === "WildjessNormal" && picked.shown === null && picked.steps === atStart.steps + 1 && picked.at === atStart.at + 1 && picked.last === "SFX" && picked.dirty && !picked.menu,
      JSON.stringify({ swept, unloaded, picked }));
    const normalFace = "WildjessNormal";
    const styleFace = "WildjessBoldItalic";
    const styleOption = (ps) => `.font-menu__style[data-ps="${ps}"]`;
    const styleField = '#options select[aria-label="Font style"]';
    const openSfxStyles = async () => {
      await openSfxFonts();
      await page.click(`${WILDJESS} .font-menu__arrow`, { timeout: 5000 });
    };
    const waitForSfxStyle = (ps) => page.waitForFunction(([selector, value]) => document.querySelector(selector)?.value === value,
      [styleField, ps], { timeout: 5000 });
    const canvasPixels = () => page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Compare the actual viewport and a complete page painted at 100%.
      // Viewport resampling after a partial redraw can round edge pixels differently.
      const { app, paintDoc } = window.TypeRPhotoshop;
      const full = document.createElement("canvas");
      full.width = app.doc.width;
      full.height = app.doc.height;
      paintDoc(app.doc, full.getContext("2d"));
      return [document.getElementById("canvas").toDataURL(), full.toDataURL()];
    });
    const visiblyDifferent = (first, second) => page.evaluate(async (urls) => {
      if (urls[0][1] !== urls[1][1]) return true;
      const pixels = await Promise.all(urls.map(async ([url]) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      }));
      const [before, after] = pixels;
      return before.length !== after.length || before.some((value, i) => Math.abs(value - after[i]) > (i % 4 === 3 ? 0 : 2));
    }, [first, second]);

    // Compare two variant previews on the same SFX, then cancel and confirm the original pixels.
    const normalPixels = await canvasPixels();
    await openSfxStyles();
    await page.hover(styleOption("WildjessItalic"), { timeout: 5000 });
    const previewedItalic = await shownIn("WildjessItalic");
    const italicPixels = await canvasPixels();
    await page.hover(styleOption(styleFace), { timeout: 5000 });
    const previewedBoldItalic = await shownIn(styleFace);
    const boldItalicPixels = await canvasPixels();
    const variantHovered = await sfxFonts();
    await page.keyboard.press("Escape");
    const variantCancelled = await sfxFonts();
    const cancelledPixels = await canvasPixels();
    const italicDiffers = await visiblyDifferent(italicPixels, normalPixels);
    const boldDiffers = await visiblyDifferent(boldItalicPixels, italicPixels);
    const cancelMatches = !await visiblyDifferent(cancelledPixels, normalPixels);
    step("SFX style flyout draws distinct Italic and Bold Italic previews, then Escape restores the original appearance and history",
      previewedItalic && previewedBoldItalic && italicDiffers && boldDiffers
        && same(variantHovered, picked) && same(variantCancelled, picked) && cancelMatches && !variantCancelled.menu,
      JSON.stringify({ previewedItalic, previewedBoldItalic, italicDiffers, boldDiffers, cancelMatches, picked, variantHovered, variantCancelled }));

    // Apply the variant, select it again, and Undo once through the usual shortcut.
    await openSfxStyles();
    await page.click(styleOption(styleFace), { timeout: 5000 });
    await waitForSfxStyle(styleFace);
    const variant = await sfxFonts();
    const committedPixels = await canvasPixels();
    await openSfxStyles();
    await page.click(styleOption(styleFace), { timeout: 5000 });
    await page.waitForSelector(".font-menu", { state: "detached", timeout: 5000 });
    const variantReapplied = await sfxFonts();
    await page.locator("#stage").focus();
    await page.keyboard.press(`${M}+z`);
    await waitForSfxStyle(normalFace);
    const variantUndone = await sfxFonts();
    const undonePixels = await canvasPixels();
    const committedMatches = !await visiblyDifferent(committedPixels, boldItalicPixels);
    const undoMatches = !await visiblyDifferent(undonePixels, normalPixels);
    step("SFX style flyout applies Bold Italic in one undoable change and repeating it adds no history",
      variant.font === styleFace && variant.letters === styleFace && variant.at === picked.at + 1 && variant.steps === picked.steps + 1 && !variant.menu
        && committedMatches && same(variant, variantReapplied) && variantUndone.at === picked.at && variantUndone.font === normalFace
        && variantUndone.letters === normalFace && undoMatches,
      JSON.stringify({ committedMatches, undoMatches, picked, variant, variantReapplied, variantUndone }));

    // Files dropped from the Finder or the Explorer: a PSD on the page is placed in it, as with
    // File > Place Embedded, where it was let go; on the tabs or with Alt, it opens, as images do
    // on the tabs
    {
      const drops = path.join(WORK, "drops");
      fs.mkdirSync(drops);
      await newPage("reported psd source.png", 240, 160);
      const psdBytes = await page.evaluate(async () => {
        const { app, ops } = window.TypeRPhotoshop;
        const source = app.doc;
        const bytes = new Uint8Array(await window.TypeRPSD.write(source, "drop 1.psd"));
        let text = "";
        for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
        ops.closeDoc(source);
        return btoa(text);
      });
      ["drop 1.psd", "drop 2.psd", "drop 3.psd"].forEach((name) => fs.writeFileSync(path.join(drops, name), Buffer.from(psdBytes, "base64")));
      await makePng(page, path.join(drops, "drop picture.png"));
      await newPage("reported drop.png", 900, 1300);
      await wait(300);
      // A real drop, as the system makes it, at a place of the window
      const dropOn = (names, at, modifiers = 0) => run.app.evaluate(async ({ BrowserWindow }, [files, x, y, keys]) => {
        const { debugger: cdp } = BrowserWindow.getAllWindows()[0].webContents;
        const data = { items: [], files, dragOperationsMask: 1 };
        cdp.attach("1.3");
        try {
          for (const type of ["dragEnter", "dragOver", "drop"]) await cdp.sendCommand("Input.dispatchDragEvent", { type, x, y, data, modifiers: keys });
        } finally {
          if (cdp.isAttached()) cdp.detach();
        }
      }, [names.map((name) => path.join(drops, name)), at.x, at.y, modifiers]);
      const onScreen = (x, y) => page.evaluate(([x, y]) => {
        const rect = document.getElementById("stage").getBoundingClientRect();
        const view = window.TypeRPhotoshop.app.doc.view;
        return { x: Math.round(rect.left + view.x + x * view.zoom), y: Math.round(rect.top + view.y + y * view.zoom) };
      }, [x, y]);
      const tabsAt = await page.evaluate(() => {
        const rect = document.getElementById("tabs").getBoundingClientRect();
        return { x: Math.round(rect.right - 40), y: Math.round(rect.top + rect.height / 2) };
      });
      const dropPage = await page.evaluate(() => window.TypeRPhotoshop.app.doc.id);
      const pageState = () => page.evaluate(() => {
        const PS = window.TypeRPhotoshop;
        const { doc } = PS.app;
        return {
          doc: doc.name,
          docs: PS.app.docs.length,
          placing: Boolean(doc.liveTransform),
          step: doc.history[doc.historyIndex].name,
          layers: doc.state.layers.filter((layer) => /^drop/.test(layer.name)).map((layer) => {
            const box = PS.boxOf(layer, doc);
            return { name: layer.name, x: Math.round(box.xMid), y: Math.round(box.yMid), width: Math.round(box.right - box.left) };
          }),
        };
      });
      const waitPlacing = (name) => page.waitForFunction((wanted) => {
        const { doc } = window.TypeRPhotoshop.app;
        return Boolean(doc.liveTransform) && doc.state.layers.some((layer) => layer.name === wanted);
      }, name, { timeout: 10000 }).then(() => true, () => false);
      const docsBefore = await docCount(page);
      const point = await onScreen(300, 420);
      await dropOn(["drop 1.psd", "drop 2.psd"], point);
      const first = await waitPlacing("drop 1");
      const waiting = await pageState();
      await page.keyboard.press("Enter");
      const second = await waitPlacing("drop 2");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => !window.TypeRPhotoshop.app.doc.liveTransform, null, { timeout: 5000 }).catch(() => {});
      const placed = await pageState();
      const steps = await page.evaluate(() => {
        const { doc } = window.TypeRPhotoshop.app;
        return doc.history.slice(doc.historyIndex - 1, doc.historyIndex + 1).map((entry) => entry.name);
      });
      step("PSDs dropped on the page are placed in it one after another, as with Place Embedded, where they were let go", first && second && waiting.layers.length === 1 && placed.docs === docsBefore && placed.layers.length === 2 && placed.layers.every((layer) => Math.abs(layer.x - 300) <= 2 && Math.abs(layer.y - 420) <= 2 && layer.width === 240) && steps.join() === "Place Embedded,Place Embedded", JSON.stringify({ first, second, waiting, placed, steps }));
      // Esc takes the one waiting back, with its layer
      await dropOn(["drop 3.psd"], point);
      const third = await waitPlacing("drop 3");
      await page.keyboard.press("Escape");
      await wait(300);
      const takenBack = await pageState();
      step("Esc takes a dropped PSD back", third && !takenBack.placing && takenBack.layers.length === 2 && takenBack.step === "Place Embedded", JSON.stringify(takenBack));
      // An image dropped on the page is still a layer at once, with no transform
      await dropOn(["drop picture.png"], point);
      await page.waitForFunction(() => window.TypeRPhotoshop.app.doc.state.layers.some((layer) => layer.name === "drop picture"), null, { timeout: 10000 }).catch(() => {});
      const picture = await pageState();
      step("an image dropped on the page is still added as a layer", picture.docs === docsBefore && !picture.placing && picture.layers.some((layer) => layer.name === "drop picture"), JSON.stringify(picture));
      // With Alt held, or on the tabs, a PSD opens as a page; on the tabs, an image does too
      const opens = async (names, at, modifiers) => {
        const count = await docCount(page);
        await dropOn(names, at, modifiers);
        const opened = await waitDocs(page, count + 1).then(() => true, () => false);
        const state = await page.evaluate(() => window.TypeRPhotoshop.app.doc.name);
        await page.evaluate((id) => {
          const { app, ops } = window.TypeRPhotoshop;
          if (/^drop/.test(app.doc.name)) ops.closeDoc(app.doc);
          window.TypeRApp.switchDoc(app.docs.find((doc) => doc.id === id));
        }, dropPage);
        await waitDocs(page, count).catch(() => {});
        return opened && state;
      };
      const withAlt = await opens(["drop 1.psd"], point, 1);
      const onTabs = await opens(["drop 1.psd"], tabsAt);
      const pictureOnTabs = await opens(["drop picture.png"], tabsAt);
      const untouched = await pageState();
      step("a PSD dropped with Alt held or on the tabs opens as a page, and so does an image on the tabs", withAlt === "drop 1.psd" && onTabs === "drop 1.psd" && pictureOnTabs === "drop picture.png" && untouched.layers.length === 3, JSON.stringify({ withAlt, onTabs, pictureOnTabs, layers: untouched.layers.length }));
    }

    // The test's pages go, and the tool and the page in front come back
    await page.evaluate(([id, tool]) => {
      const { app, ops } = window.TypeRPhotoshop;
      app.docs.filter((doc) => /^reported/.test(doc.name)).forEach((doc) => ops.closeDoc(doc));
      const back = app.docs.find((doc) => doc.id === id);
      if (back) window.TypeRApp.switchDoc(back);
      window.TypeRApp.setTool(tool);
    }, [front, toolBefore]);
  }

  /* ----------------------- the selection tools' modes, kept per tool ----------------------- */
  // Subtract from selection picked for the Lasso stays the Lasso's; Shift held changes it for
  // one selection only. It comes back after the restart below.
  const subtractTitle = await page.evaluate(() => window.TypeRApp.T("Subtract from selection"));
  const lassoMode = async () => {
    await page.evaluate(() => window.TypeRApp.setTool("lasso"));
    await page.click(`#options button[title="${subtractTitle}"]`);
    const picked = await page.evaluate(() => window.TypeRPhotoshop.app.selectionMode);
    await page.evaluate(() => window.TypeRApp.setTool("rectangle"));
    const rectangle = await page.evaluate(() => window.TypeRPhotoshop.app.selectionMode);
    await page.evaluate(() => {
      window.TypeRApp.setTool("lasso");
      window.TypeRPhotoshop.ops.deselect();
    });
    const lassoAgain = await page.evaluate(() => window.TypeRPhotoshop.app.selectionMode);
    // A lasso drawn with Shift held adds, though the Lasso subtracts
    const box = await page.evaluate(() => {
      const rect = document.getElementById("stage").getBoundingClientRect();
      const { view, width, height } = window.TypeRPhotoshop.app.doc;
      const at = (x, y) => [rect.left + view.x + x * width * view.zoom, rect.top + view.y + y * height * view.zoom];
      return [at(0.3, 0.3), at(0.6, 0.3), at(0.6, 0.6), at(0.3, 0.6)];
    });
    await page.keyboard.down("Shift");
    await page.mouse.move(box[0][0], box[0][1]);
    await page.mouse.down();
    for (const [x, y] of box.slice(1)) await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await wait(200);
    const after = await page.evaluate(() => ({
      selected: Boolean(window.TypeRPhotoshop.app.doc.state.selection),
      mode: window.TypeRPhotoshop.app.selectionMode,
      kept: JSON.parse(localStorage.getItem("typer.web.selectionModes") || "{}"),
    }));
    await page.evaluate(() => {
      window.TypeRPhotoshop.ops.deselect();
      // The Polygonal Lasso, last used in the Lasso's group, shows there after the restart
      window.TypeRApp.setTool("polygon");
      window.TypeRApp.setTool("move");
    });
    return { picked, rectangle, lassoAgain, ...after };
  };
  const modes = await lassoMode();
  step("Subtract from selection picked for the Lasso is the Lasso's own, and Shift held adds for one selection only", modes.picked === "subtract" && modes.rectangle === "new" && modes.lassoAgain === "subtract" && modes.selected && modes.mode === "subtract" && modes.kept.lasso === "subtract" && !modes.kept.rectangle, JSON.stringify(modes));

  /* ---------------------------------- leaving the app --------------------------------- */
  // The steps above changed a page a moment ago: once the session has kept it, a link that
  // leaves the page asks nothing ("Save your changes before closing?" would wait for an answer)
  await page.evaluate(() => window.TypeRSession.flush());
  await page.waitForFunction(() => window.TypeRPhotoshop.app.docs.every((doc) => !window.TypeRPhotoshop.isDirty(doc) || window.TypeRSession.isKept(doc)), null, { timeout: 20000 });
  const windows =() => run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  await run.app.evaluate(({ shell }) => {
    global.typerOpened = [];
    shell.openExternal = async (url) => { global.typerOpened.push(url); };
  });
  await page.evaluate(() => { window.open("https://discord.com/x", "_blank", "noopener"); });
  await wait(300);
  await page.evaluate(() => { const link = document.createElement("a"); link.href = "https://github.com/y"; document.body.appendChild(link); link.click(); link.remove(); });
  await wait(500);
  const outside = await run.app.evaluate(() => global.typerOpened);
  step("links go to the real browser, never in the app", outside.length === 2 && (await windows()) === 1 && page.url().startsWith("typer://"), outside.join(", "));

  /* --------------------------------- coming back later ------------------------------- */
  await page.waitForTimeout(1500);
  await close(run);
  run = await launch(profile);
  await run.page.waitForFunction(() => window.TypeRPhotoshop.app.docs.length > 0, null, { timeout: 20000 }).catch(() => {});
  const back = await run.page.evaluate(async () => {
    const { app } = window.TypeRPhotoshop;
    const doc = app.docs.find((one) => one.name === "page 2.psd");
    const rows = await window.TypeRRecent.list();
    return { docs: app.docs.length, kind: doc && doc.handle && doc.handle.constructor.name, recent: rows.map((row) => row.name) };
  });
  step("the session comes back after a restart", back.docs >= 3, JSON.stringify(back));
  step("recent files come back", back.recent.includes("page 2.psd"), back.recent.join(", "));
  const paintKept = await run.page.evaluate(() => {
    window.TypeRApp.setTool("brush");
    const value = (id) => (document.getElementById(id) ? Number(document.getElementById(id).value) : null);
    const kept = { opacity: value("paint-opacity"), smoothing: value("paint-smoothing") };
    window.TypeRApp.setTool("move");
    return kept;
  });
  step("the Brush's Opacity and Smoothing come back after a restart", paintKept.opacity === 50 && paintKept.smoothing === 60, JSON.stringify(paintKept));
  const modesBack = await run.page.evaluate((title) => {
    const App = window.TypeRApp;
    const shown = Array.from(document.querySelectorAll("#tools [data-tool]")).map((button) => button.dataset.tool);
    App.setTool("lasso");
    const lasso = window.TypeRPhotoshop.app.selectionMode;
    const button = document.querySelector(`#options button[title="${title}"]`);
    App.setTool("rectangle");
    const rectangle = window.TypeRPhotoshop.app.selectionMode;
    App.setTool("move");
    return { lasso, pressed: button && button.getAttribute("aria-pressed"), rectangle, polygonShown: shown.includes("polygon") && !shown.includes("lasso") };
  }, subtractTitle);
  step("the Lasso's Subtract from selection and the Polygonal Lasso in its group come back after a restart", modesBack.lasso === "subtract" && modesBack.pressed === "true" && modesBack.rectangle === "new" && modesBack.polygonShown, JSON.stringify(modesBack));
  const before2 = fs.statSync(psd).mtimeMs;
  await run.page.evaluate(() => {
    const { app, ops } = window.TypeRPhotoshop;
    window.TypeRPhotoshop.setActiveDoc(app.docs.find((one) => one.name === "page 2.psd"));
    ops.newLayer("After the restart");
  });
  const savedAgain = await run.page.evaluate(() => window.TypeRApp.save());
  await wait(300);
  step("Save still writes over the file after a restart, with no question", savedAgain === true && fs.statSync(psd).mtimeMs > before2);

  // Work the session hasn't kept yet is what the warning is for
  await run.app.evaluate(({ dialog }) => {
    global.typerAsked = 0;
    dialog.showMessageBoxSync = () => { global.typerAsked += 1; return 1; };
  });
  await run.page.evaluate(() => {
    window.TypeRPhotoshop.ops.newLayer("Unsaved");
    window.addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = ""; });
  });
  await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await wait(800);
  const stayed = await run.app.evaluate(({ BrowserWindow }) => ({ asked: global.typerAsked, open: BrowserWindow.getAllWindows().length }));
  step("closing with unsaved work asks first, and Cancel keeps the window", stayed.asked === 1 && stayed.open === 1, JSON.stringify(stayed));
  await close(run);

  /* ------------------------------- following the site -------------------------------- */
  const keyPath = process.env.TYPER_UPDATE_KEY || path.join(os.homedir(), ".config", "typer-studio", "update-signing.pem");
  const site = path.join(WORK, "site");
  const { files: described } = describe();
  for (const file of Object.keys(described)) {
    fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
    fs.copyFileSync(path.join(REPO, file), path.join(site, file));
  }
  const MARK = "/* published by the update test */";
  fs.appendFileSync(path.join(site, "web", "app.css"), MARK);
  const publish = (files, overrides = {}) => {
    const out = {};
    for (const file of Object.keys(files)) {
      const data = fs.readFileSync(path.join(site, file));
      out[file] = { sha256: crypto.createHash("sha256").update(data).digest("hex"), size: data.length };
    }
    const id = crypto.createHash("sha256").update(JSON.stringify(out)).digest("hex").slice(0, 16);
    const payload = JSON.stringify({ id, builtAt: Date.now(), minShell: "0.0.1", files: out, ...overrides });
    return { payload, signature: crypto.sign(null, Buffer.from(payload), fs.readFileSync(keyPath)).toString("base64") };
  };
  let manifest = publish(described);
  const asked = [];
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    asked.push(pathname);
    if (pathname === "/web/desktop-update.json") return response.end(JSON.stringify(manifest));
    const file = path.join(site, decodeURIComponent(pathname));
    if (!fs.existsSync(file)) { response.statusCode = 404; return response.end(); }
    response.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const SITE = `http://127.0.0.1:${server.address().port}`;
  const profile2 = path.join(WORK, "profile2");
  const cssHasMark = (page2) => page2.evaluate(async (mark) => (await (await fetch("app.css")).text()).includes(mark), MARK);

  run = await launch(profile2, { TYPER_UPDATE_SITE: SITE });
  const checkNow = (app) => app.evaluate(() => global.typerTest.content.check());
  step("the first version has no update in it", !(await cssHasMark(run.page)));

  // A refused file or signature leaves everything as it was
  const good = manifest;
  manifest = { payload: good.payload, signature: Buffer.alloc(64, 1).toString("base64") };
  step("an update with a wrong signature is refused", (await checkNow(run.app)) === false);
  // Help > Check for Updates…, as the page asks it
  const checkFromMenu = () => run.page.evaluate(() => window.TypeRDesktop.checkForUpdates());
  step("Help offers Check for Updates…", await run.page.evaluate(() => window.TypeRApp.MENUS.find(([name]) => name === "Help")[1].some((item) => item && item.label === "Check for Updates…")));
  step("Check for Updates… says when the update can't be trusted", (await checkFromMenu()) === "failed");
  const wrong = JSON.parse(good.payload);
  wrong.files["web/app.css"].sha256 = "0".repeat(64);
  manifest = { payload: JSON.stringify(wrong), signature: crypto.sign(null, Buffer.from(JSON.stringify(wrong)), fs.readFileSync(keyPath)).toString("base64") };
  step("an update whose files aren't what it says is refused", (await checkNow(run.app)) === false);
  manifest = publish(described, { minShell: "99.0.0" });
  step("an update for a newer app waits for that app", (await checkNow(run.app)) === false);
  manifest = good;
  asked.length = 0;
  step("a good update is taken", (await checkNow(run.app)) === true);
  step("only the changed files are downloaded", asked.filter((item) => !item.endsWith("desktop-update.json")).join() === "/web/app.css", asked.join(", "));
  step("the open page doesn't change under the user", !(await cssHasMark(run.page)));
  step("the same update isn't taken twice", (await checkNow(run.app)) === false);
  const upToDate = await run.page.evaluate(async () => {
    await window.TypeRStudio.checkForUpdates();
    return document.getElementById("toast").textContent === window.TypeRApp.T("TypeR Studio is up to date.");
  });
  step("Check for Updates… says when there's nothing new", upToDate);
  // One more version, found from the menu: downloaded, then offered right away: Restart, or Later
  fs.appendFileSync(path.join(site, "web", "app.css"), "\n");
  manifest = publish(described);
  step("Check for Updates… downloads a new version", (await checkFromMenu()) === "ready");
  await run.page.waitForSelector("#update-note", { timeout: 3000 }).catch(() => null);
  const note = await run.page.evaluate(() => {
    const shown = document.getElementById("update-note");
    return shown && { buttons: shown.querySelectorAll("button").length, text: shown.textContent };
  });
  step("a downloaded update offers to restart", Boolean(note) && note.buttons === 2, JSON.stringify(note));
  // Restart closes as any closing does: unsaved work is asked about, and Cancel stays
  await run.app.evaluate(({ dialog }) => {
    global.typerAsked = 0;
    dialog.showMessageBoxSync = () => { global.typerAsked += 1; return 1; };
  });
  await run.page.evaluate(() => window.addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = ""; }));
  await run.page.click("#update-note .btn--main");
  await wait(800);
  const kept = await run.app.evaluate(({ BrowserWindow }) => ({ asked: global.typerAsked, open: BrowserWindow.getAllWindows().length }));
  step("Restart with unsaved work asks first, and Cancel keeps the window", kept.asked === 1 && kept.open === 1, JSON.stringify(kept));
  await run.page.click("#update-note .btn:not(.btn--main)");
  step("Later puts the note away", !(await run.page.$("#update-note")));
  await close(run);

  await new Promise((resolve) => server.close(resolve));
  run = await launch(profile2, { TYPER_UPDATE_SITE: SITE });
  step("the next launch has the update, even offline", await cssHasMark(run.page), `${run.bootMs} ms to ready`);
  await close(run);
  const state = JSON.parse(fs.readFileSync(path.join(profile2, "content", "state.json"), "utf8"));
  step("a version that starts is confirmed", state.confirmed === true && state.tries === 0);

  // A version that never came up is dropped at the next launch
  state.confirmed = false;
  state.tries = 1;
  fs.writeFileSync(path.join(profile2, "content", "state.json"), JSON.stringify(state));
  run = await launch(profile2);
  step("a version that failed to start is dropped for the previous one", !(await cssHasMark(run.page)));
  await close(run);
  const refused = JSON.parse(fs.readFileSync(path.join(profile2, "content", "state.json"), "utf8")).refused;
  step("and it isn't taken again", refused.includes(state.id));

  /* ---------------------------- TypeR for Photoshop's settings ------------------------ */
  // A plugin folder as the CEP version leaves it: two profiles, and files that aren't settings
  const plugin = path.join(WORK, "typertools");
  fs.mkdirSync(plugin);
  const style = (id) => ({ id, name: id, folder: null, textProps: { layerText: { textStyleRange: [{ from: 0, to: 1, textStyle: { fontPostScriptName: "ArialMT", fontName: "Arial", size: 20 } }] } } });
  const pluginFiles = {
    storage: JSON.stringify({ notFirstTime: true, styles: [style("base")], autoUpdate: true, mcpOperations: [1], tabs: [{ id: "t", name: "105", autoName: true, images: [{ name: "01.psd", path: "/nowhere/01.psd" }], lastOpenedImagePath: "/nowhere/01.psd" }] }),
    storage_profiles: JSON.stringify({ version: 1, activeProfileId: "p1", profiles: [{ id: "default", name: "Default" }, { id: "p1", name: "Manhwa" }] }),
    storage_profile_p1: JSON.stringify({ notFirstTime: true, whatsNewSeen: "3.0", styles: [style("m1"), style("m2")] }),
    "storage.before-import": "{}",
  };
  Object.entries(pluginFiles).forEach(([name, text]) => fs.writeFileSync(path.join(plugin, name), text));
  // A first start goes through the setup assistant (web/onboarding.js): its styles step offers them
  const offered = () => document.querySelector("dialog.onboard[open], #modal[open]") || (window.TypeRApp && window.TypeRApp.booted);
  const modalText = (page) => page.evaluate(() => { const modal = document.querySelector("dialog.onboard[open], #modal[open]"); return modal ? modal.innerText : null; });
  const profile3 = path.join(WORK, "profile3");
  run = await launch(profile3, { TYPER_PHOTOSHOP_DIRS: plugin }, [], offered);
  await run.page.click("dialog.onboard .onboard__foot .btn--main").catch(() => {});
  await wait(300);
  const stylesStep = await run.page.evaluate(() => {
    const on = document.querySelector("dialog.onboard .onboard__choice.is-on");
    return on ? on.innerText : null;
  }).catch(() => null);
  step("a first start offers TypeR for Photoshop's settings", /\b3\b/.test(stylesStep || ""), (stylesStep || "no card").split("\n").filter(Boolean)[0]);
  // Taken with Next, then the rest is skipped
  await run.page.click("dialog.onboard .onboard__foot .btn--main");
  await run.page.click("dialog.onboard .onboard__skip");
  await run.page.waitForFunction(booted, null, { timeout: 30000 });
  await wait(1500);
  const taken = await run.page.evaluate(() => {
    const Kit = window.TypeRKit;
    const base = JSON.parse(Kit.read("/typer/storage"));
    return { paths: Kit.storedPaths().sort(), active: Kit.activeStoragePath(), styles: JSON.parse(Kit.read(Kit.activeStoragePath())).styles.map((one) => one.id), base, frame: document.getElementById("panel-frame").src };
  });
  step("its profiles and styles are taken", taken.active === "/typer/storage_profile_p1" && taken.styles.join() === "m1,m2" && taken.paths.join() === "/typer/storage,/typer/storage_profile_p1,/typer/storage_profiles", JSON.stringify({ active: taken.active, styles: taken.styles }));
  step("without what only the plugin needs", !taken.base.mcpOperations && taken.base.autoUpdate === false && taken.base.tabs[0].images.length === 0 && taken.base.tabs[0].name === "105" && /panel\/index\.html/.test(taken.frame));
  step("the plugin's files are left as they were", Object.entries(pluginFiles).every(([name, text]) => fs.readFileSync(path.join(plugin, name), "utf8") === text));
  const again = await run.page.evaluate(async () => {
    const found = await window.TypeRStudio.findPhotoshopSettings({ overOwn: true });
    return { again: Boolean(found && found.replaces), atStart: await window.TypeRStudio.findPhotoshopSettings() };
  });
  step("Help → Setup Assistant… offers them again, saying they replace these", again.again && again.atStart === null);
  await close(run);
  run = await launch(profile3, { TYPER_PHOTOSHOP_DIRS: plugin }, [], offered);
  step("and it's offered only once", (await modalText(run.page)) === null);
  await close(run);

  /* -------------------------------- Discord's Rich Presence --------------------------- */

  // A Discord of its own, on its own socket: the computer's Discord, on Windows's fixed pipe
  // names, can't be kept out of it there
  if (process.platform !== "win32") {
    const ipc = fs.mkdtempSync("/tmp/typer-discord-");
    const heard = [];
    let gone = false;
    const frame = (op, data) => {
      const body = Buffer.from(JSON.stringify(data));
      const head = Buffer.alloc(8);
      head.writeInt32LE(op, 0);
      head.writeInt32LE(body.length, 4);
      return Buffer.concat([head, body]);
    };
    const fakeDiscord = require("net").createServer((client) => {
      let pending = Buffer.alloc(0);
      client.on("data", (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 8 && pending.length >= 8 + pending.readInt32LE(4)) {
          const op = pending.readInt32LE(0);
          const message = JSON.parse(pending.subarray(8, 8 + pending.readInt32LE(4)));
          pending = pending.subarray(8 + pending.readInt32LE(4));
          heard.push({ op, message });
          // Ready, in two pieces, as a socket may give it
          if (op === 0) {
            const ready = frame(1, { cmd: "DISPATCH", evt: "READY", data: {} });
            client.write(ready.subarray(0, 5));
            setTimeout(() => client.write(ready.subarray(5)), 50);
          }
        }
      });
      client.on("close", () => { gone = true; });
    }).listen(path.join(ipc, "discord-ipc-0"));
    const shown = () => heard.filter((one) => one.op === 1).map((one) => one.message.args.activity || null);
    const until = async (check) => {
      for (let tries = 0; tries < 60 && !check(); tries += 1) await wait(250);
      return check();
    };
    run = await launch(path.join(WORK, "profile-discord"), { TYPER_TEST_DISCORD: "1", TYPER_DISCORD_ID: "123", TMPDIR: ipc });
    await until(() => heard.length > 0);
    step("the app says who it is to Discord", heard.length > 0 && heard[0].op === 0 && heard[0].message.client_id === "123", JSON.stringify(heard[0]));
    await run.page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 300;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      window.TypeRApp.openFiles([{ file: new File([blob], "page_07.png", { type: "image/png" }), handle: null }]);
    });
    await waitDocs(run.page, 1);
    await run.page.evaluate(() => window.TypeRApp.setTool("text"));
    await until(() => shown().some((one) => one && one.details === "page_07.png"));
    const last = shown().pop();
    step("Discord shows the page and what is done on it", Boolean(last) && last.details === "page_07.png" && last.state === "Typesetting" && last.assets.large_image.startsWith("https://"), JSON.stringify(last));
    const asked = await run.page.evaluate(async () => {
      for (const [, items] of window.TypeRApp.MENUS) for (const item of items) if (item && item.label === "Settings…") item.action();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const row = Array.from(document.querySelectorAll("#modal .set__row")).find((one) => one.textContent.includes("Discord"));
      if (!row) return false;
      const select = row.querySelector("select");
      select.value = "off";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      const buttons = Array.from(document.querySelectorAll("#modal button")).filter((button) => button.textContent.trim() === "OK");
      buttons[buttons.length - 1].click();
      return true;
    });
    await until(() => gone);
    step("Settings > Discord activity turns it off, and Discord is let go", asked && gone, `${shown().length} activities`);
    await close(run);
    fakeDiscord.close();
    fs.rmSync(ipc, { recursive: true, force: true });
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
};

main().catch((error) => {
  console.error(error);
  console.log(`Kept for a look: ${WORK}`);
  spawnSync("pkill", ["-f", WORK]);
  process.exit(2);
});
