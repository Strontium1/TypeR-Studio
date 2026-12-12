const assert = require("node:assert/strict");
const fileSystem = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createPiRefine } = require("../src/pi-refine");
const { discoverPi, runPi } = require("../src/pi-client");
const { mapPassage } = require("../src/refine-passage");
const { display, lineReply, makeReplacement, pageReply, reviewEntries } = require("../src/pi-review");

const text = 'Page 1\n"": Let us go.\n// It is late.\n(): All right.\nTL: Preserve this note.\n\nPage 2\n"": Morning!\n\nPage 3\n"": See you.\n';
const split = "Let us go.\n// It is late.";
const japanese = '001.png:\n"": 行こう。\n// 遅いよ。\n(): うん。\n\n002.png:\n"": おはよう！\n\n003.png:\n"": またね。\n';
const route = { provider: "fixture", model: "one", effort: "low" };
const optionLabels = ["minimal", "natural", "shorter", "looser"];
const line = (label, value, reason = "Matches the source.") => ({ label, text: value, reason });
const change = (id, value) => ({ id, text: value, reason: "Reads naturally." });
const wording = (texts, recommended = "natural") => ({ options: optionLabels.map((label, index) => line(label, [texts[index]])), recommended });
const morning = wording(["Good morning!", "Morning there!", "Mornin'!", "Well, good morning to you!"]);
const promptData = call => JSON.parse(call.prompt.split("\n").at(-1));

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "typer-pi-refine-"));
  const root = path.join(temp, "Manga"), series = path.join(root, "Series"), directory = path.join(series, "Chapter 1");
  await fs.mkdir(path.join(directory, "raws"), { recursive: true });
  t.after(async () => {
    if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith("typer-pi-refine-")) await fs.rm(temp, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(directory, "en.txt"), "\uFEFF" + text.replace(/\n/g, "\r\n"));
  await fs.writeFile(path.join(directory, "jp.txt"), japanese);
  for (const name of ["001", "002", "003"]) await fs.writeFile(path.join(directory, "raws", name + ".png"), "Synthetic image");
  return { root, series, directory, temp, request(selected, reviewId = "one") {
    const start = text.indexOf(selected);
    assert(start >= 0);
    return { profile: "test", source: "source", tab: "tab", reviewId, route, sourceName: "en.txt", text, start, end: start + selected.length };
  } };
}

function transport() {
  let counter = 0;
  const calls = [], replies = [];
  const execute = async (request, options) => {
    calls.push(request);
    if (request.action === "record") return { recorded: true };
    let next = replies.shift();
    assert(next);
    if (typeof next === "function") next = await next(options);
    if (next instanceof Error) throw next;
    const file = request.sessionFile || path.join(request.sessionDir, `fixture-${++counter}.jsonl`);
    await fs.writeFile(file, "Fixture history");
    return { file, sessionId: path.basename(file), route: request.route, text: JSON.stringify(next) };
  };
  return { execute, calls, replies };
}

test("split sections, partial ranges, notes and multiple pages stay aligned", async t => {
  const fx = await fixture(t);
  const request = fx.request(text.slice(text.indexOf("us go."), text.indexOf("Morning!") + 7));
  const passage = await mapPassage({ directory: fx.directory, ...request });
  const entries = reviewEntries(passage);
  assert.deepEqual(entries.map(item => [item.id, display(item)]), [
    ["p1:1", '"": Let us go.\n// It is late.'], ["p1:2", "(): All right."], ["p2:1", '"": Morning!'],
  ]);
  const reply = pageReply(JSON.stringify({ changes: [change("p1:1", ["us leave.", "It's late."]), change("p1:2", ["All right."])] }), entries, passage);
  assert.deepEqual([...reply.keys()], ["p1:1"]);
  const candidate = makeReplacement(passage, [{ entry: entries[0], text: reply.get(entries[0].id).text }]);
  assert.equal(candidate, "us leave.\n// It's late.\n(): All right.\nTL: Preserve this note.\n\nPage 2\n\"\": Morning");
  assert.throws(() => pageReply(JSON.stringify({ changes: [change("p1:1", ["Go."])] }), entries, passage), /invalid wording/);
  assert.throws(() => pageReply(JSON.stringify({ changes: [change("p3:1", ["Bye."])] }), entries, passage), /invalid or duplicate/);
  assert.throws(() => pageReply(JSON.stringify({ changes: [change("p1:2", ["Okay."]), change("p1:2", ["Fine."])] }), entries, passage), /duplicate/);
  assert.throws(() => pageReply("prefix {\"changes\":[]}", entries, passage), /requested review data/);
});

