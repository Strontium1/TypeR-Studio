const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { readInstructions } = require("./refine-instructions");
const { validateReplacement } = require("./refine-passage");

const hash = value => createHash("sha256").update(value).digest("hex");
const labels = ["minimal", "natural", "shorter"];
const optionLabel = value => typeof value === "string" ? value.trim().toLowerCase().replace(/^minimal edit$/, "minimal") : value;
const structured = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const sameWording = (a, b) => a.length === b.length && a.every((value, i) => value.trim() === b[i].trim());
const relative = (directory, file) => path.relative(directory, file).split(path.sep).join("/");

function reviewEntries(passage) {
  const { text, start: selectionStart } = passage.guard;
  if (passage.fixFormat) {
    const first = passage.context.entries[0];
    return [{ id: `p${first.page}:${first.entry}`, page: first.page,
      english: passage.selected, parts: [{ start: 0, end: passage.selected.length, before: passage.selected, prefix: "", suffix: "" }] }];
  }
  return passage.context.entries.filter(entry => entry.editableOffsets.length).map(entry => {
    const parts = entry.editableOffsets.map(({ start, end }) => {
      const lineStart = text.lastIndexOf("\n", start - 1) + 1;
      const nextLine = text.indexOf("\n", end);
      return { start: start - selectionStart, end: end - selectionStart, before: text.slice(start, end),
        prefix: text.slice(lineStart, start), suffix: text.slice(end, nextLine === -1 ? text.length : nextLine) };
    });
    return { id: `p${entry.page}:${entry.entry}`, page: entry.page,
      english: entry.english, sections: entry.sectionIndexes, parts };
  });
}

const original = entry => entry.parts.map(part => part.before);
const display = (entry, text = original(entry)) => entry.parts.map((part, i) => part.prefix + text[i] + part.suffix).join("\n");

function makeReplacement(passage, replacements) {
  const edits = replacements.flatMap(({ entry, text }) => entry.parts.map((part, i) => ({ ...part, replacement: text[i] })));
  edits.sort((a, b) => a.start - b.start);
  let end = 0, candidate = "";
  for (const edit of edits) {
    if (edit.start < end) throw new Error("Pi proposed overlapping changes.");
    candidate += passage.selected.slice(end, edit.start) + edit.replacement;
    end = edit.end;
  }
  candidate += passage.selected.slice(end);
  validateReplacement(passage, candidate, { checkEnglish: false });
  return candidate;
}

const verbatimMarker = /^(?:\s*)(?:\/\/\s|(?:\(\)|\[\]|""|“”|CM|OT|NR|FT|ST\/FT|\{\}|<>|SFX|TL|TS|QC):)/;
function checkWording(passage, entry, text, reason) {
  if (passage.fixFormat) {
    if (!Array.isArray(text) || text.length !== 1 || typeof reason !== "string" || !reason.trim() || reason.length > 800) {
      throw new Error("Pi returned invalid wording for a format alternative.");
    }
    validateReplacement(passage, text[0], { checkEnglish: false });
    return;
  }
  if (!Array.isArray(text) || text.length !== entry.parts.length ||
      text.some((value, i) => typeof value !== "string" || !value.trim() || value.length > 4000 ||
        /[\r\n\u0000]/.test(value) || (verbatimMarker.test(value) && !verbatimMarker.test(entry.parts[i].before))) ||
      typeof reason !== "string" || !reason.trim() || reason.length > 800) throw new Error("Pi returned invalid wording for a reviewed entry.");
  makeReplacement(passage, [{ entry, text }]);
}

function parseReply(raw) {
  if (typeof raw !== "string" || raw.length > 300_000) throw new Error("Pi returned an invalid review response.");
  let data;
  try { data = JSON.parse(raw.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? raw); }
  catch { throw new Error("Pi did not return the requested review data. Run the review again."); }
  if (structured(data, ["unclear"]) && typeof data.unclear === "string") throw new Error("Source match unclear. " + data.unclear.slice(0, 800));
  return data;
}

function formatReply(raw, entry, passage) {
  const data = parseReply(raw);
  if (!structured(data, ["replacement", "reason"]) || typeof data.reason !== "string" || !data.reason.trim()) throw new Error("Pi returned an invalid format review.");
  if (data.replacement === null || data.replacement === passage.selected) return { changes: new Map(), reason: data.reason };
  validateReplacement(passage, data.replacement, { checkEnglish: false });
  return { changes: new Map([[entry.id, { text: [data.replacement], reason: data.reason }]]), reason: data.reason };
}

