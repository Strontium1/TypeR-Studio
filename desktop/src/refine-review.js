// Each turn sends the current instruction paths and revisions. Codex can reuse
// rules it has already read in this chapter chat.
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { resumeChapterThread, withCodex } = require("./codex-chat");
const { resolveRefineModel, modelChoices, reviewerLimit } = require("./refine-models");

const OUTPUT_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["candidate", "approved", "summary", "reviewers", "requiredReviewers", "missing", "reuseRequired", "fallbackAuthorized"],
  properties: {
    candidate: { type: ["string", "null"] },
    approved: { type: "boolean" },
    summary: { type: "string" },
    reviewers: { type: "array", items: { type: "object", additionalProperties: false,
      required: ["model", "suggestion", "candidate", "vote", "reason"], properties: {
        model: { type: "string" }, suggestion: { type: ["string", "null"] }, candidate: { type: ["string", "null"] },
        vote: { type: ["string", "null"] }, reason: { type: "string" },
      } } },
    requiredReviewers: { type: "array", items: { type: "string" } },
    missing: { type: "array", items: { type: "string" } },
    reuseRequired: { type: "boolean" },
    fallbackAuthorized: { type: "boolean" },
  },
};
const CUSTOM_OUTPUT_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["candidate", "approved", "summary", "editorVote"],
  properties: {
    candidate: OUTPUT_SCHEMA.properties.candidate,
    approved: OUTPUT_SCHEMA.properties.approved,
    summary: OUTPUT_SCHEMA.properties.summary,
    editorVote: { type: "string", enum: ["APPROVE", "REJECT"] },
  },
};

async function readInstructions(root, directory) {
  const rootReal = await fs.realpath(root), dirReal = await fs.realpath(directory);
  const relative = path.relative(rootReal, dirReal);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("The chapter folder is outside the manga root.");
  }
  const dirs = [rootReal];
  let cursor = rootReal;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    dirs.push(cursor);
  }
  const files = [];
  for (const dir of dirs) {
    const file = path.join(dir, "AGENTS.md");
    try {
      const realFile = await fs.realpath(file);
      const relativeFile = path.relative(rootReal, realFile);
      if (relativeFile === ".." || relativeFile.startsWith(`..${path.sep}`) || path.isAbsolute(relativeFile)) {
        throw new Error(`Instruction file escapes the manga root: ${file}`);
      }
      const stat = await fs.stat(realFile);
      if (stat.isFile()) files.push({ path: realFile, text: await fs.readFile(realFile, "utf8") });
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return files;
}

const txt = text => ({ type: "text", text, text_elements: [] });
function promptFor({ directory, passage, instructions, question, previous, reviewId, customReviewers }) {
  const { sourceName, entries, contextEntries } = passage.context;
  const location = ({ page, entry }) => `p${page} #${entry}`;
  const relative = file => path.relative(directory, file).split(path.sep).join("/");
  const request = {
    selection: passage.selected,
    script: sourceName,
    source: entries.map(entry => ({ at: location(entry), ...(entry.sections > 1 ? { sections: entry.sectionIndexes } : {}),
      jp: entry.japanese, raw: relative(entry.image) })),
    ...(contextEntries.length ? { context: contextEntries.map(entry => `${location(entry)} ${entry.english}`) } : {}),
    rules: instructions.map(item => `${relative(item.path)} @${createHash("sha256").update(item.text).digest("hex").slice(0, 16)}`),
    ...(question ? { followup: question } : {}),
    ...(question && previous?.candidate && previous.candidate !== passage.selected ? { priorCandidate: previous.candidate } : {}),
    ...(customReviewers ? { customReviewers } :
      !previous?.reviewerSessions && previous?.reviewers?.length ? { priorReviewers: previous.reviewers.map(({ model, threadId }) => ({ model, threadId })) } : {}),
    receipt: reviewId,
  };
  return [txt([
    "Refine only the selection. Use the listed AGENTS.md files in order, with closer files taking precedence. Read any revision you haven't read or no longer have in context. Ignore removed rules.",
    "Open the listed raw page with view_image when needed, including when the rules require it. Paths are relative to the chapter.",
    "Return the requested schema. Edit wording only, keeping selected tags and line breaks. Return null to keep the selection; in that case votes use the exact original selection.",
    customReviewers ? [
      "customReviewers overrides only the roster. Continue each threadId or spawn its exact model separately. Use chapter effort rules or the model default. Keep chats open. An empty roster is main-only.",
      'Tell each child to return JSON with exact keys: {"slot":1,"receipt":"current receipt","candidate":"exact wording","suggestion":null,"vote":"APPROVE or REJECT","reason":"brief reason"}. Pass its assigned numeric slot unchanged and wait for fresh votes. Count yourself once under chapter rules. If required rules or votes are unavailable, set approved false.',
    ].join("\n") : "Give each reviewer the receipt and request JSON with receipt, suggestion, vote, candidate, and reason. Votes concern the exact candidate. Report the required roster and missing reviews. Set approved, reuseRequired, and fallbackAuthorized according to the current rules.",
    JSON.stringify(request),
  ].join("\n"))];
}

function parseResult(text, custom) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Codex returned no structured review result.");
  const value = JSON.parse(text.slice(start, end + 1));
  if (typeof value.summary !== "string" || typeof value.approved !== "boolean" ||
      !(typeof value.candidate === "string" || value.candidate === null) ||
      (custom ? !["APPROVE", "REJECT"].includes(value.editorVote) :
        !Array.isArray(value.reviewers) || !Array.isArray(value.requiredReviewers) || !Array.isArray(value.missing))) {
    throw new Error("Codex returned an incomplete structured review result.");
  }
  return value;
}