test("line replies require four valid distinct alternatives and accept each focused label", async t => {
  const fx = await fixture(t);
  const passage = await mapPassage({ directory: fx.directory, ...fx.request("(): All right.") });
  const [entry] = reviewEntries(passage);
  assert.equal(display(entry), "(): All right.");
  const distinct = wording(["Very well.", "Okay.", "Sure.", "Works for me."]).options;
  const parse = (options, recommended = "natural", focus, otherWordings) => lineReply(JSON.stringify({ options, recommended }), entry, passage, focus, otherWordings);
  const reply = parse(distinct.slice().reverse());
  assert.deepEqual([...reply.options.keys()], optionLabels);
  assert.equal(reply.recommended, "natural");
  for (const options of [[], distinct.slice(0, 3),
    [...distinct.slice(0, 3), line("looser", ["Okay. "])],
    [...distinct.slice(0, 3), line("looser", ["All right."])],
    [...distinct.slice(0, 3), line("Natural", ["Works for me."])],
    [...distinct.slice(0, 3), { label: "looser", text: ["Works for me."] }]]) {
    assert.throws(() => parse(options), /four distinct/);
  }
  for (const option of distinct) {
    assert.equal(parse([option], option.label, option.label).options.get(option.label).label, option.label);
  }
  assert.throws(() => parse(distinct, "best"), /invalid line alternatives/);
  assert.throws(() => parse([distinct[0]], "looser", "minimal"), /recommended an option that was missing/);
  assert.equal(parse(distinct, "Looser").recommended, "looser");
  assert.equal(parse(distinct, null).recommended, "minimal");
  const titleCase = lineReply(JSON.stringify({ options: [line("Minimal edit", ["Okay."])], recommended: "Minimal" }), entry, passage, "minimal");
  assert.equal(titleCase.options.get("minimal").label, "minimal");
  assert.equal(titleCase.recommended, "minimal");
  assert.throws(() => parse([line("natural", ['"": Okay.'])], "natural", "natural"), /invalid wording/);
  assert.throws(() => parse([line("shorter", ["Fine."])], "shorter", "natural"), /distinct wording for the selected option/);
  assert.throws(() => parse([line("natural", ["Sure."])], "natural", "natural", [["Sure."]]), /distinct wording for the selected option/);
});

test("a line review retries once in the same chat and leaves prior options intact after a failed tweak", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => ({ directory: fx.directory, root: fx.root }), path.join(fx.temp, "profile"), execute);
  const request = { ...fx.request("Morning!"), reviewFocus: { concerns: ["confusing"], note: "Keep it warm." } };
  replies.push({ ...morning, options: morning.options.map(({ label, text }) => ({ label, text })) }, morning);
  const result = await service.run("pi-review", request);
  assert.equal(result.line.options.length, 4);
  assert.equal(calls.length, 2);
  assert.match(calls[0].prompt, /Return exactly four distinct alternatives/);
  assert.match(calls[1].prompt, /^The previous response failed validation/);
  assert.equal(calls[1].prompt.slice(calls[1].prompt.indexOf("\n") + 1), calls[0].prompt);
  assert.equal(path.basename(calls[1].sessionFile), result.sessionId);
  const tweak = { ...request, reviewFocus: { concerns: ["wordy"], note: "Unsubmitted controls." }, entry: result.line.entry, focus: "natural", question: "Make it warmer." };
  const duplicate = { options: [line("natural", ["Good morning!"])], recommended: "natural" };
  replies.push(duplicate, duplicate);
  await assert.rejects(service.run("pi-line", tweak), /distinct wording for the selected option/);
  assert.equal(calls.length, 4);
  const initialFocus = promptData(calls[0]).reviewFocus;
  assert.equal(initialFocus.note, "Keep it warm.");
  assert.equal(initialFocus.concerns.length, 1);
  for (const call of calls.slice(1)) assert.deepEqual(promptData(call).reviewFocus, initialFocus);
  assert.deepEqual(promptData(calls[2]).otherWordings, morning.options.filter(option => option.label !== "natural").map(option => option.text));
  assert.deepEqual(promptData(calls[3]), promptData(calls[2]));
  assert.match(calls[3].prompt, /all three entries in otherWordings/);
  const token = result.line.options[1].token;
  assert.equal((await service.run("pi-validate", { ...request, selection: [token] })).candidate, "Morning there!");
  let current = result.line.options;
  for (const [index, focus] of optionLabels.entries()) {
    const changed = `Good morning to you ${index + 1}!`;
    replies.push({ options: [line(focus, [changed])], recommended: focus });
    const refined = await service.run("pi-line", { ...tweak, focus });
    assert.equal(promptData(calls.at(-1)).otherWordings.length, 3);
    assert.equal(refined.line.options[index].text, `"": ${changed}`);
    assert.notEqual(refined.line.options[index].token, current[index].token);
    assert.deepEqual(refined.line.options.filter(option => option.label !== focus), current.filter(option => option.label !== focus));
    current = refined.line.options;
  }
});

