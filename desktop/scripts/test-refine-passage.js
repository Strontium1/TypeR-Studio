"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { mapPassage, remapPassage, preserveSelectedMarkers, validateReplacement } = require("../src/refine-passage");
const { promptFor } = require("../src/refine-review");

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "typer-refine-"));
  await fs.mkdir(path.join(directory, "raws"));
  await fs.writeFile(path.join(directory, "raws", "001a.png"), "fixture");
  await fs.writeFile(path.join(directory, "raws", "002.png"), "fixture");
  await fs.writeFile(path.join(directory, "jp.txt"), "\uFEFF001a.png:\n日本語一\n日本語二\n// 続き\n\n002.png:\n日本語三\n");
  return directory;
}

(async () => {
  const directory = await fixture();
  try {
    const en = 'Page 1\n"": Same words here.\n"": Same words here.\n// More words here.\n\nPage 2\n(): Third entry.\n';
    await fs.writeFile(path.join(directory, "en.txt"), "\uFEFF" + en);
    const start = en.lastIndexOf("Same words") + 5;
    const mapped = await mapPassage({ directory, text: en, start, end: start + 5 });
    assert.equal(mapped.selected, "words");
    assert.equal(mapped.context.entries[0].entry, 2, "duplicate lines map by exact range, not text search");
    assert.equal(mapped.context.entries[0].japanese, "日本語二\n続き");
    assert.deepEqual(mapped.context.entries[0].sectionIndexes, [1]);
    assert.equal(mapped.context.entries[0].editableOffsets[0].start, start);
    assert.ok(mapped.context.contextEntries.some(item => item.entry === 2 && item.english.includes("More words here.")), "Partially selected entries retain their context");
    assert.equal(mapped.images[0].toLowerCase(), path.resolve(directory, "raws", "001a.png").toLowerCase());

    const cross = await mapPassage({ directory, text: en, start: en.lastIndexOf("here."), end: en.indexOf("Third") + 3 });
    assert.equal(cross.context.entries.length, 2);
    assert.equal(cross.images.length, 2);

    assert.equal(validateReplacement(mapped, "same words"), true);
    assert.throws(() => validateReplacement(mapped, ""));
    const wholeLine = await mapPassage({ directory, text: en, start: en.indexOf('"": Same'), end: en.indexOf("\n", en.indexOf('"": Same')) });
    assert.ok(!wholeLine.context.contextEntries.some(item => item.entry === 1), "A fully selected entry is not duplicated in the context");
    assert.equal(preserveSelectedMarkers(wholeLine, "Different words."), '"": Different words.');
    assert.equal(validateReplacement(wholeLine, preserveSelectedMarkers(wholeLine, "Different words.")), true);
    assert.throws(() => validateReplacement(wholeLine, preserveSelectedMarkers(wholeLine, "OT: injected tag")), /tag/);
    const secondEntry = en.indexOf("Same words", en.indexOf("Same words") + 1);
    const multiStart = en.indexOf("here.", secondEntry);
    const multiEnd = en.lastIndexOf("words") + "words".length;
    const multiline = await mapPassage({ directory, text: en, start: multiStart, end: multiEnd });
    assert.equal(multiline.selected, "here.\n// More words");
    assert.equal(validateReplacement(multiline, "again.\n// Revised words"), true);
    assert.equal(preserveSelectedMarkers(multiline, "again.\nRevised words"), "again.\n// Revised words");
    assert.equal(preserveSelectedMarkers(multiline, "again.\n// Revised words"), "again.\n// Revised words");
    assert.throws(() => validateReplacement(multiline, "again.\n// Revised words\n"), /line count/);
    const shifted = en.replace("Page 1\n", "Page 1\n# An unrelated note\n");
    const relocated = await remapPassage(mapped, { directory, text: shifted });
    assert.equal(relocated.context.entries[0].entry, 2);
    assert.equal(relocated.context.range.start, shifted.lastIndexOf("Same words") + 5);
    const prompt = passage => promptFor({ directory, passage, instructions: [], reviewId: "fixture" });
    assert.deepEqual(prompt(relocated), prompt(mapped), "Remapping does not add local anchors or unrelated text to the prompt");
    await assert.rejects(remapPassage(mapped, { directory, text: en.replace("here.\n//", "again.\n//") }), /reviewed lines/);
    const changedMarker = en.replace('"": Same words here.\n//', '"":  Same words here.\n//');
    await assert.rejects(remapPassage(mapped, { directory, text: changedMarker }), /reviewed lines/);
    const changedContext = en.replace("Same words here.", "A changed neighbouring line.");
    await assert.rejects(remapPassage(mapped, { directory, text: changedContext }), /context changed/);
    const pageTwo = await mapPassage({ directory, text: en, start: en.indexOf("Third"), end: en.indexOf("Third") + 5 });
    const autosaved = en.replace("More words here.", "A longer unrelated line.");
    await fs.writeFile(path.join(directory, "en.txt"), autosaved);
    assert.equal((await remapPassage(pageTwo, { directory, text: autosaved })).context.range.start, autosaved.indexOf("Third"));
    await fs.writeFile(path.join(directory, "en.txt"), autosaved.replace("Third entry.", "Another entry."));
    await assert.rejects(remapPassage(pageTwo, { directory, text: autosaved }), /reviewed lines/);
    await fs.writeFile(path.join(directory, "en.txt"), "\uFEFF" + en);
    const edited = en.replace("More words here.", "Different words here.");
    const later = edited.indexOf("Third");
    assert.equal((await mapPassage({ directory, text: edited, baseline: en, start: later, end: later + 5 })).selected, "Third");
    const withNote = en.replace("\n\nPage 2", "\n# Check timing\nQC: Pending detail\n\nPage 2");
    const noteCross = await mapPassage({ directory, text: withNote, start: withNote.indexOf("More words"), end: withNote.indexOf("Third") + 5 });
    assert.equal(validateReplacement(noteCross, noteCross.selected.replace("Third", "Last")), true);
    assert.throws(() => validateReplacement(noteCross, noteCross.selected.replace("Pending detail", "Discarded")), /note/);
    const changedNote = preserveSelectedMarkers(noteCross, noteCross.selected.replace("Pending detail", "Discarded"));
    assert.throws(() => validateReplacement(noteCross, changedNote), /note/);
    assert.throws(() => validateReplacement(multiline, "again.\n//\rwrong"));
    await assert.rejects(mapPassage({ directory, text: en, start, end: start + 5, sourceName: "../en.txt" }), /filename/);

    // A pasted script is accepted when the expected English file is absent.
    await fs.unlink(path.join(directory, "en.txt"));
    await fs.writeFile(path.join(directory, "jp.txt"), "001a.png:\n日本語一\n日本語二\n\n002.png:\n日本語三\n");
    const pasted = 'Page 1\n"": Same words here.\n"": Again.\n\nPage 2\n(): Fine.\n';
    const fromPaste = await mapPassage({ directory, text: pasted, start: pasted.indexOf("Again"), end: pasted.indexOf("Again") + 5, sourceName: null, baseline: null });
    assert.equal(fromPaste.selected, "Again");

    // Count drift must fail closed instead of pairing the following balloon.
    await fs.writeFile(path.join(directory, "en.txt"), 'Page 1\n"": One.\n\nPage 2\n(): Fine.\n');
    await assert.rejects(mapPassage({ directory, text: pasted, start: pasted.indexOf("Again"), end: pasted.indexOf("Again") + 5 }), /structure differs/);
    const sameShape = 'Page 1\n"": First body.\n"": Second body.\n"": Third body.\n\nPage 2\n(): Final body.\n';
    const reordered = 'Page 1\n"": Second body.\n"": First body.\n"": Third body.\n\nPage 2\n(): Final body.\n';
    await fs.writeFile(path.join(directory, "en.txt"), reordered);
    await assert.rejects(mapPassage({ directory, text: reordered, start: reordered.indexOf("Second body"), end: reordered.indexOf("Second body") + 6, baseline: sameShape }), /reordered/);
    await fs.writeFile(path.join(directory, "en.txt"), pasted);
    await fs.writeFile(path.join(directory, "jp.txt"), "001a.png:\n日本語一\n\n002.png:\n日本語三\n");
    await assert.rejects(mapPassage({ directory, text: pasted, start: pasted.indexOf("Again"), end: pasted.indexOf("Again") + 5 }), /mapping is ambiguous/);
    await fs.writeFile(path.join(directory, "jp.txt"), "001a.png:\n日本語一\n日本語二\n\n002.png:\n日本語三\n");
    await new Promise(resolve => setTimeout(resolve, 5));
    await fs.appendFile(path.join(directory, "jp.txt"), " ");
    assert.throws(() => validateReplacement(fromPaste, "changed wording"), /source changed during review/);
    await fs.writeFile(path.join(directory, "jp.txt"), "001a.png:\n日本語一\n日本語二\n\n002.png:\n日本語三\n");
    await fs.unlink(path.join(directory, "raws", "001a.png"));
    await assert.rejects(mapPassage({ directory, text: pasted, start: pasted.indexOf("Again"), end: pasted.indexOf("Again") + 5 }), /Raw image is missing/);
    console.log("refine-passage mapping and validation checks passed");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
