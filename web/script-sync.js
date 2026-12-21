// Each script tab owns its own persistent TXT handle and optional write-back;
// the panel's small store adapter keeps imports on its normal setText path.
(function () {
  "use strict";
  const normalize = (text) => String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // Blob.text() strips the BOM. Keep it for write-back, and reject non-UTF-8
  // bytes instead of replacing them and later saving a corrupted script.
  const fileText = async (file) => new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(await file.arrayBuffer());
  let database;
  const record = async (key, value) => {
    if (!database) database = new Promise((resolve, reject) => {
      // Keep restored handles usable by the editor when this iframe is reloaded.
      const request = window.parent.indexedDB.open("typer-script-sources", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("sources");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await database;
    return new Promise((resolve, reject) => {
      const tx = db.transaction("sources", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("sources");
      const request = value === undefined ? store.get(key) : value === null ? store.delete(key) : store.put(value, key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  };

  const connect = (store, switchPages, scriptSync) => {
    if (typeof window.showOpenFilePicker !== "function") return;
    const app = window.parent.TypeRApp;
    const T = (text) => app.T(text);
    const sources = new Map();
    const loading = new Map();
    let disposed = false, busy = false, dialog = null;
    let activeTab, activeFolder;
    const storagePath = window.parent.TypeRKit.activeStoragePath();
    const key = (id) => storagePath + ":" + id;
    const notice = (text) => app.toast(text, true);
    const syncError = (error) => notice(T("Sync TXT") + " · " + error.message);
    const load = async (id) => {
      if (sources.has(id)) return sources.get(id);
      if (!loading.has(id)) {
        loading.set(id, record(key(id)).catch(() => {
          if (!disposed) notice(T("TXT paused") + " · " + T("Choose TXT…"));
        }).then((saved) => {
          if (!sources.has(id)) sources.set(id, saved || null);
          return sources.get(id);
        }).finally(() => loading.delete(id)));
      }
      return loading.get(id);
    };
    const getSource = (id) => {
      const saved = sources.get(id);
      return saved?.handle ? saved : null;
    };
    const syncMode = (source) => source.twoWay ? T("Edits are saved automatically.") : T("Read-only sync");
    const update = () => {
      if (disposed) return;
      const id = store.getState().currentTabId;
      if (dialog && dialog.id !== id) dialog.close();
      const source = getSource(id);
      const folder = sources.get(id)?.folder;
      if (id !== activeTab || folder !== activeFolder) {
        const initial = activeTab === undefined;
        activeTab = id;
        activeFolder = folder;
        switchPages(async (latest) => {
          const saved = await load(id);
          const current = () => latest() && !disposed && store.getState().currentTabId === id;
          if (!current()) return;
          activeFolder = saved?.folder;
          update();
          const changed = await app.switchWorkFolder(activeFolder, store.getState().lastOpenedImagePath, current);
          if (current() && !initial && !changed) app.linkPages();
        }).catch((error) => {
          if (!disposed && store.getState().currentTabId === id) syncError(error);
        });
      }
      const pending = source?.twoWay && normalize(store.getState().text || "") !== source.text;
      const name = source?.handle.name;
      const status = !source ? "" : source.paused ? T("TXT paused") : pending ? T("TXT pending")
        : name.length > 30 ? name.slice(0, 26) + "…" : name;
      const ready = sources.has(id);
      if (ready !== !!scriptSync.txt || (ready && status !== scriptSync.txt.status)) {
        scriptSync.txt = ready ? { status, open } : null;
        // The native Mac menu also follows changes made by the polling timer.
        window.parent.dispatchEvent(new Event("typer-modes"));
      }
    };
    const persist = async (id, source) => {
      // Queueing is provided by IndexedDB's transactions on this single store.
      const saved = source?.handle
        ? { handle: source.handle, text: source.text, twoWay: !!source.twoWay, linkId: source.linkId, folder: source.folder }
        : source?.folder ? { folder: source.folder } : null;
      await record(key(id), saved);
    };
    // Use the panel's own page index, including spreads and duplicate numbers.
    // A filename from the previous chapter cannot tell us where the line belongs.
    const relinkFolder = async (id, folder) => {
      const previous = sources.get(id);
      const before = store.getState();
      await switchPages(async latest => {
        const valid = () => latest() && current(id, previous) &&
          store.getState().text === before.text && store.getState().currentLineIndex === before.currentLineIndex;
        if (!valid()) return;
        let images;
        const relink = {
          autoClose: before.autoClosePSD,
          select(names) {
            images = names.map(name => ({ name, baseName: name.replace(/\.[^.]+$/, ""), path: "web-file://" + name }));
            const index = store.pageIndex(images);
            let target = images[0];
            for (const line of before.lines) {
              if (line.isPage) target = store.imageForPage(images, line.isPage, index) || target;
              if (line.rawIndex === before.currentLineIndex) break;
            }
            return images.indexOf(target);
          },
          commit(path) {
            activeFolder = folder;
            previous.folder = folder;
            store.dispatch({ type: "setImages", images });
            store.dispatch({ type: "setLastOpenedImagePath", path });
          },
        };
        if (await app.switchWorkFolder(folder, null, valid, { relink })) await persist(id, previous);
      });
    };
    const changeFolder = async (id, folder) => {
      if (folder && sources.get(id)?.folder) return relinkFolder(id, folder);
      const saved = sources.get(id) || {};
      saved.folder = folder;
      sources.set(id, saved.handle || folder ? saved : null);
      update();
      try { await persist(id, saved); } catch (error) { syncError(error); }
    };
    scriptSync.folderPicker = () => {
      const id = store.getState().currentTabId;
      return async (folder) => {
        await load(id);
        if (disposed || store.getState().currentTabId !== id) return false;
        await changeFolder(id, folder);
        return !disposed && store.getState().currentTabId === id;
      };
    };
    scriptSync.unlinkFolder = () => {
      const id = store.getState().currentTabId;
      if (!sources.get(id)?.folder) return false;
      void changeFolder(id, undefined);
      return true;
    };
    const linked = (id, source) => !disposed && sources.get(id) === source;
    const current = (id, source) => linked(id, source) && store.getState().currentTabId === id;
    const pause = (id, source, reason) => {
      source.paused = reason;
      if (current(id, source)) notice(T("TXT paused") + " · " + reason + " (TypeR › " + T("Sync TXT") + "…)");
      update();
    };
    const apply = async (id, source, force = false, save = false) => {
      const before = store.getState();
      if (!current(id, source)) return;
      const textBefore = normalize(before.text || "");
      if (!force && !save && !source.twoWay && textBefore !== source.text) {
        pause(id, source, T("Edited in TypeR"));
        return;
      }
      const file = await source.handle.getFile();
      const raw = await fileText(file);
      let text = normalize(raw);
      const now = store.getState();
      // A file read can finish after a tab switch, unlink, or an editor keystroke.
      if (disposed || now.currentTabId !== id || sources.get(id) !== source || normalize(now.text || "") !== textBefore) return;
      // Three-way comparison against the last common text: never silently choose a
      // winner when the file and panel have both changed.
      if (!force && textBefore !== source.text && text !== source.text && text !== textBefore && !save) {
        pause(id, source, T("Both copies changed. Choose which one to keep."));
        return;
      }
      if (save || (!force && source.twoWay && textBefore !== source.text && text !== textBefore)) {
        // Retain the file's UTF-8 BOM and newline convention. createWritable uses
        // a temporary file, committing only on close; recheck before that commit.
        const output = (raw.startsWith("\uFEFF") ? "\uFEFF" : "") + textBefore.replace(/\n/g, raw.includes("\r\n") ? "\r\n" : raw.includes("\r") ? "\r" : "\n");
        const writer = await source.handle.createWritable();
        try {
          await writer.write(output);
          const latest = await source.handle.getFile();
          if (await fileText(latest) !== raw) throw new Error(T("Both copies changed. Choose which one to keep."));
          if (!current(id, source) || normalize(store.getState().text || "") !== textBefore) {
            await writer.abort();
            return;
          }
          await writer.close();
          // A completed write must not revive a link disconnected while it was committing.
          if (!linked(id, source)) return;
        } catch (error) {
          await writer.abort().catch(() => {});
          throw error;
        }
        text = textBefore;
      }
      if (text !== textBefore) store.dispatch({ type: "setText", text });
      source.paused = null;
      if (source.text !== text) {
        source.text = text;
        await persist(id, source);
      }
      update();
    };
    const read = async (id, source, force = false, save = false) => {
      if (!current(id, source) || source.running) return;
      source.running = true;
      try {
        const mode = save || (source.twoWay && !force) ? "readwrite" : "read";
        const permission = force || save
          ? await source.handle.requestPermission({ mode })
          : await source.handle.queryPermission({ mode });
        if (mode === "readwrite") source.needsWriteAccess = source.twoWay && permission !== "granted";
        if (permission !== "granted") throw new Error(source.needsWriteAccess
          ? T("Grant write access…")
          : T("Choose TXT…"));
        await apply(id, source, force, save);
      } catch (error) {
        if (!linked(id, source)) return;
        pause(id, source, error.message || T("TXT paused"));
      } finally {
        source.running = false;
      }
    };
    const choose = async (id) => {
      const previous = sources.get(id);
      const before = store.getState().text || "";
      try {
        const [handle] = await window.showOpenFilePicker({ multiple: false, excludeAcceptAllOption: true, types: [{ description: "TXT", accept: { "text/plain": [".txt"] } }] });
        if (disposed || store.getState().currentTabId !== id) return;
        // A failed or interrupted import must leave the previous link intact.
        // Automatic writes are a per-file choice, never inherited by a new TXT.
        const sameFile = previous?.handle && await handle.isSameEntry(previous.handle);
        const text = normalize(await fileText(await handle.getFile()));
        if (!current(id, previous) || (store.getState().text || "") !== before || previous?.running) return;
        const source = { handle, text, linkId: sameFile ? previous.linkId : crypto.randomUUID(), folder: previous?.folder, twoWay: !!(sameFile && previous.twoWay) };
        sources.set(id, source);
        if (text !== before) store.dispatch({ type: "setText", text });
        update();
        await persist(id, source);
      } catch (error) {
        if (error.name !== "AbortError") syncError(error);
      }
      update();
    };
    const chooseWorkFolder = async (id, source) => {
      try {
        // A previous work folder can belong to another series. Start beside the script.
        const folder = await window.parent.showDirectoryPicker({ mode: "readwrite", startIn: source.handle });
        if (!current(id, source)) return;
        await changeFolder(id, folder);
      } catch (error) {
        if (error.name !== "AbortError") syncError(error);
      }
    };
    // Use Studio's dialog so the command also works with the panel hidden.
    const open = () => {
      const id = store.getState().currentTabId;
      if (disposed || dialog || !sources.has(id)) return;
      const source = getSource(id);
      const doc = window.parent.document;
      const body = doc.createElement("div");
      body.className = "txt-sync";
      const description = doc.createElement("p");
      description.textContent = source
        ? [source.handle.name, source.paused || syncMode(source), T("Reload replaces the tab. Save replaces the file.")].join(" · ")
        : T("The selected file replaces the text in this tab.");
      body.appendChild(description);
      const action = (label, run) => {
        const control = doc.createElement("button");
        control.type = "button";
        control.className = "btn";
        control.textContent = T(label);
        control.onclick = () => {
          dialog.close();
          if (store.getState().currentTabId === id) run();
        };
        body.appendChild(control);
      };
      action(source ? "Choose another TXT…" : "Choose TXT…", () => choose(id));
      if (source) {
        action("Reload from file", () => read(id, source, true));
        action("Save TypeR to file", () => read(id, source, false, true));
        if (source.needsWriteAccess) action("Grant write access…", async () => {
          try {
            if (await source.handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error(T("Grant write access…"));
            if (current(id, source)) await read(id, source);
          } catch (error) { syncError(error); }
        });
        action(source.twoWay ? "Disable two-way sync" : "Enable two-way sync", async () => {
          try {
            const enabled = !source.twoWay;
            if (enabled && await source.handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error(T("Grant write access…"));
            if (!current(id, source) || source.running) return;
            source.twoWay = enabled;
            source.paused = null;
            source.needsWriteAccess = false;
            update();
            await persist(id, source);
            await read(id, source);
          } catch (error) { syncError(error); }
          update();
        });
        action("Disconnect", () => {
          const saved = source.folder ? { folder: source.folder } : null;
          sources.set(id, saved);
          update();
          persist(id, saved).catch(() => notice(T("TXT paused")));
        });
      }
      const folder = sources.get(id)?.folder;
      if (folder || (source && typeof window.parent.showDirectoryPicker === "function")) {
        const status = doc.createElement("p");
        status.textContent = folder ? T("Work folder") + ": " + folder.name : T("Work folder");
        body.appendChild(status);
        if (source && typeof window.parent.showDirectoryPicker === "function") {
          action(folder ? "Change work folder…" : "Link work folder…", () => chooseWorkFolder(id, source));
        }
        if (folder) action("Unlink work folder", () => changeFolder(id, undefined));
      }
      app.dialog({
        title: T("Sync TXT"), body, ok: T("Close"), cancel: false,
        ready: (_, middle, close) => { dialog = { id, close }; },
      }).finally(() => { dialog = null; });
    };
    const unsubscribe = store.subscribe(update);
    const timer = setInterval(async () => {
      if (busy || disposed) return;
      const id = store.getState().currentTabId, source = getSource(id);
      if (!source || source.paused) return;
      busy = true;
      try { await read(id, source); } finally { busy = false; }
    }, 1000);
    update();
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("pagehide", dispose);
      delete scriptSync.folderPicker;
      delete scriptSync.unlinkFolder;
      clearInterval(timer);
      unsubscribe();
      delete scriptSync.txt;
      dialog?.close();
    };
    window.addEventListener("pagehide", dispose, { once: true });
    return dispose;
  };
  window.TypeRScriptSync = { connect };
})();
