const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createPiRefine } = require("../src/pi-refine");
const { discoverPi } = require("../src/pi-client");
const { mapPassage } = require("../src/refine-passage");
const { display, lineReply, makeReplacement, pageReply, reviewEntries } = require("../src/pi-review");

const text = 'Page 1\n"": Let us go.\n// It is late.\n(): All right.\nTL: Preserve this note.\n\nPage 2\n"": Morning!\n\nPage 3\n"": See you.\n';
const split = "Let us go.\n// It is late.";
const japanese = '001.png:\n"": 行こう。\n// 遅いよ。\n(): うん。\n\n002.png:\n"": おはよう！\n\n003.png:\n"": またね。\n';
const route = { provider: "fixture", model: "one", effort: "low" };
const line = (label, value, reason = "Matches the source.") => ({ label, text: value, reason });
const change = (id, value) => ({ id, text: value, reason: "Reads naturally." });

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
  const execute = async request => {
    calls.push(request);
    if (request.action === "record") return { recorded: true };
    const next = replies.shift();
    assert(next);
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

test("line replies require three distinct alternatives, and a focused reply retains the target label", async t => {
  const fx = await fixture(t);
  const passage = await mapPassage({ directory: fx.directory, ...fx.request("(): All right.") });
  const [entry] = reviewEntries(passage);
  assert.equal(display(entry), "(): All right.");
  const distinct = [line("minimal", ["Very well."]), line("natural", ["Okay."]), line("shorter", ["Sure."])];
  const parse = (options, recommended = "natural", focus, otherWordings) => lineReply(JSON.stringify({ options, recommended }), entry, passage, focus, otherWordings);
  const reply = parse(distinct);
  assert.deepEqual([...reply.options.keys()], ["minimal", "natural", "shorter"]);
  assert.equal(reply.recommended, "natural");
  for (const options of [[], distinct.slice(0, 1), distinct.slice(0, 2),
    [distinct[0], distinct[1], line("shorter", ["Okay."])],
    [distinct[0], distinct[1], line("shorter", ["All right."])],
    [distinct[0], distinct[1], line("Natural", ["Sure."])]]) {
    assert.throws(() => parse(options), /three distinct/);
  }
  const titleCase = lineReply(JSON.stringify({ options: [line("Minimal edit", ["Okay."])], recommended: "Minimal" }), entry, passage, "minimal");
  assert.equal(titleCase.options.get("minimal").label, "minimal");
  assert.equal(titleCase.recommended, "minimal");
  assert.throws(() => parse([line("natural", ['"": Okay.'])], "natural", "natural"), /invalid wording/);
  assert.throws(() => parse([line("shorter", ["Fine."])], "shorter", "natural"), /invalid option label/);
  assert.throws(() => parse([line("natural", ["Sure."])], "natural", "natural", [["Sure."]]), /distinct wording for the selected option/);
});

test("a line review retries once in the same chat and leaves prior options intact after a failed tweak", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => ({ directory: fx.directory, root: fx.root }), path.join(fx.temp, "profile"), execute);
  const request = { ...fx.request("Morning!"), reviewFocus: { concerns: ["confusing"], note: "Keep it warm." } };
  const three = { options: [line("minimal", ["Good morning!"]), line("natural", ["Morning there!"]), line("shorter", ["Mornin'!"])], recommended: "minimal" };
  replies.push({ ...three, options: three.options.map(({ label, text }) => ({ label, text })) }, three);
  const result = await service.run("pi-review", request);
  assert.equal(result.line.options.length, 3);
  assert.equal(calls.length, 2);
  assert.match(calls[0].prompt, /exactly three distinct alternatives.*even if the original already works/);
  assert.match(calls[1].prompt, /Retry the last request/);
  assert.equal(path.basename(calls[1].sessionFile), result.sessionId);
  const tweak = { ...request, reviewFocus: { concerns: ["wordy"], note: "Unsubmitted controls." }, entry: result.line.entry, focus: "natural", question: "Make it warmer." };
  const duplicate = { options: [line("natural", ["Good morning!"])], recommended: "natural" };
  replies.push(duplicate, duplicate);
  await assert.rejects(service.run("pi-line", tweak), /distinct wording for the selected option/);
  assert.equal(calls.length, 4);
  const initialFocus = JSON.parse(calls[0].prompt.split("\n").at(-1)).reviewFocus;
  assert.equal(initialFocus.note, "Keep it warm.");
  assert.equal(initialFocus.concerns.length, 1);
  for (const call of calls.slice(1)) assert.deepEqual(JSON.parse(call.prompt.split("\n").at(-1)).reviewFocus, initialFocus);
  assert.deepEqual(JSON.parse(calls[2].prompt.split("\n").at(-1)).otherWordings, [["Good morning!"], ["Mornin'!"]]);
  const token = result.line.options[1].token;
  assert.equal((await service.run("pi-validate", { ...request, selection: [token] })).candidate, "Morning there!");
  replies.push({ options: [line("natural", ["A very good morning!"])], recommended: "natural" });
  const refined = await service.run("pi-line", tweak);
  assert.deepEqual(refined.line.options.map(({ text }) => text), ['"": Good morning!', '"": A very good morning!', '"": Mornin\'!']);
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
    line("shorter", ["Let's go.", "It's getting late."])], recommended: "shorter" });
  const result = await service.run("pi-line", { ...request, entry: "p1:1", selection: page.rows.map(item => item.recommendation.token) });
  assert.equal(result.sessionId, page.sessionId);
  assert.equal(JSON.parse(calls.at(-1).prompt.split("\n").at(-1)).reviewFocus.note, "He is uneasy.");
  assert.equal(result.line.options.length, 3);
  assert(result.line.options.some(option => option.text === page.rows[0].recommendation.text));
  const altered = text.replace("See you.", "See you later!");
  const selection = [result.line.options.find(item => item.label === "shorter").token, page.rows[1].recommendation.token];
  await assert.rejects(service.run("pi-validate", { ...request, selection: ["forged"] }), /changed/);
  await assert.rejects(service.run("pi-validate", { ...request, selection, currentText: text.replace("All right.", "Sure.") }), /changed/);
  const range = await service.run("pi-validate", { ...request, selection, currentText: altered });
  assert.equal(range.candidate, "Let's go.\n// It's getting late.\n(): Okay.");
  await service.run("pi-applied", { ...request, applyId: range.applyId });
  assert.equal(calls.at(-1).record.changes.length, 2);
  assert.equal(calls.at(-1).record.changes[0].before, '"": Let us go.\n// It is late.');
  assert.equal((await fs.readFile(path.join(fx.directory, "en.txt"), "utf8")).slice(0, 9), "\uFEFFPage 1\r\n");
  await service.run("pi-undone", { ...request, applyId: range.applyId });
  await fs.writeFile(local, "TypeR Pi: suggestions only\nCHAPTER TWO");
  await assert.rejects(service.run("pi-validate", { ...request, selection }), /rules changed/);
  service.close();
  service = create();
  const single = fx.request("Morning!", "two");
  const morning = { options: [line("minimal", ["Good morning!"]), line("natural", ["Morning there!"]), line("shorter", ["Mornin'!"])], recommended: "natural" };
  replies.push(morning);
  const restricted = await service.run("pi-review", single);
  assert.equal(restricted.applyAllowed, false);
  assert.equal(restricted.sessionId, page.sessionId);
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

