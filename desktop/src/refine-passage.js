"use strict";

const fs = require("node:fs/promises");
const { statSync } = require("node:fs");
const path = require("node:path");

// These scripts are line-oriented. Keep offsets in the caller's UTF-16 string
// coordinate system (the same one used by textarea selectionStart/selectionEnd).
const HEADER = /^(?:Page\s+(\d+)\s*|([^:]+?\.(?:png|jpe?g|webp))\s*:)[ \t]*$/i;
const TAG = /^(""|“”|\[\]|\(\)|CM|OT|NR|FT|ST\/FT|\{\}|<>|SFX)(?::[ \t]*|[ \t]+)/;
const NOTE = /^(?:#|TL:|TS:|QC:|TL\/N:|TL\/PR:|PR\/N:|Title\s*=|\|)/i;
const CONTINUATION = /^\/\/(?:[ \t]+|$)/;

function parsePages(text, japanese = false) {
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  const lines = [];
  let offset = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const value = line.replace(/\r?\n$/, "").replace(/^\uFEFF/, "");
    const lineStart = offset + (offset === 0 && bom ? 1 : 0);
    lines.push({ value, start: lineStart, end: offset + line.replace(/\r?\n$/, "").length });
    offset += line.length;
  }
  const pages = [];
  let page = null;
  for (const line of lines) {
    const match = line.value.match(HEADER);
    if (match) {
      page = { number: match[1] ? Number(match[1]) : pages.length + 1, filename: match[2] || null, start: line.start, end: line.end, entries: [] };
      pages.push(page);
      continue;
    }
    if (!page || !line.value.trim() || NOTE.test(line.value.trim())) continue;
    const tag = line.value.match(TAG);
    const continuation = line.value.match(CONTINUATION);
    const prefix = tag?.[0] || continuation?.[0] || "";
    const body = line.value.slice(prefix.length);
    const range = { start: line.start + prefix.length, end: line.end };
    const previous = page.entries.at(-1);
    if (continuation && previous && previous.end + 1 === line.start) {
      previous.sections.push(body);
      previous.sectionRanges.push(range);
      previous.text += "\n" + body;
      previous.end = line.end;
    } else if (!continuation && (tag || japanese)) {
      page.entries.push({ tag: tag?.[1] || null, sections: [body], sectionRanges: [range],
        start: line.start, end: line.end, text: body });
    } else page.unparsed = true;
  }
  return pages;
}

function locateSelection(pages, start, end) {
  const hits = [];
  for (const page of pages) for (let i = 0; i < page.entries.length; i++) {
    const entry = page.entries[i];
    if (start < entry.end && end > entry.start) hits.push({ page, entry, index: i });
  }
  return hits;
}

function rejectStructuralIntersection(text, start, end) {
  let offset = 0;
  for (const raw of text.split(/(?<=\n)/)) {
    const line = raw.replace(/\r?\n$/, "");
    const header = line.match(HEADER);
    const tag = line.match(TAG);
    const markerLength = header ? line.length : (tag || line.match(CONTINUATION))?.[0].length || 0;
    if (markerLength && start < offset + markerLength && end > offset && !(start <= offset && end >= offset + markerLength)) throw new Error("Select passage wording without partially touching its tag, page header, or continuation marker.");
    offset += raw.length;
  }
}

function signature(pages) {
  return pages.map(p => `${p.number}:${p.entries.map(e => `${e.tag || "jp"}[${e.sections.length}]`).join(",")}`).join("|");
}
function checkPageSequence(pages, label) {
  for (let i = 0; i < pages.length; i++) if (pages[i].number !== i + 1) throw new Error(`${label} page headers are duplicated or out of order near page ${pages[i].number}.`);
}

