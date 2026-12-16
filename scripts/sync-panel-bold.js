// Import the Studio preset changes from a clean and a patched build of ScanR/TypeR.
// In a disposable e385a617 checkout with core.autocrlf=false, run npm ci --ignore-scripts,
// then node node_modules/webpack/bin/webpack.js --mode production --config-name modern
// --output-path <absolute clean dir>. Apply scripts/panel-bold.patch from Studio with
// git apply --unidiff-zero --ignore-space-change, then repeat the build into a new dir.
// From Studio, run node scripts/sync-panel-bold.js <clean dir> <patched dir>.
// Keep Studio's quick actions and other local changes in the rest of the main bundle.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const [clean, patched] = process.argv.slice(2);
assert(clean && patched, "Expected two compiled panel directories");
const panel = path.resolve(__dirname, "../web/panel");
const read = (dir, name) => fs.readFileSync(path.join(dir, name), "utf8");
const write = (name, text) => fs.writeFileSync(path.join(panel, name), text);
const main = "modern.index.js";
const chunks = [
  { id: 207, kind: "edit-style", previous: "a32e8b8c3344" },
  { id: 84, kind: "edit-folder", previous: "1bced14c8cf7" },
  { id: 318, kind: "font-scan", previous: "d34227e8e0e7" },
];
const cleanMain = read(clean, main);
const patchedMain = read(patched, main);
const ids = new Map();
function moduleNumbers(code) {
  // Only the entry points and their numbered imports, never numeric style values.
  const arg = code.match(/\d+\(e,t,(\w)\)\{\1\.r\(t\)/)?.[1];
  assert(arg, "Unrecognized webpack wrapper");
  return new RegExp(String.raw`\b\d+(?=\(e,t,${arg}\)\{)|(?<=\b${arg}\()\d+(?=\))`, "g");
}
function remap(code) {
  return code.replace(moduleNumbers(code), number => {
    assert(ids.has(number), "Unknown dependency " + number);
    return ids.get(number);
  });
}
function replaceOnce(text, from, to) {
  if (text.includes(to) && !text.includes(from)) return text;
  assert.equal(text.split(from).length, 2, "Unexpected panel version, recheck source before syncing");
  return text.replace(from, () => to);
}
function only(text, pattern) {
  const matches = text.match(pattern);
  assert.equal(matches?.length, 1, "Unexpected panel structure " + pattern);
  return matches[0];
}

let loader = read(panel, main);
let manifest = read(panel, "files.json");
const outputs = new Map();
for (const { id, kind, previous } of chunks) {
  const file = hash => `modern.modal-${kind}.${hash}.index.js`;
  const bundle = (dir, entry) => {
    const files = (entry.match(new RegExp(`(?<=\\b${id}:")[a-f0-9]{12}(?=")`, "g")) || [])
      .map(file).filter(name => fs.existsSync(path.join(dir, name)));
    assert.equal(files.length, 1, "Cannot identify active JS for " + kind);
    return read(dir, files[0]);
  };
  const before = bundle(clean, cleanMain);
  const after = bundle(patched, patchedMain);
  assert(before !== after && patchedMain.includes("WebkitTextStroke"), "Expected patched panel assets");

  // Studio's webpack graph has different IDs. Verify the entire original file
  // after translating imports, including shared modules and the font registry.
  const shipped = read(panel, file(previous));
  const studioIds = shipped.match(moduleNumbers(shipped));
  before.match(moduleNumbers(before)).forEach((key, index) => {
    if (ids.has(key)) assert.equal(ids.get(key), studioIds[index]);
    ids.set(key, studioIds[index]);
  });
  assert(remap(before) === shipped, "Panel source no longer matches the original " + kind + " editor");
  const code = remap(after);
  const hash = createHash("sha256").update(code).digest("hex").slice(0, 12);
  loader = replaceOnce(loader, `${id}:"${previous}"`, `${id}:"${hash}"`);
  manifest = replaceOnce(manifest, file(previous), file(hash));
  assert(JSON.parse(manifest).includes(file(hash)));
  outputs.set(file(hash), code);
}

// Import only the matching preview, Smart Paste, conditional font and tooltip code. The event target helper
// has a different minified name in Studio, so keep it outside the splice.
for (const pattern of [
  /The style has no text settings"\);const .{1,220}?keepSize&&o\.activeTextSize/g,
  /\.fontPostScriptName\)return null;const n=\{\};for\(let e=0;e<r\.length;e\+\+\).{1,200}?n\.color=\{\.\.\.t\.color\}/g,
  /resolveRunStyle:\(e,t\)=>\{.{1,370}?\},get useAtlas\(\)/g,
  /(?:e|\(e,t=!0\))=>\{const \w=\{\};return e\.fontName.{1,680}?line-through"\),\w\}/g,
  /r=e=>\{"Escape"===e\.key&&s\(\)\}.{1,1800}?\},\[s,l,u\]\)(?=,e\?t\.createElement\("div",\{ref:r,className:"global-tooltip")/g,
]) {
  const initial = only(cleanMain, pattern);
  const replacement = only(patchedMain, pattern);
  assert.notEqual(initial, replacement, "Missing source patch for " + pattern);
  loader = replaceOnce(loader, initial, replacement);
}
for (const [name, code] of outputs) write(name, code);
write(main, loader);
write("files.json", manifest);
console.log("Imported", ...outputs.keys());
