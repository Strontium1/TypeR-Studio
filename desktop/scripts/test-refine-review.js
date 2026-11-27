// Focused filesystem fixture for instruction refresh and manga-root boundaries.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { readInstructions, promptFor, parseChildEvidence, reviewDecision, requireCompletedTurn,
  customRoster, auditReviewers, decideCustom } = require("../src/refine-review");
const { resolveRefineModel, reviewerLimit } = require("../src/refine-models");
const { MissingChapterThread, resumeChapterThread } = require("../src/codex-chat");

async function checkCustomReview() {
  const luna = "gpt-6-luna", astra = "gpt-6.2-astra";
  const slots = [{ slot: 1, model: luna }, { slot: 2, model: luna }];
  const models = [{ id: luna }, { id: astra }];
  const initial = customRoster(slots, models, null);
  assert.deepEqual(initial, slots);
  assert.throws(() => customRoster([slots[0], slots[0]], models, null), /each custom reviewer slot/);
  assert.throws(() => customRoster([{ slot: 3, model: "gone" }], models, null), /Sub 3 model is unavailable/);
  assert.throws(() => customRoster(slots, models, 1), /allows 1/);
  assert.equal(reviewerLimit({ agents: { max_concurrent_threads_per_session: 2, max_threads: 5 } }), 2);
  assert.equal(reviewerLimit({ agents: { enabled: false, max_threads: 3 } }), 0);
  assert.equal(reviewerLimit({}), null);

  const candidate = "A fresh suggestion.";
  const result = { candidate, approved: true, editorVote: "APPROVE", summary: "Ready." };
  const receipt = "fresh-turn";
  const ids = ["luna-a", "luna-b"];
  const activity = (kind, names = ids) => names.map(agentThreadId => ({ kind, agentThreadId, model: luna, reasoningEffort: "high" }));
  const child = (id, slot, change = {}) => ({
    id, parentThreadId: "parent", model: luna, reasoningEffort: "high",
    turns: [{ rootTurnId: "root", status: "completed", items: [{ type: "agentMessage", text: JSON.stringify({
      slot, receipt, candidate, suggestion: null, vote: "APPROVE", reason: "Matches.", ...change,
    }) }] }],
  });
  const run = (children, roster, {
    activities = activity("started"), rerouted = new Set(), decision = result,
  } = {}) => auditReviewers(async (_, { threadId }) => ({ thread: children.find(thread => thread.id === threadId) }),
    activities, "root", receipt, candidate, { parentId: "parent", rerouted })
    .then(audit => decideCustom(decision, audit, roster, "old"));
  const first = await run([child(ids[0], 1), child(ids[1], 2)], initial);
  assert.ok(first.approved);
  assert.deepEqual(first.reviewers.map(row => [row.slot, row.threadId]), [[1, ids[0]], [2, ids[1]]]);
  const followup = customRoster(slots, models, null, first);
  assert.deepEqual(followup.map(row => row.threadId), ids);
  assert.ok((await run([child(ids[0], 1), child(ids[1], 2)], followup, { activities: activity("interacted") })).approved);
  assert.deepEqual(customRoster([{ slot: 1, model: astra }, slots[1]], models, null, first),
    [{ slot: 1, model: astra }, { ...slots[1], threadId: ids[1] }]);
  assert.deepEqual(customRoster([slots[1]], models, null, first), [{ ...slots[1], threadId: ids[1] }]);
  assert.ok(!(await run([child(ids[0], 2), child(ids[1], 1)], followup, { activities: activity("interacted") })).approved, "Same-model children cannot switch slots");
  assert.ok(!(await run([child(ids[0], 1), child(ids[1], 2)], initial, { activities: activity("interacted") })).approved, "A new slot must start its own chat");
  assert.ok(!(await run([child(ids[0], 1), child(ids[1], 1)], initial)).approved, "One slot cannot count twice");
  assert.ok(!(await run([child(ids[0], 1)], initial, { activities: activity("started", ids.slice(0, 1)) })).approved);
  assert.ok(!(await run([child(ids[0], 1), { ...child(ids[1], 2), model: astra }], initial)).approved);
  assert.ok(!(await run([child(ids[0], 1), { ...child(ids[1], 2), parentThreadId: "another-parent" }], initial)).approved);
  assert.ok(!(await run([child(ids[0], 1), child(ids[1], 2)], initial, { rerouted: new Set([ids[1]]) })).approved);
  assert.ok(!(await run([child(ids[0], 1), child(ids[1], 2, { receipt: "stale" })], initial)).approved);
  assert.ok(!(await run([child(ids[0], 1), child(ids[1], 2, { candidate: "Different wording." })], initial)).approved);
  assert.ok((await run([], [], { activities: [] })).approved, "Main-only uses the editor vote");
  assert.ok(!(await run([], [], { activities: [], decision: { ...result, approved: false } })).approved, "Chapter can require independent review");
  assert.ok(!(await run([child(ids[0], 1)], [], { activities: activity("started", ids.slice(0, 1)) })).approved, "Main-only blocks unexpected child activity");
}