/** Map a textarea selection to its Japanese page and raw scan(s). */
async function mapPassage({ directory, text, start, end, baseline, sourceName }) {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) throw new Error("Choose a chapter folder before refining.");
  directory = await fs.realpath(directory);
  if (sourceName != null && (typeof sourceName !== "string" || /[:\\/\u0000]/.test(sourceName) || !/\.txt$/i.test(sourceName))) throw new Error("The script filename is invalid.");
  if (typeof text !== "string" || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length) throw new Error("The selected text range is empty or no longer valid.");
  const selected = text.slice(start, end);
  rejectStructuralIntersection(text, start, end);
  const enFile = path.join(directory, sourceName || "en.txt");
  let linkedText = text;
  let fileStat = null;
  let realEn = null;
  try {
    realEn = await fs.realpath(enFile);
    if (!realEn.startsWith(directory + path.sep)) throw new Error("The linked script resolves outside the chapter folder.");
    fileStat = await fs.stat(realEn);
    linkedText = (await fs.readFile(realEn, "utf8")).replace(/\r\n?/g, "\n");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    if (sourceName) throw new Error("The linked TXT is missing from this chapter. Correct its chapter link.");
  }
  const pages = parsePages(text);
  const originalPages = parsePages(linkedText);
  let baselinePages = null;
  checkPageSequence(pages, "English");
  checkPageSequence(originalPages, "Linked English");
  if (baseline != null) {
    baselinePages = parsePages(baseline);
    if (signature(baselinePages) !== signature(pages)) throw new Error("The script structure changed since it was opened. Reload the chapter script before refining.");
  }
  if (signature(originalPages) !== signature(pages)) throw new Error("The live script structure differs from the linked chapter script. Sync or relink before refining.");
  const hits = locateSelection(pages, start, end);
  if (!hits.length) throw new Error("The selection is in a heading or untagged text; select translated entry text.");
  // Unrelated wording edits are normal in a live tab. Look for a moved entry on
  // the touched page, or an unanchored run of rewritten, identically tagged entries.
  for (const { page, index } of hits) for (const reference of [originalPages, baselinePages].filter(Boolean)) {
    const old = reference[page.number - 1].entries;
    const moved = page.entries.some((entry, i) => old[i].text !== entry.text &&
      old.some((prior, j) => j !== i && prior.text === entry.text && page.entries[j].text !== prior.text));
    const adjacentChange = [index - 1, index + 1].some(i => old[i] && old[i].tag === old[index].tag &&
      old[i].text !== page.entries[i].text);
    if (moved || (adjacentChange && old[index].text !== page.entries[index].text)) {
      throw new Error(`Page ${page.number} entries may have been reordered. Check the script and its chapter link before refining.`);
    }
  }
  const jpPath = path.join(directory, "jp.txt");
  let jpText;
  let realJp;
  try { realJp = await fs.realpath(jpPath); if (!realJp.startsWith(directory + path.sep)) throw new Error("jp.txt resolves outside the chapter folder."); jpText = await fs.readFile(realJp, "utf8"); } catch (e) { if (e.code === "ENOENT") throw new Error("jp.txt is missing from the linked chapter folder."); throw e; }
  const jpPages = parsePages(jpText.replace(/\r\n?/g, "\n"), true);
  checkPageSequence(jpPages, "Japanese");
  if (jpPages.length !== pages.length || new Set(jpPages.map(page => page.filename?.toLowerCase())).size !== jpPages.length) {
    throw new Error("The Japanese and English page lists do not align. Check the headers and chapter link.");
  }
  const details = [];
  const imageSet = new Set();
  // Some older Japanese scripts have one untagged source line per section.
  // Group those lines only when the entire page matches that convention.
  for (const page of new Set(hits.map(hit => hit.page))) {
    const jp = jpPages[page.number - 1];
    if (jp.entries.length !== page.entries.length && jp.entries.every(entry => !entry.tag && entry.sections.length === 1) &&
        jp.entries.length === page.entries.reduce((count, entry) => count + entry.sections.length, 0)) {
      let offset = 0;
      const lines = jp.entries;
      jp.entries = page.entries.map(entry => {
        const sections = lines.slice(offset, offset + entry.sections.length).map(line => line.text);
        offset += sections.length;
        return { tag: null, sections, text: sections.join("\n") };
      });
    }
  }
  for (const { page, entry, index } of hits) {
    const jpPage = jpPages.find(p => p.number === page.number);
    if (!jpPage) throw new Error(`Japanese page ${page.number} is missing; relink or correct the page headers.`);
    if (page.unparsed || jpPage.unparsed) throw new Error(`Page ${page.number} contains unrecognized script structure; source mapping is ambiguous.`);
    if (jpPage.entries.length !== page.entries.length) throw new Error(`Page ${page.number} has ${page.entries.length} English entries but ${jpPage.entries.length} Japanese entries; source mapping is ambiguous. Correct the script link before refining.`);
    if (page.entries.some((item, i) => item.sections.length !== jpPage.entries[i].sections.length ||
        (jpPage.entries[i].tag && item.tag !== jpPage.entries[i].tag))) {
      throw new Error(`Page ${page.number} has mismatched entry tags or section counts. Correct its script or chapter link.`);
    }
    const imageName = jpPage.filename;
    if (!imageName) throw new Error(`Japanese page ${page.number} has no exact image filename header.`);
    if (path.basename(imageName) !== imageName) throw new Error(`Japanese page ${page.number} has an unsafe image filename.`);
    let imagePath = path.resolve(directory, "raws", imageName);
    try { imagePath = await fs.realpath(imagePath); if (!imagePath.startsWith(directory + path.sep)) throw new Error("Raw image resolves outside chapter folder."); } catch {
      // Older projects keep raw scans beside jp.txt; newer layouts use raws/.
      imagePath = path.resolve(directory, imageName);
      try { imagePath = await fs.realpath(imagePath); if (!imagePath.startsWith(directory + path.sep)) throw new Error("Raw image resolves outside chapter folder."); } catch { throw new Error(`Raw image is missing: raws/${imageName} (or chapter root)`); }
    }
    imageSet.add(imagePath);
    const touchedSections = entry.sectionRanges.map((r, n) => ({ section: n + 1, start: Math.max(start, r.start), end: Math.min(end, r.end) })).filter(r => r.start < r.end);
    details.push({ page: page.number, image: imagePath, filename: imageName, entry: index + 1, tag: entry.tag, sections: entry.sections.length, sectionIndexes: touchedSections.map(r => r.section), editableOffsets: touchedSections.map(({ section, start: from, end: to }) => ({ section, start: from, end: to })), english: entry.text, japanese: jpPage.entries[index].text });
  }
  if (!details.some(entry => entry.sectionIndexes.length)) throw new Error("Select translated wording inside the entry.");
  // Include neighbouring wording and the remainder of partially selected
  // entries. The prompt already has the selection and its mapped source.
  const touched = new Set(hits.map(h => h.page));
  const contextEntries = [];
  for (const page of touched) {
    for (let i = Math.max(0, Math.min(...hits.filter(h => h.page === page).map(h => h.index)) - 1); i <= Math.min(page.entries.length - 1, Math.max(...hits.filter(h => h.page === page).map(h => h.index)) + 1); i++) {
      const entry = page.entries[i];
      if (start <= entry.sectionRanges[0].start && end >= entry.end) continue;
      contextEntries.push({ page: page.number, entry: i + 1, english: entry.text });
    }
  }
  const images = [...imageSet];
  const fingerprints = [];
  for (const file of [realJp, ...images]) {
    const stat = await fs.stat(file);
    fingerprints.push({ file, size: stat.size, mtimeMs: stat.mtimeMs });
  }
  const english = fileStat && { file: realEn, size: fileStat.size, mtimeMs: fileStat.mtimeMs,
    entries: [...details, ...contextEntries].map(({ page, entry }) => {
      const source = originalPages[page - 1].entries[entry - 1];
      return linkedText.slice(source.start, source.end);
    }) };
  const anchors = [hits[0], hits.at(-1)].map(({ page, entry, index }) => ({
    page: page.number, index, start: entry.start, end: entry.end,
  }));
  return { selected, context: { sourceName: sourceName || "en.txt", range: { start, end }, entries: details, contextEntries }, images,
    guard: { text, start, end, anchors, english, fingerprints } };
}