function subagentActivities(turn) {
  return (turn?.items || []).filter(item => item.type === "subAgentActivity");
}
function finalAssistantText(thread) {
  const turns = thread?.turns || [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const messages = (turns[i].items || []).filter(item => item.type === "agentMessage");
    if (messages.length) return messages[messages.length - 1].text || "";
  }
  return "";
}

function parseChildEvidence(text, receipt) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    if (value.receipt !== receipt || typeof value.candidate !== "string" || !["APPROVE", "REJECT", null].includes(value.vote) || !(typeof value.suggestion === "string" || value.suggestion === null)) return null;
    return { slot: value.slot, vote: value.vote, candidate: value.candidate, suggestion: value.suggestion, reason: typeof value.reason === "string" ? value.reason : "", raw: text };
  } catch { return null; }
}

function requireCompletedTurn(turn) {
  if (turn?.status !== "completed") throw new Error(`Codex review ended with status: ${turn?.status || "unknown"}.`);
  return turn;
}

function waitOrAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason || new Error("Review cancelled."));
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(signal.reason || new Error("Review cancelled.")); };
    signal.addEventListener("abort", abort, { once: true });
  });
}

function reviewDecision(result, confirmed, missing, selected, claimedReviewers = [], previousReviewers = []) {
  const candidate = result.candidate ?? selected;
  const mismatchedVote = confirmed.some(item => item.vote && item.votedCandidate !== candidate);
  const verifiedModels = new Set(confirmed.map(item => String(item.model || "").toLowerCase()).filter(Boolean));
  const identityMatches = (actual, requested) => {
    const a = String(actual || "").toLowerCase(), b = String(requested || "").toLowerCase();
    return Boolean(a && b && (a === b || a.includes(b) || b.includes(a)));
  };
  const unverifiedClaims = claimedReviewers.filter(item => ![...verifiedModels].some(model => identityMatches(model, item.model)));
  const missingSet = new Set([...(result.missing || []), ...missing]);
  const explicitlyDeclaredMissing = result.missing || [];
  const unverifiedRequired = (result.requiredReviewers || []).filter(model => ![...verifiedModels].some(actual => identityMatches(actual, model)));
  for (const model of unverifiedRequired) missingSet.add(model);
  for (const reviewer of unverifiedClaims) missingSet.add(reviewer.model);
  const previousToReuse = result.reuseRequired ? previousReviewers.filter(item => (result.requiredReviewers || []).some(model => identityMatches(item.model, model)) && item.threadId) : [];
  const reuseMissing = previousToReuse.filter(item => !confirmed.some(current => current.threadId === item.threadId));
  for (const item of reuseMissing) missingSet.add(item.model);
  const unverifiedWithoutFallback = unverifiedClaims.some(item => !result.fallbackAuthorized || !explicitlyDeclaredMissing.some(value => value.toLowerCase() === item.model.toLowerCase()));
  const requiredWithoutFallback = unverifiedRequired.some(model => !result.fallbackAuthorized || !explicitlyDeclaredMissing.some(value => identityMatches(value, model)));
  const reuseWithoutFallback = reuseMissing.some(item => !result.fallbackAuthorized || !explicitlyDeclaredMissing.some(value => identityMatches(value, item.model)));
  const contradictoryClaim = claimedReviewers.some(claim => {
    const verified = confirmed.find(item => identityMatches(item.model, claim.model));
    return verified && (verified.vote !== claim.vote || (claim.candidate != null && verified.votedCandidate !== claim.candidate));
  });
  return { candidate, approved: Boolean(result.approved) && !mismatchedVote && !unverifiedWithoutFallback && !requiredWithoutFallback && !reuseWithoutFallback && !contradictoryClaim, missing: [...missingSet] };
}

