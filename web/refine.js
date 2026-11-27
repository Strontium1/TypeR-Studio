// Selection review UI stays outside the shipped panel bundle. Codex owns review
// orchestration; this module captures and applies text through the script editor.
(function () {
  "use strict";
  const normalize = (text) => String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const refineError = (error, fallback) => error?.message?.replace(/^Error invoking remote method 'chapter-refine': (?:Error: )?/, "") || fallback;
  const effortLabel = (effort) => effort === "xhigh" ? "Extra high" : effort[0].toUpperCase() + effort.slice(1);

  function connect(store, profile, getSource) {
    const workspace = window.parent;
    const desktop = workspace.TypeRDesktop;
    if (!desktop?.refine) return;
    const host = workspace.document;
    const preferencesKey = `typer.refine.model.${profile}`;
    let preferences = {};
    try { preferences = JSON.parse(localStorage.getItem(preferencesKey)) || {}; } catch { /* This panel can run without storage. */ }
    let catalogPromise;
    const loadCatalog = () => catalogPromise ||= desktop.refine("models").catch(error => { catalogPromise = null; throw error; });
    let disposed = false, toolbarControl = null, button = null, card = null, restore = null, active = null, observer;
    let cardPosition = null;
    let revision = 0, lastText = normalize(store.getState().text || ""), lastTab = store.getState().currentTabId;
    // The selection offsets belong to the script, regardless of the page or
    // caret currently shown in the editor.
    const samePassageState = (item) => revision === item.revision && store.getState().currentTabId === item.tab &&
      normalize(store.getState().text || "") === item.text && !item.sourceStale;
    const sourceStamp = (source) => `${source?.linkId || source?.handle?.name || ""}\n${normalize(source?.text || "")}`;
    const markStale = (item) => {
      if (!item || item.textApplied) return;
      if (!samePassageState(item)) {
        item.ui.accept.disabled = true;
        item.ui.stale.hidden = false;
      }
    };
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
      if (cancel && old) desktop.refine("cancel", old.payload).catch(() => {});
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
    function selectedModel(item) {
      return item.catalog?.models.find(option => option.id === (item.ui.model.value || item.catalog.defaultModel));
    }
    function populateEfforts(item, wanted) {
      const option = selectedModel(item);
      const effort = item.ui.effort;
      const configured = option && option.id === item.catalog.defaultModel && option.efforts.includes(item.catalog.defaultEffort);
      const fallback = configured ? item.catalog.defaultEffort : option?.defaultEffort;
      effort.replaceChildren(new Option(fallback ? `Default (${effortLabel(fallback)})` : "Default", ""));
      for (const value of option?.efforts || []) effort.add(new Option(effortLabel(value), value));
      effort.value = option?.efforts.includes(wanted) ? wanted : "";
    }
    function refreshControls(item) {
      const { run, send, model, effort } = item.ui;
      const blocked = item.busy || !item.ready || item.textApplied;
      run.disabled = blocked;
      send.disabled = blocked || !item.hasRun;
      model.disabled = blocked || !item.catalog;
      effort.disabled = model.disabled || !selectedModel(item)?.efforts.length;
    }
    function saveOptions(item) {
      preferences = { model: item.ui.model.value, effort: item.ui.effort.value };
      try { localStorage.setItem(preferencesKey, JSON.stringify(preferences)); } catch { /* Changes still apply for this panel session. */ }
      return preferences;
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
    function renderCard(snapshot) {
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
      stale.textContent = "The script or its source changed. Dismiss this review to refine the current wording.";
      const settings = host.createElement("div"); settings.className = "refine-review__settings";
      const model = host.createElement("select"), effort = host.createElement("select");
      model.add(new Option("Codex default", "")); effort.add(new Option("Default", ""));
      settings.append(modelField("Model", model), modelField("Reasoning effort", effort));
      model.addEventListener("change", () => {
        if (!active) return;
        populateEfforts(active, effort.value); saveOptions(active); refreshControls(active);
      });
      effort.addEventListener("change", () => { if (active) saveOptions(active); });
      const original = host.createElement("p"); original.className = "refine-review__original"; original.textContent = snapshot.selected;
      const result = host.createElement("div"); result.dataset.refineResult = "";
      const details = host.createElement("details"); const summary = host.createElement("summary"); summary.textContent = "Reviewer details"; details.appendChild(summary);
      const follow = host.createElement("textarea"); follow.placeholder = "Ask a follow-up…"; follow.rows = 2; follow.setAttribute("aria-label", "Follow-up question");
      const controls = host.createElement("div"); controls.className = "refine-review__actions";
      const run = action("Run review", () => requestReview(null));
      const send = action("Send follow-up", () => submitFollowup()); send.dataset.followup = "";
      follow.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submitFollowup(); } });
      const acceptButton = action("Accept", () => accept());
      acceptButton.classList.add("btn--main"); acceptButton.disabled = true;
      controls.append(run, send, acceptButton, action("Dismiss", () => close(true)));
      body.append(settings, status, stale, original, result, details, follow, controls);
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
      return { status, stale, minimize, result, details, follow, run, send, model, effort, accept: acceptButton };
    }
    async function start(textarea, quick) {
      if (!textarea) return;
      const state = store.getState(), tab = state.currentTabId, text = normalize(state.text || "");
      const start = textarea.selectionStart, end = textarea.selectionEnd;
      if (start === end) return;
      if (textarea.value !== state.text) throw new Error("The script editor is still updating. Select the text again.");
      const selected = text.slice(start, end), reviewId = crypto.randomUUID();
      const snapshot = { tab, text, start, end, selected, reviewId,
        payload: { profile, tab: String(tab), source: "", expectedThread: null, reviewId, text, start, end },
        revision };
      await close(true);
      const ui = renderCard(snapshot);
      active = { ...snapshot, ui, busy: true, result: null };
      refreshControls(active);
      const catalog = loadCatalog().catch(() => null);
      if (desktop.onRefineProgress) active.unsubscribe = desktop.onRefineProgress((event) => {
        if (active?.reviewId === event.reviewId) setStatus(event.message || "Reviewing…");
      });
      try {
        const source = await getSource(tab);
        const request = { profile, tab: String(tab), source: source?.linkId || source?.handle?.name || "", expectedThread: null };
        let link = await desktop.chapterChat("status", request);
        if (active?.reviewId !== reviewId) return;
        if (!link && source?.handle) {
          const scriptPath = window.parent.TypeRApp?.whereIs
            ? await window.parent.TypeRApp.whereIs(source.handle, true).catch(() => null) : null;
          if (active?.reviewId !== reviewId) return;
          link = await desktop.chapterChat("link", request, scriptPath);
        } else if (!link) link = await desktop.chapterChat("choose", request);
        if (active?.reviewId !== reviewId) return;
        if (!samePassageState(snapshot)) throw new Error("The script changed while linking its chapter. Select the current wording and run Refine again.");
        if (!link?.threadId || !link?.directory) throw new Error("Link this script tab to a chapter chat to continue.");
        active.link = link;
        active.sourceKey = request.source;
        active.sourceStamp = sourceStamp(source);
        active.payload = { ...request, expectedThread: link.threadId, reviewId, text, start, end, sourceName: source?.handle?.name || null, baseline: source?.text ?? null };
        const available = await catalog;
        if (active?.reviewId !== reviewId) return;
        active.catalog = available;
        for (const option of available?.models || []) ui.model.add(new Option(option.name, option.id));
        const modelUnavailable = preferences.model && !available?.models.some(option => option.id === preferences.model);
        ui.model.value = modelUnavailable ? "" : preferences.model || "";
        populateEfforts(active, preferences.effort);
        const effortUnavailable = preferences.effort && !ui.effort.value;
        active.busy = false;
        active.ready = true;
        refreshControls(active);
        if (modelUnavailable || effortUnavailable) setStatus("A saved Refine option is unavailable. Choose a model and effort, then run the review.", "Ready");
        else if (quick) await requestReview(null);
        else setStatus(available ? "Choose the model and effort for this review." : "Model list unavailable. You can run the review with Codex defaults.", "Ready");
      } catch (error) { if (active?.reviewId === reviewId) { active.busy = false; refreshControls(active); setStatus(refineError(error, "Could not start review."), "Failed"); } }
    }
    async function requestReview(question, recoverMissing = true) {
      const item = active;
      if (!item?.ready || item.busy || item.textApplied) return;
      if (!samePassageState(item)) return markStale(item);
      item.busy = true; item.hasRun = true; item.result = null; item.ui.accept.disabled = true;
      item.ui.stale.hidden = true;
      item.ui.run.textContent = "Review again";
      refreshControls(item);
      setStatus(question ? "Reviewing follow-up…" : "Reviewing translation…", "Reviewing");
      try {
        const response = await desktop.refine("review", { ...item.payload, modelOptions: saveOptions(item),
          recoverMissing, ...(question ? { question } : {}) });
        if (active !== item) return;
        if (response.recoveredLink) {
          item.link = response.recoveredLink;
          item.payload.expectedThread = response.recoveredLink.threadId;
          item.ui.result.replaceChildren();
          item.ui.details.replaceChildren(item.ui.details.querySelector("summary"));
          item.busy = false;
          if (!question) return await requestReview(null, false);
          item.hasRun = false;
          item.ui.run.textContent = "Run review";
          item.ui.follow.value = question;
          setStatus("The previous chapter chat is missing. A fresh chat is linked. Run a review before sending a follow-up.", "Ready");
          return;
        }
        const source = await getSource(item.tab);
        if (active !== item) return;
        if (sourceStamp(source) !== item.sourceStamp) item.sourceStale = true;
        item.result = response;
        const stale = !samePassageState(item);
        const result = item.ui.result; result.replaceChildren();
        const candidate = host.createElement("p"); candidate.className = "refine-review__candidate"; candidate.textContent = response.candidate || "No wording change suggested."; result.appendChild(candidate);
        const summary = host.createElement("p"); summary.textContent = response.summary || (response.approved ? "Approved under the chapter rules." : "Review is incomplete; follow up or dismiss."); result.appendChild(summary);
        const list = host.createElement("ul");
        (response.reviewers || []).forEach((reviewer) => { const li = host.createElement("li"); li.textContent = `${reviewer.model}: ${reviewer.vote || "suggestion"}${reviewer.suggestion ? " — " + reviewer.suggestion : ""}${reviewer.reason ? " (" + reviewer.reason + ")" : ""}`; list.appendChild(li); });
        (response.missing || []).forEach((name) => { const li = host.createElement("li"); li.textContent = `${name}: missing`; list.appendChild(li); });
        item.ui.details.replaceChildren(item.ui.details.querySelector("summary"), list);
        item.ui.accept.disabled = stale || !response.approved || typeof response.candidate !== "string" || response.candidate === item.selected;
        item.ui.stale.hidden = !stale;
        setStatus(response.approved ? "Review complete." : "Review needs a follow-up.", "Ready");
      } catch (error) { if (active === item) setStatus(refineError(error, "Review failed. Run it again or dismiss."), "Failed"); }
      finally { if (active === item) { item.busy = false; refreshControls(item); } }
    }
    function submitFollowup() {
      const item = active, question = item?.ui.follow.value.trim();
      if (!question || item.busy || item.textApplied) return;
      if (!samePassageState(item)) return markStale(item);
      item.ui.follow.value = ""; requestReview(question);
    }
    async function logAccepted(item) {
      refreshControls(item);
      setStatus("Recording the accepted edit in the chapter chat…");
      try {
        await desktop.refine("applied", { ...item.payload, candidate: item.result.candidate });
        if (active === item) await close(false);
      } catch (error) {
        if (active !== item) return;
        item.busy = false;
        item.ui.accept.disabled = false;
        item.ui.accept.textContent = "Retry chapter log";
        setStatus("The text was applied. Recording it failed. " + refineError(error, "Retry the chapter log."));
      }
    }
    async function accept() {
      const item = active, response = item?.result;
      if (!item || !response?.approved || item.busy) return;
      item.busy = true; item.ui.accept.disabled = true; refreshControls(item);
      if (item.textApplied) return logAccepted(item);
      try {
        const textarea = document.querySelector("textarea.text-area");
        const initialSource = await getSource(item.tab);
        if (active !== item) return;
        if (sourceStamp(initialSource) !== item.sourceStamp) item.sourceStale = true;
        if (!samePassageState(item) || textarea?.value !== item.text || textarea.value.slice(item.start, item.end) !== item.selected || response.candidate === item.selected) {
          throw new Error("The selection or chapter changed. Select the current wording and run Refine again.");
        }
        await desktop.refine("validate", { ...item.payload, candidate: response.candidate });
        if (active !== item) return;
        const currentLink = await desktop.chapterChat("status", { profile, tab: String(item.tab), source: item.payload.source, expectedThread: item.link.threadId });
        if (active !== item) return;
        const latest = store.getState();
        const latestSource = await getSource(item.tab);
        if (active !== item) return;
        if (sourceStamp(latestSource) !== item.sourceStamp) item.sourceStale = true;
        if (!samePassageState(item) || !currentLink || currentLink.threadId !== item.link.threadId || textarea.value !== latest.text || textarea.value.slice(item.start, item.end) !== item.selected) throw new Error("The script, source, or chapter changed during validation. Run Refine again.");
        // execCommand records a single native textarea edit, so the panel's regular
        // editor input/reducer path and Ctrl+Z both see one insertion.
        textarea.focus(); textarea.setSelectionRange(item.start, item.end);
        const inserted = document.execCommand("insertText", false, response.candidate);
        if (!inserted || normalize(textarea.value) !== normalize(item.text.slice(0, item.start) + response.candidate + item.text.slice(item.end))) {
          throw new Error("The panel could not apply this edit through its editor history. The review is still available to retry.");
        }
        item.textApplied = true;
        await logAccepted(item);
      } catch (error) { if (active === item) { item.busy = false; refreshControls(item); setStatus(refineError(error, "Run Refine again to review the current wording.")); } }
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
      markStale(active);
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
      if (text !== lastText || state.currentTabId !== lastTab) { revision++; lastText = text; lastTab = state.currentTabId; }
      markStale(active);
      updateButton();
    });
    observer = new MutationObserver(updateButton); observer.observe(document.body, { childList: true, subtree: true });
    let sourcePollBusy = false;
    const poll = async () => {
      updateButton();
      const item = active;
      if (!item || item.sourceStamp === undefined || sourcePollBusy) return;
      sourcePollBusy = true;
      try {
        const source = await getSource(item.tab);
        if (active === item && sourceStamp(source) !== item.sourceStamp) { item.sourceStale = true; markStale(item); }
      } catch (_) { if (active === item) { item.sourceStale = true; markStale(item); } }
      finally { sourcePollBusy = false; }
    };
    const timer = setInterval(poll, 400);
    updateButton();
    const dispose = () => { disposed = true; clearInterval(timer); observer.disconnect(); unsubscribe(); document.removeEventListener("selectionchange", selectionUpdate); document.removeEventListener("keyup", selectionUpdate, true); document.removeEventListener("mouseup", selectionUpdate, true); workspace.removeEventListener("resize", keepCardOnScreen); close(true); toolbarControl?.remove(); };
    window.addEventListener("pagehide", dispose, { once: true });
    return dispose;
  }
  window.TypeRRefine = { connect };
})();