/** Resolve the same reviewed passage after its absolute offsets move. */
async function remapPassage(previous, input) {
  const obsolete = () => new Error("The reviewed lines or their context changed. Run Refine again.");
  const old = previous.guard;
  const [first, last] = old.anchors;
  if (typeof input.text !== "string") throw obsolete();
  const pages = parsePages(input.text);
  checkPageSequence(pages, "English");
  const newFirst = pages[first.page - 1]?.entries[first.index];
  const newLast = pages[last.page - 1]?.entries[last.index];
  if (!newFirst || !newLast) throw obsolete();
  const start = newFirst.start + old.start - first.start;
  const end = newLast.end + old.end - last.end;
  // Check the complete touched entries, including markers and any selected
  // separators. A repeated phrase somewhere else cannot recover the range.
  if (start < 0 || end > input.text.length || end <= start ||
      input.text.slice(start, end) !== previous.selected ||
      input.text.slice(Math.min(start, newFirst.start), Math.max(end, newLast.end)) !==
        old.text.slice(Math.min(old.start, first.start), Math.max(old.end, last.end))) throw obsolete();
  const current = await mapPassage({ ...input, start, end, baseline: old.text });
  const evidence = ({ context, guard }) => [
    context.sourceName,
    context.entries.map(({ editableOffsets, ...entry }) => entry),
    context.contextEntries,
    guard.english?.file,
    guard.english?.entries,
    guard.fingerprints,
  ];
  if (JSON.stringify(evidence(current)) !== JSON.stringify(evidence(previous))) throw obsolete();
  return current;
}

