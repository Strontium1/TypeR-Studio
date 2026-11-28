// Keep review authority in the desktop process. A card identifies a tab binding,
// never a directory to read, a thread to resume, or an arbitrary edit to record.
const { mapPassage, remapPassage, preserveSelectedMarkers, validateReplacement } = require("./refine-passage");
const { readInstructions, reviewPassage, recordAcceptance } = require("./refine-review");
const { refineModels } = require("./refine-models");
const { MissingChapterThread } = require("./codex-chat");

function createRefine(chapterChats, services = {}) {
  const cards = new Map();
  const activeThreads = new Set();
  const review = services.review || reviewPassage;
  const record = services.record || recordAcceptance;
  const models = services.models || refineModels;
  const pi = services.pi;
  const obsolete = () => new Error("The chapter, selection, or review instructions changed. Run Refine again.");

  function discard(card) {
    card.controller?.abort();
    cards.delete(card.id);
  }

  async function binding(request) {
    const link = await chapterChats("status", request);
    if (!link || link.threadId !== request.expectedThread) throw obsolete();
    return link;
  }

  function matches(card, request) {
    return card.text === request.text && card.start === request.start && card.end === request.end;
  }

  function matchesLink(expected, actual) {
    return expected.directory === actual.directory && expected.root === actual.root;
  }

  function remap(card, request, link) {
    return remapPassage(card.passage, { directory: link.directory, sourceName: card.input.sourceName,
      text: request.currentText ?? request.text });
  }

  async function run(action, request, progress = () => {}) {
    if (action.startsWith("pi-") && pi) return pi.run(action, request, progress);
    if (action === "models") return models();
    const { profile, tab, source, expectedThread, reviewId: id } = request;
    if (typeof id !== "string" || !/^[a-z0-9-]{1,80}$/i.test(id)) throw new Error("Invalid Refine card.");
    const owner = JSON.stringify([profile, tab, source, expectedThread]);
    let card = cards.get(id);
    if (card && card.owner !== owner) throw obsolete();
    if (action === "cancel") {
      if (card && !card.recording) discard(card);
      return true;
    }
    if (action === "applied") {
      if (!card?.validated || request.candidate !== card.replacement) throw obsolete();
      if (!card.recording) {
        card.recording = record({
          ...card.link, passage: card.validated, result: card.result, replacement: card.replacement, reviewId: id,
        }).then(() => { cards.delete(id); return true; }).finally(() => { card.recording = null; });
      }
      return card.recording;
    }
    if (action === "locate" || action === "validate") {
      const validating = action === "validate";
      const result = card?.result;
      if (!result || card.controller || card.validating || card.recording || !matches(card, request) ||
          (validating && (!result.approved || request.candidate !== card.replacement))) throw obsolete();
      if (validating) card.validating = true;
      try {
        const link = await binding(request);
        if (!matchesLink(card.link, link)) throw obsolete();
        const current = await remap(card, request, link);
        if (validating && JSON.stringify(await readInstructions(link.root, link.directory)) !== card.rules) throw obsolete();
        const latest = await binding(request);
        if (!matchesLink(link, latest) || cards.get(id) !== card || card.result !== result) throw obsolete();
        if (validating) {
          validateReplacement(current, card.replacement);
          card.validated = current;
        }
        return current.context.range;
      } finally { if (validating) card.validating = false; }
    }
    if (action !== "review") throw new Error("Unknown Refine action.");
    if (card && (card.controller || card.validating || card.validated || !matches(card, request))) throw obsolete();
    if (!card && request.question) throw obsolete();
    if (activeThreads.has(expectedThread)) throw new Error("Another review is running in this chapter. Wait for it to finish.");
    if (!card) {
      card = { id, owner, text: request.text, start: request.start, end: request.end };
      cards.set(id, card);
    }
    const controller = new AbortController();
    card.controller = controller;
    activeThreads.add(expectedThread);
    const previous = card.previous;
    card.result = null;
    const currentCard = () => {
      if (controller.signal.aborted || cards.get(id) !== card) throw new Error("Review dismissed.");
    };
    try {
      const link = await binding(request);
      currentCard();
      card.input ||= { text: request.text, start: request.start, end: request.end,
        sourceName: request.sourceName, baseline: request.baseline };
      if (card.link && card.link.directory !== link.directory) throw obsolete();
      const passage = card.passage ? await remap(card, request, link) :
        await mapPassage({ ...card.input, directory: link.directory });
      const instructions = await readInstructions(link.root, link.directory);
      currentCard();
      let result;
      try {
        result = await review({ ...link, passage, instructions, previous, question: request.question || "",
          modelOptions: request.modelOptions, reviewerSlots: request.reviewerSlots,
          signal: controller.signal, onProgress: message => { if (!controller.signal.aborted) progress({ reviewId: id, message }); } });
      } catch (error) {
        if (!(error instanceof MissingChapterThread) || error.threadId !== expectedThread || request.recoverMissing === false) throw error;
        currentCard();
        progress({ reviewId: id, message: "Starting a fresh chat for this chapter…" });
        const recoveredLink = await chapterChats("new", request);
        currentCard();
        discard(card);
        return { recoveredLink };
      }
      currentCard();
      const latest = await binding(request);
      currentCard();
      if (!matchesLink(link, latest)) throw obsolete();
      const replacement = preserveSelectedMarkers(passage, result.candidate);
      // A concurrent autosave may change unrelated English during the model turn.
      // Locate/Accept compare the mapped English lines again against the latest file.
      if (result.approved) validateReplacement(passage, replacement, { checkEnglish: false });
      card.link = link;
      card.rules = JSON.stringify(instructions);
      card.passage = passage;
      card.result = result;
      card.previous = result;
      card.replacement = replacement;
      return { candidate: replacement, approved: result.approved, summary: result.summary,
        reviewers: result.reviewers, missing: result.missing, mainOnly: result.mainOnly,
        location: { script: passage.context.sourceName, pages: [...new Set(passage.context.entries.map(entry => entry.page))] } };
    } finally {
      card.controller = null;
      activeThreads.delete(expectedThread);
    }
  }
  return { run, close() { for (const card of cards.values()) discard(card); pi?.close(); } };
}

module.exports = { createRefine };