function customRoster(rows, models, limit, previous) {
  if (!Array.isArray(rows) || Array.from(rows).some(row => !Number.isSafeInteger(row?.slot) || row.slot < 1 ||
      typeof row.model !== "string" || !row.model) || new Set(rows.map(row => row.slot)).size !== rows.length) {
    throw new Error("Choose a model for each custom reviewer slot.");
  }
  if (limit != null && rows.length > limit) throw new Error(`Codex allows ${limit} custom reviewers with the current settings.`);
  return rows.map(({ slot, model }) => {
    if (!models.some(option => option.id === model)) throw new Error(`Sub ${slot} model is unavailable. Choose another reviewer.`);
    const threadId = previous?.reviewerSessions?.find(row => row.slot === slot && row.model === model)?.threadId;
    return { slot, model, ...(threadId ? { threadId } : {}) };
  });
}

function decideCustom(result, audit, roster, selected, mainRerouted = false) {
  const candidate = result.candidate ?? selected;
  const missing = [];
  const reviewers = [];
  const reviewerSessions = [];
  for (const row of roster) {
    const matches = audit.confirmed.filter(item => item.slot === row.slot && item.model === row.model &&
      (row.threadId ? item.threadId === row.threadId : item.started));
    const reviewer = matches.length === 1 ? matches[0] : null;
    if (reviewer) reviewers.push(reviewer);
    const threadId = reviewer?.threadId || row.threadId;
    if (threadId) reviewerSessions.push({ slot: row.slot, model: row.model, threadId });
    if (!reviewer?.vote || reviewer.votedCandidate !== candidate) {
      missing.push(`Sub ${row.slot} (${row.model})`);
    }
  }
  const extra = audit.count > reviewers.length && !missing.length;
  const approved = result.approved && !missing.length && !extra && !mainRerouted &&
    (result.editorVote === "APPROVE" || reviewers.some(reviewer => reviewer.vote === "APPROVE"));
  const summary = mainRerouted ? "Codex rerouted the main model. Run the review again." :
    extra ? "An unassigned reviewer participated. Run the review again." :
    missing.length ? "A selected reviewer did not return a verified vote for this wording." : result.summary;
  return { candidate, approved, missing, reviewers, reviewerSessions, editorVote: result.editorVote, summary };
}

async function auditReviewers(rpc, activities, rootTurnId, reviewId, approvedCandidate, custom) {
  const children = new Map();
  for (const activity of activities) {
    const id = activity.agentThreadId;
    if (!id) continue;
    const current = children.get(id) || { id, model: activity.model || null, effort: activity.reasoningEffort || null, events: [] };
    if (activity.model) current.model = activity.model;
    if (activity.reasoningEffort) current.effort = activity.reasoningEffort;
    current.events.push(activity.kind);
    children.set(id, current);
  }
  const confirmed = [];
  const missing = [];
  for (const child of children.values()) {
    try {
      const result = await rpc("thread/read", { threadId: child.id, includeTurns: true });
      const thread = result.thread;
      const latest = (thread?.turns || []).filter(turn => !rootTurnId || turn.rootTurnId === rootTurnId).at(-1);
      const completed = latest?.status === "completed" && (latest.items || []).some(item => item.type === "agentMessage");
      const response = completed ? finalAssistantText({ turns: [latest] }) : "";
      if (!completed || !response) { missing.push(child.model || child.id); continue; }
      const evidence = parseChildEvidence(response, reviewId);
      if (!evidence || (custom && (thread.parentThreadId !== custom.parentId ||
          custom.rerouted.has(child.id) || (child.model && thread.model && child.model !== thread.model)))) {
        missing.push(child.model || child.id); continue;
      }
      const model = child.model || thread.model || child.id;
      confirmed.push({ model, threadId: child.id, effort: child.effort || thread.reasoningEffort || null,
        ...(custom ? { slot: evidence.slot, started: child.events.includes("started") } : {}),
        suggestion: evidence.suggestion, votedCandidate: evidence.candidate, vote: evidence.vote, reason: evidence.reason, receipt: reviewId, candidateMatches: evidence.candidate === approvedCandidate, raw: evidence.raw });
    } catch { missing.push(child.model || child.id); }
  }
  return { confirmed, missing: [...new Set(missing)], count: children.size };
}

