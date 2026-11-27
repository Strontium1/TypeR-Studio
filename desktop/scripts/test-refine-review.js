// Focused filesystem fixture for instruction refresh and manga-root boundaries.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { readInstructions, promptFor, parseChildEvidence, reviewDecision, requireCompletedTurn } = require("../src/refine-review");
const { resolveRefineModel } = require("../src/refine-models");
const { MissingChapterThread, resumeChapterThread } = require("../src/codex-chat");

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
