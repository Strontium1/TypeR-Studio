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
    const tabs = new Map();
    let disposed = false, button = null, active = null, observer;
    let selectionIntent = 0, editorEpoch = 0;
    const atOrigin = item => store.getState().currentTabId === item.tab;
    const sourceKey = source => source?.linkId || source?.handle?.name || "";
    const sameLink = (a, b) => !!a && !!b && a.directory === b.directory && a.root === b.root;
    const owned = item => !disposed && tabs.get(item.tab) === item.slot && (item.slot.setup === item || item.slot.review === item);
    const canUsePassage = item => atOrigin(item) && item.check?.revision === item.slot.revision && !item.check.error;
    const canUndo = item => atOrigin(item) && item.appliedEpoch === editorEpoch &&
      item.slot.revision === item.appliedRevision && store.getState().text === item.appliedText;
    const moved = () => new Error("The script or tab changed while checking the selection. Try again.");

    function checkEditor(item, snapshot) {
      if (!owned(item) || !atOrigin(item) || item.slot.revision !== snapshot.revision) throw moved();
    }

    async function checkSource(item) {
      const source = await getSource(item.tab);
      if (!owned(item) || sourceKey(source) !== item.payload.source) {
        throw new Error("The script's linked TXT changed. Run Refine again.");
      }
      return source;
    }

    async function checkLink(item) {
      const link = await desktop.chapterChat("status", item.payload);
      if (!owned(item) || !sameLink(link, item.link)) throw new Error("The chapter link changed. Run Refine again.");
      return link;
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
    const setStatus = (item, text, phase) => {
      if (item.ui.status.textContent !== text) item.ui.status.textContent = text;
      if (phase) item.ui.restore.textContent = `Refine · ${phase}`;
    };
    const keepCardOnScreen = () => {
      if (!active || active.ui.card.hidden) return;
      const { position, ui: { card, body } } = active;
      const { clientWidth, clientHeight } = host.documentElement;
      const scrollTop = body.scrollTop;
      card.style.maxHeight = "";
      const width = card.offsetWidth, height = card.offsetHeight;
      let left = Math.max(12, Math.min(position?.left ?? clientWidth, clientWidth - width - 12));
      let top = Math.max(12, Math.min(position?.top ?? clientHeight - height - 44, clientHeight - height - 12));
      const footer = host.getElementById("layers-foot")?.getBoundingClientRect();
      if (footer?.width && footer.height && left < footer.right && left + width > footer.left &&
          top < footer.bottom && top + height > footer.top) {
        const leftOfFooter = footer.left - width - 8;
        if (leftOfFooter >= 12) left = leftOfFooter;
        else {
          const above = footer.top - 20, below = clientHeight - footer.bottom - 20;
          const placeAbove = above >= height || above >= below;
          card.style.maxHeight = `${Math.min(height, Math.max(0, placeAbove ? above : below))}px`;
          top = placeAbove ? Math.max(12, footer.top - card.offsetHeight - 8) : footer.bottom + 8;
        }
      }
      Object.assign(card.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
      if (body.scrollTop !== scrollTop) body.scrollTop = scrollTop;
    };
    const cardSize = new workspace.ResizeObserver(keepCardOnScreen);
    workspace.addEventListener("resize", keepCardOnScreen);

    function rememberView(item) {
      const { card, body } = item.ui;
      if (card.hidden) return;
      item.scrollTop = body.scrollTop;
    }
    function detach() {
      if (!active) return;
      rememberView(active);
      cardSize.disconnect();
      active.ui.card.remove();
      active.ui.restore.remove();
      active = null;
    }
    function show(item, focus = true) {
      if (!owned(item) || !atOrigin(item)) return;
      const { card, restore, body, minimize } = item.ui;
      const reopening = active !== item || card.hidden;
      if (active !== item) {
        detach();
        active = item;
        host.body.append(card, restore);
        cardSize.observe(card);
      }
      card.hidden = false;
      restore.hidden = true;
      keepCardOnScreen();
      if (reopening) item.check = null;
      refreshControls(item);
      if (reopening) {
        checkBinding(item.slot);
        validateVisible(item);
        body.scrollTop = item.scrollTop || 0;
      }
      if (focus) (item.focus && card.contains(item.focus) && !item.focus.disabled ? item.focus : minimize).focus({ preventScroll: true });
      updateButton();
    }
    function hide(item, minimize = false) {
      if (active !== item) return;
      rememberView(item);
      if (minimize) {
        item.ui.card.hidden = true;
        item.ui.restore.hidden = false;
        item.ui.restore.focus({ preventScroll: true });
      } else {
        detach();
        host.getElementById("reopen-review")?.focus({ preventScroll: true });
      }
      updateButton();
    }
    const release = payload => desktop.refine("pi-cancel", payload).catch(() => {});
    function releaseReplacement(item, request) {
      if (request?.sent && !request.released && request.payload.reviewId !== item.payload.reviewId) {
        request.released = true;
        release(request.payload);
      }
    }
    function discard(item) {
      if (!item) return;
      if (active === item) detach();
      if (item.slot.setup === item) item.slot.setup = null;
      if (item.slot.review === item) item.slot.review = null;
      releaseReplacement(item, item.request);
      if (item.submitted) release(item.payload);
      updateButton();
    }
    function discardTab(slot) {
      if (tabs.get(slot.tab) !== slot) return;
      discard(slot.setup);
      discard(slot.review);
      tabs.delete(slot.tab);
      updateButton();
    }
    function restorable() {
      const slot = tabs.get(store.getState().currentTabId);
      return slot?.setup?.request ? slot.setup : active || slot?.review || slot?.setup;
    }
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
      item.pi.update({ busy: item.busy, cancellable: !!item.request && !item.request.cancelled,
        origin, ready: item.ready, located: canUsePassage(item), applied: item.textApplied,
        auditPending: item.textApplied && !item.auditSaved, canUndo: canUndo(item) });
      let warning = "";
      if (item.result && !item.textApplied) {
        if (!origin) warning = "Return to the reviewed script tab to apply the suggestion.";
        else if (item.check?.revision === item.slot.revision) warning = item.check.error || "";
        if (!warning && !item.result.applyAllowed) warning = "This chapter's instructions set Pi to suggestions only.";
      }
      stale.hidden = !warning;
      if (stale.textContent !== warning) stale.textContent = warning;
    }
    function savePiRoute(route) {
      preferences = { piRoute: { fastMode: preferences.piRoute?.fastMode === true, ...route } };
      try { localStorage.setItem(preferencesKey, JSON.stringify(preferences)); } catch { /* Changes still apply for this panel session. */ }
    }
    function showReviewStatus(item) {
      if (item.result.fixFormat !== item.pi.fixFormat()) setStatus(item, "Run the review again to use the new format setting.", "Ready");
      else setStatus(item, item.modelStatus, "Ready");
    }
    function connectDrag(item, header, card) {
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
        item.position = { left: event.clientX - drag.x, top: event.clientY - drag.y };
        keepCardOnScreen();
      });
      header.addEventListener("lostpointercapture", () => { drag = null; });
      const offsets = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
      header.addEventListener("keydown", (event) => {
        const offset = offsets[event.key];
        if (event.target !== header || !Array.isArray(offset)) return;
        event.preventDefault();
        const { left, top } = card.getBoundingClientRect();
        item.position = { left: left + offset[0], top: top + offset[1] };
        keepCardOnScreen();
      });
    }
    function renderCard(item) {
      const card = host.createElement("section");
      card.id = "refine-review";
      card.className = "refine-review";
      card.setAttribute("role", "region"); card.setAttribute("aria-label", "Refine translation");
      const header = host.createElement("header"); header.className = "refine-review__head"; header.tabIndex = 0;
      header.setAttribute("role", "group"); header.setAttribute("aria-label", "Move review with arrow keys");
      const heading = host.createElement("strong"); heading.textContent = "Refine translation";
      const minimize = action("Minimize", () => hide(item, true), { "aria-controls": card.id });
      header.append(heading, minimize);
      connectDrag(item, header, card);
      const body = host.createElement("div"); body.className = "refine-review__body";
      const status = host.createElement("p"); status.dataset.refineStatus = ""; status.setAttribute("role", "status"); status.textContent = "Opening chapter chat…";
      const stale = host.createElement("p"); stale.className = "refine-review__warning"; stale.hidden = true;
      const location = host.createElement("p"); location.className = "refine-review__location"; location.hidden = true;
      body.append(status, location, stale);
      card.append(header, body);
      // Clip editor shortcuts to the editor, including Escape and Space.
      card.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); hide(item); }
      });
      card.addEventListener("keyup", (event) => event.stopPropagation());
      card.addEventListener("focusin", (event) => {
        if (event.target !== minimize && !event.target.closest("[data-refine-dismiss]")) item.focus = event.target;
      });
      const restore = action("Refine · Reviewing", () => show(item), { "aria-controls": card.id });
      restore.classList.add("refine-restore");
      restore.hidden = true;
      restore.addEventListener("keydown", (event) => event.stopPropagation());
      restore.addEventListener("keyup", (event) => event.stopPropagation());
      return { card, restore, status, location, stale, minimize, body };
    }
    async function start(textarea) {
      if (!textarea) return;
      const state = store.getState(), tab = state.currentTabId, text = normalize(state.text || "");
      const start = textarea.selectionStart, end = textarea.selectionEnd;
      if (tab == null || start === end) return;
      if (textarea.value !== state.text) throw new Error("The script editor is still updating. Select the text again.");
      const intent = ++selectionIntent;
      const source = await getSource(tab);
      const current = () => !disposed && intent === selectionIntent && store.getState().currentTabId === tab && store.getState().text === state.text;
      if (!current()) return;
      let slot = tabs.get(tab);
      if (slot && slot.source !== sourceKey(source)) { discardTab(slot); slot = null; }
      const saved = slot?.review || slot?.setup;
      if (saved?.link) {
        const link = await desktop.chapterChat("status", saved.payload);
        if (!current()) return;
        if (tabs.get(tab) !== slot) slot = null;
        else if (!sameLink(link, saved.link)) { discardTab(slot); slot = null; }
      }
      if (!slot) {
        slot = { tab, source: sourceKey(source), text, revision: 0 };
        tabs.set(tab, slot);
      }
      const sameRange = item => item && ((item.start === start && item.end === end && item.text === text) ||
        (canUsePassage(item) && item.check.range?.start === start && item.check.range.end === end));
      const existing = [slot.setup, slot.review].find(item => item?.busy) ||
        [slot.setup, slot.review].find(sameRange);
      if (existing) {
        show(existing);
        if (!existing.busy && (!existing.ready || existing.emptyCatalog)) {
          existing.busy = true;
          return prepare(existing, source);
        }
        return;
      }
      discard(slot.setup);
      const selected = text.slice(start, end);
      const payload = { profile, tab: String(tab), source: slot.source, reviewId: crypto.randomUUID(), text, start, end,
        sourceName: source?.handle?.name || null, baseline: source?.text ?? null };
      const item = { tab, slot, text, start, end, selected, payload, busy: true, result: null };
      slot.setup = item;
      const ui = item.ui = renderCard(item);
      const dismiss = () => hide(item);
      item.pi = window.TypeRPiRefine.create({ host, root: ui.body,
        action: (label, handler, attrs) => action(label, handler, handler === dismiss ? { ...attrs, "data-refine-dismiss": "" } : attrs),
        field: modelField,
        changeFormat: () => {
          if (item.result) showReviewStatus(item);
          refreshControls(item);
        },
        changeRoute: (route, speedOnly) => {
          savePiRoute(route);
          refreshControls(item);
          if (speedOnly) setStatus(item, `Fast mode ${route.fastMode ? "on" : "off"} for the next request.`, "Ready");
          else if (item.result) setStatus(item, "Run the review again to use the new route.", "Ready");
        },
        run: (mode, options) => requestPi(item, mode, options), commit: selection => applyPi(item, selection),
        undo: () => undoPi(item), reset: () => newPiChat(item), go: () => goToSelection(item), close: dismiss,
        cancel: () => cancelRequest(item) });
      show(item);
      return prepare(item, source);
    }
    async function prepare(item, source) {
      const request = item.payload;
      refreshControls(item);
      const catalog = desktop.refine("pi-models").then(value => ({ value }), error => ({ error }));
      try {
        let link = await desktop.chapterChat("status", request);
        if (!owned(item)) return;
        if (!link) {
          const scriptPath = source?.handle && workspace.TypeRApp?.whereIs
            ? await workspace.TypeRApp.whereIs(source.handle, true).catch(() => null) : null;
          if (!owned(item)) return;
          await checkSource(item);
          link = await desktop.chapterChat("link", request, scriptPath);
        }
        if (!owned(item)) return;
        if (!link?.directory) throw new Error("Link this script tab to a chapter folder to continue.");
        item.link = link;
        const session = await desktop.refine("pi-status", request);
        if (!owned(item) || !checkReset(item.slot, link, session)) return;
        const available = await catalog;
        if (!owned(item)) return;
        if (available.error) throw available.error;
        item.pi.setCatalog(available.value, preferences.piRoute);
        item.ready = true;
        item.emptyCatalog = !available.value.models.length;
        setStatus(item, item.emptyCatalog ? "Sign in to a provider in Pi, then reopen Refine." : "Choose an available Pi provider, model, and effort.", "Ready");
      } catch (error) {
        if (owned(item)) setStatus(item, refineError(error, "Could not start review."), "Failed");
      } finally {
        item.busy = false;
        if (owned(item)) refreshControls(item);
      }
    }
    async function validateVisible(item) {
      if (!item.result || item.busy || item.textApplied || active !== item || item.ui.card.hidden) return;
      const snapshot = { text: store.getState().text, revision: item.slot.revision };
      const validation = item.validation = {};
      const current = () => owned(item) && item.validation === validation && item.slot.revision === snapshot.revision;
      item.check = null;
      refreshControls(item);
      try {
        await checkPiSync(item, snapshot.text);
        await checkLink(item);
        if (!current() || !atOrigin(item)) return;
        const range = await desktop.refine("pi-locate", passageRequest(item, snapshot.text));
        if (current()) item.check = { revision: snapshot.revision, range };
      } catch (error) {
        if (current()) item.check = { revision: snapshot.revision, error: refineError(error, "Could not find the reviewed selection.") };
      } finally {
        if (current()) refreshControls(item);
      }
    }
    async function goToSelection(item) {
      if (!item.result || item.busy || item.textApplied || !atOrigin(item)) return;
      item.busy = true;
      refreshControls(item);
      try {
        const snapshot = { text: store.getState().text, revision: item.slot.revision };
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
      } catch (error) {
        if (owned(item)) setStatus(item, refineError(error, "Could not find the reviewed selection."));
      } finally {
        item.busy = false;
        if (owned(item)) { refreshControls(item); validateVisible(item); }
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
    function protectReplacement(item) {
      if (item?.textApplied && !item.auditSaved) return workspace.confirm("Replace this review and discard its pending chapter-log retry?");
      if (!item?.textApplied && item?.pi.hasStagedEdits?.()) return workspace.confirm("Replace this review and discard its staged edits?");
      return true;
    }
    async function cancelRequest(item) {
      const request = item.request;
      if (!request || request.cancelled) return;
      request.cancelled = true;
      refreshControls(item);
      setStatus(item, "Canceling request…", "Reviewing");
      if (request.sent) {
        try { await desktop.refine("pi-abort", request.payload); }
        catch (error) {
          if (owned(item) && item.request === request) setStatus(item, refineError(error, "Could not cancel the Pi request."), "Failed");
        }
      }
    }
    async function requestPi(item, mode, options = {}) {
      if (active !== item || item.busy || !item.ready || item.textApplied || !atOrigin(item)) return;
      if (options.freshSet ? !item.reviewRoute : !item.pi.available()) return;
      const snapshot = { text: store.getState().text, revision: item.slot.revision };
      const initial = mode === "review";
      const previous = item.slot.review;
      if (!item.result && snapshot.text !== item.text) { setStatus(item, "Select the current wording and start a new review.", "Failed"); return; }
      if (initial && !protectReplacement(previous)) return;
      const route = options.freshSet ? item.reviewRoute : item.pi.route();
      const generation = crypto.randomUUID();
      const request = { payload: { ...item.payload, generation, ...(initial ? { reviewId: crypto.randomUUID() } : {}) } };
      item.request = request;
      item.busy = true;
      refreshControls(item);
      updateFooter();
      setStatus(item, options.question ? "Reviewing tweak…" : "Reviewing translation…", "Reviewing");
      const current = () => owned(item) && item.request === request && !request.cancelled;
      let errorMessage, succeeded = false;
      try {
        const source = await checkSource(item);
        const link = await checkLink(item);
        const session = await desktop.refine("pi-status", item.payload);
        if (!current() || !checkReset(item.slot, link, session)) return;
        checkEditor(item, snapshot);
        let input = { ...passageRequest(item, snapshot.text), ...request.payload };
        if (initial && snapshot.text !== item.text) {
          const range = await desktop.refine("pi-locate", passageRequest(item, snapshot.text));
          checkEditor(item, snapshot);
          if (!current()) return;
          request.payload = { ...request.payload, text: snapshot.text, start: range.start, end: range.end, baseline: source?.text ?? null };
          input = request.payload;
        }
        request.sent = true;
        const result = await desktop.refine(`pi-${mode}`, { ...input, ...options,
          ...(initial ? { reviewFocus: item.pi.reviewFocus() } : {}), fixFormat: initial ? item.pi.fixFormat() : item.result.fixFormat,
          route });
        if (!current()) return;
        await checkSource(item);
        await checkLink(item);
        if (!current()) return;
        if (initial) {
          if (previous === item) release(item.payload);
          else discard(previous);
          if (item.slot.setup === item) item.slot.setup = null;
          item.slot.review = item;
          const { generation: _, ...payload } = request.payload;
          item.payload = payload;
          item.reviewRoute = route;
          Object.assign(item, { text: payload.text, start: payload.start, end: payload.end, submitted: true });
        }
        succeeded = true;
        item.result = result;
        item.check = null;
        const { script, pages } = result.location;
        item.ui.location.textContent = `${script} · ${pages.length === 1 ? "Page" : "Pages"} ${pages.join(", ")}`;
        item.ui.location.hidden = false;
        item.pi.show(result, initial, Boolean(options.question));
        const { provider, name, id, fastMode, serviceTier } = result.route;
        const speed = !fastMode ? "" : ["fast", "priority"].includes(serviceTier) ? " · Fast" :
          serviceTier === "default" ? " · Standard (Fast unavailable)" : " · Fast requested";
        item.modelStatus = `${provider} · ${name || id}${speed}`;
        showReviewStatus(item);
      } catch (error) { errorMessage = refineError(error, "Pi review failed."); }
      finally {
        if (initial && !succeeded) releaseReplacement(item, request);
        if (item.request === request) item.request = null;
        item.busy = false;
        if (owned(item)) {
          if (!succeeded) {
            const fallback = previous && owned(previous) ? previous : item;
            const message = request.cancelled ? "Request canceled." : errorMessage || "Pi review failed.";
            setStatus(item, message, request.cancelled ? "Ready" : "Failed");
            if (fallback !== item) {
              setStatus(fallback, message, request.cancelled ? "Ready" : "Failed");
              if (active === item && !item.ui.card.hidden) show(fallback);
              else if (active === item) detach();
            }
          }
          refreshControls(item);
          validateVisible(item);
          updateButton();
        }
      }
    }
    async function newPiChat(item) {
      if (active !== item || item.busy || item.textApplied) return;
      const affected = chapterSlots(item.link);
      if (affected.some(slot => !protectReplacement(slot.review))) return;
      item.busy = true; refreshControls(item);
      try {
        await checkSource(item);
        await checkLink(item);
        await desktop.refine("pi-new", item.payload);
        const session = await desktop.refine("pi-status", item.payload);
        checkReset(item.slot, item.link, session);
      } catch (error) { if (owned(item)) setStatus(item, refineError(error, "Could not start a new Pi chat."), "Failed"); }
      finally { item.busy = false; if (owned(item)) refreshControls(item); }
    }
    async function checkPiSync(item, text) {
      const source = await checkSource(item);
      if (!source?.handle) return;
      const file = await source.handle.getFile();
      const saved = normalize(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
      if (saved !== source.text && saved !== text) throw new Error("Resolve the linked TXT change in Sync TXT before applying this draft.");
    }
    async function recordPi(item) {
      setStatus(item, "Recording the applied wording in the chapter chat…");
      try {
        await desktop.refine("pi-applied", { ...item.payload, applyId: item.applyId });
        if (!owned(item)) return;
        item.auditSaved = true;
        if (!item.result.multi) hide(item);
        setStatus(item, item.result.multi ? "Page draft applied in TypeR." : "Wording applied in TypeR.", "Applied");
      } catch (error) { if (owned(item)) setStatus(item, "Wording applied in TypeR. " + refineError(error, "Retry the chapter log."), "Applied"); }
    }
    async function applyPi(item, selection) {
      if (active !== item || !atOrigin(item) || item.busy || item.auditSaved || (!item.textApplied && !canUsePassage(item))) return;
      item.busy = true; refreshControls(item);
      const snapshot = { text: store.getState().text, revision: item.slot.revision };
      try {
        if (!item.textApplied) {
          await checkPiSync(item, snapshot.text);
          const range = await desktop.refine("pi-validate", { ...passageRequest(item, snapshot.text), selection });
          await checkLink(item);
          await checkPiSync(item, snapshot.text);
          item.appliedText = applyEditorEdit(item, snapshot, range, range.candidate);
          item.textApplied = true; item.auditSaved = false; item.applyId = range.applyId;
          item.preApplyText = snapshot.text;
          item.appliedEpoch = editorEpoch;
          // Store subscribers can run on a later render than execCommand's input event.
          item.appliedRevision = item.slot.revision + Number(item.slot.text !== item.appliedText);
        } else {
          await checkSource(item);
          await checkLink(item);
        }
        await recordPi(item);
      } catch (error) {
        if (!owned(item)) return;
        const message = refineError(error, "Could not apply the Pi draft.");
        if (item.textApplied) setStatus(item, message, "Applied");
        else item.check = { revision: snapshot.revision, error: message };
      } finally { item.busy = false; if (owned(item)) refreshControls(item); }
    }
    async function undoPi(item) {
      if (active !== item || item.busy || !item.auditSaved || !canUndo(item)) return;
      const textarea = document.querySelector("textarea.text-area");
      if (textarea?.value !== item.appliedText) return;
      item.busy = true; refreshControls(item);
      try {
        await checkPiSync(item, item.appliedText);
        await checkLink(item);
        if (!owned(item) || !canUndo(item) || textarea.value !== item.appliedText) throw moved();
        textarea.focus();
        if (!document.execCommand("undo") || textarea.value !== item.preApplyText) throw new Error("The page draft is no longer the latest editor edit.");
        await desktop.refine("pi-undone", { ...item.payload, applyId: item.applyId });
        if (!owned(item)) return;
        item.textApplied = false; item.auditSaved = false; item.check = null;
        setStatus(item, "Page apply undone. Your draft is still open.", "Ready");
      } catch (error) { if (owned(item)) setStatus(item, refineError(error, "Could not undo the page edit."), "Failed"); }
      finally { item.busy = false; if (owned(item)) { refreshControls(item); validateVisible(item); } }
    }
    const updateFooter = () => workspace.TypeRApp?.updateRefineFooter();
    function updateButton() {
      if (disposed) return;
      updateFooter();
      const textarea = document.querySelector("textarea.text-area");
      if (!textarea) { if (button) button.style.display = "none"; return; }
      if (!button) {
        button = document.createElement("button"); button.type = "button"; button.textContent = "Refine";
        button.title = "Review the selected script text with the chapter chat";
        button.style.cssText = "margin-left:4px;width:auto;min-width:0;padding:4px 7px;background:#2673b8;color:white;border:0;border-radius:4px;font:12px sans-serif;white-space:nowrap";
        button.addEventListener("mousedown", event => event.preventDefault());
        for (const type of ["keydown", "keyup"]) button.addEventListener(type, (event) => {
          if (event.key === " " || event.key === "Enter") event.stopPropagation();
        });
        button.addEventListener("click", () => {
          const target = document.querySelector("textarea.text-area");
          start(target).catch(error => {
            if (!disposed) store.dispatch({ type: "showNotice", kind: "warning", text: refineError(error, "Could not open Refine.") });
          });
        });
      }
      const selected = textarea.selectionStart !== textarea.selectionEnd;
      const toolbar = Array.from(document.querySelectorAll(".text-format-toolbar"))
        .filter((candidate) => candidate.getClientRects().length && getComputedStyle(candidate).display !== "none").at(-1);
      if (toolbar && button.parentElement !== toolbar) toolbar.appendChild(button);
      button.style.display = toolbar && selected ? "" : "none";
      button.disabled = !selected;
    }
    const selectionUpdate = () => updateButton();
    // The script editor otherwise unmounts its selection toolbar as soon as the
    // textarea blurs. Keep it mounted while focus moves through the toolbar.
    const keepSelectionForToolbar = (event) => {
      const textarea = document.querySelector("textarea.text-area");
      const toolbar = button?.parentElement;
      if (!textarea || !toolbar) return;
      const next = event.relatedTarget;
      if (event.target === textarea && toolbar.contains(next)) event.stopPropagation();
      else if (toolbar.contains(event.target) && !toolbar.contains(next) && next !== textarea) {
        textarea.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: next }));
      }
    };
    document.addEventListener("selectionchange", selectionUpdate);
    document.addEventListener("focusout", keepSelectionForToolbar, true);
    document.addEventListener("keyup", selectionUpdate, true);
    document.addEventListener("mouseup", selectionUpdate, true);
    let currentTab = store.getState().currentTabId;
    const unsubscribe = store.subscribe(() => {
      const state = store.getState(), text = normalize(state.text || "");
      const switched = state.currentTabId !== currentTab;
      if (switched) {
        currentTab = state.currentTabId;
        selectionIntent++;
        editorEpoch++;
        detach();
      }
      const open = new Set(state.tabs?.map(tab => tab.id) || [currentTab]);
      for (const slot of tabs.values()) if (!open.has(slot.tab)) discardTab(slot);
      const slot = tabs.get(currentTab);
      if (slot && slot.text !== text) {
        slot.text = text;
        slot.revision++;
        if (active) { refreshControls(active); validateVisible(active); }
      }
      if (slot && switched) checkBinding(slot);
      updateButton();
    });
    const unsubscribeProgress = desktop.onRefineProgress?.(event => {
      for (const slot of tabs.values()) {
        const item = [slot.setup, slot.review].find(card => card?.request?.payload.reviewId === event.reviewId);
        const request = item?.request;
        if (request && !request.cancelled && event.generation === request.payload.generation) {
          setStatus(item, event.message || "Reviewing…");
          return;
        }
      }
    });
    const disconnectFooter = workspace.TypeRApp?.connectRefineFooter({
      canReopen: () => !disposed && Boolean(restorable()),
      reopen: () => { const item = restorable(); if (item) show(item); },
    });
    observer = new MutationObserver(updateButton); observer.observe(document.body, { childList: true, subtree: true });
    function chapterSlots(link) {
      return [...tabs.values()].filter(slot => [slot.setup, slot.review].some(card => sameLink(card?.link, link)));
    }
    function checkReset(slot, link, session) {
      // The marker changes on an explicit reset, even when the chapter had no Pi conversation yet.
      if (slot.resetId !== undefined && session.resetId !== slot.resetId) {
        for (const affected of chapterSlots(link)) {
          if (affected.resetId !== undefined && affected.resetId !== session.resetId) discardTab(affected);
        }
        return false;
      }
      slot.resetId = session.resetId;
      return true;
    }
    // Sync TXT and chapter settings can change without a script store update.
    // Check the current tab and check background tabs when the user returns to them.
    async function checkBinding(slot) {
      if (slot.checking) return;
      slot.checking = true;
      try {
        const source = await getSource(slot.tab);
        if (disposed || tabs.get(slot.tab) !== slot) return;
        if (sourceKey(source) !== slot.source) { discardTab(slot); return; }
        const item = slot.review || slot.setup;
        if (!item?.link) return;
        const link = await desktop.chapterChat("status", item.payload);
        if (!owned(item)) return;
        if (!sameLink(link, item.link)) { discardTab(slot); return; }
        const session = await desktop.refine("pi-status", item.payload);
        if (!owned(item)) return;
        checkReset(slot, link, session);
      } catch { /* Commit and restore run their own checks and report any errors. */ }
      finally { slot.checking = false; }
    }
    const timer = setInterval(() => {
      const slot = tabs.get(store.getState().currentTabId);
      if (slot) checkBinding(slot);
    }, 1000);
    updateButton();
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      observer.disconnect();
      unsubscribe();
      unsubscribeProgress?.();
      disconnectFooter?.();
      document.removeEventListener("selectionchange", selectionUpdate);
      document.removeEventListener("focusout", keepSelectionForToolbar, true);
      document.removeEventListener("keyup", selectionUpdate, true);
      document.removeEventListener("mouseup", selectionUpdate, true);
      workspace.removeEventListener("resize", keepCardOnScreen);
      window.removeEventListener("pagehide", dispose);
      for (const slot of tabs.values()) discardTab(slot);
      button?.remove();
    };
    window.addEventListener("pagehide", dispose, { once: true });
    return dispose;
  }
  window.TypeRRefine = { connect };
})();
