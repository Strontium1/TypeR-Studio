const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createFontFamilyReader } = require("../src/font-family-names");

const nameTable = (records) => {
  const header = Buffer.alloc(6 + records.length * 12);
  header.writeUInt16BE(records.length, 2);
  header.writeUInt16BE(header.length, 4);
  const strings = [];
  let offset = 0;
  records.forEach(([id, value, platform = 3, language = 0x0409], i) => {
    const start = 6 + i * 12;
    const bytes = platform === 1 ? Buffer.from(value, "latin1") : Buffer.from(value, "utf16le").swap16();
    header.writeUInt16BE(platform, start);
    header.writeUInt16BE(platform === 3 ? 1 : 0, start + 2);
    header.writeUInt16BE(language, start + 4);
    header.writeUInt16BE(id, start + 6);
    header.writeUInt16BE(bytes.length, start + 8);
    header.writeUInt16BE(offset, start + 10);
    strings.push(bytes);
    offset += bytes.length;
  });
  return Buffer.concat([header, ...strings]);
};

const fontBytes = (tables, collection = false) => {
  const directoriesStart = collection ? 12 + tables.length * 4 : 0;
  const tablesStart = directoriesStart + tables.length * 28;
  const header = Buffer.alloc(tablesStart);
  if (collection) {
    header.write("ttcf");
    header.writeUInt32BE(0x00010000, 4);
    header.writeUInt32BE(tables.length, 8);
  }
  let tableOffset = tablesStart;
  for (const [i, table] of tables.entries()) {
    const offset = directoriesStart + i * 28;
    if (collection) header.writeUInt32BE(offset, 12 + i * 4);
    header.write("OTTO", offset);
    header.writeUInt16BE(1, offset + 4);
    header.write("name", offset + 12);
    header.writeUInt32BE(tableOffset, offset + 20);
    header.writeUInt32BE(table.length, offset + 24);
    tableOffset += table.length;
  }
  return Buffer.concat([header, ...tables]);
};

const keyFor = async (filename) => {
  const stat = await fs.stat(filename);
  return stat.size + ":" + Math.round(stat.mtimeMs);
};

const fixture = async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "typer-family-names-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const files = new Map();
  const write = async (name, bytes) => {
    const filename = path.join(root, name);
    await fs.writeFile(filename, bytes);
    files.set(filename, await keyFor(filename));
    return filename;
  };
  return { files, write };
};

const example = (ps, legacyFamily, legacyStyle, preferredFamily, preferredStyle) => {
  const records = [[6, ps], [1, legacyFamily], [2, legacyStyle]];
  if (preferredFamily) records.push([16, preferredFamily]);
  if (preferredStyle) records.push([17, preferredStyle]);
  return nameTable(records);
};

test("prefers Windows English names and preserves the exact PostScript name", async (t) => {
  const { files, write } = await fixture(t);
  const names = nameTable([
    [1, "Example Outline"], [2, "Italic"], [4, "Example Outline Italic"],
    [6, "[Example]PS-Outline"], [16, "Other Windows Locale", 3, 0x040c],
    [16, "Unicode Fallback", 0, 0], [16, "Example UK", 3, 0x0809],
    [16, "Example"], [17, "Outline Italic"], [17, "Autre Nom", 3, 0x040c],
  ]);
  await write("outline.otf", fontBytes([names]));
  assert.deepEqual(await createFontFamilyReader()(files), [{
    postScriptName: "[Example]PS-Outline",
    family: "Example",
    style: "Outline Italic",
    fullName: "Example Outline Italic",
  }]);
});

test("reads collection faces with independent family and style fallbacks", async (t) => {
  const { files, write } = await fixture(t);
  await write("faces.ttc", fontBytes([
    example("Example-Regular", "Example Legacy", "Regular", "Example"),
    example("Other-Outline", "Other Edit", "Regular", null, "Outline"),
    nameTable([[1, "No PostScript"], [2, "Regular"]]),
  ], true));
  assert.deepEqual(await createFontFamilyReader()(files), [
    { postScriptName: "Example-Regular", family: "Example", style: "Regular", fullName: "" },
    { postScriptName: "Other-Outline", family: "Other Edit", style: "Outline", fullName: "" },
  ]);
});

test("skips malformed files and can still read a valid collection face", async (t) => {
  const { files, write } = await fixture(t);
  const regular = example("Example-Regular", "Example", "Regular");
  const invalid = fontBytes([regular]);
  invalid.writeUInt32BE(0xffffffff, 20);
  await write("bad-name.otf", invalid);
  await write("short.ttf", Buffer.from("OTTO"));
  const collection = fontBytes([regular, regular], true);
  const firstFace = collection.readUInt32BE(12);
  collection.writeUInt32BE(0xffffffff, firstFace + 20);
  await write("mixed.otc", collection);
  assert.deepEqual(await createFontFamilyReader()(files), [
    { postScriptName: "Example-Regular", family: "Example", style: "Regular", fullName: "" },
  ]);
});

test("removes stale entries, refreshes changed files, and omits conflicting identities", async (t) => {
  const { files, write } = await fixture(t);
  const again = createFontFamilyReader();
  const original = fontBytes([example("Example-Outline", "Example", "Outline")]);
  const first = await write("first.otf", original);
  const second = await write("second.otf", original);
  const expected = { postScriptName: "Example-Outline", family: "Example", style: "Outline", fullName: "" };
  assert.deepEqual(await again(files), [expected]);
  await write("second.otf", fontBytes([example("Example-Outline", "Other Example", "Regular")]));
  assert.deepEqual(await again(files), []);
  files.delete(second);
  assert.deepEqual(await again(files), [expected]);
  files.delete(first);
  assert.deepEqual(await again(files), []);
  await write("first.otf", fontBytes([example("Example-Italic", "Example", "Italic")]));
  assert.deepEqual(await again(files), [{ ...expected, postScriptName: "Example-Italic", style: "Italic" }]);
});

test("ignores a deleted file and a file changed since the scan", async (t) => {
  const { files, write } = await fixture(t);
  const target = await write("target.otf", fontBytes([example("Example-Regular", "Example", "Regular")]));
  const missing = await write("removed.otf", fontBytes([example("Removed-Regular", "Removed", "Regular")]));
  await fs.unlink(missing);
  await fs.appendFile(target, Buffer.alloc(4));
  assert.deepEqual(await createFontFamilyReader()(files), []);
});

test("never reads a symbolic link in the font inventory", async (t) => {
  const { files, write } = await fixture(t);
  const target = await write("target.otf", fontBytes([example("Example-Regular", "Example", "Regular")]));
  files.delete(target);
  const link = path.join(path.dirname(target), "link.otf");
  try {
    await fs.symlink(target, link);
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
    return t.skip("This account cannot create a symlink.");
  }
  files.set(link, await keyFor(link));
  assert.deepEqual(await createFontFamilyReader()(files), []);
});
