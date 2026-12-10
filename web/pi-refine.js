// This view owns the page draft and its accepted choices until Apply.
(function () {
  "use strict";
  const labels = { minimal: "Minimal edit", natural: "Natural", shorter: "Shorter", looser: "Looser" };

  function create({ host, root, action, field, changeRoute, changeFormat, run, commit, undo, reset, go, close, cancel }) {
    const make = (tag, className, text) => {
      const element = host.createElement(tag);
      if (className) element.className = className;
      if (text) element.textContent = text;
      return element;
    };
    const settings = make("div", "refine-review__settings pi-refine__settings");
    const provider = make("select"), model = make("select"), effort = make("select");
    const fast = action("\u26a1\ufe0e", () => { fastMode = !fastMode; changeRoute(route(), true); },
      { "aria-label": "Fast mode", "aria-pressed": "false", title: "Fast mode can use more of your OpenAI allowance" });
    fast.classList.add("pi-refine__fast");
    fast.hidden = true;
    const format = make("input");
    format.type = "checkbox";
    const formatField = field("Fix format", format);
    formatField.title = "Let Pi suggest splits, merges, and tag changes within the selected text.";
    format.onchange = changeFormat;
    settings.append(field("Provider", provider), field("Pi model", model), field("Pi reasoning effort", effort), fast, formatField);
    const focusGroup = make("fieldset", "pi-refine__focus");
    focusGroup.append(make("legend", "", "Review focus"));
    const concerns = [];
    for (const [id, caption] of [["stiff", "Stiff"], ["confusing", "Confusing"], ["voice", "Voice feels off"], ["wordy", "Too wordy"]]) {
      const input = make("input");
      input.type = "checkbox";
      input.value = id;
      const label = make("label");
      label.append(input, caption);
      focusGroup.append(label);
      concerns.push(input);
    }
    const note = make("textarea");
    note.rows = 1;
    focusGroup.append(field("Your note", note));
    const reviewFocus = () => ({ concerns: concerns.filter(input => input.checked).map(input => input.value), note: note.value });
    const session = make("div", "refine-review__actions pi-refine__session");
    const newChat = action("Start new chat", reset);
    const before = action("Run review", () => run("review"));
    const navigate = action("Go to selection", go);
    const cancelRequest = action("Cancel request", cancel);
    const chatAction = make("span", "pi-refine__chat-action");
    chatAction.append(newChat, cancelRequest);
    session.append(chatAction, navigate, before, action("Dismiss", close));
    const reviewed = make("div", "pi-refine__results");
    root.append(settings, focusGroup, session, reviewed);
    let catalog, response, state, row, line, chosen, draft = new Map(), results = new Map(), history = [];
    let fastMode = false;
    let apply, undoEdit, undoApply, accept, refresh, send, question, options, lineCard, list, changes;
    const rowControls = new Map();
    const select = (select, label, values, saved) => {
      select.replaceChildren(new Option(label, ""), ...values.map(([id, name]) => new Option(name, id)));
      if (saved && !values.some(([id]) => id === saved)) select.add(new Option(`Unavailable (${saved})`, saved));
      select.value = saved || "";
    };
    const currentModel = () => catalog?.models.find(item => item.provider === provider.value && item.id === model.value);
    const canUseFast = () => provider.value === "openai" && currentModel()?.supportsFastMode;
    const route = () => ({ provider: provider.value, model: model.value, effort: effort.value, ...(canUseFast() ? { fastMode } : {}) });
    const available = () => Boolean(currentModel()?.efforts.includes(effort.value));
    function efforts(wanted) {
      const levels = currentModel()?.efforts || [];
      const fallback = levels.includes("low") ? "low" : levels[0];
      select(effort, "Choose effort", levels.map(level => [level, level === "xhigh" ? "Extra high" : level[0].toUpperCase() + level.slice(1)]), wanted || fallback);
    }
    function models(wanted, savedEffort) {
      const values = catalog?.models.filter(item => item.provider === provider.value).map(item => [item.id, item.name]) || [];
      select(model, "Choose model", values, wanted);
      efforts(savedEffort);
    }
    provider.onchange = () => { models(); changeRoute(route()); };
    model.onchange = () => { efforts(); changeRoute(route()); };
    effort.onchange = () => changeRoute(route());

    function setCatalog(next, saved = {}) {
      catalog = next;
      fastMode = saved.fastMode === true;
      const providers = [...new Set(catalog?.models.map(item => item.provider))];
      select(provider, "Choose provider", providers.map(id => [id, id]), saved.provider);
      models(saved.model, saved.effort);
      update(state);
    }
    function update(next) {
      state = next;
      if (!next) return;
      const { busy, origin, ready, located, applied, auditPending, canUndo } = next;
      provider.disabled = busy || !catalog || applied;
      model.disabled = provider.disabled || !provider.value;
      effort.disabled = model.disabled || !currentModel();
      fast.hidden = !canUseFast();
      format.disabled = busy || applied;
      focusGroup.disabled = busy || applied;
      fast.disabled = effort.disabled;
      fast.setAttribute("aria-pressed", String(fastMode));
      newChat.disabled = busy || !ready || applied;
      before.disabled = busy || !ready || !origin || !available() || applied;
      before.textContent = response ? "Review again" : "Run review";
      chatAction.classList.toggle("is-cancellable", Boolean(next.cancellable));
      if (refresh) refresh.disabled = busy || !origin || !located || applied;
      navigate.disabled = busy || !response || applied;
      for (const { arrow } of rowControls.values()) arrow.disabled = busy || !origin || applied;
      if (accept) {
        accept.disabled = busy || (!auditPending && (!chosen || applied || !located || (!response?.multi && !response.applyAllowed)));
        accept.textContent = !response?.multi && auditPending ? "Retry chapter log" : "Accept";
      }
      if (send) send.disabled = busy || !origin || applied || !question?.value.trim();
      if (apply) apply.disabled = busy || (!auditPending && (!located || !draft.size || !response.applyAllowed || applied));
      if (apply) { apply.hidden = applied && !auditPending; apply.textContent = auditPending ? "Retry chapter log" : "Apply"; }
      if (undoEdit) undoEdit.disabled = busy || !history.length || applied;
      if (undoApply) { undoApply.hidden = !applied || auditPending; undoApply.disabled = busy || !canUndo; }
    }
    const tokens = () => [...draft.values()].map(item => item.option.token);

    function refreshRow(id) {
      const control = rowControls.get(id);
      const value = draft.get(id);
      const status = value?.accepted ? "Accepted into draft" : value ? "Proposed change" : "Unchanged";
      control.li.classList.toggle("is-selected", id === row);
      control.text.textContent = value?.option.text || control.entry.original;
      control.marker.textContent = value?.accepted ? "✓" : value ? "●" : "";
      control.marker.dataset.state = value?.accepted ? "accepted" : value ? "proposed" : "unchanged";
      control.marker.setAttribute("aria-label", status);
      control.arrow.setAttribute("aria-expanded", String(id === row));
      if (control.reason) control.reason.textContent = value?.option.reason || response.formatReason;
      changes.textContent = `${draft.size} ${draft.size === 1 ? "change" : "changes"}`;
    }
    function dismissLine(focusRow = true) {
      const current = row;
      row = null; line = null; chosen = null;
      if (lineCard) lineCard.remove();
      lineCard = null; accept = null; refresh = null; send = null; question = null;
      if (current && rowControls.has(current)) {
        refreshRow(current);
        if (focusRow) rowControls.get(current).arrow.focus();
      }
    }
    function stage() {
      if (!response.multi && state.auditPending && !state.busy) { commit([]); return; }
      if (!chosen || !line || state.busy) return;
      if (!response.multi) { commit([chosen.token]); return; }
      history.push({ id: row, previous: draft.get(row) });
      draft.set(row, { option: chosen, accepted: true });
      dismissLine();
      update(state);
    }
    function undoDraft() {
      if (!history.length || state.busy || state.applied) return;
      const { id, previous } = history.pop();
      if (previous) draft.set(id, previous);
      else draft.delete(id);
      refreshRow(id);
      update(state);
    }
    function submit() {
      if (send.disabled || !question.value.trim()) return;
      run("line", { entry: line.entry, question: question.value.trim(), focus: chosen?.label, selection: tokens() });
    }
    function renderLine(data, revised = false) {
      const priorFocus = revised && chosen?.label;
      const currentId = data.entry;
      const sameEntry = row === currentId;
      const oldRow = row;
      if (lineCard) lineCard.remove();
      row = currentId; line = data; chosen = null;
      if (oldRow && oldRow !== row && rowControls.has(oldRow)) refreshRow(oldRow);
      lineCard = make("section", "pi-refine__line");
      const heading = make("header", "pi-refine__line-head");
      const title = make("strong", "", response.multi ? `Refine entry ${row.split(":").at(-1)}` : "Wording options");
      title.tabIndex = -1;
      const dismiss = action("Dismiss", response.multi ? () => dismissLine() : close);
      accept = action("Accept", stage); accept.classList.add("btn--main");
      refresh = action("", () => run("line", { entry: data.entry, freshSet: true, selection: tokens() }),
        { title: "Try other wording", "aria-label": "Try other wording" });
      refresh.classList.add("pi-refine__refresh");
      refresh.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10a9 9 0 0 1 15-5l3 3m0-5v5h-5M21 14a9 9 0 0 1-15 5l-3-3m0 5v-5h5"/></svg>';
      heading.append(title, refresh, ...(response.multi ? [dismiss] : []), accept);
      const reason = data.options.find(option => option.label === data.recommended)?.reason;
      const original = make("div", "pi-refine__original");
      original.append(make("span", "", "Original"), make("div", "pi-refine__text", data.original));
      options = make("div", "pi-refine__options");
      options.setAttribute("role", "radiogroup"); options.setAttribute("aria-label", "Wording options");
      const radioName = `pi-wording-${crypto.randomUUID()}`;
      for (const option of data.options) {
        const choice = make("label", "pi-refine__option");
        const radio = make("input"); radio.type = "radio"; radio.name = radioName;
        const caption = make("span", "", labels[option.label]);
        const initial = rowControls.get(row)?.entry.recommendation;
        if (initial?.text === option.text) caption.append(make("small", "pi-refine__recommended", "Page recommendation"));
        else if (option.label === data.recommended) caption.append(make("small", "pi-refine__recommended", "Recommended"));
        choice.append(radio, caption, make("span", "pi-refine__text", option.text));
        radio.onchange = () => { chosen = option; update(state); };
        if (option.label === priorFocus) { radio.checked = true; chosen = option; }
        options.append(choice);
      }
      const tweak = make("details", "pi-refine__tweak");
      tweak.open = Boolean(revised);
      question = make("textarea"); question.rows = 2; question.placeholder = "Describe the change you want…";
      question.setAttribute("aria-label", "Tweak request");
      question.oninput = () => update(state);
      question.onkeydown = event => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
      };
      send = action("Send tweak", submit);
      tweak.append(make("summary", "", "Ask for a tweak"), question, send);
      lineCard.append(heading, ...(reason ? [make("p", "pi-refine__reason", reason)] : []), original, options, tweak);
      reviewed.append(lineCard);
      if (rowControls.has(row)) refreshRow(row);
      if (!sameEntry && response.multi && !root.closest("[hidden]")) title.focus({ preventScroll: true });
      update(state);
    }
    function open(entry) {
      if (state.busy || state.applied) return;
      if (row === entry.id && line) { dismissLine(); return; }
      const saved = results.get(entry.id);
      if (saved) renderLine(saved);
      else run("line", { entry: entry.id, selection: tokens() });
    }
    function pageReview(data) {
      const box = make("section", "pi-refine__page");
      box.setAttribute("aria-label", "Page Review");
      const header = make("header", "pi-refine__page-head");
      const count = data.rows.reduce((sum, entry) => sum + entry.original.split("\n").length, 0);
      header.append(make("strong", "", "Page Review"), make("span", "", `${count} ${count === 1 ? "line" : "lines"} reviewed`));
      list = make("ol", "pi-refine__script");
      let lastPage;
      for (const entry of data.rows) {
        if (data.location.pages.length > 1 && entry.page !== lastPage) list.append(make("li", "pi-refine__page-label", `Page ${entry.page}`));
        lastPage = entry.page;
        const li = make("li", "pi-refine__row");
        const text = make("span", "pi-refine__text");
        const marker = make("span", "pi-refine__marker"); marker.setAttribute("role", "img");
        const number = entry.id.split(":").at(-1);
        const arrow = action("→", () => open(entry), { "aria-label": `Refine page ${entry.page} entry ${number}` });
        if (data.fixFormat) {
          li.classList.add("pi-refine__format");
          li.append(make("span", "pi-refine__text", "Before\n" + entry.original));
        }
        li.append(make("span", "pi-refine__number", number), text, marker, arrow);
        rowControls.set(entry.id, { entry, li, text, marker, arrow });
        if (entry.recommendation) draft.set(entry.id, { option: entry.recommendation, accepted: false });
        if (data.fixFormat) {
          text.setAttribute("aria-label", "Proposed format");
          const reason = make("p", "pi-refine__reason", data.formatReason);
          rowControls.get(entry.id).reason = reason;
          li.append(reason);
        }
        list.append(li);
      }
      const footer = make("footer", "pi-refine__footer");
      changes = make("span"); changes.setAttribute("aria-live", "polite");
      undoEdit = action("Undo draft edit", undoDraft);
      apply = action("Apply", () => commit(tokens())); apply.classList.add("btn--main");
      undoApply = action("Undo apply", undo);
      footer.append(changes, undoEdit, apply, undoApply);
      box.append(header, list, footer); reviewed.append(box);
      for (const id of rowControls.keys()) refreshRow(id);
    }
    function clear() {
      dismissLine(false);
      response = null; draft = new Map(); results = new Map(); history = [];
      rowControls.clear(); reviewed.replaceChildren();
      apply = null; undoEdit = null; undoApply = null;
      update(state);
    }
    function show(data, initial, revised) {
      if (initial) clear();
      response = data;
      if (data.line) { results.set(data.line.entry, data.line); renderLine(data.line, revised); }
      else pageReview(data);
      update(state);
    }
    return { setCatalog, route, reviewFocus, fixFormat: () => format.checked, hasStagedEdits: () => history.length > 0,
      available, update, clear, show };
  }
  window.TypeRPiRefine = { create };
})();
