// Review UI stays outside the shipped panel bundle and uses the normal script editor.
(function () {
  "use strict";
  const normalize = (text) => String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const refineError = (error, fallback) => error?.message?.replace(/^Error invoking remote method 'chapter-refine': (?:Error: )?/, "") || fallback;
  function connect(store, profile, getSource) {
    const workspace = window.parent;
    const desktop = workspace.TypeRDesktop;
    if (!desktop?.refine) return;
    const host = workspace.document;
    const preferencesKey = `typer.refine.model.${profile}`;
    let preferences = {};
    try { preferences = JSON.parse(localStorage.getItem(preferencesKey)) || {}; } catch { /* This panel can run without storage. */ }
    let disposed = false, toolbarControl = null, button = null, card = null, restore = null, active = null, observer;
    let cardPosition = null;
    let revision = 0, lastText = normalize(store.getState().text || ""), lastTab = store.getState().currentTabId;
    const atOrigin = item => store.getState().currentTabId === item.tab;
    const sourceKey = source => source?.linkId || source?.handle?.name || "";
    const canUsePassage = item => atOrigin(item) && item.check?.revision === revision && !item.check.error;
    const moved = () => new Error("The script or tab changed while checking the selection. Try again.");

    function checkEditor(item, snapshot) {
      if (active !== item || !atOrigin(item) || revision !== snapshot.revision) throw moved();
    }

    async function checkSource(item) {
      const source = await getSource(item.tab);
      if (sourceKey(source) !== item.payload.source) {
        throw new Error("The script's linked TXT changed. Run Refine again.");
      }
      return source;
    }

    function passageRequest(item, text) {
      const currentText = normalize(text);
      return currentText === item.text ? item.payload : { ...item.payload, currentText };
    }

    function selectionEditor(item, snapshot, { start, end }) {
      checkEditor(item, snapshot);
      const textarea = document.querySelector("textarea.text-area");
      if (textarea?.value !== snapshot.text || textarea.value.slice(start, end) !== item.selected) throw moved();
      return textarea;
    }
    const setStatus = (text, phase) => {
      if (!active) return;
      if (active.ui.status.textContent !== text) active.ui.status.textContent = text;
      if (phase) restore.textContent = `Refine · ${phase}`;
    };
    const keepCardOnScreen = () => {
      if (!cardPosition || !card || card.hidden) return;
      const { clientWidth, clientHeight } = host.documentElement;
      const left = Math.max(12, Math.min(cardPosition.left, clientWidth - card.offsetWidth - 12));
      const top = Math.max(12, Math.min(cardPosition.top, clientHeight - card.offsetHeight - 12));
      Object.assign(card.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
    };
    const cardSize = new workspace.ResizeObserver(keepCardOnScreen);
    workspace.addEventListener("resize", keepCardOnScreen);

    function setMinimized(minimized) {
      if (!card) return;
      card.hidden = minimized;
      restore.hidden = !minimized;
      if (!minimized) keepCardOnScreen();
      (minimized ? restore : active.ui.minimize).focus({ preventScroll: true });
      updateButton();
    }
    const close = async (cancel = true) => {
      const old = active;
      active = null;
      if (old?.unsubscribe) old.unsubscribe();
      if (cancel && old) desktop.refine("pi-cancel", old.payload).catch(() => {});
      cardSize.disconnect();
      card?.remove(); card = null;
      restore?.remove(); restore = null;
      if (toolbarControl) toolbarControl.hidden = true;
    };
    const action = (label, handler, attrs = {}) => {
      const el = host.createElement("button"); el.type = "button"; el.textContent = label;
      el.className = "btn btn--small";
      Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
      el.addEventListener("click", handler); return el;
    };
    const modelField = (label, select) => {
      const field = host.createElement("label");
      select.setAttribute("aria-label", label);
      field.append(label, select);
      return field;
    };
    function refreshControls(item) {
      const { stale } = item.ui;
      const origin = atOrigin(item);
      item.pi.update({ busy: item.busy, origin, ready: item.ready, located: canUsePassage(item), applied: item.textApplied,
        auditPending: item.textApplied && !item.auditSaved,
        canUndo: origin && revision === item.appliedRevision && store.getState().text === item.appliedText });
      let warning = "";
      if (item.result && !item.textApplied) {
        if (!origin) warning = "Return to the reviewed script tab to apply the suggestion.";
        else if (item.check?.revision === revision) warning = item.check.error || "";
        if (!warning && !item.result.applyAllowed) warning = "This chapter's instructions set Pi to suggestions only.";
      }
      stale.hidden = !warning;
      if (stale.textContent !== warning) stale.textContent = warning;
    }
    function savePiRoute(route) {
      preferences = { piRoute: { fastMode: preferences.piRoute?.fastMode === true, ...route } };
      try { localStorage.setItem(preferencesKey, JSON.stringify(preferences)); } catch { /* Changes still apply for this panel session. */ }
    }
    function connectDrag(header) {
      let drag;
      header.addEventListener("pointerdown", (event) => {
        if (!event.isPrimary || event.button !== 0 || event.target.closest("button")) return;
        const { left, top } = card.getBoundingClientRect();
        drag = { x: event.clientX - left, y: event.clientY - top };
        header.setPointerCapture(event.pointerId);
        event.preventDefault();
      });
      header.addEventListener("pointermove", (event) => {
        if (!drag || !header.hasPointerCapture(event.pointerId)) return;
        cardPosition = { left: event.clientX - drag.x, top: event.clientY - drag.y };
        keepCardOnScreen();
      });
      header.addEventListener("lostpointercapture", () => { drag = null; });
      const offsets = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
      header.addEventListener("keydown", (event) => {
        const offset = offsets[event.key];
        if (event.target !== header || !Array.isArray(offset)) return;
        event.preventDefault();
        const { left, top } = card.getBoundingClientRect();
        cardPosition = { left: left + offset[0], top: top + offset[1] };
        keepCardOnScreen();
      });
    }
    function renderCard() {
      card = host.createElement("section");
      card.id = "refine-review";
      card.className = "refine-review";
      card.setAttribute("role", "region"); card.setAttribute("aria-label", "Refine translation");
      const header = host.createElement("header"); header.className = "refine-review__head"; header.tabIndex = 0;
      header.setAttribute("role", "group"); header.setAttribute("aria-label", "Move review with arrow keys");
      const heading = host.createElement("strong"); heading.textContent = "Refine translation";
      const minimize = action("Minimize", () => setMinimized(true), { "aria-controls": card.id });
      header.append(heading, minimize);
      connectDrag(header);
      const body = host.createElement("div"); body.className = "refine-review__body";
      const status = host.createElement("p"); status.dataset.refineStatus = ""; status.setAttribute("role", "status"); status.textContent = "Opening chapter chat…";
      const stale = host.createElement("p"); stale.className = "refine-review__warning"; stale.hidden = true;
      const location = host.createElement("p"); location.className = "refine-review__location"; location.hidden = true;
      body.append(status, location, stale);
      card.append(header, body);
      // Clip editor shortcuts to the editor, including Escape and Space.
      card.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); close(true); }
      });
      card.addEventListener("keyup", (event) => event.stopPropagation());
      restore = action("Refine · Reviewing", () => setMinimized(false), { "aria-controls": card.id });
      restore.classList.add("refine-restore");
      restore.hidden = true;
      restore.addEventListener("keydown", (event) => event.stopPropagation());
      restore.addEventListener("keyup", (event) => event.stopPropagation());
      host.body.append(card, restore);
      keepCardOnScreen();
      cardSize.observe(card);
      return { status, location, stale, minimize, body };
    }
    async function start(textarea, quick) {
      if (!textarea) return;
      const state = store.getState(), tab = state.currentTabId, text = normalize(state.text || "");
      const start = textarea.selectionStart, end = textarea.selectionEnd;
      if (start === end) return;
      if (textarea.value !== state.text) throw new Error("The script editor is still updating. Select the text again.");
      const selected = text.slice(start, end), reviewId = crypto.randomUUID();
      const snapshot = { tab, text, start, end, selected, reviewId,
        payload: { profile, tab: String(tab), source: "", reviewId, text, start, end },
        revision };
      await close(true);
      const ui = renderCard();
      const item = { ...snapshot, ui, busy: true, result: null };
      active = item;
      item.pi = window.TypeRPiRefine.create({ host, root: ui.body, action, field: modelField,
        changeFormat: () => { item.result = null; item.check = null; refreshControls(item); },
        changeRoute: (route, speedOnly) => {
          savePiRoute(route);
          refreshControls(item);
          if (speedOnly) setStatus(`Fast mode ${route.fastMode ? "on" : "off"} for the next request.`, "Ready");
          else if (item.result) setStatus("Run the review again to use the new route.", "Ready");
        },
        run: (mode, options) => requestPi(item, mode, options), commit: selection => applyPi(item, selection),
        undo: () => undoPi(item), reset: () => newPiChat(item), go: goToSelection, close: () => close(true) });
      if (desktop.onRefineProgress) active.unsubscribe = desktop.onRefineProgress((event) => {
        if (active?.reviewId === event.reviewId) setStatus(event.message || "Reviewing…");
      });
      return prepare(item, quick);
    }
    async function prepare(item, quick) {
      const { tab, text, start, end, reviewId } = item;
      const snapshot = { revision };
      refreshControls(item);
      const catalog = desktop.refine("pi-models").then(value => ({ value }), error => ({ error }));
      try {
        const source = await getSource(tab);
        const request = { profile, tab: String(tab), source: sourceKey(source) };
        let link = await desktop.chapterChat("status", request);
        if (active !== item) return;
        if (!link) {
          const scriptPath = source?.handle && workspace.TypeRApp?.whereIs
            ? await workspace.TypeRApp.whereIs(source.handle, true).catch(() => null) : null;
          if (active !== item) return;
          link = await desktop.chapterChat("link", request, scriptPath);
        }
        if (active !== item) return;
        checkEditor(item, snapshot);
        if (!link?.directory) throw new Error("Link this script tab to a chapter folder to continue.");
        item.link = link;
        item.payload = { ...request, reviewId, text, start, end, sourceName: source?.handle?.name || null, baseline: source?.text ?? null };
        const available = await catalog;
        if (active !== item) return;
        if (available.error) throw available.error;
        item.pi.setCatalog(available.value, preferences.piRoute);
        item.busy = false;
        item.ready = true;
        refreshControls(item);
        if (quick && item.pi.available()) return requestPi(item, "review");
        setStatus(available.value.models.length ? "Choose an available Pi provider, model, and effort." : "Sign in to a provider in Pi, then reopen Refine.", "Ready");
      } catch (error) {
        if (active !== item) return;
        item.busy = false;
        refreshControls(item);
        setStatus(refineError(error, "Could not start review."), "Failed");
      }
    }
    async function checkPassage(item) {
      if (!item?.result || item.busy || item.textApplied || item.checking || !atOrigin(item)) return;
      const snapshot = { text: store.getState().text, revision };
      const result = item.result;
      const stillChecking = () => active === item && item.result === result && atOrigin(item) && revision === snapshot.revision;
      item.checking = true;
      let source;
      try {
        source = sourceKey(await getSource(item.tab));
        if (!stillChecking() || (item.check?.revision === snapshot.revision && item.check.source === source)) return;
        if (source !== item.payload.source) throw new Error("The script's linked TXT changed. Run Refine again.");
        await desktop.refine("pi-locate", passageRequest(item, snapshot.text));
        if (stillChecking()) item.check = { revision: snapshot.revision, source };
      } catch (error) {
        if (stillChecking()) item.check = { revision: snapshot.revision, source, error: refineError(error, "Could not find the reviewed selection.") };
      } finally {
        item.checking = false;
        if (active === item) refreshControls(item);
      }
    }
    async function goToSelection() {
      const item = active;
      if (!item?.result || item.busy || item.textApplied) return;
      item.busy = true;
      refreshControls(item);
      try {
        if (!atOrigin(item)) store.dispatch({ type: "switchTab", id: item.tab });
        if (!atOrigin(item)) throw new Error("The reviewed script tab was closed.");
        const snapshot = { text: store.getState().text, revision };
        await checkSource(item);
        const range = await desktop.refine("pi-locate", passageRequest(item, snapshot.text));
        checkEditor(item, snapshot);
        const line = snapshot.text.slice(0, range.start).split("\n").length - 1;
        store.dispatch({ type: "setCurrentLineIndex", index: line, scroll: true });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await checkSource(item);
        const textarea = selectionEditor(item, snapshot, range);
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(range.start, range.end);
        item.check = { revision: snapshot.revision, source: item.payload.source };
      } catch (error) {
        if (active === item) setStatus(refineError(error, "Could not find the reviewed selection."));
      } finally {
        if (active === item) { item.busy = false; refreshControls(item); }
      }
    }
    function applyEditorEdit(item, snapshot, range, candidate) {
      const textarea = selectionEditor(item, snapshot, range);
      const { start, end } = range;
      // The native textarea insertion keeps a whole review in one Undo step.
      textarea.focus(); textarea.setSelectionRange(start, end);
      const expected = snapshot.text.slice(0, start) + candidate + snapshot.text.slice(end);
      if (!document.execCommand("insertText", false, candidate) || textarea.value !== expected) {
        throw new Error("The panel could not apply this edit through its editor history. The review is still available to retry.");
      }
      return expected;
    }
    async function requestPi(item, mode, options = {}) {
      if (active !== item || item.busy || !item.ready || item.textApplied || !atOrigin(item) || !item.pi.available()) return;
      const snapshot = { text: store.getState().text, revision };
      if (!item.result && snapshot.text !== item.text) { setStatus("Select the current wording and start a new review.", "Failed"); return; }
      item.busy = true;
      refreshControls(item);
      setStatus(options.question ? "Reviewing tweak…" : "Reviewing translation…", "Reviewing");
      try {
        await checkSource(item);
        checkEditor(item, snapshot);
        const result = await desktop.refine(`pi-${mode}`, { ...passageRequest(item, snapshot.text), ...options,
          ...(mode === "review" ? { reviewFocus: item.pi.reviewFocus() } : {}), fixFormat: item.pi.fixFormat(), route: item.pi.route() });
        if (active !== item) return;
        item.result = result;
        item.check = null;
        const { script, pages } = result.location;
        item.ui.location.textContent = `${script} · ${pages.length === 1 ? "Page" : "Pages"} ${pages.join(", ")}`;
        item.ui.location.hidden = false;
        item.pi.show(result, mode === "review", Boolean(options.question));
        const { provider, name, id, fastMode, serviceTier } = result.route;
        const speed = !fastMode ? "" : ["fast", "priority"].includes(serviceTier) ? " · Fast" :
          serviceTier === "default" ? " · Standard (Fast unavailable)" : " · Fast requested";
        setStatus(`${provider} · ${name || id}${speed}`, "Ready");
      } catch (error) { if (active === item) setStatus(refineError(error, "Pi review failed."), "Failed"); }
      finally { if (active === item) { item.busy = false; refreshControls(item); checkPassage(item); } }
    }
    async function newPiChat(item) {
      if (active !== item || item.busy || item.textApplied) return;
      item.busy = true; refreshControls(item);
      try {
        await desktop.refine("pi-new", item.payload);
        if (active !== item) return;
        await desktop.refine("pi-cancel", item.payload);
        if (active !== item) return;
        item.pi.clear(); item.result = null; item.check = null; item.ui.location.hidden = true;
        setStatus("A fresh Pi chat will start with the next review.", "Ready");
      } catch (error) { if (active === item) setStatus(refineError(error, "Could not start a new Pi chat."), "Failed"); }
      finally { if (active === item) { item.busy = false; refreshControls(item); } }
    }
    async function checkPiSync(item, text) {
      const source = await checkSource(item);
      if (!source?.handle) return;
      const file = await source.handle.getFile();
      const saved = normalize(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
      if (saved !== source.text && saved !== text) throw new Error("Resolve the linked TXT change in Sync TXT before applying this draft.");
    }
    async function recordPi(item) {
      setStatus("Recording the applied wording in the chapter chat…");
      try {
        await desktop.refine("pi-applied", { ...item.payload, applyId: item.applyId });
        if (active !== item) return;
        item.auditSaved = true;
        if (!item.result.multi) await close(true);
        else setStatus("Page draft applied in TypeR.", "Applied");
      } catch (error) { if (active === item) setStatus("Wording applied in TypeR. " + refineError(error, "Retry the chapter log."), "Applied"); }
    }
    async function applyPi(item, selection) {
      if (active !== item || item.busy || (!item.textApplied && !canUsePassage(item))) return;
      item.busy = true; refreshControls(item);
      const snapshot = { text: store.getState().text, revision };
      try {
        if (!item.textApplied) {
          await checkPiSync(item, snapshot.text);
          const range = await desktop.refine("pi-validate", { ...passageRequest(item, snapshot.text), selection });
          const link = await desktop.chapterChat("status", item.payload);
          if (link?.directory !== item.link.directory || link?.root !== item.link.root) throw new Error("The chapter link changed. Run Refine again.");
          await checkPiSync(item, snapshot.text);
          item.appliedText = applyEditorEdit(item, snapshot, range, range.candidate);
          item.textApplied = true; item.auditSaved = false; item.applyId = range.applyId;
          item.preApplyText = snapshot.text; item.appliedRevision = revision;
        }
        await recordPi(item);
      } catch (error) {
        if (active !== item) return;
        item.check = { revision: snapshot.revision, source: item.payload.source, error: refineError(error, "Could not apply the Pi draft.") };
      } finally { if (active === item) { item.busy = false; refreshControls(item); } }
    }
    async function undoPi(item) {
      if (active !== item || item.busy || !item.auditSaved || !atOrigin(item) || revision !== item.appliedRevision) return;
      const textarea = document.querySelector("textarea.text-area");
      if (textarea?.value !== item.appliedText) return;
      item.busy = true; refreshControls(item);
      try {
        await checkPiSync(item, item.appliedText);
        if (active !== item || !atOrigin(item) || revision !== item.appliedRevision || textarea.value !== item.appliedText) throw moved();
        textarea.focus();
        if (!document.execCommand("undo") || textarea.value !== item.preApplyText) throw new Error("The page draft is no longer the latest editor edit.");
        await desktop.refine("pi-undone", { ...item.payload, applyId: item.applyId });
        if (active !== item) return;
        item.textApplied = false; item.auditSaved = false; item.check = null;
        setStatus("Page apply undone. Your draft is still open.", "Ready");
      } catch (error) { if (active === item) setStatus(refineError(error, "Could not undo the page edit."), "Failed"); }
      finally { if (active === item) { item.busy = false; refreshControls(item); checkPassage(item); } }
    }
    function updateButton() {
      if (disposed) return;
      const textarea = document.querySelector("textarea.text-area");
      if (!textarea) return;
      if (!button) {
        toolbarControl = document.createElement("span"); toolbarControl.style.cssText = "margin-left:4px;white-space:nowrap";
        button = document.createElement("button"); button.type = "button"; button.textContent = "Refine";
        button.title = "Review the selected script text with the chapter chat";
        const options = document.createElement("button"); options.type = "button"; options.textContent = "▾";
        options.title = "Refine options"; options.setAttribute("aria-label", options.title);
        const style = "width:auto;min-width:0;padding:4px 7px;background:#2673b8;color:white;border:0;font:12px sans-serif;white-space:nowrap";
        button.style.cssText = `${style};border-radius:4px 0 0 4px`;
        options.style.cssText = `${style};border-radius:0 4px 4px 0;border-left:1px solid #ffffff55`;
        toolbarControl.append(button, options);
        toolbarControl.addEventListener("mousedown", event => event.preventDefault());
        toolbarControl.addEventListener("click", (event) => {
          const target = document.querySelector("textarea.text-area");
          if (active) { setMinimized(false); return; }
          start(target, event.target === button).catch(error => setStatus(refineError(error, "Could not open Refine."), "Failed"));
        });
        document.body.appendChild(toolbarControl);
      }
      const selected = textarea.selectionStart !== textarea.selectionEnd;
      const toolbar = Array.from(document.querySelectorAll(".text-format-toolbar"))
        .filter((candidate) => candidate.getClientRects().length && getComputedStyle(candidate).display !== "none").at(-1);
      if (toolbar && toolbarControl.parentElement !== toolbar) toolbar.appendChild(toolbarControl);
      toolbarControl.hidden = !toolbar || !selected || Boolean(card && !card.hidden);
      button.disabled = !selected;
    }
    const selectionUpdate = () => updateButton();
    document.addEventListener("selectionchange", selectionUpdate);
    document.addEventListener("keyup", selectionUpdate, true);
    document.addEventListener("mouseup", selectionUpdate, true);
    const unsubscribe = store.subscribe(() => {
      const state = store.getState(), text = normalize(state.text || "");
      if (text !== lastText || state.currentTabId !== lastTab) {
        revision++; lastText = text; lastTab = state.currentTabId;
        if (active) refreshControls(active);
      }
      updateButton();
    });
    observer = new MutationObserver(updateButton); observer.observe(document.body, { childList: true, subtree: true });
    const poll = () => {
      updateButton();
      checkPassage(active);
    };
    const timer = setInterval(poll, 400);
    updateButton();
    const dispose = () => { disposed = true; clearInterval(timer); observer.disconnect(); unsubscribe(); document.removeEventListener("selectionchange", selectionUpdate); document.removeEventListener("keyup", selectionUpdate, true); document.removeEventListener("mouseup", selectionUpdate, true); workspace.removeEventListener("resize", keepCardOnScreen); close(true); toolbarControl?.remove(); };
    window.addEventListener("pagehide", dispose, { once: true });
    return dispose;
  }
  window.TypeRRefine = { connect };
})();