test("bounded repair restores two sections and the focused option schema", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const request = fx.request(split);
  replies.push({ changes: [] });
  const page = await service.run("pi-review", request);
  const entryRequest = { ...request, entry: page.rows[0].id };
  const options = [line("minimal", ["Let's go.", "It's late."]), line("natural", ["We should leave.", "It's getting late."]),
    line("shorter", ["Come on.", "It's late."]), line("looser", ["We'd better get moving.", "Look at the time."])];
  const collapsed = line("looser", ["We'd better get moving. Look at the time."]);
  replies.push({ options: [...options.slice(0, 3), collapsed], recommended: "looser" }, { options, recommended: "looser" });
  const result = await service.run("pi-line", entryRequest);
  assert.equal(calls.length, 3);
  assert.match(calls[1].prompt, /including looser, text must contain exactly 2 strings/);
  assert.match(calls[2].prompt, /The looser option returned 1 strings in text\. It requires exactly 2\./);
  assert.match(calls[2].prompt, /^The previous response failed validation/);
  assert.deepEqual(promptData(calls[2]), promptData(calls[1]));
  assert.equal(result.line.options[3].text, '"": We\'d better get moving.\n// Look at the time.');
  const tweak = { ...entryRequest, focus: "looser", question: "Add some urgency." };
  const malformed = [
    { options: [line("other-label", ["Hurry up.", "It's late."])], recommended: "other-label" },
    line("looser", ["Hurry up.", "It's late."]),
    { options: line("looser", ["Hurry up.", "It's late."]), recommended: "looser" },
  ];
  let good;
  for (const [index, reply] of malformed.entries()) {
    replies.push(reply, { options: [line("looser", ["Hurry up!", `We're running late${"!".repeat(index + 1)}`])], recommended: "looser" });
    const revised = await service.run("pi-line", tweak);
    assert.equal(calls.length, 3 + (index + 1) * 2);
    assert.match(calls.at(-1).prompt, /^The previous response failed validation/);
    assert.deepEqual(promptData(calls.at(-1)), promptData(calls.at(-2)));
    assert.deepEqual(revised.line.options.slice(0, 3), result.line.options.slice(0, 3));
    good = revised.line.options[3];
  }
  replies.push(...Array(2).fill({ options: [collapsed], recommended: "looser" }));
  await assert.rejects(service.run("pi-line", tweak), /distinct wording for the selected option/);
  assert.equal(calls.length, 11);
  assert.equal((await service.run("pi-validate", { ...request, selection: [good.token] })).candidate,
    "Hurry up!\n// We're running late!!!");
});

test("fresh wording retries the same scoped request and retains the last good set on failure", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const request = { ...fx.request("Morning", "fresh"), route: { ...route, provider: "openai", fastMode: true },
    reviewFocus: { note: "Preserve the greeting.", concerns: [] } };
  const first = wording(["Good morning", "Morning there", "Mornin'", "Well, good morning to you"]);
  const next = wording(["Morning to you", "A good morning", "Hey", "Well, hello there"], "looser");
  replies.push(first);
  const initial = await service.run("pi-review", request);
  const refresh = { ...request, fixFormat: true, route: { ...request.route, fastMode: false },
    reviewFocus: { note: "Unsubmitted note", concerns: ["stiff"] }, entry: initial.line.entry, freshSet: true };
  const crossLabelDuplicate = { ...next, options: next.options.map(option => option.label === "looser" ? { ...option, text: ["Good morning "] } : option) };
  replies.push(crossLabelDuplicate, next);
  const fresh = await service.run("pi-line", refresh);
  assert.equal(calls.length, 3);
  assert.equal(fresh.sessionId, initial.sessionId);
  assert.equal(fresh.line.recommended, "looser");
  assert.deepEqual(fresh.line.options.map(option => option.text), next.options.map(option => `"": ${option.text[0]}!`));
  assert.equal(fresh.fixFormat, false);
  const context = promptData(calls[1]);
  assert.deepEqual(promptData(calls[2]), context);
  assert.equal(calls[2].prompt.slice(calls[2].prompt.indexOf("\n") + 1), calls[1].prompt);
  assert.deepEqual(context.reviewFocus, promptData(calls[0]).reviewFocus);
  assert.deepEqual(context.priorOptions, first.options.map(({ label, text }) => ({ label, text })));
  assert.equal(context.freshSet, true);
  assert.equal(context.selected, "Morning");
  assert.deepEqual(context.entries[0].edit, ["Morning"]);
  assert.equal(context.entries[0].en, "Morning!");
  assert.equal(context.draft, undefined);
  const page = context.livePages[0];
  assert.equal(page.text.slice(page.selectionStart, page.selectionEnd), "Morning");
  for (const call of calls.slice(1)) {
    assert.deepEqual(call.route, request.route);
    assert.equal(call.fixFormat, false);
    assert.equal(path.basename(call.sessionFile), initial.sessionId);
    assert.ok(["jp.txt", "en.txt", "raws/002.png"].every(id => call.sources.some(source => source.id === id)));
    assert.match(call.prompt, /Work from the Japanese again/);
    assert.match(call.prompt, /Use draftContext to check continuity only/);
  }

  replies.push(next, next);
  await assert.rejects(service.run("pi-line", refresh), /could not produce a distinct new set/);
  assert.equal(calls.length, 5);
  replies.push(new Error("Fixture transport failed"));
  await assert.rejects(service.run("pi-line", refresh), /transport failed/);
  assert.equal(calls.length, 6);
  for (const call of calls.slice(3)) assert.deepEqual(promptData(call).priorOptions, next.options.map(({ label, text }) => ({ label, text })));
  const { start, end, candidate } = await service.run("pi-validate", { ...request, selection: [fresh.line.options[3].token] });
  assert.equal(text.slice(0, start) + candidate + text.slice(end), text.replace("Morning!", "Well, hello there!"));
  assert.equal(calls.length, 6);
});