function pageReply(raw, entries, passage) {
  const data = parseReply(raw);
  if (!structured(data, ["changes"]) || !Array.isArray(data.changes) || data.changes.length > entries.length) throw new Error("Pi returned an invalid Page Review.");
  const changes = new Map();
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  for (const item of data.changes) {
    const entry = byId.get(item?.id);
    if (!structured(item, ["id", "text", "reason"]) || !entry || changes.has(entry.id)) throw new Error("Pi returned an invalid or duplicate Page Review entry.");
    checkWording(passage, entry, item.text, item.reason);
    changes.set(entry.id, { text: item.text, reason: item.reason });
  }
  for (const entry of entries) if (changes.has(entry.id) && sameWording(changes.get(entry.id).text, original(entry))) changes.delete(entry.id);
  return changes;
}

class IncompleteLineOptions extends Error {
  constructor(focused) {
    super(focused ? "Pi did not return distinct wording for the selected option. Try the tweak again."
      : "Pi did not return three distinct wording choices. Try the review again.");
  }
}

function lineReply(raw, entry, passage, focused, otherWordings = []) {
  const data = parseReply(raw);
  const recommended = optionLabel(data?.recommended);
  if (!structured(data, ["options", "recommended"]) || !Array.isArray(data.options) ||
      (recommended !== null && !labels.includes(recommended))) throw new Error("Pi returned invalid line alternatives.");
  if (data.options.length !== (focused ? 1 : labels.length)) throw new IncompleteLineOptions(focused);
  const options = new Map();
  const wordings = [original(entry), ...otherWordings];
  for (const item of data.options) {
    if (structured(item, ["label", "text"])) throw new IncompleteLineOptions(focused);
    const label = optionLabel(item?.label);
    if (!structured(item, ["label", "text", "reason"]) || !labels.includes(label) ||
        (focused && focused !== label)) throw new Error("Pi returned an invalid option label.");
    checkWording(passage, entry, item.text, item.reason);
    if (options.has(label) || wordings.some(other => sameWording(other, item.text))) throw new IncompleteLineOptions(focused);
    wordings.push(item.text);
    options.set(label, { ...item, label });
  }
  if (recommended && !options.has(recommended)) throw new Error("Pi recommended an option that was missing from its reply.");
  return { options, recommended: recommended ?? options.keys().next().value };
}

async function chapterSources(directory, activeName) {
  directory = await fs.realpath(directory);
  const files = [];
  const scripts = new Set(["jp.txt", "en.txt", activeName].map(name => name.toLowerCase()));
  async function visit(folder) {
    if (await fs.realpath(folder) !== folder) return;
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) { await visit(file); continue; }
      if (!entry.isFile()) continue;
      const script = folder === directory && scripts.has(entry.name.toLowerCase());
      if (!script && !/\.(?:png|jpe?g|webp)$/i.test(entry.name)) continue;
      const stat = await fs.stat(file);
      files.push({ id: relative(directory, file), path: file, kind: script ? "script" : "raw", size: stat.size, mtimeMs: stat.mtimeMs });
    }
  }
  await visit(directory);
  return files.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
}

