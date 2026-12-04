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

  const connect = (store, switchPages, psdSync) => {
    if (typeof window.showOpenFilePicker !== "function") return;
    const sources = new Map();
    const loading = new Map();
    let disposed = false, busy = false, dialog = null;
    let activeTab, activeFolder;
    const storagePath = window.parent.TypeRKit.activeStoragePath();
    const key = (id) => storagePath + ":" + id;
    const notice = (text) => store.dispatch({ type: "showNotice", text, kind: "warning" });
    const load = async (id) => {
      if (sources.has(id)) return sources.get(id);
      if (!loading.has(id)) {
        loading.set(id, record(key(id)).catch(() => {
          if (!disposed) notice("Could not restore TXT sync. Choose the TXT file again.");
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
    const disposeRefine = window.TypeRRefine?.connect(store, storagePath, async (tab) => {
      await load(tab);
      return getSource(tab);
    });
    const button = document.createElement("button");
    button.type = "button";
    button.className = "footer-icon-button";
    button.dataset.tour = "sync-txt";
    // Keep this readable even when the footer compresses its other controls.
    button.style.cssText = "width:auto;padding:0 6px;font-size:11px;white-space:nowrap;max-width:120px;overflow:hidden;text-overflow:ellipsis";
    const update = () => {
      if (disposed) return;
      const footer = document.querySelector(".footer-actions");
      if (footer && !button.isConnected) footer.appendChild(button);
      const id = store.getState().currentTabId;
      if (dialog && dialog.dataset.tab !== String(id)) {
        dialog.remove();
        dialog = null;
      }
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
          const app = window.parent.TypeRApp;
          const changed = await app.switchWorkFolder(activeFolder, store.getState().lastOpenedImagePath, current, { restoring: initial });
          if (current() && !initial && !changed) app.linkPages();
        }).catch((error) => {
          if (!disposed && store.getState().currentTabId === id) notice("Work folder: " + error.message);
        });
      }
      const pending = source?.twoWay && normalize(store.getState().text || "") !== source.text;
      const label = source ? (source.paused ? "TXT paused" : pending ? "TXT pending" : source.handle.name) : "Sync TXT";
      if (button.textContent !== label) button.textContent = label;
      button.classList.toggle("is-active", !!source && !source.paused);
      button.disabled = !sources.has(id);
      button.title = source ? `${source.handle.name}: ${source.paused || (pending ? "TypeR edits waiting to save" : source.twoWay ? "two-way sync; edits save automatically" : "read-only sync")}. Click to manage TXT sync.` : "Choose a TXT file to sync into this script tab";
      button.setAttribute("aria-label", button.title);
    };
    const persist = async (id, source) => {
      // Queueing is provided by IndexedDB's transactions on this single store.
      const saved = source?.handle
        ? { handle: source.handle, text: source.text, twoWay: !!source.twoWay, linkId: source.linkId, folder: source.folder }
        : source?.folder ? { folder: source.folder } : null;
      await record(key(id), saved);
    };
    const changeFolder = async (id, folder) => {
      const saved = sources.get(id) || {};
      saved.folder = folder;
      sources.set(id, saved.handle || folder ? saved : null);
      update();
      try { await persist(id, saved); } catch (error) { notice("Could not remember the work folder: " + error.message); }
    };
    psdSync.folderPicker = () => {
      const id = store.getState().currentTabId;
      return async (folder) => {
        await load(id);
        if (disposed || store.getState().currentTabId !== id) return false;
        await changeFolder(id, folder);
        return !disposed && store.getState().currentTabId === id;
      };
    };
    psdSync.unlinkFolder = () => {
      const id = store.getState().currentTabId;
      if (!sources.get(id)?.folder) return false;
      void changeFolder(id, undefined);
      return true;
    };
    const linked = (id, source) => !disposed && sources.get(id) === source;
    const current = (id, source) => linked(id, source) && store.getState().currentTabId === id;
    const apply = async (id, source, force = false, save = false) => {
      const before = store.getState();
      if (!current(id, source)) return;
      const textBefore = normalize(before.text || "");
      if (!force && !save && !source.twoWay && textBefore !== source.text) {
        source.paused = "script edited in TypeR; reload explicitly to replace it";
        update();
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
        source.paused = "file and TypeR both changed; choose Reload from file or Save TypeR to file";
        update();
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
          if (await fileText(latest) !== raw) throw new Error("file changed while saving; choose Reload from file or Save TypeR to file");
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
          ? "two-way sync is paused until write access is granted"
          : "file access is needed; choose the TXT file again");
        await apply(id, source, force, save);
      } catch (error) {
        if (!linked(id, source)) return;
        source.paused = error.message || "could not read the file";
        update();
        if (force || save) notice("TXT sync: " + source.paused);
      } finally {
        source.running = false;
      }
    };
    const choose = async (id) => {
      try {
        const [handle] = await window.showOpenFilePicker({ multiple: false, excludeAcceptAllOption: true, types: [{ description: "Translation script", accept: { "text/plain": [".txt"] } }] });
        if (disposed || store.getState().currentTabId !== id) return;
        const previous = sources.get(id);
        const sameFile = previous?.handle && await handle.isSameEntry(previous.handle);
        if (disposed || store.getState().currentTabId !== id) return;
        const linkId = sameFile ? previous.linkId : crypto.randomUUID();
        const source = { handle, text: normalize(store.getState().text || ""), linkId, folder: sources.get(id)?.folder, twoWay: !!previous?.twoWay };
        sources.set(id, source);
        // Import the new file before allowing automatic writes to it.
        await read(id, source, true);
        if (source.twoWay && !source.paused && current(id, source)) {
          await handle.requestPermission({ mode: "readwrite" }).catch(() => {});
          await read(id, source);
        }
        if (linked(id, source)) await persist(id, source);
      } catch (error) {
        if (error.name !== "AbortError") notice("Could not link TXT: " + error.message);
      }
      update();
    };
    const chooseWorkFolder = async (id, source) => {
      try {
        const folder = await window.parent.showDirectoryPicker({ id: "typer-work-folder", mode: "readwrite", startIn: source.folder || source.handle });
        if (!current(id, source)) return;
        await changeFolder(id, folder);
      } catch (error) {
        if (error.name !== "AbortError") notice("Could not link work folder: " + error.message);
      }
    };
    button.onclick = () => {
      if (dialog) return;
      const id = store.getState().currentTabId;
      const source = getSource(id);
      dialog = document.createElement("dialog");
      dialog.dataset.tab = String(id);
      dialog.style.cssText = "background:#302e2e;color:#eee;border:1px solid #777;border-radius:6px;padding:18px;max-width:320px;font:13px sans-serif";
      const title = document.createElement("strong"); title.textContent = "Sync TXT";
      const description = document.createElement("p");
      description.textContent = source ? `${source.handle.name}: ${source.paused || (source.twoWay ? "two-way sync; TypeR edits save automatically" : "read-only sync")}. Reload replaces this tab's text with the file. Save TypeR to file replaces the file with this tab's text.` : "Choose en.txt or another TXT file. Its contents replace this tab's script. Enable two-way sync to save TypeR edits back automatically; if both copies change, sync pauses so you can choose which to keep.";
      dialog.append(title, description);
      const close = () => { dialog?.remove(); dialog = null; };
      const action = (label, run) => {
        const control = document.createElement("button");
        control.textContent = label; control.style.cssText = "margin:4px;padding:5px 8px";
        control.onclick = () => { close(); if (store.getState().currentTabId === id) run(); };
        dialog.appendChild(control);
      };
      action(source ? "Choose another TXT…" : "Choose TXT…", () => choose(id));
      if (source) {
        action("Reload from file", () => read(id, source, true));
        action("Save TypeR to file", () => read(id, source, false, true));
        if (source.needsWriteAccess) action("Grant write access…", async () => {
          try {
            if (await source.handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("write access was not granted");
            if (current(id, source)) await read(id, source);
          } catch (error) { notice("TXT sync: " + error.message); }
        });
        action(source.twoWay ? "Disable two-way sync" : "Enable two-way sync", async () => {
          try {
            const enabled = !source.twoWay;
            if (enabled && await source.handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("write access was not granted");
            if (!current(id, source) || source.running) return;
            source.twoWay = enabled;
            source.paused = null;
            source.needsWriteAccess = false;
            await persist(id, source);
            await read(id, source);
          } catch (error) { notice("TXT sync: " + error.message); }
          update();
        });
        action("Disconnect", () => {
          const saved = source.folder ? { folder: source.folder } : null;
          sources.set(id, saved);
          update();
          persist(id, saved).catch(() => notice("Could not save TXT disconnection."));
        });
      }
      const folder = sources.get(id)?.folder;
      if (folder || (source && typeof window.parent.showDirectoryPicker === "function")) {
        const status = document.createElement("p");
        status.textContent = folder ? `Work folder: ${folder.name}` : "Link a work folder to switch to its pages with this tab.";
        dialog.appendChild(status);
        if (source && typeof window.parent.showDirectoryPicker === "function") {
          action(folder ? "Change work folder…" : "Link work folder…", () => chooseWorkFolder(id, source));
        }
        if (folder) action("Unlink work folder", () => changeFolder(id, undefined));
      }
      window.TypeRChapterChat?.(dialog, storagePath, id, async () => { await load(id); return getSource(id); });
      action("Close", () => {});
      dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
      document.body.appendChild(dialog);
      dialog.showModal();
    };
    const unsubscribe = store.subscribe(update);
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true });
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
      delete psdSync.folderPicker;
      delete psdSync.unlinkFolder;
      clearInterval(timer);
      observer.disconnect();
      unsubscribe();
      disposeRefine?.();
      button.remove();
      dialog?.remove();
    };
    window.addEventListener("pagehide", dispose, { once: true });
    return dispose;
  };
  window.TypeRScriptSync = { connect };
})();
