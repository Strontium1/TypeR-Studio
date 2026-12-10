const fileSystem = require("node:fs");
const fs = fileSystem.promises;
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { runPi } = require("./pi-client");
const { mapPassage, remapPassage, validateReplacement } = require("./refine-passage");
const { SYSTEM, normalizeReviewFocus, IncompleteLineOptions, display, formatReply, lineReply, makeReplacement, pageReply, reviewEntries, reviewPrompt, repairPrompt, sameWording, scopedSources, hash } = require("./pi-review");

const sessionPublishBackoff = [10, 25, 50, 100, 200];
const windowsSharingErrors = new Set(["EPERM", "EACCES", "EBUSY"]);

function createPiRefine(chapterChats, userData, execute = runPi) {
  const cards = new Map();
  const pending = new Map();
  const busyChapters = new Set();
  const sessionPublications = new Map();
  const stale = () => new Error("The chapter, selection, sources, or rules changed. Run Refine again.");
  const chapterKey = ({ directory, root }, profile) => hash(JSON.stringify([profile, directory, root]));
  const chatPath = key => path.join(userData, "pi-refine", key);
  const statePath = key => path.join(chatPath(key), "active.json");

  async function activeSession(key) {
    // Continuous status reads can otherwise keep the Windows rename locked.
    while (sessionPublications.has(key)) await sessionPublications.get(key);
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
        if (error.code === "ENOENT") return { provider: state.provider, resetId: state.resetId };
        throw error;
      }
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
  }
  async function saveSession(key, data, signal) {
    const file = statePath(key);
    const temp = file + ".tmp";
    const publication = Promise.withResolvers();
    sessionPublications.set(key, publication.promise);
    try {
      signal?.throwIfAborted();
      await fs.mkdir(chatPath(key), { recursive: true });
      await fs.writeFile(temp, JSON.stringify({ ...data, file: data.file && path.basename(data.file) }), { mode: 0o600 });
      for (let attempt = 0; ; attempt++) {
        // Keep the cancellation check and publication in one turn.
        signal?.throwIfAborted();
        try {
          fileSystem.renameSync(temp, file);
          return;
        } catch (error) {
          const wait = sessionPublishBackoff[attempt];
          if (!wait || process.platform !== "win32" || !windowsSharingErrors.has(error.code)) throw error;
          await delay(wait, undefined, { signal });
        }
      }
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      signal?.throwIfAborted();
      throw error;
    } finally {
      sessionPublications.delete(key);
      publication.resolve();
    }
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
  function ensureCurrent(card) {
    if (cards.get(card.id) !== card || pending.has(card.id) || card.recording || card.applied) throw stale();
  }
  async function lock(key, task) {
    if (busyChapters.has(key)) throw new Error("Another Pi request is running in this chapter.");
    busyChapters.add(key);
    try { return await task(); }
    finally { busyChapters.delete(key); }
  }
  function remap(card, request, passage = card.passage) {
    return remapPassage(passage, { directory: card.link.directory, sourceName: passage.context.sourceName,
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
  function lines(card, entry, reply, focus, freshSet) {
    const previous = card.lines.get(entry.id);
    const initial = card.initial.get(entry.id);
    const options = focus ? new Map([...previous.options, ...reply.options]) : reply.options;
    let recommended = focus ? (previous.recommended === focus ? reply.recommended : previous.recommended) : reply.recommended;
    if (initial && !previous && !freshSet) {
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
    const displayed = focus ? new Map(previous.displayed) : new Map();
    for (const [label, option] of options) {
      if (!focus || label === focus) displayed.set(label, proposal(card, entry, option));
    }
    card.lines.set(entry.id, { options, recommended, displayed });
    return { entry: entry.id, original: display(entry), recommended, options: [...displayed.values()] };
  }

  async function review(card, previousCard, request, progress, signal) {
    const { action, question, focus, entry: target } = request;
    const freshSet = request.freshSet === true;
    const initialReview = action === "pi-review";
    if (!safeRoute(request.route) || (question != null && (typeof question !== "string" || question.length > 3000))) throw new Error("Choose an available Pi model and reasoning effort.");
    if (!initialReview && !sameRoute(card.route, request.route)) throw new Error("Run the initial review again after changing the Pi model or effort.");
    if (!previousCard && request.currentText != null && request.currentText !== request.text) throw stale();
    const route = freshSet ? card.route : request.route;
    const oldPassage = previousCard && await remap(previousCard, request);
    const passage = oldPassage && oldPassage.fixFormat === card.input.fixFormat ? oldPassage : await mapPassage({
      ...card.input, ...oldPassage?.context.range, text: request.currentText ?? card.input.text, directory: card.link.directory,
    });
    const entries = reviewEntries(passage);
    const scope = await scopedSources(card.link, passage);
    const multi = passage.context.entries.reduce((count, item) => count + item.editableOffsets.length, 0) > 1;
    const entry = initialReview ? (multi ? null : entries[0]) : entries.find(item => item.id === target);
    if (!initialReview && (!entry || scope.revision !== card.revision || scope.applyAllowed !== card.applyAllowed)) throw stale();
    const previous = entry && card.lines.get(entry.id);
    if (focus && (!previous?.options.has(focus) || !question)) throw stale();
    if (freshSet && (initialReview || !previous || focus || question)) throw stale();
    signal.throwIfAborted();
    const session = await activeSession(card.key);
    let sessionFile = session.provider === route.provider ? session.file : null;
    if (!initialReview && sessionFile !== card.sessionFile) throw stale();
    await fs.mkdir(chatPath(card.key), { recursive: true });
    const staged = initialReview ? [] : choices(card, request.selection || []);
    const nearbyDraft = entry && staged.filter(choice => choice.entry.page === entry.page && (freshSet || choice.entry.id !== entry.id))
      .map(choice => [choice.entry.id, display(choice.entry, choice.text)]);
    const selectedDraft = entry && staged.find(choice => choice.entry.id === entry.id);
    const sources = scope.sources;
    const otherWordings = focus ? [...previous.options.values()].filter(option => option.label !== focus).map(option => option.text) : [];
    const priorOptions = freshSet ? [...previous.options.values()].map(({ label, text }) => ({ label, text })) : undefined;
    const reviewFocus = initialReview ? normalizeReviewFocus(request.reviewFocus) : card.reviewFocus;
    const prompt = reviewPrompt({ reviewFocus, entry, entries, question, focus, context: initialReview || freshSet ? passage.context.contextEntries : null,
      sources, livePages: passage.livePages, selected: passage.selected, fixFormat: passage.fixFormat, excerpt: nearbyDraft, otherWordings, priorOptions,
      draft: focus ? previous.options.get(focus).text : !freshSet && (selectedDraft?.text || (entry && card.initial.get(entry.id)?.text)) });
    const excluded = priorOptions ? priorOptions.map(option => option.text) : otherWordings;
    let result, parsed, formatReason = card.formatReason;
    let requestPrompt = prompt;
    const usage = { calls: [], reads: [], requestBytes: 0, latencyMs: 0 };
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      result = await execute({ action: "review", route, directory: card.link.directory, sessionDir: chatPath(card.key), sessionFile,
        fixFormat: passage.fixFormat, system: SYSTEM, rules: scope.rules, sources, prompt: requestPrompt }, { signal, onProgress: progress });
      signal.throwIfAborted();
      if (typeof result.file !== "string" || path.dirname(result.file) !== chatPath(card.key) || path.extname(result.file) !== ".jsonl") throw new Error("Pi did not initialize TypeR's chapter history.");
      if (sessionFile && result.file !== sessionFile) throw stale();
      sessionFile = result.file;
      await checkLink(card, request);
      signal.throwIfAborted();
      usage.calls.push(...(result.calls ?? []));
      usage.reads.push(...(result.reads ?? []));
      usage.requestBytes += result.requestBytes ?? 0;
      usage.latencyMs += result.latencyMs ?? 0;
      try {
        if (passage.fixFormat && !entry) {
          const format = formatReply(result.text, entries[0], passage);
          parsed = format.changes;
          formatReason = format.reason;
        } else parsed = entry ? lineReply(result.text, entry, passage, focus, excluded, freshSet) : pageReply(result.text, entries, passage);
        break;
      } catch (error) {
        if (!(error instanceof IncompleteLineOptions) || attempt) throw error;
        requestPrompt = repairPrompt(prompt, error.diagnostic);
        progress("Retrying wording options…");
      }
    }
    const current = await remap(card, request, passage);
    const currentScope = await scopedSources(card.link, current);
    if (currentScope.revision !== scope.revision) throw stale();
    await checkLink(card, request);
    await saveSession(card.key, { provider: route.provider, file: sessionFile, id: result.sessionId, resetId: session.resetId }, signal);
    if (initialReview && !entry) card.initial = parsed;
    Object.assign(card, { reviewFocus, passage, entries, route: initialReview ? route : card.route, sessionFile, multi, formatReason, revision: scope.revision, applyAllowed: scope.applyAllowed });
    const response = { multi, fixFormat: passage.fixFormat, formatReason: card.formatReason, applyAllowed: scope.applyAllowed, location: location(passage), route: result.route,
      sessionId: result.sessionId, usage };
    if (entry) return { ...response, line: lines(card, entry, parsed, focus, freshSet) };
    return { ...response, rows: entries.map(item => ({ id: item.id, page: item.page, original: display(item),
      recommendation: card.initial.has(item.id) ? proposal(card, item, card.initial.get(item.id)) : null })) };
  }

  async function run(action, request = {}, tell) {
    if (action === "pi-models") return execute({ action: "catalog" });
    if (action === "pi-new" || action === "pi-status") {
      const link = await checkLink(null, request);
      const key = chapterKey(link, request.profile);
      if (action === "pi-status") {
        const { provider, file, id, resetId = null } = await activeSession(key);
        return { provider, id: file ? id : null, resetId };
      }
      await lock(key, async () => {
        await saveSession(key, { resetId: randomUUID() });
        for (const [id, card] of cards) if (card.key === key) cards.delete(id);
      });
      return true;
    }
    const id = request.reviewId;
    if (typeof id !== "string" || !/^[a-z0-9-]{1,80}$/i.test(id)) throw new Error("Invalid Refine card.");
    const card = cards.get(id), job = pending.get(id);
    const bound = card || job;
    if (bound && (bound.owner !== owner(request) || bound.input.text !== request.text || bound.input.start !== request.start || bound.input.end !== request.end)) throw stale();
    if (action === "pi-cancel" || action === "pi-abort") {
      if (job && (action === "pi-cancel" || request.generation === undefined || request.generation === job.generation)) {
        job.controller.abort(new Error("Pi review cancelled."));
      }
      if (action === "pi-cancel") cards.delete(id);
      return true;
    }
    if (action === "pi-applied") {
      if (job || !card?.validated || request.applyId !== card.validated.id) throw stale();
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
    if (action === "pi-review" || action === "pi-line") {
      if (job || card?.recording || card?.applied || (!card && action === "pi-line")) throw stale();
      const input = { fixFormat: request.fixFormat === true, text: request.text, start: request.start, end: request.end, sourceName: request.sourceName, baseline: request.baseline };
      const controller = new AbortController();
      const { signal } = controller, requestOwner = owner(request);
      const requestJob = { controller, input, owner: requestOwner, generation: request.generation };
      pending.set(id, requestJob);
      const progress = message => {
        if (!signal.aborted && pending.get(id) === requestJob) tell?.({ reviewId: id, generation: request.generation, message });
      };
      try {
        const link = await checkLink(card, request);
        signal.throwIfAborted();
        if (cards.get(id) !== card) throw stale();
        const next = action === "pi-line" ? card : { id, input, link, key: chapterKey(link, request.profile), owner: requestOwner,
          proposals: new Map(), lines: new Map(), initial: new Map() };
        return await lock(next.key, async () => {
          const response = await review(next, card, { ...request, action }, progress, signal);
          cards.set(id, next);
          return response;
        });
      } finally { pending.delete(id); }
    }
    if (!card || job || card.recording) throw stale();
    if (!["pi-locate", "pi-validate"].includes(action) || card.applied) throw stale();
    const link = await checkLink(card, request);
    const current = await remap(card, request);
    const scope = await scopedSources(link, current);
    if (scope.revision !== card.revision || scope.applyAllowed !== card.applyAllowed || (await activeSession(card.key)).file !== card.sessionFile) throw stale();
    await checkLink(card, request);
    ensureCurrent(card);
    if (action === "pi-locate") return current.context.range;
    if (!scope.applyAllowed) throw stale();
    const selected = choices(card, request.selection);
    if (!selected.length) throw new Error("Choose a wording change first.");
    const candidate = makeReplacement(card.passage, selected);
    validateReplacement(current, candidate);
    card.validated = { id: randomUUID(), model: card.route, script: current.context.sourceName, time: new Date().toISOString(),
      changes: selected.map(({ entry, text }) => ({ entry: entry.id, before: display(entry), after: display(entry, text) })) };
    return { ...current.context.range, candidate, applyId: card.validated.id };
  }

  return { run, close() { for (const job of pending.values()) job.controller.abort(); cards.clear(); } };
}

module.exports = { createPiRefine };
