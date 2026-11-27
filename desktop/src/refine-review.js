// A review is a normal turn in the chapter conversation. Each pass uses the
// bounded instruction snapshot freshly read by the main process.
const fs = require("node:fs/promises");
const path = require("node:path");
const { withCodex } = require("./codex-chat");
const { resolveRefineModel } = require("./refine-models");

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
function promptFor({ passage, instructions, question, previous, reviewId }) {
  const instructionText = instructions.length ? instructions.map((item, i) =>
    `--- Current instruction file ${i + 1}: ${item.path} ---\n${item.text}\n--- End instruction file ---`).join("\n\n") :
    "No AGENTS.md files currently exist between the manga root and chapter folder.";
  const entries = passage.context?.entries || [];
  const request = {
    task: "Review the selected manga translation under the current chapter workflow. Follow the supplied current AGENTS.md files as authoritative; do not use a hardcoded reviewer list, vote threshold, or reviewer policy. Compare against Japanese and images. Give an exact candidate string for only the selected editable text, or null to keep it. Report the current required reviewer roster, exact reviewer suggestions and votes as observed, and distinguish missing/incomplete reviews. Set reuseRequired only if current instructions require keeping prior reviewer sessions, and set fallbackAuthorized only if the instructions explicitly permit the specific unavailable-review fallback. `approved` is true only if current instructions' process has completed and authorizes this exact candidate (or current wording).",
    selection: passage.selected,
    replacementRules: "Use the selection as the replacement template. Keep any selected original tags, continuation markers, notes, page headers, blank lines and line breaks exactly as they appear. Edit only the selected wording. Never add a marker that falls outside the selection. Vote on the exact candidate string and pass the same template to reviewers.",
    japanese: passage.japanese || entries.map(item => item.japanese).filter(Boolean).join("\n"),
    context: passage.context || "",
    location: passage.location || entries.map(item => `Page ${item.page}, entry ${item.entry}${item.sections > 1 ? `, ${item.sections} sections` : ""} (${item.filename})`).join("; "),
    followup: question || "",
    priorResult: previous ? {
      candidate: previous.candidate,
      approved: previous.approved,
      reviewers: (previous.reviewers || []).map(({ model, threadId, vote }) => ({ model, threadId, vote })),
      missing: previous.missing || [],
    } : null,
    reviewReceipt: reviewId,
    priorChildThreadIds: previous?.childThreadIds || [],
    output: `Return only the required structured result. A null candidate means keep current wording; return the exact selected text as candidate in that case. Set approved only when the current instruction workflow explicitly allows this exact outcome. Set reuseRequired true only if current instructions require reusing reviewer sessions from the prior result; in that case reuse those exact childThreadIds and do not silently replace a required reviewer. Set fallbackAuthorized true only if the current instructions explicitly authorize a fallback for unavailable or incomplete reviews. For any assigned child review, pass this unique receipt ${reviewId} into the assignment and require a final JSON object with fields receipt, suggestion, vote, candidate, and reason. The receipt must match verbatim. Suggestion is the reviewer's own recommended wording (or null if none); vote is APPROVE, REJECT, or null only if chapter rules do not call for a ballot; candidate is the exact wording that vote concerns. Encode strings as JSON so multiline text and tags are preserved. Report missing or incomplete votes honestly.`,
  };
  const input = [txt(`${instructionText}\n\n${JSON.stringify(request, null, 2)}`)];
  for (const imagePath of passage.images || []) input.push({ type: "localImage", path: imagePath });
  return input;
}

function parseResult(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Codex returned no structured review result.");
  const value = JSON.parse(text.slice(start, end + 1));
  if (typeof value.summary !== "string" || !Array.isArray(value.reviewers) || !Array.isArray(value.requiredReviewers) || !Array.isArray(value.missing) || typeof value.approved !== "boolean") {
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
    return { vote: value.vote, candidate: value.candidate, suggestion: value.suggestion, reason: typeof value.reason === "string" ? value.reason : "", raw: text };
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

async function auditReviewers(rpc, activities, rootTurnId, reviewId, approvedCandidate) {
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
      if (!evidence) { missing.push(child.model || child.id); continue; }
      const model = child.model || thread.model || child.id;
      confirmed.push({ model, threadId: child.id, effort: child.effort || thread.reasoningEffort || null, suggestion: evidence.suggestion, votedCandidate: evidence.candidate, vote: evidence.vote, reason: evidence.reason, receipt: reviewId, candidateMatches: evidence.candidate === approvedCandidate, raw: evidence.raw });
    } catch { missing.push(child.model || child.id); }
  }
  return { confirmed, missing: [...new Set(missing)] };
}