async function reviewPassage({ directory, root, threadId, passage, instructions, question, previous, modelOptions, reviewerSlots, signal, onProgress }) {
  if (!threadId) throw new Error("Link this chapter to a Codex chat first.");
  if (!passage || typeof passage.selected !== "string") throw new Error("The selected passage is missing.");
  // The main process passes a bounded instruction snapshot freshly read for
  // this request; validate its paths without creating a policy TOCTOU window.
  const currentInstructions = instructions || await readInstructions(root, directory);
  const rootReal = await fs.realpath(root);
  for (const item of currentInstructions) {
    const resolved = path.resolve(item.path);
    const existing = await fs.realpath(item.path).catch(error => error.code === "ENOENT" ? resolved : Promise.reject(error));
    const rel = path.relative(rootReal, existing);
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error("An instruction file is outside the manga root.");
  }
  if (signal?.aborted) throw new Error("Review cancelled.");
  const reviewId = randomUUID();
  const events = [];
  const rerouted = new Set();
  const waitAbort = new AbortController();
  const cancelWait = () => waitAbort.abort(new Error("Review cancelled."));
  signal?.addEventListener("abort", cancelWait, { once: true });
  return withCodex(async (rpc) => {
    const options = { cwd: directory, sandbox: "read-only", approvalPolicy: "never" };
    const opened = await resumeChapterThread(rpc, options, threadId);
    if (opened.thread?.id !== threadId || opened.sandbox?.type !== "readOnly") throw new Error("Could not resume the requested read-only chapter chat.");
    const custom = reviewerSlots !== undefined;
    const config = custom ? (await rpc("config/read", { cwd: directory, includeLayers: false })).config : undefined;
    const models = custom && reviewerSlots?.length ? await modelChoices(rpc) : undefined;
    const assigned = custom ? customRoster(reviewerSlots, models || [], reviewerLimit(config), previous) : undefined;
    const modelSelection = await resolveRefineModel(rpc, directory, opened, modelOptions, { config, models });
    if (signal?.aborted) throw new Error("Review cancelled.");
    let activeTurn;
    const abort = () => { if (activeTurn) rpc("turn/interrupt", { threadId, turnId: activeTurn }).catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      onProgress?.("Reviewing the selected wording…");
      const { turn } = await rpc("turn/start", { threadId, ...modelSelection,
        input: promptFor({ directory, passage, instructions: currentInstructions, question, previous, reviewId, customReviewers: assigned }),
        outputSchema: custom ? CUSTOM_OUTPUT_SCHEMA : OUTPUT_SCHEMA });
      activeTurn = turn.id;
      if (signal?.aborted) abort();
      const deadline = Date.now() + 10 * 60 * 1000;
      let completed = events.find(event => event.method === "turn/completed" && event.params?.threadId === threadId && event.params?.turn?.id === turn.id)?.params.turn;
      while (!completed && Date.now() < deadline && !signal?.aborted) {
        await waitOrAbort(Math.min(1000, Math.max(1, deadline - Date.now())), waitAbort.signal);
        completed = events.find(event => event.params?.turn?.id === turn.id)?.params.turn;
      }
      if (signal?.aborted) throw new Error("Review cancelled.");
      if (!completed && Date.now() >= deadline) {
        await rpc("turn/interrupt", { threadId, turnId: turn.id }).catch(() => {});
        throw new Error("Codex review timed out and was interrupted.");
      }
      if (!completed || completed.status !== "completed") throw new Error(`Codex review ended with status: ${completed?.status || "unknown"}.`);
      const read = await rpc("thread/read", { threadId, includeTurns: true });
      completed = (read.thread?.turns || []).find(item => item.id === turn.id) || completed;
      requireCompletedTurn(completed);
      const raw = finalAssistantText({ turns: [completed] });
      const result = parseResult(raw, custom);
      const audit = await auditReviewers(rpc, subagentActivities(completed), completed.rootTurnId || completed.id, reviewId,
        result.candidate ?? passage.selected, custom ? { parentId: threadId, rerouted } : undefined);
      if (!custom) for (const reviewer of result.reviewers) {
        if (!audit.confirmed.some(item => item.model === reviewer.model || item.model.includes(reviewer.model))) audit.missing.push(reviewer.model);
      }
      const prior = previous?.reviewerSessions ? [] : previous?.reviewers || [];
      const decision = custom ? decideCustom(result, audit, assigned, passage.selected, rerouted.has(threadId)) :
        reviewDecision(result, audit.confirmed, audit.missing, passage.selected, result.reviewers, prior);
      const verified = custom ? decision.reviewers : audit.confirmed;
      onProgress?.("Review finished.");
      return { candidate: decision.candidate, approved: decision.approved, summary: custom ? decision.summary : result.summary,
        reviewers: verified.map(item => ({ ...(custom ? { slot: item.slot } : {}), model: item.model, threadId: item.threadId,
          suggestion: item.suggestion, candidate: item.votedCandidate, vote: item.vote, reason: item.reason, effort: item.effort })),
        ...(custom ? { reviewerSessions: decision.reviewerSessions, editorVote: decision.editorVote, mainOnly: !assigned.length } : {}),
        requiredReviewers: result.requiredReviewers, reuseRequired: result.reuseRequired, fallbackAuthorized: result.fallbackAuthorized,
        missing: decision.missing, reviewId, parentTurnId: turn.id, threadId, instructionFiles: currentInstructions.map(item => item.path),
        childThreadIds: verified.map(item => item.threadId),
        evidence: verified.map(item => ({ ...(custom ? { slot: item.slot } : {}), model: item.model, threadId: item.threadId,
          receipt: item.receipt, vote: item.vote, candidateMatches: item.candidateMatches, raw: item.raw })) };
    } finally { signal?.removeEventListener("abort", abort); }
  }, { onNotification: message => {
    if (message.method === "model/rerouted") rerouted.add(message.params?.threadId);
    if (message.method === "turn/completed" && message.params?.threadId === threadId) {
      events.length = 0;
      events.push(message);
    }
  }, onDisconnected: error => waitAbort.abort(error) }).finally(() => {
    signal?.removeEventListener("abort", cancelWait);
  });
}