test("refresh rejects stale text, linked TXT, rules and chapter bindings before generation", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  let link = fx;
  const service = createPiRefine(async () => link, path.join(fx.temp, "profile"), execute);
  const request = fx.request("Morning!");
  replies.push(morning);
  const result = await service.run("pi-review", request);
  const refresh = { ...request, freshSet: true, entry: result.line.entry };
  const replaced = text.replace("Morning!", "Good night!").replace("See you.", "Morning!");
  await assert.rejects(service.run("pi-locate", { ...request, currentText: replaced }), /context changed/);
  await assert.rejects(service.run("pi-line", { ...refresh, currentText: replaced }), /context changed/);
  const linkedTxt = path.join(fx.directory, "en.txt");
  const saved = await fs.readFile(linkedTxt);
  await fs.writeFile(linkedTxt, replaced);
  await assert.rejects(service.run("pi-line", refresh), /context changed/);
  await fs.writeFile(linkedTxt, saved);
  const rules = path.join(fx.directory, "AGENTS.md");
  await fs.writeFile(rules, "TypeR Pi: suggestions only");
  await assert.rejects(service.run("pi-line", refresh), /rules changed/);
  await assert.rejects(service.run("pi-locate", request), /rules changed/);
  await fs.unlink(rules);
  link = { ...fx, directory: path.join(fx.series, "Chapter 2") };
  await assert.rejects(service.run("pi-line", refresh), /changed/);
  assert.equal(calls.length, 1);
  link = fx;
  replies.push(async () => {
    await fs.writeFile(rules, "TypeR Pi: suggestions only");
    return wording(["Morning to you!", "A good morning!", "Hey!", "Well, hello there!"]);
  });
  await assert.rejects(service.run("pi-line", refresh), /rules changed/);
  assert.equal(calls.length, 2);
  await fs.unlink(rules);
  assert.equal((await service.run("pi-validate", { ...request, selection: [result.line.options[0].token] })).candidate, "Good morning!");
});

test("abort preserves completed tokens and ignores late progress, late replies and stale cancellation", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const request = fx.request("Morning!");
  replies.push(morning);
  const result = await service.run("pi-review", request);
  const next = wording(["Morning to you!", "A good morning!", "Hey!", "Well, hello there!"]);
  const first = { ...request, freshSet: true, entry: result.line.entry, generation: "first" };
  const started = Promise.withResolvers(), delayed = Promise.withResolvers();
  replies.push(options => { options.onProgress("Started"); started.resolve(options); return delayed.promise; });
  const progress = [];
  const running = service.run("pi-line", first, event => progress.push(event));
  const rejected = assert.rejects(running, /cancelled/);
  const options = await started.promise;
  assert.deepEqual(progress, [{ reviewId: request.reviewId, generation: "first", message: "Started" }]);
  await assert.rejects(service.run("pi-line", first), /changed/);
  await assert.rejects(service.run("pi-abort", { ...first, tab: "other-tab" }), /changed/);
  await service.run("pi-abort", first);
  assert.equal(options.signal.aborted, true);
  options.onProgress("Late progress");
  delayed.resolve(next);
  await rejected;
  assert.equal(progress.length, 1);
  const token = result.line.options[0].token;
  assert.equal((await service.run("pi-validate", { ...request, selection: [token] })).candidate, "Good morning!");

  const retryStarted = Promise.withResolvers(), retryReply = Promise.withResolvers();
  replies.push(options => { retryStarted.resolve(options); return retryReply.promise; });
  const retry = service.run("pi-line", { ...first, generation: "second" });
  const retryOptions = await retryStarted.promise;
  await service.run("pi-abort", first);
  assert.equal(retryOptions.signal.aborted, false);
  retryReply.resolve(next);
  assert.equal((await retry).line.options[0].text, '"": Morning to you!');
  assert.equal(calls.length, 3);
  await service.run("pi-cancel", request);
  await assert.rejects(service.run("pi-locate", request), /changed/);
});

test("failed replacements preserve the prior mode, active session and validation", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const request = { ...fx.request("(): All right."), reviewFocus: { concerns: ["voice"], note: "Current note" } };
  const first = wording(["Very well.", "Okay.", "Sure.", "Works for me."]);
  replies.push(first);
  const result = await service.run("pi-review", request);
  const selection = [result.line.options[0].token];
  const validated = await service.run("pi-validate", { ...request, selection });
  const changed = { ...request, fixFormat: true, route: { ...route, provider: "fixture-two" }, reviewFocus: { note: "New note" } };
  const failed = { options: wording(["(): Very well.", "(): Okay.", "(): Sure.", "(): Works for me."]).options.slice(0, 3), recommended: "natural" };
  replies.push(failed, failed);
  await assert.rejects(service.run("pi-review", changed), /four distinct/);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].sessionFile, null);
  assert.notEqual(path.basename(calls[2].sessionFile), result.sessionId);
  assert.equal((await service.run("pi-status", request)).id, result.sessionId);
  assert.deepEqual(await service.run("pi-locate", request), { start: request.start, end: request.end });
  await service.run("pi-applied", { ...request, applyId: validated.applyId });
  await service.run("pi-undone", { ...request, applyId: validated.applyId });

  const next = wording(["Fine then.", "Okay, then.", "Right.", "I can live with that."]);
  replies.push(next);
  const fresh = await service.run("pi-line", { ...request, entry: result.line.entry, freshSet: true });
  assert.equal(fresh.fixFormat, false);
  assert.equal(promptData(calls.at(-1)).reviewFocus.note, "Current note");
  await service.run("pi-new", request);
  await assert.rejects(service.run("pi-locate", request), /changed/);
});