async function reviewPassage({ directory, root, threadId, passage, instructions, question, previous, modelOptions, signal, onProgress }) {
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
  const reviewId = require("node:crypto").randomUUID();
  const events = [];
  const waitAbort = new AbortController();
  const cancelWait = () => waitAbort.abort(new Error("Review cancelled."));
  signal?.addEventListener("abort", cancelWait, { once: true });
  return withCodex(async (rpc) => {
    const options = { cwd: directory, sandbox: "read-only", approvalPolicy: "never" };
    const opened = await rpc("thread/resume", { ...options, threadId, excludeTurns: true });
    if (opened.thread?.id !== threadId || opened.sandbox?.type !== "readOnly") throw new Error("Could not resume the requested read-only chapter chat.");
    const modelSelection = await resolveRefineModel(rpc, directory, opened, modelOptions);
    if (signal?.aborted) throw new Error("Review cancelled.");
    let activeTurn;
    const abort = () => { if (activeTurn) rpc("turn/interrupt", { threadId, turnId: activeTurn }).catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      onProgress?.("Reviewing the selected wording…");
      const { turn } = await rpc("turn/start", { threadId, ...modelSelection,
        input: promptFor({ passage, instructions: currentInstructions, question, previous, reviewId }), outputSchema: OUTPUT_SCHEMA });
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
      const result = parseResult(raw);
      const audit = await auditReviewers(rpc, subagentActivities(completed), completed.rootTurnId || completed.id, reviewId, result.candidate ?? passage.selected);
      const reviewers = audit.confirmed.map(item => ({ model: item.model, suggestion: item.suggestion, candidate: item.votedCandidate, vote: item.vote, reason: item.reason, effort: item.effort }));
      // A reported reviewer without matching subagent activity is explicitly missing.
      for (const reviewer of result.reviewers) {
        if (!reviewers.some(item => item.model === reviewer.model || item.model.includes(reviewer.model))) audit.missing.push(reviewer.model);
      }
      const decision = reviewDecision(result, audit.confirmed, audit.missing, passage.selected, result.reviewers, previous?.reviewers || []);
      onProgress?.("Review finished.");
      return { candidate: decision.candidate, approved: decision.approved, summary: result.summary,
        reviewers: audit.confirmed.map(item => ({ model: item.model, threadId: item.threadId, suggestion: item.suggestion, candidate: item.votedCandidate, vote: item.vote, reason: item.reason, effort: item.effort })),
        requiredReviewers: result.requiredReviewers, reuseRequired: result.reuseRequired, fallbackAuthorized: result.fallbackAuthorized,
        missing: decision.missing, reviewId, parentTurnId: turn.id, threadId, instructionFiles: currentInstructions.map(item => item.path), childThreadIds: audit.confirmed.map(item => item.threadId), evidence: audit.confirmed.map(item => ({ model: item.model, threadId: item.threadId, receipt: item.receipt, vote: item.vote, candidateMatches: item.candidateMatches, raw: item.raw })) };
    } finally { signal?.removeEventListener("abort", abort); }
  }, { onNotification: message => {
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
    await rpc("thread/inject_items", { threadId, items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: JSON.stringify({
      type: "TypeR accepted translation review", reviewId, parentTurnId: result.parentTurnId || null, location, before: passage.selected, after: replacement,
      reviewers: result.reviewers, evidence: result.evidence || [], missing: result.missing, tally,
      editorDecision: { vote: result.approved ? "APPROVE" : "REJECT", candidate: result.candidate, reason: result.summary }, approved: result.approved,
    }) }] }] });
    return true;
  });
}

module.exports = { readInstructions, reviewPassage, recordAcceptance, parseChildEvidence, reviewDecision, requireCompletedTurn };