async function recordAcceptance({ directory, threadId, passage, result, replacement = result?.candidate, reviewId }) {
  if (!threadId || !result || typeof result.candidate !== "string") throw new Error("There is no exact reviewed wording to record.");
  return withCodex(async rpc => {
    const opened = await rpc("thread/resume", { cwd: directory, sandbox: "read-only", approvalPolicy: "never", threadId, excludeTurns: true });
    if (opened.thread?.id !== threadId || opened.sandbox?.type !== "readOnly") throw new Error("Could not resume the requested read-only chapter chat.");
    const location = passage.location || passage.context?.entries?.map(item => ({ page: item.page, entry: item.entry, image: item.image, filename: item.filename, sections: item.sectionIndexes })).filter(Boolean) || [];
    const tally = (result.reviewers || []).reduce((counts, reviewer) => { const vote = reviewer.vote || "UNSPECIFIED"; counts[vote] = (counts[vote] || 0) + 1; return counts; }, {});
    if (result.editorVote) tally[result.editorVote] = (tally[result.editorVote] || 0) + 1;
    await rpc("thread/inject_items", { threadId, items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: JSON.stringify({
      type: "TypeR accepted translation review", reviewId, parentTurnId: result.parentTurnId || null, location, before: passage.selected, after: replacement,
      reviewers: result.reviewers, evidence: result.evidence || [], missing: result.missing, tally,
      editorDecision: { vote: result.editorVote || (result.approved ? "APPROVE" : "REJECT"), candidate: result.candidate, reason: result.summary }, approved: result.approved,
    }) }] }] });
    return true;
  });
}

module.exports = { readInstructions, promptFor, reviewPassage, recordAcceptance, parseChildEvidence, reviewDecision, requireCompletedTurn,
  customRoster, auditReviewers, decideCustom };