(async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "typer-refine-review-"));
  try {
    const root = path.join(base, "manga");
    const series = path.join(root, "Series");
    const chapter = path.join(series, "Chapter 1");
    await fs.mkdir(chapter, { recursive: true });
    await fs.writeFile(path.join(base, "AGENTS.md"), "outside root");
    await fs.writeFile(path.join(root, "AGENTS.md"), "root v1");
    await fs.writeFile(path.join(series, "AGENTS.md"), "series rule");
    await fs.writeFile(path.join(chapter, "AGENTS.md"), "chapter override");

    let found = await readInstructions(root, chapter);
    assert.deepEqual(found.map(item => path.basename(path.dirname(item.path))), ["manga", "Series", "Chapter 1"]);
    assert.deepEqual(found.map(item => item.text), ["root v1", "series rule", "chapter override"]);
    const passage = { selected: "(): Select this,", context: {
      sourceName: "en.txt", entries: [{ page: 1, entry: 1, sections: 1, japanese: "日本語", image: path.join(chapter, "raws", "001.png") }],
      contextEntries: [{ page: 1, entry: 2, english: "and keep reading." }],
    } };
    const makeInput = (instructions, question, previous) => promptFor({ directory: chapter, passage, instructions, question, previous, reviewId: "review-id" });
    const unpack = input => JSON.parse(input[0].text.split("\n").at(-1));
    const firstInput = makeInput(found);
    assert.deepEqual(firstInput.map(item => item.type), ["text"], "The prompt references the raw image without attaching it");
    assert.doesNotMatch(firstInput[0].text, /root v1|series rule|chapter override/);
    const firstPrompt = unpack(firstInput);
    assert.deepEqual(firstPrompt.rules.map(rule => rule.split(" @")[0]), ["../../AGENTS.md", "../AGENTS.md", "AGENTS.md"]);
    assert.deepEqual(firstPrompt.source, [{ at: "p1 #1", jp: "日本語", raw: "raws/001.png" }]);
    assert.deepEqual(firstPrompt.context, ["p1 #2 and keep reading."]);
    assert.equal(firstPrompt.selection, "(): Select this,");

    await fs.writeFile(path.join(root, "AGENTS.md"), "root refreshed");
    await fs.rm(path.join(series, "AGENTS.md"));
    found = await readInstructions(root, chapter);
    assert.deepEqual(found.map(item => item.text), ["root refreshed", "chapter override"]);
    await assert.rejects(readInstructions(root, base), /outside the manga root/);
    const previous = { candidate: "(): Prior draft,", reviewers: [{ model: "luna", threadId: "reviewer-chat", vote: "APPROVE" }] };
    const followup = unpack(makeInput(found, "Shorten it.", previous));
    assert.equal(followup.rules.length, 2);
    assert.notEqual(followup.rules[0], firstPrompt.rules[0], "A changed rules file receives a new revision");
    assert.equal(followup.rules[1], firstPrompt.rules[2], "Unchanged rules keep their revision");
    assert.equal(followup.followup, "Shorten it.");
    assert.equal(followup.priorCandidate, previous.candidate, "A follow-up names the exact candidate on its card");
    assert.deepEqual(followup.priorReviewers, [{ model: "luna", threadId: "reviewer-chat" }]);
    assert.equal(followup.priorResult, undefined);
    const explicit = [{ slot: 1, model: "luna", threadId: "luna-1" }, { slot: 2, model: "luna", threadId: "luna-2" }];
    const custom = promptFor({ directory: chapter, passage, instructions: found, previous, reviewId: "current", customReviewers: explicit });
    assert.equal(custom.length, 1);
    assert.deepEqual(unpack(custom).customReviewers, explicit);
    assert.equal(unpack(custom).priorReviewers, undefined);
    assert.doesNotMatch(custom[0].text, /root refreshed|chapter override/);
    assert.deepEqual(unpack(promptFor({ directory: chapter, passage, instructions: found, customReviewers: [] })).customReviewers, []);
    assert.equal(unpack(makeInput(found, "", { ...previous, reviewerSessions: explicit })).priorReviewers, undefined,
      "Switching back to Chapter rules does not reuse the custom children");
    await checkCustomReview();

    const receipt = "review-uuid";
    const candidate = `\"He's kind.\"\n// (and she's kind, too!)`;
    const envelope = vote => JSON.stringify({ receipt, vote, suggestion: "He's kind.", candidate, reason: "Natural. Much better." });
    const approve = parseChildEvidence(envelope("APPROVE"), receipt);
    assert.equal(approve.vote, "APPROVE");
    assert.equal(approve.candidate, candidate, "JSON evidence preserves newlines, tags, quotes, and punctuation exactly");
    assert.equal(reviewDecision({ candidate, approved: true }, [{ ...approve, model: "gpt-6-luna", votedCandidate: approve.candidate, threadId: "child" }], [], "old").approved, true);
    const reject = parseChildEvidence(envelope("REJECT"), receipt);
    assert.equal(reviewDecision({ candidate, approved: false }, [{ ...reject, model: "gpt-6-luna", votedCandidate: reject.candidate, threadId: "child" }], [], "old").approved, false);
    assert.equal(parseChildEvidence(JSON.stringify({ receipt: "stale", vote: "APPROVE", candidate }), receipt), null, "a response without the current receipt is unverified");
    assert.equal(parseChildEvidence(`${receipt}\nVOTE: APPROVE`, receipt), null, "plain prose is not structured vote evidence");
    const fallback = reviewDecision({ candidate, approved: true, requiredReviewers: [], missing: ["gpt-6.1-terra"], fallbackAuthorized: true }, [{ ...approve, model: "gpt-6-luna", votedCandidate: approve.candidate, threadId: "child" }], ["gpt-6.1-terra"], "old");
    assert.deepEqual(fallback.missing, ["gpt-6.1-terra"], "an instruction-authorized fallback can approve while exposing a missing reviewer");
    const unverifiable = reviewDecision({ candidate, approved: true, requiredReviewers: [], missing: [], fallbackAuthorized: false }, [], [], "old", [{ model: "gpt-6-luna", vote: "APPROVE" }]);
    assert.equal(unverifiable.approved, false, "a claimed but unverified vote cannot authorize an edit");
    const reuse = reviewDecision({ candidate, approved: true, requiredReviewers: ["gpt-6-luna"], missing: [], fallbackAuthorized: false, reuseRequired: true }, [{ ...approve, model: "gpt-6-luna", threadId: "new", votedCandidate: candidate }], [], "old", [], [{ model: "gpt-6-luna", threadId: "old" }]);
    assert.equal(reuse.approved, false, "a required reused reviewer cannot be silently replaced");
    const removedReviewer = reviewDecision({ candidate, approved: true, requiredReviewers: ["gpt-6.1-terra"], missing: [], fallbackAuthorized: false, reuseRequired: true }, [{ ...approve, model: "gpt-6.1-terra", threadId: "terra-new", votedCandidate: candidate }], [], "old", [], [{ model: "gpt-6-luna", threadId: "luna-old" }]);
    assert.equal(removedReviewer.approved, true, "a reviewer removed from the refreshed roster does not block the turn");
    await assert.rejects(async () => requireCompletedTurn({ status: "interrupted" }), /interrupted/);
    const missing = Error("no rollout found for thread id old-chat");
    const offline = Error("Codex provider is unavailable");
    const resumeWithError = error => resumeChapterThread(async () => { throw error; }, {}, "old-chat");
    await assert.rejects(resumeWithError(missing), error => error instanceof MissingChapterThread && error.threadId === "old-chat");
    await assert.rejects(resumeWithError(offline), error => error === offline);
    const rpc = async (method, params) => {
      if (method === "config/read") {
        assert.equal(params.cwd, chapter);
        return { config: { model: "astra", model_reasoning_effort: "high" } };
      }
      assert.equal(method, "model/list");
      const model = (id, fallback, levels) => ({ model: id, defaultReasoningEffort: fallback,
        supportedReasoningEfforts: levels.map(reasoningEffort => ({ reasoningEffort })), inputModalities: ["image", "text"] });
      if (!params.cursor) return { data: [model("astra", "medium", ["medium", "high"])], nextCursor: "page2" };
      return { data: [model("luna", "medium", ["medium"]), { ...model("text-only", "medium", ["medium"]), inputModalities: ["text"] }] };
    };
    const resumed = { model: "luna", reasoningEffort: "medium" };
    assert.deepEqual(await resolveRefineModel(rpc, chapter, resumed), { model: "astra", effort: "high" });
    assert.deepEqual(await resolveRefineModel(rpc, chapter, resumed, { model: "luna" }), { model: "luna", effort: "medium" });
    assert.deepEqual(await resolveRefineModel(rpc, chapter, resumed, { effort: "medium" }), { model: "astra", effort: "medium" });
    await assert.rejects(resolveRefineModel(rpc, chapter, resumed, { model: "text-only" }), /unavailable for image review/);
    await assert.rejects(resolveRefineModel(rpc, chapter, resumed, { model: "luna", effort: "high" }), /effort is unavailable/);
    console.log("Refine instruction refresh and boundary checks passed.");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
