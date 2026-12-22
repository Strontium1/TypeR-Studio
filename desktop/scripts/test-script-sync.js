// Uses the real panel reducer and an isolated profile. Pass --opfs to use
// origin-private file handles when native file picker/write access is unavailable.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const DESKTOP = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const opfs = args.includes("--opfs");
const executable = args.find(arg => !arg.startsWith("--"));
fs.mkdirSync(path.join(DESKTOP, "dist"), { recursive: true });
const work = fs.mkdtempSync(path.join(DESKTOP, "dist", "script-sync-"));
const file = path.join(work, "en.txt");
const original = 'Page 1\n"": Hello!\n\nPage 2\n(): A thought.\n';
const originalBytes = "\uFEFF" + original.replace(/\n/g, "\r\n");
if (!opfs) fs.writeFileSync(file, originalBytes);
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: path.join(work, "profile"), TYPER_NO_UPDATE: "1" };
delete env.ELECTRON_RUN_AS_NODE;
let app, page, frame;
const launch = async ({ watchStartup = false } = {}) => {
  app = await _electron.launch({ executablePath: executable || require("electron"), args: executable ? [] : [DESKTOP], env });
  const context = app.context();
  await context.addInitScript(watchStartup => {
    let bridge;
    Object.defineProperty(window, "__typerWeb", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const connect = value.connectScriptStore;
      value.connectScriptStore = (store) => {
        window.testStore = store;
        if (watchStartup) {
          const { TypeRPhotoshop } = window.parent;
          const traffic = window.startupTraffic = { opens: [] };
          const evalScript = TypeRPhotoshop.evalScript;
          TypeRPhotoshop.evalScript = function (script, ...args) {
            if (script.startsWith("openFile(") && traffic.opens.length < 20) traffic.opens.push(script);
            return evalScript.call(this, script, ...args);
          };
        }
        return connect(store);
      };
    } });
  }, watchStartup);
  page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 45000 });
  if (await page.evaluate(() => window.TYPER_I18N.lang !== "en")) {
    await page.evaluate(() => localStorage.setItem("typer-lang", "en"));
    await page.reload();
    await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 45000 });
  }
  if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
  await page.waitForFunction(() => window.TypeRApp?.booted, null, { timeout: 45000 });
  // Preserve a real cold start when checking which page the panel asks for.
  if (!watchStartup) {
    await page.evaluate(async () => { await window.TypeRApp.closePanel(); window.TypeRApp.startPanel(); });
  }
  await page.waitForFunction(() => document.querySelector("iframe")?.contentWindow?.testStore);
  frame = page.frames().find(f => /\/panel\/index.html/.test(f.url()));
  await page.waitForFunction(() => window.TypeRApp.MENUS.find(([name]) => name === "TypeR")[1]
    .find(item => item?.label === "TypeR: Sync TXT")?.enabled());
  assert.equal(await frame.locator('.footer-actions [data-tour="sync-txt"]').count(), 0);
  if (await page.locator("dialog.modal--flow-offer[open]").isVisible()) await page.keyboard.press("Escape");
};
const exit = async () => {
  await page.evaluate(() => window.TypeRSession.flush());
  await page.waitForFunction(() => window.TypeRPhotoshop.app.docs.every(window.TypeRSession.isKept));
  await page.waitForTimeout(800); // panel's normal settings persistence
  await quit();
};
const quit = async () => {
  const child = app.process();
  if (child.exitCode === null && child.signalCode === null) {
    const stopped = new Promise(resolve => child.once("exit", resolve));
    // A broken main-process connection must not strand the disposable app.
    const timeout = setTimeout(() => child.kill(), 10000);
    try {
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await stopped;
    } finally {
      clearTimeout(timeout);
    }
  }
  app = null;
};
const text = () => frame.evaluate(() => window.testStore.getState().text);
const waitText = expected => frame.waitForFunction(expected => window.testStore.getState().text === expected, expected);
const writeFile = value => opfs ? page.evaluate(async value => {
  const directory = await navigator.storage.getDirectory();
  const handle = await directory.getFileHandle("en.txt", { create: true });
  const writer = await handle.createWritable();
  await writer.write(value);
  await writer.close();
}, value) : fs.writeFileSync(file, value);
const readFile = async () => {
  if (!opfs) return fs.readFileSync(file, "utf8");
  return page.evaluate(async () => {
    const directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle("en.txt");
    for (let attempt = 0; ; attempt++) {
      try {
        const file = await handle.getFile();
        return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await file.arrayBuffer());
      } catch (error) {
        // The fixture may take a snapshot just as the app replaces the file.
        if (error.name !== "NotReadableError" || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
  });
};
const waitFile = async expected => {
  const deadline = Date.now() + 15000;
  for (;;) {
    const actual = await readFile();
    if (actual === expected) return;
    if (Date.now() > deadline) throw new Error("Timed out waiting for TXT write-back: " + await syncTitle() + "; disk=" + JSON.stringify(actual));
    await page.waitForTimeout(100);
  }
};
// macOS hides Studio's HTML menu bar and invokes the same rows from its native menu.
const syncTitle = () => page.evaluate(() => window.TypeRApp.MENUS.find(([name]) => name === "TypeR")[1]
  .find(item => item?.label === "TypeR: Sync TXT").title());
const waitStatus = status => page.waitForFunction(status => {
  const item = window.TypeRApp.MENUS.find(([name]) => name === "TypeR")[1].find(item => item?.label === "TypeR: Sync TXT");
  return item.enabled() && item.title() === (status ? "Sync TXT… · " + status : "Sync TXT…");
}, status);
const openSync = async () => {
  await page.evaluate(() => {
    const menu = Array.from(document.querySelectorAll(".menu__button")).find(button => button.textContent === "TypeR");
    menu.click();
    const row = Array.from(menu.parentElement.querySelectorAll(".menu__item")).find(button => button.textContent.startsWith("Sync TXT…"));
    if (!row || row.disabled) throw new Error("Sync TXT unavailable in the TypeR menu");
    row.click();
  });
  await page.locator("#modal[open] .txt-sync").waitFor();
};
const manage = async label => {
  await openSync();
  await page.locator("#modal[open]").getByRole("button", { name: label, exact: true }).click();
};
const waitForWorkPage = (marker, name, images) => page.waitForFunction(({ marker, name, images }) => {
  const panel = document.querySelector('iframe').contentWindow;
  const state = panel.testStore.getState();
  const doc = window.TypeRPhotoshop.app.doc;
  return !panel.__typerWeb.switchingPages() && state.text.includes(marker) &&
    state.images.length === images && doc?.name === name && doc.handle &&
    (async () => {
      const tx = await new Promise((resolve, reject) => {
        const request = indexedDB.open("typer-script-sources", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const saved = await new Promise((resolve) => {
        const request = tx.transaction("sources").objectStore("sources").get(window.TypeRKit.activeStoragePath() + ":" + state.currentTabId);
        request.onsuccess = () => resolve(request.result);
      });
      tx.close();
      return saved?.folder?.name === marker && (await saved.folder.resolve(doc.handle))?.[0] === name;
    })();
}, { marker, name, images }).catch(async (error) => {
  const state = await frame.evaluate(() => {
    const { currentTabId, text, images, currentLineIndex, lastOpenedImagePath, notice } = window.testStore.getState();
    const { TypeRApp, TypeRPhotoshop } = window.parent;
    return { currentTabId, text, images, currentLineIndex, lastOpenedImagePath, notice,
      workFolder: TypeRApp.workFolderOpen(), switching: window.__typerWeb.switchingPages(), doc: TypeRPhotoshop.app.doc?.path,
      pending: TypeRPhotoshop.app.pendingActions, restoring: Boolean(TypeRApp.pagesComing()),
      dialogs: Array.from(window.parent.document.querySelectorAll("dialog[open]"), dialog => dialog.textContent.trim()) };
  });
  throw new Error(`Expected ${marker}/${name}: ${JSON.stringify(state)}`, { cause: error });
});

const linkWorkFolder = async (folder, script, marker, psdFirst) => {
  await page.evaluate(() => {
    window.workHandles = null;
    window.addEventListener("drop", async (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.workHandles = await Promise.all(Array.from(event.dataTransfer.items, item => item.getAsFileSystemHandle()));
    }, { capture: true, once: true });
  });
  await app.evaluate((_, paths) => global.typerTest.openPaths(paths), [folder, script]);
  await page.waitForFunction(() => window.workHandles?.length === 2);
  await frame.evaluate(() => {
    window.showOpenFilePicker = async () => [window.parent.workHandles.find(handle => handle.kind === "file")];
    window.parent.showDirectoryPicker = async () => {
      if (!window.parent.navigator.userActivation.isActive) throw new Error("Missing picker activation");
      return window.parent.workHandles.find(handle => handle.kind === "directory");
    };
  });
  const syncPsd = async () => {
    await frame.click('[data-tour="import-pages"]');
    await page.getByRole("button", { name: "Choose a Folder…", exact: true }).click();
    await page.waitForFunction(() => window.TypeRApp.workFolderOpen());
  };
  if (psdFirst) {
    await syncPsd();
    await openSync();
    await page.getByText(`Work folder: ${marker}`, { exact: true }).waitFor();
    await page.locator("#modal[open]").getByRole("button", { name: "Close", exact: true }).click();
  }
  await manage("Choose TXT…");
  await waitText(`Page 1\n"": ${marker}\n\nPage 2\n"": Second page\n`);
  if (!psdFirst) await syncPsd();
};

(async () => {
  await launch();
  if (args.includes("--chapter-switch")) {
    await require("./script-chapter-switch")({
      work, manage, waitText, session: () => ({ app, page, frame }),
      restart: async () => { await exit(); await launch({ watchStartup: true }); },
    });
    return exit();
  }
  await page.evaluate(() => window.TypeRWorkspace.setVisible("typer", false));
  await frame.evaluate(() => {
    window.showOpenFilePicker = async () => {
      if (!navigator.userActivation.isActive) throw new Error("Missing picker activation");
      throw new Error("Test picker denied");
    };
  });
  await manage("Choose TXT…");
  await page.locator("#toast").filter({ hasText: "Sync TXT · Test picker denied" }).waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => window.TypeRWorkspace.isVisible("typer")), false);
  await page.evaluate(() => window.TypeRWorkspace.setVisible("typer", true));
  console.log("ok the TypeR menu and TXT warnings work with the panel hidden");
  if (opfs) {
    await writeFile(originalBytes);
    await page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      window.testHandle = await directory.getFileHandle("en.txt");
    });
  } else {
    await page.evaluate(() => Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} }));
    // The OS drag grants a native handle. Capture it before the image importer sees it.
    await page.evaluate(() => window.addEventListener("drop", event => {
      event.preventDefault(); event.stopImmediatePropagation();
      event.dataTransfer.items[0].getAsFileSystemHandle().then(handle => { window.testHandle = handle; });
    }, { capture: true, once: true }));
    await app.evaluate((_, file) => global.typerTest.openPaths([file]), file);
    await page.waitForFunction(() => window.testHandle);
  }
  await frame.evaluate(() => { window.showOpenFilePicker = async () => [window.parent.testHandle]; });
  await manage("Choose TXT…");
  await waitText(original);
  await waitStatus("en.txt");
  assert.equal(await frame.locator('.footer-actions [data-tour="sync-txt"]').count(), 0);
  console.log("ok file picker imports UTF-8 BOM/CRLF en.txt through the real panel reducer");
  await manage("Enable two-way sync");
  const panelEdit = original.replace("Hello!", "Edited in TypeR!");
  await frame.evaluate(text => window.testStore.dispatch({ type: "setText", text }), panelEdit);
  await waitFile("\uFEFF" + panelEdit.replace(/\n/g, "\r\n"));
  await page.waitForTimeout(1200);
  assert.equal(await text(), panelEdit);
  assert.equal(await syncTitle(), "Sync TXT… · en.txt");
  console.log(`ok two-way sync writes ${opfs ? "OPFS" : "native"} files, preserves BOM/CRLF, and avoids feedback loops`);
  await writeFile(original);
  await waitText(original);
  await frame.evaluate(() => window.testStore.dispatch({ type: "setCurrentLineIndex", index: 4 }));
  const changed = original.replace("Hello!", "Saved outside TypeR!");
  await writeFile(changed);
  await waitText(changed);
  assert.equal(await frame.evaluate(() => window.testStore.getState().currentLineIndex), 4);
  console.log("ok saved external edits appear without resetting the selected line");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "My unsaved panel edit" }));
  await writeFile(original);
  await waitStatus("TXT paused");
  assert.match(await page.locator("#toast").innerText(), /TXT paused.*TypeR › Sync TXT/);
  assert.equal(await text(), "My unsaved panel edit");
  assert.equal(await readFile(), original);
  await manage("Reload from file");
  await waitText(original);
  console.log("ok simultaneous edits preserve both copies until explicit reload");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "Keep the TypeR version" }));
  await writeFile(changed);
  await waitStatus("TXT paused");
  await manage("Save TypeR to file");
  await waitFile("Keep the TypeR version");
  await waitStatus("en.txt");
  await writeFile(original);
  await waitText(original);
  console.log("ok conflict can also be resolved explicitly by keeping TypeR's text");
  // Delay a real writable stream before commit to exercise races, not just
  // changes discovered by the next polling tick.
  const holdWrites = (afterClose = false) => frame.evaluate(afterClose => {
    const handle = window.parent.testHandle;
    const originalCreateWritable = handle.createWritable;
    window.writePending = false;
    const hold = async () => {
      window.writePending = true;
      await new Promise(resolve => { window.releaseWrite = resolve; });
    };
    // Pause only the panel's handle, so the fixture can edit via its own handle.
    handle.createWritable = async function (...args) {
      const writer = await originalCreateWritable.apply(this, args);
      return {
        write: async data => { await writer.write(data); if (!afterClose) await hold(); },
        close: async () => { await writer.close(); if (afterClose) await hold(); },
        abort: () => writer.abort()
      };
    };
  }, afterClose);
  const releaseWrite = () => frame.evaluate(() => {
    delete window.parent.testHandle.createWritable;
    window.releaseWrite();
  });
  await holdWrites();
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "A pending write" }));
  await frame.waitForFunction(() => window.writePending, null, { timeout: 15000 });
  await writeFile(changed);
  await releaseWrite();
  await waitStatus("TXT paused");
  assert.equal(await readFile(), changed);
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
  assert.equal(await readFile(), changed);
  assert.equal(await text(), "");
  await frame.evaluate(() => window.testStore.dispatch({ type: "switchTab", id: window.raceTab }));
  await waitFile("A write across a tab switch");
  await writeFile(original);
  await waitText(original);
  console.log("ok a tab switch aborts an in-flight write and resuming saves the correct tab");
  await frame.evaluate(() => {
    window.parent.testHandle.createWritable = async () => { throw new DOMException("Test write denied", "NotAllowedError"); };
    window.testStore.dispatch({ type: "setText", text: "Preserve this failed save" });
  });
  await waitStatus("TXT paused");
  assert.equal(await readFile(), original);
  assert.equal(await text(), "Preserve this failed save");
  await frame.evaluate(() => { delete window.parent.testHandle.createWritable; });
  await manage("Save TypeR to file");
  await waitFile("Preserve this failed save");
  await writeFile(original);
  await waitText(original);
  console.log("ok a refused write preserves both copies and can be retried explicitly");
  await frame.evaluate(() => { window.firstTab = window.testStore.getState().currentTabId; window.testStore.dispatch({ type: "addTab" }); });
  await frame.waitForFunction(() => window.testStore.getState().currentTabId !== window.firstTab);
  await writeFile(changed);
  await page.waitForTimeout(1300);
  assert.equal(await text(), "");
  await frame.evaluate(() => window.testStore.dispatch({ type: "switchTab", id: window.firstTab }));
  await waitText(changed);
  console.log("ok switching tabs isolates linked scripts");
  await holdWrites(true);
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "Committed before disconnect" }));
  await frame.waitForFunction(() => window.writePending, null, { timeout: 15000 });
  await waitFile("Committed before disconnect");
  await manage("Disconnect");
  const savedLink = () => frame.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open("typer-script-sources", 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      const key = `${window.parent.TypeRKit.activeStoragePath()}:${window.firstTab}`;
      return await new Promise((resolve, reject) => {
        const request = db.transaction("sources").objectStore("sources").getKey(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });
  assert.equal(await savedLink(), undefined, "disconnect removes the saved link while close is held");
  await releaseWrite();
  assert.equal(await savedLink(), undefined, "an old write completing must not restore a disconnected link");
  assert.equal(await text(), "Committed before disconnect");
  console.log("ok completion of a committed write does not resurrect a disconnected link");
  await manage("Choose TXT…");
  await waitStatus("en.txt");
  await manage("Enable two-way sync");
  await exit();
  await launch();
  await waitStatus("en.txt");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "Two-way after restart" }));
  await waitFile("Two-way after restart");
  await writeFile(original);
  await waitText(original);
  console.log("ok TXT handle and two-way mode survive restart");
  // Atomic replacement is the common save behavior of external editors.
  if (opfs) {
    await writeFile(changed);
  } else {
    fs.writeFileSync(file + ".new", changed);
    fs.renameSync(file + ".new", file);
  }
  await waitText(changed);
  if (!opfs) console.log("ok atomic native file replacement is read correctly");
  if (!opfs) {
    const replacement = path.join(work, "replacement.txt");
    const replacementText = 'Page 1\n"": A different script.\n';
    fs.writeFileSync(replacement, replacementText);
    await page.evaluate(() => {
      Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} });
    });
    const pickReplacement = async (candidate, holdWriteAccess = false) => {
      await page.evaluate(() => {
        window.replacementHandle = null;
        window.addEventListener("drop", async (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
          window.replacementHandle = await event.dataTransfer.items[0].getAsFileSystemHandle();
        }, { capture: true, once: true });
      });
      await app.evaluate((_, candidate) => global.typerTest.openPaths([candidate]), candidate);
      await page.waitForFunction(() => window.replacementHandle);
      await frame.evaluate((holdWriteAccess) => {
        const handle = window.parent.replacementHandle;
        if (holdWriteAccess) {
          const query = handle.queryPermission.bind(handle);
          const request = handle.requestPermission.bind(handle);
          let canWrite = false;
          handle.queryPermission = (options) => options.mode === "readwrite" && !canWrite ? Promise.resolve("prompt") : query(options);
          handle.requestPermission = (options) => options.mode === "readwrite" && !canWrite ? Promise.resolve("denied") : request(options);
          window.allowReplacementWrites = () => { canWrite = true; };
        }
        window.showOpenFilePicker = async () => [handle];
      }, holdWriteAccess);
      await manage("Choose another TXT…");
    };
    await pickReplacement(replacement, true);
    await waitText(replacementText);
    await openSync();
    await page.locator("#modal[open]").getByRole("button", { name: "Enable two-way sync", exact: true }).waitFor();
    await page.locator("#modal[open]").getByRole("button", { name: "Close", exact: true }).click();
    const replacementEdit = replacementText.replace("different", "revised");
    await frame.evaluate(text => window.testStore.dispatch({ type: "setText", text }), replacementEdit);
    await waitStatus("TXT paused");
    assert.equal(fs.readFileSync(replacement, "utf8"), replacementText);
    await frame.evaluate(() => window.allowReplacementWrites());
    await manage("Enable two-way sync");
    await waitStatus("replacement.txt");
    assert.equal(fs.readFileSync(replacement, "utf8"), replacementEdit);
    assert.equal(fs.readFileSync(file, "utf8"), changed);
    const invalid = path.join(work, "invalid.txt");
    fs.writeFileSync(invalid, Buffer.from([255, 254, 1]));
    await pickReplacement(invalid);
    await frame.waitForTimeout(1200);
    assert.equal(await text(), replacementEdit);
    assert.equal(await syncTitle(), "Sync TXT… · replacement.txt");
    assert.deepEqual(fs.readFileSync(invalid), Buffer.from([255, 254, 1]));
    await pickReplacement(file);
    await waitText(changed);
    await manage("Enable two-way sync");
    const textAfterRelink = changed.replace("Saved outside TypeR!", "Saved after relinking!");
    await frame.evaluate(text => window.testStore.dispatch({ type: "setText", text }), textAfterRelink);
    await waitFile(textAfterRelink);
    fs.writeFileSync(file, changed);
    await waitText(changed);
    console.log("ok replacement files require opt-in and failed imports keep the old link");
  }

  await frame.evaluate(() => { window.showOpenFilePicker = async () => { throw new DOMException("Cancelled", "AbortError"); }; });
  await manage("Choose another TXT…");
  assert.equal(await text(), changed);
  assert.equal(await syncTitle(), "Sync TXT… · en.txt");
  console.log("ok cancelled picker keeps the link");
  if (!opfs) {
    fs.renameSync(file, file + ".away");
    await waitStatus("TXT paused");
    assert.equal(await text(), changed);
    fs.renameSync(file + ".away", file);
    await manage("Reload from file");
    await waitStatus("en.txt");
    console.log("ok missing native file pauses safely and reconnects");
  }
  await manage("Disable two-way sync");
  await frame.evaluate(() => window.testStore.dispatch({ type: "setText", text: "Read-only panel edit" }));
  await waitStatus("TXT paused");
  assert.equal(await readFile(), changed);
  await manage("Reload from file");
  await waitText(changed);
  console.log("ok read-only mode still protects the source file");
  await openSync();
  await page.locator("#modal[open]").getByRole("button", { name: "Close", exact: true }).click();
  await manage("Disconnect");
  await waitStatus("");
  await writeFile(original);
  await page.waitForTimeout(1300);
  assert.equal(await text(), changed);
  await exit();
  await launch();
  assert.equal(await syncTitle(), "Sync TXT…");
  assert.equal(await readFile(), original);
  console.log("ok disconnect survives restart and source file remains unchanged");
  if (!opfs) {
    const psd = Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const { ops } = window.TypeRPhotoshop;
      const doc = await ops.openBlob(new File([blob], "fixture.png"), "fixture.png");
      const bytes = Array.from(new Uint8Array(await window.TypeRPSD.write(doc, "01.psd")));
      ops.closeDoc(doc);
      Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} });
      return bytes;
    }));
    const series = ["Series A", "Series B"].map((marker, index) => {
      const folder = path.join(work, marker);
      fs.mkdirSync(folder);
      for (const name of index ? ["01.psd", "02.psd", "03.psd"] : ["01.psd", "02.psd"]) {
        const page = path.join(folder, name);
        fs.writeFileSync(page, psd);
        fs.utimesSync(page, 1700000000, 1700000000);
      }
      const script = path.join(folder, "en.txt");
      fs.writeFileSync(script, `Page 1\n"": ${marker}\n\nPage 2\n"": Second page\n`);
      return [folder, script, marker];
    });
    const first = await frame.evaluate(() => window.testStore.getState().currentTabId);
    await linkWorkFolder(...series[0], true);
    await waitForWorkPage("Series A", "01.psd", 2);
    await page.evaluate(() => window.TypeRPhotoshop.ops.newLayer("Unsaved in A"));
    await frame.evaluate(() => window.testStore.dispatch({ type: "addTab", name: "Series B" }));
    await frame.waitForFunction(id => window.testStore.getState().currentTabId !== id, first);
    const second = await frame.evaluate(() => window.testStore.getState().currentTabId);
    await linkWorkFolder(...series[1], false);
    await waitForWorkPage("Series B", "01.psd", 3);
    assert.equal(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)), false);
    await frame.evaluate(() => window.testStore.dispatch({ type: "setCurrentLineIndex", index: 4 }));
    await waitForWorkPage("Series B", "02.psd", 3);
    const select = id => frame.evaluate(id => window.testStore.dispatch({ type: "switchTab", id }), id);
    await select(first);
    await waitForWorkPage("Series A", "01.psd", 2);
    assert.equal(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)), true);
    await select(second);
    await waitForWorkPage("Series B", "02.psd", 3);
    console.log("ok Sync PSD sets each tab's work folder before or after TXT linking, with same-name documents kept separate");

    await exit();
    await launch();
    await waitForWorkPage("Series B", "02.psd", 3);
    await select(first);
    await waitForWorkPage("Series A", "01.psd", 2);
    assert.equal(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)), true);
    assert.equal(await page.evaluate(() => window.TypeRApp.save()), true);
    assert.notDeepEqual(fs.readFileSync(path.join(series[0][0], "01.psd")), psd);
    assert.deepEqual(fs.readFileSync(path.join(series[1][0], "01.psd")), psd);
    await frame.click('[data-tour="import-pages"].is-active');
    await page.waitForFunction(() => !window.TypeRApp.workFolderOpen() && !window.TypeRApp.chapter());
    await select(second);
    await waitForWorkPage("Series B", "02.psd", 3);
    console.log("ok both folder links survive restart and unlink affects only one tab");
  }

  await exit();
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  // A failed assertion can leave a dirty fixture open with a save prompt.
  if (app) await quit();
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
});
