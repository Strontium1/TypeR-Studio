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
      if (cancel && old) desktop.refine(old.backend === "pi" ? "pi-cancel" : "cancel", old.payload).catch(() => {});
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
    const selectedReviewers = item => item.reviewerModels.flatMap((model, index) => model ? [{ slot: index + 1, model }] : []);
    function reviewerProblem(item) {
      if (item.ui.reviewerMode.value !== "custom") return "";
      const slots = selectedReviewers(item);
      const missing = slots.find(row => !item.catalog?.models.some(option => option.id === row.model));
      if (missing) return `Sub ${missing.slot} is unavailable. Choose another model or clear the slot.`;
      const limit = item.catalog?.reviewerLimit;
      return limit != null && slots.length > limit ? `Codex allows ${limit} custom reviewers with the current settings.` : "";
    }
    function renderReviewerRows(item, focusIndex) {
      const { reviewerMode, reviewerRows } = item.ui;
      reviewerRows.hidden = reviewerMode.value !== "custom";
      if (reviewerRows.hidden) return;
      while (item.reviewerModels.length && !item.reviewerModels.at(-1)) item.reviewerModels.pop();
      const limit = item.catalog?.reviewerLimit;
      const count = item.reviewerModels.length + (limit == null || selectedReviewers(item).length < limit ? 1 : 0);
      const models = item.catalog?.models || [];
      const fields = [];
      for (let index = 0; index < count; index++) {
        const select = host.createElement("select");
        select.add(new Option("Select subagent", ""));
        for (const option of models) select.add(new Option(option.name, option.id));
        const current = item.reviewerModels[index] || "";
        if (current && !models.some(option => option.id === current)) {
          select.add(new Option(`Unavailable (${current})`, current));
        }
        select.value = current;
        select.addEventListener("change", () => {
          item.reviewerModels[index] = select.value;
          renderReviewerRows(item, index);
          saveOptions(item);
          refreshControls(item);
        });
        fields.push(modelField(`Sub ${index + 1}`, select));
      }
      reviewerRows.replaceChildren(...fields);
      if (focusIndex !== undefined) reviewerRows.querySelectorAll("select")[Math.min(focusIndex, count - 1)]?.focus();
    }
    function refreshControls(item) {
      const { run, send, model, effort, go, stale, accept, reviewerMode, reviewerRows, reviewerHint } = item.ui;
      const blocked = item.busy || !item.ready || item.textApplied;
      const origin = atOrigin(item);
      const ready = canUsePassage(item);
      const result = item.result;
      item.ui.backend.disabled = item.busy || !!item.textApplied;
      if (item.backend === "pi") {
        item.pi.update({ busy: item.busy, origin, ready: item.ready, located: ready, applied: item.textApplied,
          auditPending: item.textApplied && !item.auditSaved,
          canUndo: origin && revision === item.appliedRevision && store.getState().text === item.appliedText });
      } else {
        const problem = reviewerProblem(item);
        run.disabled = blocked || !origin || Boolean(problem);
        send.disabled = blocked || !item.hasRun || !ready || Boolean(problem);
        model.disabled = blocked || !item.catalog;
        effort.disabled = model.disabled || !selectedModel(item)?.efforts.length;
        reviewerMode.disabled = blocked;
        for (const select of reviewerRows.querySelectorAll("select")) select.disabled = blocked;
        const hint = problem || (reviewerMode.value === "custom" && !selectedReviewers(item).length ? "No independent review" : "");
        reviewerHint.hidden = !hint;
        if (reviewerHint.textContent !== hint) reviewerHint.textContent = hint;
        go.disabled = blocked || !result;
        accept.disabled = item.textApplied ? item.busy : blocked || !ready || !result?.approved ||
          typeof result.candidate !== "string" || result.candidate === item.selected;
      }
      let warning = "";
      if (result && !item.textApplied) {
        if (!origin) warning = "Return to the reviewed script tab to apply the suggestion.";
        else if (item.check?.revision === revision) warning = item.check.error || "";
        if (!warning && item.backend === "pi" && !result.applyAllowed) warning = "This chapter allows Pi suggestions only. Applying changes requires chapter approval.";
      }
      stale.hidden = !warning;
      if (stale.textContent !== warning) stale.textContent = warning;
    }
    function saveOptions(item) {
      const main = { model: item.ui.model.value, effort: item.ui.effort.value };
      savePreferences({ ...main, reviewerMode: item.ui.reviewerMode.value, reviewerModels: item.reviewerModels });
      return main;
    }
    function savePreferences(settings) {
      preferences = { ...preferences, ...settings };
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
      const backend = host.createElement("select"); backend.add(new Option("Codex", "codex")); backend.add(new Option("Pi", "pi"));
      backend.value = preferences.backend === "pi" ? "pi" : "codex";
      backend.onchange = () => switchBackend(backend.value);
      const backendSettings = host.createElement("div"); backendSettings.className = "refine-review__settings";
      backendSettings.append(modelField("Backend", backend));
      const status = host.createElement("p"); status.dataset.refineStatus = ""; status.setAttribute("role", "status"); status.textContent = "Opening chapter chat…";
      const stale = host.createElement("p"); stale.className = "refine-review__warning"; stale.hidden = true;
      const location = host.createElement("p"); location.className = "refine-review__location"; location.hidden = true;
      const settings = host.createElement("div"); settings.className = "refine-review__settings";
      const model = host.createElement("select"), effort = host.createElement("select");
      model.add(new Option("Codex default", "")); effort.add(new Option("Default", ""));
      settings.append(modelField("Main model", model), modelField("Reasoning effort", effort));
      model.addEventListener("change", () => {
        if (!active) return;
        populateEfforts(active, effort.value); saveOptions(active); refreshControls(active);
      });
      effort.addEventListener("change", () => { if (active) saveOptions(active); });
      const reviewerMode = host.createElement("select");
      reviewerMode.add(new Option("Chapter rules", "chapter"));
      reviewerMode.add(new Option("Custom", "custom"));
      reviewerMode.value = preferences.reviewerMode === "custom" ? "custom" : "chapter";
      settings.append(modelField("Reviewers", reviewerMode));
      const reviewerRows = host.createElement("div"); reviewerRows.className = "refine-review__settings refine-review__reviewers";
      reviewerRows.hidden = true;
      const reviewerHint = host.createElement("p"); reviewerHint.className = "refine-review__warning"; reviewerHint.hidden = true;
      reviewerHint.setAttribute("aria-live", "polite");
      reviewerMode.addEventListener("change", () => {
        if (!active) return;
        renderReviewerRows(active);
        saveOptions(active);
        refreshControls(active);
      });
      const original = host.createElement("p"); original.className = "refine-review__original"; original.textContent = snapshot.selected;
      const result = host.createElement("div"); result.dataset.refineResult = "";
      const details = host.createElement("details"); const summary = host.createElement("summary"); summary.textContent = "Reviewer details"; details.appendChild(summary);
      const follow = host.createElement("textarea"); follow.placeholder = "Ask a follow-up…"; follow.rows = 2; follow.setAttribute("aria-label", "Follow-up question");
      const controls = host.createElement("div"); controls.className = "refine-review__actions";
      const run = action("Run review", () => requestReview(null));
      const send = action("Send follow-up", () => submitFollowup()); send.dataset.followup = "";
      const go = action("Go to selection", () => goToSelection());
      follow.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submitFollowup(); } });
      const acceptButton = action("Accept", () => accept());
      acceptButton.classList.add("btn--main"); acceptButton.disabled = true;
      controls.append(run, send, go, acceptButton, action("Dismiss", () => close(true)));
      const codexBody = host.createElement("div");
      codexBody.append(settings, reviewerRows, reviewerHint, original, result, details, follow, controls);
      const piBody = host.createElement("div"); piBody.hidden = true;
      body.append(backendSettings, status, location, stale, codexBody, piBody);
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
      return { status, location, stale, minimize, backend, codexBody, piBody, result, details, follow, run, send, go, model, effort, accept: acceptButton,
        reviewerMode, reviewerRows, reviewerHint };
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
      const reviewerModels = Array.isArray(preferences.reviewerModels) ? preferences.reviewerModels.map(model => typeof model === "string" ? model : "") : [];
      const item = { ...snapshot, ui, backend: ui.backend.value, busy: true, result: null, reviewerModels };
      active = item;
      item.pi = window.TypeRPiRefine.create({ host, root: ui.piBody, action, field: modelField,
        changeRoute: route => { savePreferences({ piRoute: route }); refreshControls(item); if (item.result) setStatus("Run the review again to use the new route.", "Ready"); },
        run: (mode, options) => requestPi(item, mode, options), commit: selection => applyPi(item, selection),
        undo: () => undoPi(item), reset: () => newPiChat(item), go: goToSelection, close: () => close(true) });
      if (desktop.onRefineProgress) active.unsubscribe = desktop.onRefineProgress((event) => {
        if (active?.reviewId === event.reviewId) setStatus(event.message || "Reviewing…");
      });
      return prepare(item, quick);
    }
    async function switchBackend(backend) {
      const item = active;
      if (!item || item.busy || item.textApplied || item.backend === backend) return;
      await desktop.refine(item.backend === "pi" ? "pi-cancel" : "cancel", item.payload).catch(() => {});
      if (active !== item) return;
      item.backend = backend;
      item.result = null; item.check = null; item.hasRun = false;
      item.ui.run.textContent = "Run review"; item.ui.result.replaceChildren(); item.ui.follow.value = "";
      item.ui.details.replaceChildren(item.ui.details.querySelector("summary"));
      item.ui.location.hidden = true;
      item.pi.clear();
      savePreferences({ backend });
      return prepare(item, false);
    }
    async function prepare(item, quick) {
      const { tab, text, start, end, reviewId, ui } = item;
      const snapshot = { revision };
      const pi = item.backend === "pi";
      ui.codexBody.hidden = pi; ui.piBody.hidden = !pi;
      item.busy = true; item.ready = false;
      refreshControls(item);
      setStatus("Opening chapter chat…", "Opening");
      const catalog = pi ? desktop.refine("pi-models").then(value => ({ value }), error => ({ error })) : loadCatalog().catch(() => null);
      try {
        const source = await getSource(tab);
        const request = { profile, tab: String(tab), source: sourceKey(source), expectedThread: null };
        let link = await desktop.chapterChat("status", request);
        if (active?.reviewId !== reviewId) return;
        if (!link && source?.handle) {
          const scriptPath = window.parent.TypeRApp?.whereIs
            ? await window.parent.TypeRApp.whereIs(source.handle, true).catch(() => null) : null;
          if (active?.reviewId !== reviewId) return;
          link = await desktop.chapterChat(pi ? "bind" : "link", request, scriptPath);
        } else if (!link) link = await desktop.chapterChat(pi ? "bind-folder" : "choose", request);
        if (link?.directory && !link.threadId && !pi) link = await desktop.chapterChat("ensure", request);
        if (active?.reviewId !== reviewId) return;
        checkEditor(active, snapshot);
        if (!link?.directory || (!pi && !link.threadId)) throw new Error("Link this script tab to a chapter chat to continue.");
        active.link = link;
        active.payload = { ...request, expectedThread: link.threadId || null, reviewId, text, start, end, sourceName: source?.handle?.name || null, baseline: source?.text ?? null };
        const available = await catalog;
        if (active?.reviewId !== reviewId) return;
        if (pi) {
          if (available.error) throw available.error;
          item.pi.setCatalog(available.value, preferences.piRoute);
          item.busy = false; item.ready = true;
          refreshControls(item);
          if (quick && item.pi.available()) return requestPi(item, "review");
          setStatus(available.value.models.length ? "Choose an available Pi provider, model, and effort." : "Sign in to a provider in Pi, then reopen Refine.", "Ready");
          return;
        }
        active.catalog = available;
        ui.model.replaceChildren(new Option("Codex default", ""));
        for (const option of available?.models || []) ui.model.add(new Option(option.name, option.id));
        const modelUnavailable = preferences.model && !available?.models.some(option => option.id === preferences.model);
        ui.model.value = modelUnavailable ? "" : preferences.model || "";
        populateEfforts(active, preferences.effort);
        renderReviewerRows(active);
        const effortUnavailable = preferences.effort && !ui.effort.value;
        active.busy = false;
        active.ready = true;
        refreshControls(active);
        if (modelUnavailable || effortUnavailable) setStatus("A saved Refine option is unavailable. Choose a model and effort, then run the review.", "Ready");
        else if (quick && !reviewerProblem(active)) await requestReview(null);
        else setStatus(available ? "Choose the model and effort for this review." : "Model list unavailable. You can run the review with Codex defaults.", "Ready");
      } catch (error) { if (active?.reviewId === reviewId) { active.busy = false; refreshControls(active); setStatus(refineError(error, "Could not start review."), "Failed"); } }
    }
    async function requestReview(question, recoverMissing = true) {
      const item = active;
      if (!item?.ready || item.busy || item.textApplied) return;
      if (!atOrigin(item) || reviewerProblem(item)) return;
      const snapshot = { text: store.getState().text, revision };
      if (!item.result && normalize(snapshot.text) !== item.text) {
        setStatus("Select the current wording and start a new review.", "Failed");
        return;
      }
      item.busy = true; item.hasRun = true; item.result = null; item.check = null;
      item.ui.run.textContent = "Review again";
      refreshControls(item);
      setStatus(question ? "Reviewing follow-up…" : "Reviewing translation…", "Reviewing");
      try {
        await checkSource(item);
        checkEditor(item, snapshot);
        const response = await desktop.refine("review", { ...passageRequest(item, snapshot.text), modelOptions: saveOptions(item),
          ...(item.ui.reviewerMode.value === "custom" ? { reviewerSlots: selectedReviewers(item) } : {}),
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
        item.result = response;
        const { script, pages } = response.location;
        item.ui.location.textContent = `${script} · ${pages.length === 1 ? "Page" : "Pages"} ${pages.join(", ")}`;
        item.ui.location.hidden = false;
        const result = item.ui.result; result.replaceChildren();
        const candidate = host.createElement("p"); candidate.className = "refine-review__candidate"; candidate.textContent = response.candidate || "No wording change suggested."; result.appendChild(candidate);
        const summary = host.createElement("p"); summary.textContent = response.summary || (response.approved ? "Approved under the chapter rules." : "Review is incomplete; follow up or dismiss."); result.appendChild(summary);
        const list = host.createElement("ul");
        (response.reviewers || []).forEach((reviewer) => {
          const li = host.createElement("li");
          const model = `${reviewer.slot ? `Sub ${reviewer.slot} · ` : ""}${reviewer.model}${reviewer.effort ? ` · ${effortLabel(reviewer.effort)}` : ""}`;
          li.textContent = `${model}: ${reviewer.vote || "suggestion"}${reviewer.suggestion ? " — " + reviewer.suggestion : ""}${reviewer.reason ? " (" + reviewer.reason + ")" : ""}`;
          list.appendChild(li);
        });
        (response.missing || []).forEach((name) => { const li = host.createElement("li"); li.textContent = `${name}: missing`; list.appendChild(li); });
        if (response.mainOnly) {
          const label = host.createElement("li"); label.textContent = "No independent review"; list.appendChild(label);
        }
        item.ui.details.replaceChildren(item.ui.details.querySelector("summary"), list);
        setStatus(response.approved ? "Review complete." : "Review needs a follow-up.", "Ready");
      } catch (error) { if (active === item) setStatus(refineError(error, "Review failed. Run it again or dismiss."), "Failed"); }
      finally { if (active === item) { item.busy = false; refreshControls(item); checkPassage(item); } }
    }
    function submitFollowup() {
      const item = active, question = item?.ui.follow.value.trim();
      if (!question || item.ui.send.disabled) return;
      item.ui.follow.value = ""; requestReview(question);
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
        await desktop.refine(item.backend === "pi" ? "pi-locate" : "locate", passageRequest(item, snapshot.text));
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
        const range = await desktop.refine(item.backend === "pi" ? "pi-locate" : "locate", passageRequest(item, snapshot.text));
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
    async function logAccepted(item) {
      refreshControls(item);
      setStatus("Recording the accepted edit in the chapter chat…");
      try {
        await desktop.refine("applied", { ...item.payload, candidate: item.result.candidate });
        if (active === item) await close(false);
      } catch (error) {
        if (active !== item) return;
        item.busy = false;
        item.ui.accept.textContent = "Retry chapter log";
        refreshControls(item);
        setStatus("The text was applied. Recording it failed. " + refineError(error, "Retry the chapter log."));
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
    async function accept() {
      const item = active, response = item?.result;
      if (!item || !response?.approved || item.busy) return;
      if (!item.textApplied && !canUsePassage(item)) return;
      item.busy = true; refreshControls(item);
      if (item.textApplied) return logAccepted(item);
      const snapshot = { text: store.getState().text, revision };
      try {
        await checkSource(item);
        const range = await desktop.refine("validate", { ...passageRequest(item, snapshot.text), candidate: response.candidate });
        const currentLink = await desktop.chapterChat("status", item.payload);
        if (currentLink?.threadId !== item.link.threadId || currentLink.root !== item.link.root ||
            currentLink.directory !== item.link.directory) throw new Error("The chapter link changed. Run Refine again.");
        await checkSource(item);
        applyEditorEdit(item, snapshot, range, response.candidate);
        item.textApplied = true;
        await logAccepted(item);
      } catch (error) {
        if (active !== item) return;
        item.check = { revision: snapshot.revision, source: item.payload.source,
          error: refineError(error, "Run Refine again to review the current wording.") };
        item.busy = false;
        refreshControls(item);
      }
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
        const result = await desktop.refine(`pi-${mode}`, { ...passageRequest(item, snapshot.text), ...options, route: item.pi.route() });
        if (active !== item) return;
        item.result = result;
        item.check = null;
        const { script, pages } = result.location;
        item.ui.location.textContent = `${script} · ${pages.length === 1 ? "Page" : "Pages"} ${pages.join(", ")}`;
        item.ui.location.hidden = false;
        item.pi.show(result, mode === "review", Boolean(options.question));
        setStatus(`${result.route.provider} · ${result.route.name || result.route.id}`, "Ready");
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