test("chapter reset stays observable to old setups and reviews after a new session starts", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const create = () => createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const service = create();
  const oldReview = fx.request("Morning!", "old-review");
  const setup = { profile: oldReview.profile, source: "other-source", tab: "other-tab" };
  const emptySetupStatus = await service.run("pi-status", setup);
  assert.equal(emptySetupStatus.resetId, null);
  assert.equal(emptySetupStatus.id, null);
  await service.run("pi-new", setup);
  const resetSetupStatus = await service.run("pi-status", setup);
  assert.equal(resetSetupStatus.id, null);
  assert.ok(resetSetupStatus.resetId);

  replies.push(morning);
  const old = await service.run("pi-review", oldReview);
  const cachedReviewStatus = await service.run("pi-status", oldReview);
  const cachedSetupStatus = await service.run("pi-status", setup);
  assert.equal(cachedReviewStatus.resetId, resetSetupStatus.resetId);
  assert.equal(cachedSetupStatus.resetId, cachedReviewStatus.resetId);

  await service.run("pi-new", setup);
  const replacement = { ...fx.request("Morning!", "new-review"), ...setup };
  replies.push(morning);
  const fresh = await service.run("pi-review", replacement);
  const after = await service.run("pi-status", setup);
  assert.equal(after.id, fresh.sessionId);
  assert.notEqual(after.id, old.sessionId);
  assert.ok(after.resetId);
  assert.notEqual(after.resetId, cachedSetupStatus.resetId);
  assert.notEqual((await service.run("pi-status", oldReview)).resetId, cachedReviewStatus.resetId);
  await assert.rejects(service.run("pi-locate", oldReview), /changed/);
  await assert.rejects(service.run("pi-validate", { ...oldReview, selection: [old.line.options[0].token] }), /changed/);
  assert.deepEqual(await service.run("pi-locate", replacement), { start: replacement.start, end: replacement.end });
  assert.equal(calls.length, 2);

  replies.push({ options: [line("looser", ["Hello, bright and early!"])], recommended: "looser" });
  await service.run("pi-line", { ...replacement, entry: fresh.line.entry, focus: "looser", question: "Make it brighter." });
  assert.deepEqual(await service.run("pi-status", setup), after);
  replies.push(morning);
  const switched = await service.run("pi-review", { ...replacement, route: { ...route, provider: "fixture-two" } });
  const resumed = create();
  assert.deepEqual(await resumed.run("pi-status", setup), { provider: "fixture-two", id: switched.sessionId, resetId: after.resetId });
  assert.equal((await resumed.run("pi-status", { ...setup, profile: "other-profile" })).resetId, null);
  await fs.unlink(path.join(calls.at(-1).sessionDir, switched.sessionId));
  assert.deepEqual(await resumed.run("pi-status", setup), { provider: "fixture-two", id: null, resetId: after.resetId });
});

test("Windows session publication retries sharing errors and cleans up after abort or exhaustion", { skip: process.platform !== "win32" }, async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const request = fx.request("Morning!");
  replies.push(morning);
  const first = await service.run("pi-review", request);
  const state = path.join(calls[0].sessionDir, "active.json");
  const rename = fileSystem.renameSync;
  const oldIds = [];
  let attempts = 0, failures = ["EPERM", "EACCES", "EBUSY"], firstFailure, readers;
  t.mock.method(fileSystem, "renameSync", (temp, target) => {
    if (target !== state) return rename(temp, target);
    attempts++;
    const code = failures.shift();
    if (!code) return rename(temp, target);
    oldIds.push(JSON.parse(fileSystem.readFileSync(target, "utf8")).id);
    readers ??= Promise.allSettled(Array.from({ length: 32 }, () => service.run("pi-status", request)));
    firstFailure?.resolve();
    throw Object.assign(new Error(`Fixture sharing error ${code}`), { code });
  });

  replies.push(morning);
  const replacement = await service.run("pi-review", { ...request, route: { ...route, provider: "fixture-two" } });
  assert.equal(attempts, 4);
  assert.deepEqual(oldIds, Array(3).fill(first.sessionId));
  for (const read of await readers) {
    assert.equal(read.status, "fulfilled");
    assert.ok([first.sessionId, replacement.sessionId].includes(read.value.id));
  }
  assert.equal((await service.run("pi-status", request)).id, replacement.sessionId);
  await assert.rejects(fs.stat(state + ".tmp"), { code: "ENOENT" });

  attempts = 0;
  failures = ["EPERM"];
  firstFailure = Promise.withResolvers();
  replies.push(morning);
  const canceledRequest = { ...request, generation: "queued-publish" };
  const canceled = assert.rejects(service.run("pi-review", canceledRequest), /Pi review cancelled/);
  await firstFailure.promise;
  await service.run("pi-abort", canceledRequest);
  await canceled;
  assert.equal(attempts, 1);
  assert.equal((await service.run("pi-status", request)).id, replacement.sessionId);
  await assert.rejects(fs.stat(state + ".tmp"), { code: "ENOENT" });

  attempts = 0;
  failures = Array(7).fill("EPERM");
  await assert.rejects(service.run("pi-new", request), { code: "EPERM" });
  assert.equal(attempts, 6);
  assert.equal((await service.run("pi-status", request)).id, replacement.sessionId);
  assert.equal((await service.run("pi-validate", { ...request, selection: [replacement.line.options[0].token] })).candidate, "Good morning!");
  await assert.rejects(fs.stat(state + ".tmp"), { code: "ENOENT" });
});

