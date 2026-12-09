const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { runPi } = require("./pi-client");
const { mapPassage, remapPassage, validateReplacement } = require("./refine-passage");
const { SYSTEM, normalizeReviewFocus, IncompleteLineOptions, display, formatReply, lineReply, makeReplacement, pageReply, reviewEntries, reviewPrompt, sameWording, scopedSources, hash } = require("./pi-review");

function createPiRefine(chapterChats, userData, execute = runPi) {
  const cards = new Map();
  const busyChapters = new Set();
  const stale = () => new Error("The chapter, selection, sources, or rules changed. Run Refine again.");
  const chapterKey = ({ directory, root }, profile) => hash(JSON.stringify([profile, directory, root]));
  const chatPath = key => path.join(userData, "pi-refine", key);
  const statePath = key => path.join(chatPath(key), "active.json");

  async function activeSession(key) {
    const sessions = chatPath(key);
    try {
      const state = JSON.parse(await fs.readFile(statePath(key), "utf8"));
      if (!state.file) return state;
      if (path.basename(state.file) !== state.file || path.extname(state.file) !== ".jsonl") throw stale();
      const file = path.join(sessions, state.file);
      try {
        if (await fs.realpath(file) !== path.join(await fs.realpath(sessions), state.file)) throw stale();
        return { ...state, file };
      } catch (error) {
        if (error.code === "ENOENT") return { provider: state.provider };
        throw error;
      }
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
  }
  async function saveSession(key, data) {
    await fs.mkdir(chatPath(key), { recursive: true });
    const file = statePath(key);
    await fs.writeFile(file + ".tmp", JSON.stringify({ ...data, file: data.file && path.basename(data.file) }), { mode: 0o600 });
    await fs.rename(file + ".tmp", file);
  }
  const location = passage => ({ script: passage.context.sourceName, pages: [...new Set(passage.context.entries.map(entry => entry.page))] });
  const owner = request => JSON.stringify([request.profile, request.tab, request.source]);
  const sameRoute = (a, b) => a?.provider === b?.provider && a?.model === b?.model && a?.effort === b?.effort;
  const safeRoute = route => route && [route.provider, route.model, route.effort].every(value => typeof value === "string" && value.length && value.length <= 240) &&
    (route.fastMode === undefined || route.fastMode === false || (route.fastMode === true && route.provider === "openai"));

  async function checkLink(card, request) {
    const link = await chapterChats("status", request);
    if (!link || (card && (card.key !== chapterKey(link, request.profile) || card.link.directory !== link.directory || card.link.root !== link.root))) throw stale();
    return link;
  }
  function ensureCurrent(card, controller) {
    controller?.signal.throwIfAborted();
    if (cards.get(card.id) !== card) throw stale();
  }
  async function lock(key, task) {
    if (busyChapters.has(key)) throw new Error("Another Pi request is running in this chapter.");
    busyChapters.add(key);
    try { return await task(); }
    finally { busyChapters.delete(key); }
  }
  function remap(card, request) {
    return remapPassage(card.passage, { directory: card.link.directory, sourceName: card.input.sourceName,
      text: request.currentText ?? request.text });
  }
  function choices(card, selection) {
    if (!Array.isArray(selection) || selection.length > card.entries.length) throw stale();
    const replacements = [], used = new Set();
    for (const token of selection) {
      const choice = card.proposals.get(token);
      if (!choice || used.has(choice.entry.id)) throw stale();
      used.add(choice.entry.id);
      replacements.push(choice);
    }
    return replacements;
  }
  function proposal(card, entry, option) {
    const token = randomUUID();
    card.proposals.set(token, { entry, text: option.text });
    return { token, text: display(entry, option.text), reason: option.reason, label: option.label };
  }
  function lines(card, entry, reply, focus) {
    const previous = card.lines.get(entry.id);
    const initial = card.initial.get(entry.id);
    const options = focus ? new Map([...previous.options, ...reply.options]) : reply.options;
    let recommended = focus ? (previous.recommended === focus ? reply.recommended : previous.recommended) : reply.recommended;
    if (initial && !previous) {
      const included = [...options.entries()].find(([, option]) => sameWording(option.text, initial.text));
      if (included) {
        recommended = included[0];
        options.set(recommended, { ...included[1], text: initial.text });
      }
      else {
        // Keep the exact initial recommendation available alongside the alternatives.
        options.set("natural", { ...initial, label: "natural" });
        recommended = "natural";
      }
    }
    if (!options.has(recommended)) recommended = options.keys().next().value ?? null;
    card.lines.set(entry.id, { options, recommended });
    return { entry: entry.id, original: display(entry), recommended, options: [...options.values()].map(option => proposal(card, entry, option)) };
  }

  async function review(card, request, progress, controller) {
    const { action, route, question, focus, entry: target } = request;
    if (!safeRoute(route) || (question != null && (typeof question !== "string" || question.length > 3000))) throw new Error("Choose an available Pi model and reasoning effort.");
    if (action !== "pi-review" && !sameRoute(card.route, route)) throw new Error("Run the initial review again after changing the Pi model or effort.");
    const passage = card.passage ? await remap(card, request) : await mapPassage({ ...card.input, directory: card.link.directory });
    const entries = reviewEntries(passage);
    const scope = await scopedSources(card.link, passage);
    const multi = passage.context.entries.reduce((count, item) => count + item.editableOffsets.length, 0) > 1;
    const entry = action === "pi-review" ? (multi ? null : entries[0]) : entries.find(item => item.id === target);
    if (action !== "pi-review" && (!entry || !card.ready)) throw stale();
    if (card.ready && (multi || focus) && action !== "pi-review" && scope.revision !== card.revision) throw stale();
    const previous = entry && card.lines.get(entry.id);
    if (focus && (!previous?.options.has(focus) || !question)) throw stale();
    ensureCurrent(card, controller);
    const session = await activeSession(card.key);
    let sessionFile = session.provider === route.provider ? session.file : null;
    if (action !== "pi-review" && sessionFile !== card.sessionFile) throw stale();
    if (session.provider !== route.provider) await saveSession(card.key, { provider: route.provider });
    const staged = action === "pi-review" ? [] : choices(card, request.selection || []);
    const nearbyDraft = entry && staged.filter(choice => choice.entry.page === entry.page && choice.entry.id !== entry.id)
      .map(choice => [choice.entry.id, display(choice.entry, choice.text)]);
    const selectedDraft = entry && staged.find(choice => choice.entry.id === entry.id);
    const sources = scope.sources;
    const otherWordings = focus ? [...previous.options.values()].filter(option => option.label !== focus).map(option => option.text) : [];
    const reviewFocus = action === "pi-review" ? normalizeReviewFocus(request.reviewFocus) : card.reviewFocus;
    let prompt = reviewPrompt({ reviewFocus, entry, entries, question, focus, context: action === "pi-review" ? passage.context.contextEntries : null,
      sources, livePages: passage.livePages, selected: passage.selected, fixFormat: passage.fixFormat, excerpt: nearbyDraft, otherWordings,
      draft: focus ? previous.options.get(focus).text : selectedDraft?.text || (entry && card.initial.get(entry.id)?.text) });
    let result, parsed;
    const usage = { calls: [], reads: [], requestBytes: 0, latencyMs: 0 };
    for (let attempt = 0; attempt < 2; attempt++) {
      result = await execute({ action: "review", route, directory: card.link.directory, sessionDir: chatPath(card.key), sessionFile,
        fixFormat: passage.fixFormat, system: SYSTEM, rules: scope.rules, sources, prompt }, { signal: controller.signal, onProgress: progress });
      ensureCurrent(card, controller);
      if (typeof result.file !== "string" || path.dirname(result.file) !== chatPath(card.key) || path.extname(result.file) !== ".jsonl") throw new Error("Pi did not initialize TypeR's chapter history.");
      sessionFile = result.file;
      await saveSession(card.key, { provider: route.provider, file: sessionFile, id: result.sessionId });
      await checkLink(card, request);
      ensureCurrent(card, controller);
      usage.calls.push(...(result.calls ?? []));
      usage.reads.push(...(result.reads ?? []));
      usage.requestBytes += result.requestBytes ?? 0;
      usage.latencyMs += result.latencyMs ?? 0;
      try {
        if (passage.fixFormat && !entry) {
          const format = formatReply(result.text, entries[0], passage);
          parsed = format.changes;
          card.formatReason = format.reason;
        } else parsed = entry ? lineReply(result.text, entry, passage, focus, otherWordings) : pageReply(result.text, entries, passage);
        break;
      } catch (error) {
        if (!(error instanceof IncompleteLineOptions) || attempt) throw error;
        progress("Retrying wording options…");
        prompt = focus
          ? `Retry the last request. Return JSON with only the ${focus} option, distinct from the original and the other two choices.`
          : "Retry the last request. Return JSON with exactly three distinct alternatives, one each for minimal, natural, and shorter. None can repeat the original or another option.";
        prompt += " Include label, text, and a brief reason for each option. Keep the original response schema.\n" + JSON.stringify({ reviewFocus });
      }
    }
    if (action === "pi-review") {
      card.initial = entry ? new Map() : parsed;
      card.proposals.clear();
      card.lines.clear();
    } else if (scope.revision !== card.revision) {
      card.proposals.clear();
      card.lines.clear();
    }
    Object.assign(card, { reviewFocus, passage, entries, route, sessionFile, multi, ready: true, revision: scope.revision, applyAllowed: scope.applyAllowed });
    const response = { multi, fixFormat: passage.fixFormat, formatReason: card.formatReason, applyAllowed: scope.applyAllowed, location: location(passage), route: result.route,
      sessionId: result.sessionId, usage };
    if (entry) return { ...response, line: lines(card, entry, parsed, focus) };
    return { ...response, rows: entries.map(item => ({ id: item.id, page: item.page, original: display(item),
      recommendation: card.initial.has(item.id) ? proposal(card, item, card.initial.get(item.id)) : null })) };
  }

  async function run(action, request = {}, tell) {
    if (action === "pi-models") return execute({ action: "catalog" });
    if (action === "pi-new" || action === "pi-status") {
      const link = await checkLink(null, request);
      const key = chapterKey(link, request.profile);
      if (action === "pi-status") {
        const { provider, file, id } = await activeSession(key);
        return { provider, id: file ? id : null };
      }
      await lock(key, () => saveSession(key, {}));
      return true;
    }
    const id = request.reviewId;
    if (typeof id !== "string" || !/^[a-z0-9-]{1,80}$/i.test(id)) throw new Error("Invalid Refine card.");
    let card = cards.get(id);
    if (card && (card.owner !== owner(request) || card.input.text !== request.text || card.input.start !== request.start || card.input.end !== request.end)) throw stale();
    if (action === "pi-cancel") {
      if (!card?.recording) {
        card?.controller?.abort();
        cards.delete(id);
      }
      return true;
    }
    if (action === "pi-applied") {
      if (!card?.validated || request.applyId !== card.validated.id) throw stale();
      if (!card.recording) {
        const record = card.validated;
        card.recording = lock(card.key, () => execute({ action: "record", directory: card.link.directory,
          sessionDir: chatPath(card.key), sessionFile: card.sessionFile, record })).then(() => {
          card.applied = record;
          card.validated = null;
          return true;
        }).finally(() => { card.recording = null; });
      }
      return card.recording;
    }
    if (action === "pi-undone") {
      if (!card?.applied || request.applyId !== card.applied.id) throw stale();
      card.applied = null;
      return true;
    }
    const link = await checkLink(card, request);
    if (action === "pi-review" || action === "pi-line") {
      if (card && action === "pi-review" && card.input.fixFormat !== (request.fixFormat === true)) {
        if (card.controller || card.applied || card.recording) throw stale();
        cards.delete(id);
        card = null;
      }
      if (card?.controller || card?.recording || card?.applied) throw stale();
      if (!card) {
        if (action !== "pi-review") throw stale();
        const input = { fixFormat: request.fixFormat === true, text: request.text, start: request.start, end: request.end, sourceName: request.sourceName, baseline: request.baseline };
        card = { id, input, link, key: chapterKey(link, request.profile), owner: owner(request),
          proposals: new Map(), lines: new Map(), initial: new Map() };
        cards.set(id, card);
      }
      const controller = new AbortController();
      card.validated = null;
      card.controller = controller;
      try { return await lock(card.key, () => review(card, { ...request, action }, message => tell?.({ reviewId: id, message }), controller)); }
      finally { card.controller = null; }
    }
    if (!card?.ready || card.controller || card.recording) throw stale();
    if (!["pi-locate", "pi-validate"].includes(action) || card.applied) throw stale();
    const current = await remap(card, request);
    if (action === "pi-locate") return current.context.range;
    const scope = await scopedSources(link, current);
    if (scope.revision !== card.revision || !scope.applyAllowed || (await activeSession(card.key)).file !== card.sessionFile) throw stale();
    const selected = choices(card, request.selection);
    if (!selected.length) throw new Error("Choose a wording change first.");
    const candidate = makeReplacement(card.passage, selected);
    validateReplacement(current, candidate);
    await checkLink(card, request);
    ensureCurrent(card);
    card.validated = { id: randomUUID(), model: card.route, script: current.context.sourceName, time: new Date().toISOString(),
      changes: selected.map(({ entry, text }) => ({ entry: entry.id, before: display(entry), after: display(entry, text) })) };
    return { ...current.context.range, candidate, applyId: card.validated.id };
  }

  return { run, close() { for (const card of cards.values()) card.controller?.abort(); cards.clear(); } };
}

module.exports = { createPiRefine };