function lineKind(line) {
  if (!line.trim()) return { kind: "blank", fixed: line };
  if (HEADER.test(line)) return { kind: "header", fixed: line };
  if (NOTE.test(line.trim())) return { kind: "note", fixed: line };
  const tag = line.match(TAG);
  if (tag) return { kind: "tag", fixed: tag[0] };
  const cont = line.match(CONTINUATION);
  if (cont) return { kind: "continuation", fixed: cont[0] };
  return { kind: "printable", fixed: "" };
}

// A review can vote on the balloon wording alone. Copy any selected tag or
// section marker from the original while leaving every reviewed word intact.
function preserveSelectedMarkers(passage, replacement) {
  if (typeof replacement !== "string") return replacement;
  const original = passage.selected.split("\n"), proposed = replacement.split("\n");
  if (original.length !== proposed.length) return replacement;
  const { text, start } = passage.guard;
  const startsAtLine = start === 0 || text[start - 1] === "\n" || (start === 1 && text[0] === "\uFEFF");
  return proposed.map((line, index) => {
    if (!index && !startsAtLine) return line;
    const marker = lineKind(original[index]);
    if (["tag", "continuation"].includes(marker.kind) && original[index].length > marker.fixed.length && lineKind(line).kind === "printable") {
      return marker.fixed + line;
    }
    return line;
  }).join("\n");
}

/** Reject structural edits and require a non-empty replacement. */
function validateReplacement(passage, replacement, { checkEnglish = true } = {}) {
  if (!passage || typeof passage.selected !== "string") throw new Error("The reviewed passage is invalid or stale.");
  if (typeof replacement !== "string" || !replacement.trim()) throw new Error("Replacement text cannot be empty.");
  if (/[\r\u0000]/.test(replacement)) throw new Error("The replacement contains an invalid script character.");
  const { text, start, end } = passage.guard || {};
  if (typeof text !== "string" || !Number.isInteger(start) || !Number.isInteger(end)) throw new Error("The reviewed passage is invalid or stale.");
  const candidate = text.slice(0, start) + replacement + text.slice(end);
  const before = text.split("\n"), after = candidate.split("\n");
  if (before.length !== after.length) throw new Error("Replacement must preserve the existing physical line count.");
  for (let i = 0; i < before.length; i++) {
    const a = lineKind(before[i]), b = lineKind(after[i]);
    if (a.kind !== b.kind || a.fixed !== b.fixed) throw new Error("Replacement changes a tag, note, page header, blank line, or continuation boundary.");
    if ((a.kind === "tag" || a.kind === "continuation") && before[i].slice(a.fixed.length).trim() && !after[i].slice(b.fixed.length).trim()) {
      throw new Error("Replacement would empty a balloon or section.");
    }
    if (["blank", "header", "note"].includes(a.kind) && before[i] !== after[i]) throw new Error("Replacement cannot change notes, page headers, or blank lines.");
  }
  const { english, fingerprints = [] } = passage.guard;
  for (const item of checkEnglish && english ? [...fingerprints, english] : fingerprints) {
    const stat = statSync(item.file, { throwIfNoEntry: false });
    if (stat?.size !== item.size || stat.mtimeMs !== item.mtimeMs) throw new Error("The chapter source changed during review. Map the passage again.");
  }
  return true;
}

module.exports = { mapPassage, remapPassage, preserveSelectedMarkers, validateReplacement };