test("page and line calls resume one session, apply exact scoped proposals, and record one batch", async t => {
  const fx = await fixture(t);
  await fs.writeFile(path.join(fx.root, "AGENTS.md"), "Review wording against the Japanese. ROOT ONE");
  const local = path.join(fx.directory, "AGENTS.md");
  await fs.writeFile(local, "CHAPTER ONE");
  const { execute, calls, replies } = transport();
  const link = async () => ({ directory: fx.directory, root: fx.root });
  const create = () => createPiRefine(link, path.join(fx.temp, "profile"), execute);
  let service = create();
  const request = { ...fx.request(`${split}\n(): All right.`), reviewFocus: { concerns: ["voice"], note: "He is uneasy." } };
  replies.push({ changes: [change("p1:1", ["Let's go.", "It's late."]), change("p1:2", ["Okay."])] });
  const page = await service.run("pi-review", request);
  assert.equal(page.multi, true);
  assert.equal(page.applyAllowed, true, "ordinary chapter rules permit the user to apply the draft");
  assert.equal(page.rows[0].recommendation.text, '"": Let\'s go.\n// It\'s late.');
  assert.equal(calls[0].sessionFile, null);
  assert(!calls[0].prompt.includes("ROOT ONE"));
  replies.push({ options: [line("minimal", ["Let's go.", "It is late."]), line("natural", ["We should go.", "It's late."]),
    line("shorter", ["Let's go.", "It's getting late."]), line("looser", ["We'd better get going.", "Look at the time."])], recommended: "shorter" });
  const result = await service.run("pi-line", { ...request, entry: "p1:1", selection: page.rows.map(item => item.recommendation.token) });
  assert.equal(result.sessionId, page.sessionId);
  assert.equal(JSON.parse(calls.at(-1).prompt.split("\n").at(-1)).reviewFocus.note, "He is uneasy.");
  assert.equal(result.line.options.length, 4);
  assert(result.line.options.some(option => option.text === page.rows[0].recommendation.text));
  const altered = text.replace("See you.", "See you later!");
  const selection = [result.line.options.find(item => item.label === "shorter").token, page.rows[1].recommendation.token];
  const staged = "Let's go.\n// It's getting late.\n(): Okay.";
  replies.push({ options: [line("minimal", ["Let's leave.", "It's late."]), line("natural", ["Time to go.", "It's getting late."]),
    line("shorter", ["Come on.", "It's late."]), line("looser", ["We should head out.", "Look at the time."])], recommended: "looser" });
  const fresh = await service.run("pi-line", { ...request, entry: "p1:1", selection, freshSet: true });
  assert(fresh.line.options.every(option => option.text !== page.rows[0].recommendation.text));
  assert.deepEqual(promptData(calls.at(-1)).draftContext, [["p1:1", `"": ${staged.split("\n").slice(0, 2).join("\n")}`], ["p1:2", "(): Okay."]]);
  assert.equal(promptData(calls.at(-1)).draft, undefined);
  replies.push(wording(["Fine then.", "Sounds fine.", "Sure.", "I can live with that."]),
    wording(["All good.", "Right, then.", "Yep.", "That works for me."]));
  await service.run("pi-line", { ...request, entry: "p1:2", selection });
  await service.run("pi-line", { ...request, entry: "p1:2", selection, freshSet: true });
  assert.equal((await service.run("pi-validate", { ...request, selection: page.rows.map(item => item.recommendation.token) })).candidate, "Let's go.\n// It's late.\n(): Okay.");
  await assert.rejects(service.run("pi-validate", { ...request, selection: ["forged"] }), /changed/);
  await assert.rejects(service.run("pi-validate", { ...request, selection, currentText: text.replace("All right.", "Sure.") }), /changed/);
  const range = await service.run("pi-validate", { ...request, selection, currentText: altered });
  assert.equal(range.candidate, staged);
  await service.run("pi-applied", { ...request, applyId: range.applyId });
  assert.equal(calls.at(-1).record.changes.length, 2);
  assert.equal(calls.at(-1).record.changes[0].before, '"": Let us go.\n// It is late.');
  assert.equal((await fs.readFile(path.join(fx.directory, "en.txt"), "utf8")).slice(0, 9), "\uFEFFPage 1\r\n");
  await service.run("pi-undone", { ...request, applyId: range.applyId });
  await fs.writeFile(local, "TypeR Pi: suggestions only\nCHAPTER TWO");
  await assert.rejects(service.run("pi-validate", { ...request, selection }), /rules changed/);
  const history = path.join(calls[0].sessionDir, page.sessionId);
  await fs.writeFile(history, JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text",
    text: JSON.stringify({ ...morning, options: morning.options.slice(0, 3) }) }] } }) + "\n");
  service.close();
  service = create();
  const single = fx.request("Morning!", "two");
  replies.push(morning);
  const restricted = await service.run("pi-review", single);
  assert.equal(restricted.applyAllowed, false);
  assert.deepEqual(restricted.line.options.map(option => option.label), optionLabels);
  assert.equal(restricted.sessionId, page.sessionId);
  assert.equal(calls.at(-1).sessionFile, history);
  assert.deepEqual(JSON.parse(calls.at(-1).prompt.split("\n").at(-1)).reviewFocus, { concerns: [], note: "" });
  await assert.rejects(service.run("pi-validate", { ...single, selection: [restricted.line.options[0].token] }), /rules changed/);
  await fs.unlink(local);
  replies.push(morning);
  const switched = await service.run("pi-review", { ...single, route: { ...route, provider: "second" } });
  assert.equal(switched.applyAllowed, true);
  assert.notEqual(switched.sessionId, page.sessionId);
  assert.equal(calls.at(-1).sources.filter(item => item.kind === "rule").length, 1);
  await service.run("pi-new", single);
  assert.equal((await service.run("pi-status", single)).id, null);
});