test("a missing or incompatible managed Pi install is reported before launch", async t => {
  const { temp } = await fixture(t);
  const home = path.join(temp, "agent");
  await assert.rejects(discoverPi(home), /Pi 1\.6\.x or 1\.7\.x/);
  await fs.mkdir(path.join(home, "install"), { recursive: true });
  await fs.writeFile(path.join(home, "install", "current-version"), "0.9.0\n");
  await assert.rejects(discoverPi(home), /Pi 1\.6\.x or 1\.7\.x/);
  for (const version of ["1.6.1", "1.7.0"]) {
    const pkg = path.join(home, "install", "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
    await fs.mkdir(path.join(pkg, "dist"), { recursive: true });
    await fs.writeFile(path.join(pkg, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version }));
    await fs.writeFile(path.join(pkg, "dist", "index.js"), "");
    await fs.writeFile(path.join(home, "install", "current-version"), version + "\n");
    assert.equal((await discoverPi(home)).version, version);
  }
});

test("Fix format previews and applies a whole selected block with chapter files available on demand", async t => {
  const fx = await fixture(t);
  const { execute, calls, replies } = transport();
  const service = createPiRefine(async () => fx, path.join(fx.temp, "profile"), execute);
  const request = { ...fx.request('"": Let us go.\n// It is late.'), fixFormat: true };
  const replacement = '"": Let’s go.\n"": It’s late.';
  replies.push({ replacement, reason: "Two separate balloons." });
  const result = await service.run("pi-review", request);
  assert.equal(calls[0].chapter, undefined);
  assert.ok(["jp.txt", "en.txt", "raws/003.png"].every(id => calls[0].sources.some(source => source.id === id)), calls[0].sources.map(source => source.id).join(", "));
  assert.ok(calls[0].prompt.includes("All right."));
  assert.equal(result.rows[0].original, text.slice(request.start, request.end));
  const candidate = await service.run("pi-validate", { ...request, selection: [result.rows[0].recommendation.token] });
  assert.equal(candidate.candidate, replacement);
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
        replies.push({ options: [line("minimal", [prefix + "Very well."]), line("natural", [prefix + "Okay."]),
          line("shorter", [prefix + "Sure."])], recommended: "natural" });
        const before = calls.length;
        const result = await service.run("pi-review", request);
        assert.equal(calls.length, before + 1);
        assert.deepEqual(JSON.parse(calls.at(-1).prompt.split("\n").at(-1)).reviewFocus, {
          concerns: selected.map(id => expected[id]), note: includeNote ? note : "",
        });
        assert.deepEqual(result.line.options.map(option => option.label), ["minimal", "natural", "shorter"]);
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
    replies.push({ options: [line("minimal", [prefix + "No, that's not it!"]), line("natural", [prefix + "Oh, no!"]),
      line("shorter", [prefix + "No!"])], recommended: "minimal" });
    const result = await service.run("pi-review", request);
    assert.deepEqual(result.location.pages, [20]);
    assert.equal(result.multi, false);
    assert.deepEqual(result.line.options.map(option => option.label), ["minimal", "natural", "shorter"]);
    const call = calls.at(-1);
    const ids = call.sources.map(source => source.id);
    for (const id of ["en.txt", "jp.txt", "raws/020.png", "raws/021.png"]) assert.ok(ids.includes(id), id);
    assert.equal(call.chapter, undefined);
    assert.equal(call.images, undefined);
    assert.ok(!call.prompt.includes("そんなことないよ！"));
  }
});