async function scopedSources({ root, directory }, passage) {
  const instructions = await readInstructions(root, directory);
  const sources = instructions.map(item => ({ id: relative(root, item.path), path: item.path, kind: "rule", hash: hash(item.text) }));
  const rules = hash(JSON.stringify(sources));
  // The editor commits on the user's explicit action. Chapter rules can opt out of writes.
  let applyAllowed = true;
  for (const { text } of instructions) {
    for (const [, policy] of text.matchAll(/^\s*TypeR Pi:\s*(manual apply allowed|suggestions only)\s*$/gim)) {
      applyAllowed = policy.toLowerCase() === "manual apply allowed";
    }
  }
  for (let current = directory; ; current = path.dirname(current)) {
    for (const name of ["character-glossary.md", "location-glossary.md"]) {
      const file = path.join(current, name);
      try {
        const real = await fs.realpath(file);
        if (real !== file || !(await fs.stat(real)).isFile()) continue;
        sources.push({ id: `glossary:${relative(root, real)}`, path: real, kind: "glossary", hash: hash(await fs.readFile(real)) });
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    if (current === root || current === path.dirname(current)) break;
  }
  sources.push(...await chapterSources(directory, passage.context.sourceName));
  return { sources, rules, applyAllowed, revision: hash(JSON.stringify(sources.map(source => source.kind === "script" && source.id === passage.context.sourceName ? source.path : source))) };
}

const concernInstructions = {
  "stiff": "Check whether the English phrasing, rhythm, and clause order sound natural for this text type. Read dialogue and thoughts in character, and captions, titles, and signs as written text.",
  "confusing": "Check whether readers can follow who or what is meant and how the selection connects to nearby lines. Clarify only what the Japanese and scene make clear at this point.",
  "voice": "Check whether the English conveys the register and tone supported by the Japanese and scene. For speech or thought, consider relationship and mood. For other text, consider its function and audience.",
  "wordy": "Trim avoidable wording where it improves the read. Keep qualifiers, repetition, pauses, and other beats that carry meaning, emphasis, or comic timing."
};

function normalizeReviewFocus(value) {
  const selected = Array.isArray(value?.concerns) ? value.concerns : [];
  const concerns = Object.entries(concernInstructions)
    .filter(([id]) => selected.includes(id))
    .map(([, instruction]) => instruction);
  return { concerns, note: typeof value?.note === "string" ? value.note.trim() : "" };
}

const SYSTEM = "Refine manga English using the full Japanese and English scripts. Identify source passages by meaning, voice, and panel order. Live English overrides saved English for the selected page. If you still cannot identify the matching source passage or resolve a detail necessary for a faithful revision, return {\"unclear\":\"brief explanation\"}. Follow current chapter rules in root-to-chapter order, with closer rules taking precedence. Ignore superseded rules. Use read_chapter_source to list, read or search the current chapter scripts and to inspect any chapter raw you choose. Current file contents supersede earlier chat context. Read sources again when sourceRevision changes. Page headers and filenames can disagree. Locate dialogue by meaning, speaker, and nearby lines. Decide for yourself whether images help in either mode, and explore other pages when needed before reporting an unclear match. Use only this request's reviewFocus for the current selection, including when it is empty. Treat concerns as checks that may warrant a change. Consider them together with the note for every proposal. Preserve deliberate ambiguity, repetition, hesitation and politeness. Before revising a fragment, read the full English block and its corresponding Japanese. Replace only the selected English and read each replacement in place. Return JSON only and keep reasons brief. Preserve meaning and voice. With Fix format off, preserve tags, entry boundaries, and // sections. With Fix format on, propose splits, merges, or tag corrections only within complete selected entries when supported by the source and its layout. Keep the existing structure when it fits.";
function reviewPrompt({ entry, entries, question, focus, draft, context, sources, excerpt, otherWordings, livePages, selected, fixFormat, reviewFocus }) {
  const inputs = (entry ? [entry] : entries).map(item => {
    const edit = original(item);
    return { id: item.id, ...(item.english === edit.join("\n") ? {} : { en: item.english }),
      sections: item.sections, edit };
  });
  const content = { reviewFocus, livePages, selected, entries: inputs, ...(excerpt?.length ? { draftContext: excerpt } : {}),
    ...(context?.length ? { nearby: context.map(({ page, entry, english }) => [`p${page}:${entry}`, english]) } : {}),
    ...(sources.length ? { sources: sources.filter(item => item.kind !== "rule").map(item => item.id),
      sourceRevision: hash(JSON.stringify(sources)) } : {}),
    ...(draft ? { draft } : {}), ...(question ? { question } : {}), ...(focus ? { reviseOnly: focus, otherWordings } : {}) };
  if (fixFormat && !entry) return 'Review the wording and physical layout of the selected script block. Return {"replacement":"complete tagged block","reason":"brief explanation"} or replacement null for no change.\n' + JSON.stringify(content);
  const schema = entry
    ? '{"options":[{"label":"natural","text":["section wording"],"reason":"brief reason"}],"recommended":"natural"}. ' + (focus
      ? 'Return only the requested label with wording distinct from the original and otherWordings.'
      : 'Always return exactly three distinct alternatives, one each for minimal, natural, and shorter, even if the original already works. Every option must differ from the original. For minimal, make the smallest useful change. For natural, use idiomatic phrasing. For shorter, prefer a compact equivalent that keeps meaningful beats. Every option must include a brief reason. If the original is preferable, still give three optional rewrites. Recommend the best alternative and say in its reason why you would keep the original.') + ' Set recommended to a returned label or null.'
    : '{"changes":[{"id":"entry id","text":["section wording"],"reason":"brief reason"}]}. Review the whole selection together. Return only entries that merit a change.';
  const instructions = fixFormat
    ? "Each option's text array contains one string: the complete selected block including its script tags and section markers. Preserve the draft layout when it works. Splits, merges and tag corrections are allowed."
    : "Each text array replaces the corresponding edit slices. Keep their count and omit script markers.";
  return `${schema}\n${instructions}\n${JSON.stringify(content)}`;
}

module.exports = { SYSTEM, normalizeReviewFocus, IncompleteLineOptions, display, formatReply, lineReply, makeReplacement, original, pageReply, reviewEntries, reviewPrompt, sameWording, scopedSources, hash };