test("Refine rejects missing, misdirected or incomplete managed Pi installs before launch", async t => {
  const { temp } = await fixture(t);
  const home = path.join(temp, "agent");
  const current = path.join(home, "install", "current-version");
  const invalid = () => assert.rejects(discoverPi(home), /valid managed Pi installation/);
  await invalid();
  const pkg = path.join(home, "install", "releases", "1.10.0", "node_modules", "@earendil-works", "pi-coding-agent");
  const manifest = (version, name = "@earendil-works/pi-coding-agent") =>
    fs.writeFile(path.join(pkg, "package.json"), JSON.stringify({ name, version }));
  await fs.mkdir(path.join(pkg, "dist"), { recursive: true });
  await fs.writeFile(current, "1.10.0\n");
  await manifest("1.10.0");
  await invalid(); // Missing SDK entry point.
  const sdk = path.join(pkg, "dist", "index.js");
  await fs.mkdir(sdk);
  await invalid();
  await fs.rmdir(sdk);
  await fs.writeFile(sdk, "");
  await manifest("1.9.0");
  await invalid();
  await manifest("1.10.0", "another-package");
  await invalid();
  for (const version of ["../releases/1.10.0", "..\\releases\\1.10.0"]) {
    await fs.writeFile(current, version);
    await manifest(version);
    await invalid();
  }
});

test("Refine discovers managed Pi releases without a version allowlist", async t => {
  const { temp } = await fixture(t);
  const home = path.join(temp, "agent");
  for (const version of ["1.6.1", "1.7.0", "1.8.0", "1.9.0", "1.10.0", "1.11.2", "2.0.0-rc.1+build.3"]) {
    const pkg = path.join(home, "install", "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
    await fs.mkdir(path.join(pkg, "dist"), { recursive: true });
    await fs.writeFile(path.join(pkg, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version }));
    await fs.writeFile(path.join(pkg, "dist", "index.js"), "");
    await fs.writeFile(path.join(home, "install", "current-version"), version + "\n");
    assert.equal((await discoverPi(home)).version, version);
  }
});

test("Refine reports an incompatible SDK when loading models, before a review", async t => {
  const { temp } = await fixture(t);
  const sdk = path.join(temp, "index.mjs");
  await fs.writeFile(sdk, "export const ModelRuntime = {};");
  const installation = { version: "2.0.0", sdk, config: temp };
  await assert.rejects(runPi({ action: "catalog" }, { installation }), /Pi 2\.0\.0 .*SDK.*Refine/);
});

