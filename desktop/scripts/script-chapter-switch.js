// node scripts/test-script-sync.js --chapter-switch [packaged executable]
// Real editor, store and disk handles. Only the file chooser result is supplied by the test.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ work, manage, waitText, session, restart }) => {
  let { app, page, frame } = session();
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    canvas.getContext("2d").fillRect(0, 0, 32, 32);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const { ops } = window.TypeRPhotoshop;
    const doc = await ops.openBlob(new File([blob], "fixture.png"), "fixture.png");
    const psd = await window.TypeRPSD.write(doc, "fixture.psd");
    ops.closeDoc(doc);
    return [Array.from(new Uint8Array(await blob.arrayBuffer())), Array.from(new Uint8Array(psd))];
  });
  const [png, psd] = bytes.map(bytes => Buffer.from(bytes));
  const chapter = (name, data = png, ext = "png") => {
    const folder = path.join(work, name);
    fs.mkdirSync(folder);
    const text = Array.from({ length: 12 }, (_, i) => {
      fs.writeFileSync(path.join(folder, String(i + 1).padStart(3, "0") + "." + ext), data);
      return `Page ${i + 1}\n"": ${name} ${i + 1}\n`;
    }).join("\n");
    const script = path.join(folder, "en.txt");
    fs.writeFileSync(script, text);
    return { folder, script, text };
  };
  const pick = async ({ folder, script }) => {
    await page.evaluate(() => {
      Object.defineProperty(window, "TypeRDesktopOpening", { configurable: true, get: () => false, set() {} });
      window.picked = null;
      window.addEventListener("drop", async event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        window.picked = await Promise.all(Array.from(event.dataTransfer.items, item => item.getAsFileSystemHandle()));
      }, { capture: true, once: true });
    });
    await app.evaluate((_, paths) => global.typerTest.openPaths(paths), [folder, script]);
    await page.waitForFunction(() => window.picked?.length === 2);
    await page.evaluate(() => { delete window.TypeRDesktopOpening; });
    await frame.evaluate(() => {
      const handles = window.parent.picked;
      window.showOpenFilePicker = async () => [handles.find(handle => handle.kind === "file")];
      window.parent.showDirectoryPicker = async () => handles.find(handle => handle.kind === "directory");
    });
  };
  const onPage = (name, count = 12) => page.waitForFunction(({ name, count }) => {
    const panel = document.querySelector("iframe").contentWindow;
    return !panel.__typerWeb.switchingPages() && panel.testStore.getState().images.length === count &&
      window.TypeRPhotoshop.app.doc?.name === name;
  }, { name, count });
  // waitForFunction treats the Promise itself as truthy. Poll the resolved
  // result when checking the actual directory or the saved handles.
  const waitForHandles = async (check, args) => {
    const deadline = Date.now() + 10000;
    do {
      if (await page.evaluate(check, args)) return;
      await page.waitForTimeout(50);
    } while (Date.now() < deadline);
    throw new Error("Timed out verifying native file handles");
  };
  const a = chapter("Series A", psd, "psd");
  await pick(a);
  await manage("Choose TXT…");
  await waitText(a.text);
  await manage("Link work folder…");
  await onPage("001.psd");
  await page.evaluate(() => {
    window.showDirectoryPicker = async options => {
      window.pickerStart = options.startIn;
      throw new DOMException("Cancelled", "AbortError");
    };
  });
  await manage("Change work folder…");
  await page.waitForFunction(() => window.pickerStart);
  assert.equal(await page.evaluate(() => window.pickerStart.isSameEntry(window.picked.find(h => h.kind === "file"))), true);
  await onPage("001.psd");
  assert.equal(await frame.evaluate(() => window.testStore.getState().text), a.text);
  console.log("ok work folder picker starts beside the linked TXT and cancellation preserves the chapter");

  const select = index => frame.evaluate(index => window.testStore.dispatch({ type: "setCurrentLineIndex", index }), index);
  const autoClose = async value => {
    await frame.evaluate(value => window.testStore.dispatch({ type: "setAutoClosePSD", value }), value);
    await frame.waitForFunction(value => window.testStore.getState().autoClosePSD === value, value);
  };
  const tabs = () => page.evaluate(() => window.TypeRPhotoshop.app.docs.map(doc => doc.name));
  const trace = () => page.evaluate(() => {
    window.stopTrace?.();
    window.pageTrace = [];
    window.stopTrace = window.TypeRPhotoshop.on((type, doc) => {
      if (type === "document" && doc) window.pageTrace.push(doc.name);
    });
  });
  const onlyShown = async (name, count) => {
    await onPage(name, count);
    await page.waitForFunction(() => {
      const panel = document.querySelector("iframe").contentWindow;
      return panel.testStore.getState().lastOpenedImagePath === window.TypeRPhotoshop.app.doc.path;
    });
    assert.deepEqual(await page.evaluate(() => [...new Set(window.pageTrace)]), [name]);
  };
  const raw = chapter("Raw");
  await autoClose(false);
  await select(28);
  await onPage("010.psd");
  await pick(raw);
  await trace();
  await manage("Change work folder…");
  await onlyShown("010.png");
  assert.equal(await frame.evaluate(() => window.testStore.getState().currentLineIndex), 28);
  assert.ok((await tabs()).includes("010.psd"));
  console.log("ok relinking a PSD chapter to PNG pages opens the selected page directly");

  // Close a tab while comparing its handle. A released document
  // must be decoded again even if its old path and handle are still a match.
  const pauseMatch = name => page.evaluate(name => {
    const proto = FileSystemFileHandle.prototype;
    const same = proto.isSameEntry;
    window.finishMatch = null;
    proto.isSameEntry = async function (other) {
      const result = await same.call(this, other);
      if (result && this.name === name) {
        proto.isSameEntry = same;
        window.oldId = window.TypeRPhotoshop.app.docs.find(doc => doc.handle === other)?.id;
        await new Promise(resolve => { window.finishMatch = resolve; });
      }
      return result;
    };
  }, name);
  await pick(a);
  await pauseMatch("010.psd");
  await manage("Change work folder…");
  await page.waitForFunction(() => window.finishMatch);
  await page.locator('.tab[title="010.psd"] .tab__close').click();
  await page.waitForFunction(() => !window.TypeRPhotoshop.app.docs.some(d => d.id === window.oldId));
  await trace();
  await page.evaluate(() => window.finishMatch());
  await onlyShown("010.psd");
  assert.equal(await page.evaluate(() => window.TypeRPhotoshop.app.doc.id === window.oldId), false);
  console.log("ok closing a tab during folder matching never revives its released document");

  const empty = path.join(work, "Empty");
  fs.mkdirSync(empty);
  await pick({ folder: empty, script: a.script });
  await manage("Change work folder…");
  await page.locator("#toast").filter({ hasText: "There is no PSD" }).waitFor();
  await onPage("010.psd");
  await select(31);
  await onPage("011.psd");
  console.log("ok an empty folder leaves the old work folder and navigation intact");

  const b = chapter("Series B", psd, "psd");
  const relink = async destination => {
    await pick(destination);
    await manage("Change work folder…");
  };
  const inFolder = async () => waitForHandles(async () => {
    const doc = window.TypeRPhotoshop.app.doc;
    const folder = window.picked.find(handle => handle.kind === "directory");
    return doc?.handle && (await folder.resolve(doc.handle))?.[0] === doc.name;
  });
  const currentId = () => page.evaluate(() => window.TypeRPhotoshop.app.doc.id);
  const stillOpen = id => page.evaluate(id => window.TypeRPhotoshop.app.docs.some(doc => doc.id === id), id);
  const edit = () => page.evaluate(() => { window.TypeRPhotoshop.ops.newLayer("Unsaved work"); });
  const answer = async label => {
    const dialog = page.locator("#modal[open]").filter({ hasText: "Save your changes before closing?" });
    await dialog.getByRole("button", { name: label, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  await autoClose(true);
  const outgoing = await currentId();
  const priorTabs = await tabs();
  await relink(b);
  await inFolder();
  await onPage("011.psd");
  assert.equal(await stillOpen(outgoing), false);
  assert.deepEqual((await tabs()).sort(), priorTabs.sort(), "only the outgoing linked page should close");
  console.log("ok Auto close replaces a clean linked page, including identical names, without closing other tabs");

  await edit();
  const dirty = await currentId();
  await relink(a);
  await answer("Cancel");
  await inFolder();
  await onPage("011.psd");
  assert.equal(await stillOpen(dirty), true);
  await relink(b);
  await inFolder();
  await onPage("011.psd");
  assert.equal(await currentId(), dirty);
  assert.equal(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)), true);
  await relink(a);
  await answer("Save");
  await onPage("011.psd");
  assert.equal(await stillOpen(dirty), false);
  assert.deepEqual(fs.readFileSync(path.join(a.folder, "011.psd")), psd);
  assert.notDeepEqual(fs.readFileSync(path.join(b.folder, "011.psd")), psd);
  await edit();
  const discard = await currentId();
  await relink(raw);
  await answer("Don't save");
  await onPage("011.png");
  assert.equal(await stillOpen(discard), false);
  assert.deepEqual(fs.readFileSync(path.join(a.folder, "011.psd")), psd);
  console.log("ok Cancel preserves edits, Save writes only the outgoing PSD, and Don't save leaves disk alone");

  await relink(a);
  await onPage("011.psd");
  await edit();
  const protectedId = await currentId();
  await page.evaluate(() => {
    const { handle } = window.TypeRPhotoshop.app.doc;
    handle.createWritable = async () => {
      delete handle.createWritable;
      throw new Error("Simulated PSD write failure");
    };
  });
  await relink(raw);
  await answer("Save");
  await onPage("011.png");
  assert.equal(await stillOpen(protectedId), true);
  assert.deepEqual(fs.readFileSync(path.join(a.folder, "011.psd")), psd);
  await relink(a);
  await onPage("011.psd");
  assert.equal(await currentId(), protectedId);
  assert.equal(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)), true);
  const startSave = async () => {
    await page.evaluate(() => {
      const { app, on } = window.TypeRPhotoshop;
      const { handle, id } = app.doc;
      window.finishSave = null;
      handle.createWritable = async function (...args) {
        delete this.createWritable;
        const allowWrite = await new Promise(resolve => { window.finishSave = resolve; });
        if (!allowWrite) throw new Error("Simulated PSD write failure");
        return this.createWritable(...args);
      };
      window.openedDuringSave = [];
      const stop = on((type, doc) => {
        if (type === "document" && doc && doc.id !== id) window.openedDuringSave.push(doc.name);
      });
      window.saved = window.TypeRApp.save().finally(stop);
    });
    await page.waitForFunction(() => window.finishSave);
  };
  const finishSave = async allowWrite => {
    const saved = await page.evaluate(allow => { window.finishSave(allow); return window.saved; }, allowWrite);
    assert.deepEqual(await page.evaluate(() => window.openedDuringSave), [], "no other page may open during Save");
    return saved;
  };
  await pick(raw);
  await startSave();
  await manage("Change work folder…");
  await frame.waitForFunction(() => window.__typerWeb.switchingPages());
  assert.equal(await currentId(), protectedId);
  assert.equal(await finishSave(true), true);
  await onPage("011.png");
  assert.equal(await stillOpen(protectedId), false);
  assert.notDeepEqual(fs.readFileSync(path.join(a.folder, "011.psd")), psd);
  console.log("ok a failed save retains edits and an in-flight save completes before switching");

  const broken = chapter("Broken", Buffer.from("unreadable"), "psd");
  const good = await currentId();
  await relink(broken);
  await page.locator("#toast").filter({ hasText: "Sync TXT" }).waitFor({ timeout: 5000 });
  await onPage("011.png");
  assert.equal(await currentId(), good);
  await select(34);
  await onPage("012.png");
  console.log("ok a failed destination decode preserves the previous page and linked navigation");

  // Let the real desktop picker bridge supply both handles. The main process
  // gets exactly the file path an OS dialog would return, never a folder path.
  const choose = async file => {
    const { app } = session();
    await app.evaluate(({ dialog }, file) => {
      const real = dialog.showOpenDialog;
      dialog.showOpenDialog = async (_, options) => {
        dialog.showOpenDialog = real;
        if (!options.filters[0].extensions.includes("txt") || !/folder/i.test(options.buttonLabel)) {
          throw new Error("Expected the combined TXT and work folder picker");
        }
        return { canceled: !file, filePaths: file ? [file] : [] };
      };
    }, file);
    await manage("Choose another TXT…");
  };
  const savedPair = async (marker, name, folder = marker, twoWay = false) => {
    const { page } = session();
    await waitForHandles(async ({ marker, name, folder, twoWay }) => {
      const panel = document.querySelector("iframe").contentWindow;
      const state = panel.testStore.getState();
      const doc = window.TypeRPhotoshop.app.doc;
      if (panel.__typerWeb.switchingPages() || doc?.name !== name || !state.text.includes(marker)) return false;
      const db = await new Promise(resolve => {
        const request = indexedDB.open("typer-script-sources", 1);
        request.onsuccess = () => resolve(request.result);
      });
      const saved = await new Promise(resolve => {
        const key = window.TypeRKit.activeStoragePath() + ":" + state.currentTabId;
        const request = db.transaction("sources").objectStore("sources").get(key);
        request.onsuccess = () => resolve(request.result);
      });
      db.close();
      return saved?.folder?.name === folder && saved.twoWay === twoWay &&
        saved.handle.name === "en.txt" && (await (await saved.handle.getFile()).text()).includes(marker) &&
        (folder !== marker || (await saved.folder.resolve(saved.handle))?.[0] === "en.txt") &&
        (await saved.folder.resolve(doc.handle))?.[0] === name;
    }, { marker, name, folder, twoWay }).catch(async error => {
      const info = await frame.evaluate(() => {
        const state = window.testStore.getState();
        return { page: window.parent.TypeRPhotoshop.app.doc?.name, line: state.currentLineIndex,
          path: state.lastOpenedImagePath, script: state.text.slice(0, 80), images: state.images.length,
          modal: window.parent.document.querySelector("#modal[open]")?.innerText, trace: window.parent.pageTrace };
      });
      throw new Error(`Expected ${marker} with ${folder}/${name}: ${JSON.stringify(info)}`, { cause: error });
    });
  };
  const c = chapter("Series C");
  await manage("Enable two-way sync");
  await savedPair("Series A", "012.png", "Raw", true);
  await trace();
  const old = await currentId();
  await choose(c.script);
  await savedPair("Series C", "001.png");
  await onlyShown("001.png");
  assert.equal(await stillOpen(old), false);
  assert.equal(await frame.evaluate(() => window.testStore.getState().currentLineIndex), 1);
  await select(28);
  await savedPair("Series C", "010.png");
  console.log("ok choosing another TXT starts a new chapter on its own first page with native work folder handles");

  const extra = path.join(empty, "en.txt");
  fs.writeFileSync(extra, c.text.replaceAll("Series C", "Separate artwork"));
  const ask = page.locator("#modal[open]").filter({ hasText: "Choose the work folder for this TXT." });
  await page.evaluate(() => {
    const native = window.TypeRPickChapter;
    window.TypeRPickChapter = async () => {
      window.TypeRPickChapter = native;
      const picked = await native();
      picked.folder.values = () => { throw new DOMException("Denied", "NotAllowedError"); };
      return picked;
    };
  });
  await choose(chapter("Inaccessible").script);
  await ask.getByRole("button", { name: "Cancel", exact: true }).click();
  await savedPair("Series C", "010.png");
  await choose(null);
  await choose(extra);
  await ask.getByRole("button", { name: "Cancel", exact: true }).click();
  await savedPair("Series C", "010.png");
  const invalid = path.join(empty, "invalid.txt");
  fs.writeFileSync(invalid, Buffer.from([0xff, 0xff, 0xff]));
  await choose(invalid);
  await page.locator("#toast").filter({ hasText: "Sync TXT" }).waitFor({ timeout: 5000 });
  await savedPair("Series C", "010.png");
  await pick({ folder: b.folder, script: extra });
  await page.evaluate(() => {
    window.showDirectoryPicker = async options => {
      window.correctHint = await options.startIn.isSameEntry(window.picked.find(h => h.kind === "file"));
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  const chooseFolder = () => ask.getByRole("button", { name: "Choose a Folder…", exact: true }).click();
  await choose(extra);
  await chooseFolder();
  await page.waitForFunction(() => window.correctHint);
  await savedPair("Series C", "010.png");
  console.log("ok cancelled native selection, cancelled fallback, invalid TXT and denied folder leave the pair intact");

  await pick({ folder: b.folder, script: extra });
  await trace();
  await choose(extra);
  await chooseFolder();
  await onlyShown("001.psd");
  await inFolder();
  await savedPair("Separate artwork", "001.psd", "Series B");
  await waitText(fs.readFileSync(extra, "utf8"));
  assert.deepEqual(fs.readFileSync(c.script, "utf8"), c.text);
  console.log("ok a TXT with no pages next to it accepts a separate work folder");

  // On the web there is no implicit permission for a file's parent directory.
  const web = chapter("Browser");
  await pick(web);
  await page.evaluate(() => {
    window.nativeChapter = window.TypeRPickChapter;
    delete window.TypeRPickChapter;
  });
  await manage("Choose another TXT…");
  await chooseFolder();
  await page.evaluate(() => { window.TypeRPickChapter = window.nativeChapter; });
  await savedPair("Browser", "001.png");
  console.log("ok the browser fallback links the folder explicitly");

  const firstTab = await frame.evaluate(() => window.testStore.getState().currentTabId);
  await pick(a);
  await page.evaluate(() => {
    window.TypeRPickChapter = async () => {
      await new Promise(resolve => { window.releasePicker = resolve; });
      window.TypeRPickChapter = window.nativeChapter;
      return { handle: window.picked.find(h => h.kind === "file"), folder: window.picked.find(h => h.kind === "directory") };
    };
  });
  await manage("Choose another TXT…");
  await page.waitForFunction(() => window.releasePicker);
  await frame.evaluate(() => window.testStore.dispatch({ type: "addTab", name: "Unaffected" }));
  await page.waitForFunction(() => !window.TypeRApp.workFolderOpen());
  await frame.evaluate(id => window.testStore.dispatch({ type: "switchTab", id }), firstTab);
  await savedPair("Browser", "001.png");
  await page.evaluate(() => window.releasePicker());
  await page.waitForFunction(() => window.TypeRPickChapter === window.nativeChapter);
  await savedPair("Browser", "001.png");
  console.log("ok a late picker cannot replace a script after switching tabs and back");

  await page.evaluate(() => {
    window.showDirectoryPicker = () => new Promise(resolve => {
      window.releaseFolder = () => resolve(window.picked.find(h => h.kind === "directory"));
    });
  });
  await manage("Change work folder…");
  await page.waitForFunction(() => window.releaseFolder);
  await frame.evaluate(() => window.testStore.dispatch({ type: "addTab", name: "Independent" }));
  await page.waitForFunction(() => !window.TypeRApp.workFolderOpen());
  await frame.evaluate(id => window.testStore.dispatch({ type: "switchTab", id }), firstTab);
  await savedPair("Browser", "001.png");
  await page.evaluate(() => window.releaseFolder());
  await savedPair("Browser", "001.png");
  console.log("ok a late folder choice is ignored even after returning to the original script tab");

  // Pause after the real read, just before TypeR can activate the destination.
  const pauseBeforeOpen = async script => {
    await page.evaluate(() => {
      const { ops } = window.TypeRPhotoshop;
      const read = ops.readDetached;
      window.releaseDecode = null;
      ops.readDetached = async function (...args) {
        ops.readDetached = read;
        const doc = await read.apply(this, args);
        window.decodingId = doc.id;
        await new Promise(resolve => { window.releaseDecode = resolve; });
        return doc;
      };
    });
    await choose(script);
    await page.waitForFunction(() => window.releaseDecode);
  };
  // The first page can finish decoding long after its script tab was left.
  await pauseBeforeOpen(chapter("Interrupted").script);
  await frame.evaluate(() => window.testStore.dispatch({ type: "addTab", name: "While loading" }));
  await frame.waitForFunction(id => window.testStore.getState().currentTabId !== id, firstTab);
  await page.evaluate(() => window.releaseDecode());
  await page.waitForFunction(() => !window.TypeRApp.workFolderOpen());
  assert.equal(await stillOpen(await page.evaluate(() => window.decodingId)), false);
  await frame.evaluate(id => window.testStore.dispatch({ type: "switchTab", id }), firstTab);
  await savedPair("Browser", "001.png");
  console.log("ok a late page decode never publishes an abandoned chapter or revives its document");

  const line = () => frame.evaluate(() => window.testStore.getState().currentLineIndex);
  const returnTo = async (script, marker, name, expectedLine, folder = marker) => {
    await trace();
    await choose(script);
    await savedPair(marker, name, folder);
    await onlyShown(name);
    assert.equal(await line(), expectedLine);
  };
  await returnTo(c.script, "Series C", "010.png", 28);
  await returnTo(a.script, "Series A", "012.png", 34, "Raw");
  await returnTo(extra, "Separate artwork", "001.psd", 1, "Series B");
  await select(13);
  await savedPair("Separate artwork", "005.psd", "Series B");
  console.log("ok returning en.txt files restore independent positions, manual artwork choices and read-only mode");

  const dialogue = chapter("Dialogue");
  const revised = dialogue.text.replace('"": Dialogue 6', '"": Dialogue 6\n"": Another line\n"": Last line');
  fs.writeFileSync(dialogue.script, revised);
  await returnTo(dialogue.script, "Dialogue", "001.png", 1);
  await select(18);
  await savedPair("Dialogue", "006.png");
  const same = await currentId();
  const inserted = revised.replace("Page 2", '"": A\n"": B\n"": C\nPage 2');
  fs.writeFileSync(dialogue.script, inserted);
  await choose(dialogue.script);
  await waitText(inserted);
  await savedPair("Dialogue", "006.png");
  assert.equal(await line(), 21);
  fs.writeFileSync(dialogue.script, revised);
  await manage("Reload from file");
  await waitText(revised);
  await savedPair("Dialogue", "006.png");
  assert.equal(await currentId(), same);
  assert.equal(await line(), 18);
  const reopen = async (marker, name) => {
    await restart();
    ({ app, page, frame } = session());
    await savedPair(marker, name);
    // A restore loop can visit the right page repeatedly on its way to a
    // different one. Check every panel request after the first paint.
    await page.waitForTimeout(500);
    const opens = await frame.evaluate(() => window.startupTraffic.opens);
    assert.ok(opens.length <= 4 && opens.every(call => call.includes(`"web-file://${name}"`)), JSON.stringify(opens));
    await savedPair(marker, name);
  };
  await reopen("Dialogue", "006.png");
  assert.equal(await line(), 18);
  assert.ok(!(await tabs()).includes("005.psd"), "the auto-closed page must stay closed");
  await returnTo(extra, "Separate artwork", "005.psd", 13, "Series B");
  console.log("ok same-file reload and restart keep the active page and line, closed pages and separate artwork links");

  const shifted = revised.replace('"": Dialogue 1\n', '"": Dialogue 1\n"": Inserted earlier\n');
  fs.writeFileSync(dialogue.script, shifted);
  await returnTo(dialogue.script, "Dialogue", "006.png", 19);
  await returnTo(c.script, "Series C", "010.png", 28);
  fs.writeFileSync(dialogue.script, dialogue.text);
  await returnTo(dialogue.script, "Dialogue", "006.png", 16);
  await returnTo(c.script, "Series C", "010.png", 28);
  fs.writeFileSync(dialogue.script, dialogue.text.split("Page 3")[0]);
  await returnTo(dialogue.script, "Dialogue", "001.png", 1);
  console.log("ok earlier insertions keep the same page and line, deleted lines stay on their page and missing sections start at Page 1");

  const cover = chapter("With cover");
  fs.writeFileSync(cover.script, cover.text.replace('"": With cover 1\n', ''));
  await returnTo(cover.script, "With cover", "001.png", 0);
  await reopen("With cover", "001.png");
  assert.equal(await line(), 0);
  await select(3);
  await savedPair("With cover", "002.png");
  console.log("ok a textless cover stays on Page 1 through restart and navigation still reaches Page 2");

  const twin = chapter("Twin");
  fs.writeFileSync(twin.script, c.text);
  await returnTo(twin.script, "Series C", "001.png", 1, "Twin");
  await returnTo(c.script, "Series C", "010.png", 28);
  await returnTo(twin.script, "Series C", "001.png", 1, "Twin");
  fs.renameSync(path.join(c.folder, "010.png"), path.join(c.folder, "010.offline"));
  await trace();
  await choose(c.script);
  await savedPair("Series C", "001.png");
  await onlyShown("001.png", 11);
  assert.equal(await line(), 1);
  console.log("ok identical TXT contents stay independent and a missing numbered page never opens the following page");

  // The native TXT picker shares the path used for ordinary system opens.
  for (const [name, data] of [["outside.png", png], ["outside.psd", psd]]) {
    const file = path.join(work, name);
    fs.writeFileSync(file, data);
    await app.evaluate((_, file) => global.typerTest.openPaths([file]), file);
    await page.waitForFunction(name => {
      const doc = window.TypeRPhotoshop.app.doc;
      return doc?.name === name && doc.handle instanceof FileSystemFileHandle;
    }, name);
  }
  const unrelated = await currentId();
  await returnTo(extra, "Separate artwork", "005.psd", 13, "Series B");
  assert.equal(await stillOpen(unrelated), true);
  console.log("ok system file opens keep real handles and auto-close leaves an unrelated foreground document open");

  await autoClose(false);
  const shared = await currentId();
  await edit();
  await returnTo(b.script, "Series B", "001.psd", 1);
  await returnTo(extra, "Separate artwork", "005.psd", 13, "Series B");
  assert.equal(await currentId(), shared);
  assert.ok(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)));
  await autoClose(true);
  await choose(b.script);
  await answer("Cancel");
  await savedPair("Series B", "001.psd");
  assert.equal(await stillOpen(shared), true);
  await returnTo(extra, "Separate artwork", "005.psd", 13, "Series B");
  await choose(b.script);
  await answer("Don't save");
  await savedPair("Series B", "001.psd");
  assert.equal(await stillOpen(shared), false);
  assert.deepEqual(fs.readFileSync(path.join(b.folder, "005.psd")), psd);
  console.log("ok switching TXT files sharing one artwork folder honors Auto close and leaves unsaved edits under user control");

  const next = chapter("Next chapter", psd, "psd");
  await autoClose(false);
  await edit();
  const saving = await currentId();
  await startSave();
  await choose(next.script);
  await frame.waitForFunction(() => window.__typerWeb.switchingPages() || window.testStore.getState().text.includes("Next chapter"));
  assert.equal(await finishSave(false), false);
  await frame.waitForFunction(() => !window.__typerWeb.switchingPages());
  assert.equal(await currentId(), saving, "failed Save must keep the original PSD in front");
  await savedPair("Series B", "001.psd");
  assert.ok(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)));
  assert.deepEqual(fs.readFileSync(path.join(b.folder, "001.psd")), psd);
  assert.deepEqual(fs.readFileSync(path.join(next.folder, "001.psd")), psd);
  console.log("ok a failed pending save keeps the old TXT, work folder and unsaved PSD together with Auto close off");

  await pauseBeforeOpen(next.script);
  await startSave();
  assert.equal(await finishSave(false), false);
  await page.evaluate(() => window.releaseDecode());
  await frame.waitForFunction(() => !window.__typerWeb.switchingPages());
  assert.equal(await currentId(), saving, "a save that failed during decoding must cancel the switch");
  await savedPair("Series B", "001.psd");
  assert.ok(await page.evaluate(() => window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc)));
  console.log("ok a save that starts and fails while loading the destination preserves the original chapter");

  await pauseBeforeOpen(next.script);
  await startSave();
  await page.evaluate(() => window.releaseDecode());
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await finishSave(true), true);
  await savedPair("Next chapter", "001.psd");
  assert.equal(await stillOpen(saving), true);
  assert.notDeepEqual(fs.readFileSync(path.join(b.folder, "001.psd")), psd);
  assert.deepEqual(fs.readFileSync(path.join(next.folder, "001.psd")), psd);
  console.log("ok a save started during the new page read finishes before relinking and leaves the old tab open");

  // Save As gives the matched tab a new handle, even for the same file.
  const saveAsDuringMatch = async destination => {
    await pick(destination);
    await pauseMatch("001.psd");
    await choose(b.script);
    await page.waitForFunction(() => window.finishMatch);
    assert.equal(await page.evaluate(() => window.oldId), saving);
    await startSave();
    assert.ok(await page.evaluate(async () => {
      const doc = window.TypeRPhotoshop.app.docs.find(doc => doc.id === window.oldId);
      const before = doc.handle;
      const folder = window.picked.find(handle => handle.kind === "directory");
      const picker = window.showSaveFilePicker;
      window.showSaveFilePicker = () => folder.getFileHandle("001.psd");
      try {
        return await window.TypeRApp.saveAs(doc) && doc.handle !== before;
      } finally {
        window.showSaveFilePicker = picker;
      }
    }));
    await page.evaluate(() => window.finishMatch());
    assert.equal(await finishSave(true), true);
    await frame.waitForFunction(() => !window.__typerWeb.switchingPages());
    await savedPair("Series B", "001.psd");
  };
  await saveAsDuringMatch(b);
  assert.equal(await currentId(), saving, "Save As to the same file must reuse its tab");
  console.log("ok Save As to the same file during a relink preserves the existing tab");

  await returnTo(next.script, "Next chapter", "001.psd", 1);
  await saveAsDuringMatch(chapter("Save As copy", psd, "psd"));
  assert.notEqual(await currentId(), saving, "Save As must invalidate the earlier file match");
  assert.equal(await stillOpen(saving), true);
  console.log("ok Save As during a relink cannot redirect the selected chapter to a different file");
};