test("Fix format preserves structural choices initially and compares printable wording on refresh", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const request = { ...fx.request('"": Let us go.\n// It is late.'), fixFormat: true };
  const replacement = '"": Let us go.\n"": It is late.';
  replies.push({ replacement, reason: "Two separate balloons." });
  const result = await service.run("pi-review", request);
  assert.equal(calls[0].chapter, undefined);
  assert.ok(["jp.txt", "en.txt", "raws/003.png"].every(id => calls[0].sources.some(source => source.id === id)), calls[0].sources.map(source => source.id).join(", "));
  assert.ok(calls[0].prompt.includes("All right."));
  assert.equal(result.rows[0].original, text.slice(request.start, request.end));
  const selection = [result.rows[0].recommendation.token];
  const candidate = await service.run("pi-validate", { ...request, selection });
  assert.equal(candidate.candidate, replacement);
  const entry = { ...request, entry: result.rows[0].id, selection };
  const first = wording([replacement, '"": We should go.\n// It is late.', '"": Let’s go.\n// Late already.', '"": Time to go.\n"": Look at the time.']);
  replies.push(first);
  const initial = await service.run("pi-line", entry);
  assert.deepEqual(initial.line.options.map(option => option.text), first.options.map(option => option.text[0]));
  const refresh = { ...entry, fixFormat: false, freshSet: true };
  const next = wording(['"": Let’s get going.\n// It is late.', '"": We’d better leave. It’s late.', '"": Come on.\n// It’s late.', '"": Time to get moving.\n"": It’s gotten late.']);
  const repeatPrevious = wording(['"": Time to go. Look at the time.', ...next.options.slice(1).map(option => option.text[0])]);
  replies.push(repeatPrevious, next);
  const fresh = await service.run("pi-line", refresh);
  assert.equal(fresh.fixFormat, true);
  assert.equal(calls.length, 4);
  assert.deepEqual(promptData(calls[2]), promptData(calls[3]));
  assert.deepEqual(promptData(calls[3]).priorOptions, first.options.map(({ label, text }) => ({ label, text })));
  assert.deepEqual(promptData(calls[3]).draftContext, [[entry.entry, replacement]]);
  assert.equal(promptData(calls[3]).draft, undefined);
  assert.deepEqual(fresh.line.options.map(option => option.text), next.options.map(option => option.text[0]));

  const repeatOriginal = wording(['"": Let us\n// go. It is late.', '"": We need to leave.', '"": Gotta go.', '"": Let’s head out.']);
  const repeatWithin = wording(['"": It’s getting late. Let’s leave.', '(): It’s getting late.\n// Let’s leave.', '"": Gotta go.', '"": Let’s head out.']);
  replies.push(repeatOriginal, repeatWithin);
  await assert.rejects(service.run("pi-line", refresh), /could not produce a distinct new set/);
  assert.equal(calls.length, 6);
  const badFormat = wording(['// This cannot begin a tagged block.', '"": We need to leave.', '"": Gotta go.', '"": Let’s head out.']);
  replies.push(badFormat);
  await assert.rejects(service.run("pi-line", refresh), /complete nonempty tagged entries/);
  assert.equal(calls.length, 7);
  assert.equal((await service.run("pi-validate", { ...entry, selection })).candidate, replacement);
});

test("all 16 Review focus combinations reach one initial request in both modes, with and without a note", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const expected = {
    "stiff": "Check whether the English phrasing, rhythm, and clause order sound natural for this text type. Read dialogue and thoughts in character, and captions, titles, and signs as written text.",
    "confusing": "Check whether readers can follow who or what is meant and how the selection connects to nearby lines. Clarify only what the Japanese and scene make clear at this point.",
    "voice": "Check whether the English conveys the register and tone supported by the Japanese and scene. For speech or thought, consider relationship and mood. For other text, consider its function and audience.",
    "wordy": "Trim avoidable wording where it improves the read. Keep qualifiers, repetition, pauses, and other beats that carry meaning, emphasis, or comic timing."
};
  const ids = Object.keys(expected);
  const note = 'She says "fine".\nKeep her hesitation.';
  for (const fixFormat of [false, true]) {
    const prefix = fixFormat ? "(): " : "";
    for (let mask = 0; mask < 16; mask++) {
      const selected = ids.filter((id, index) => mask & (1 << index));
      for (const includeNote of [false, true]) {
        const reviewFocus = { concerns: [...selected].reverse().concat(selected, "unknown"), note: includeNote ? note : "   " };
        // Rerunning on the same card must use the newly submitted settings.
        const request = { ...fx.request("(): All right."), fixFormat, reviewFocus };
        replies.push(wording(["Very well.", "Okay.", "Sure.", "Works for me."].map(value => prefix + value)));
        const before = calls.length;
        const result = await service.run("pi-review", request);
        assert.equal(calls.length, before + 1);
        assert.deepEqual(JSON.parse(calls.at(-1).prompt.split("\n").at(-1)).reviewFocus, {
          concerns: selected.map(id => expected[id]), note: includeNote ? note : "",
        });
        assert.deepEqual(result.line.options.map(option => option.label), optionLabels);
      }
    }
  }
});

test("Page 20 review can read either raw when the Japanese header points to 021.png", async t => {
  const fx = await fixture(t);
  const passage = '"": No, it\'s not like that!';
  const english = Array.from({ length: 21 }, (_, i) => "Page " + (i + 1) + "\n" + (i === 19 ? passage : "")).join("\n");
  await fs.writeFile(path.join(fx.directory, "en.txt"), english);
  await fs.writeFile(path.join(fx.directory, "jp.txt"), '021.png:\n"": そんなことないよ！\n');
  for (const name of ["020.png", "021.png"]) await fs.writeFile(path.join(fx.directory, "raws", name), "Fixture raw");
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  for (const fixFormat of [false, true]) {
    const start = english.indexOf(passage);
    const request = { ...fx.request("Morning!", "page20-" + fixFormat), text: english, start, end: start + passage.length, fixFormat };
    const prefix = fixFormat ? '"": ' : '';
    replies.push(wording(["No, that's not it!", "Oh, no!", "No!", "You've got it all wrong!"].map(value => prefix + value), "minimal"));
    const result = await service.run("pi-review", request);
    assert.deepEqual(result.location.pages, [20]);
    assert.equal(result.multi, false);
    assert.deepEqual(result.line.options.map(option => option.label), optionLabels);
    const call = calls.at(-1);
    const ids = call.sources.map(source => source.id);
    for (const id of ["en.txt", "jp.txt", "raws/020.png", "raws/021.png"]) assert.ok(ids.includes(id), id);
    assert.equal(call.chapter, undefined);
    assert.equal(call.images, undefined);
    assert.ok(!call.prompt.includes("そんなことないよ！"));
  }
});
