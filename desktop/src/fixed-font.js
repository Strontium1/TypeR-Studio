// Look up an installed face by its internal name. Its filename can be completely
// different, and a collection must never be replaced with just one of its faces.
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");

async function directory(read) {
  const header = await read(0, 12);
  const count = header.readUInt16BE(4);
  if (!count || count > 256 || header.toString("ascii", 0, 4) === "ttcf") return null;
  const tables = await read(12, count * 16);
  const parts = new Map();
  for (let i = 0; i < tables.length; i += 16) {
    const tag = tables.toString("latin1", i, i + 4);
    const length = tables.readUInt32BE(i + 12);
    const offset = tables.readUInt32BE(i + 8);
    parts.set(tag, limit => length <= limit ? read(offset, length) : null);
  }
  return parts;
}

async function postScriptName(read) {
  const parts = await directory(read);
  const names = await parts?.get("name")?.(1024 * 1024);
  if (!names) return null;
  const strings = names.readUInt16BE(4);
  let fallback;
  for (let n = 0; n < names.readUInt16BE(2); n++) {
    const row = 6 + n * 12;
    if (names.readUInt16BE(row + 6) !== 6) continue;
    const start = strings + names.readUInt16BE(row + 10);
    const end = start + names.readUInt16BE(row + 8);
    if (end > names.length) return null;
    const platform = names.readUInt16BE(row);
    if (platform === 1) fallback = names.toString("latin1", start, end);
    if (platform === 3 || platform === 0) return Buffer.from(names.subarray(start, end)).swap16().toString("utf16le");
  }
  return fallback;
}

async function inspectFont(file, inspect) {
  const handle = await fs.open(file, "r");
  try {
    return await inspect(async (position, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead);
    });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  } finally {
    await handle.close();
  }
}

// Match faceId in font-fixer-worker.js only when the name is ambiguous.
async function installedId(read) {
  const parts = await directory(read);
  const ids = [];
  for (const tag of ["glyf", "CFF ", "loca", "hmtx"]) {
    if (!parts?.has(tag)) continue;
    const bytes = await parts.get(tag)(50 * 1024 * 1024);
    if (!bytes) return null;
    ids.push(tag + createHash("sha256").update(bytes).digest("hex"));
  }
  return ids.join("");
}

async function saveFixedFont(folder, file) {
  const bytes = Buffer.from(file.bytes);
  const ps = await postScriptName((offset, length) => bytes.subarray(offset, offset + length));
  if (!ps || bytes.readUInt32BE(0) !== 0x10000) throw Error("Invalid TrueType font");
  const candidates = [];
  async function visit(dir, depth) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const item = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 3) await visit(item, depth + 1);
      if (!entry.isFile() || !/\.(ttf|otf)$/i.test(entry.name)) continue;
      if (await inspectFont(item, postScriptName) !== ps) continue;
      if (file.replace !== ps) throw Error("Font already installed");
      candidates.push(item);
    }
  }
  await visit(folder, 0);
  let [existing] = candidates;
  if (candidates.length > 1) {
    existing = null;
    for (const item of candidates) {
      if (!file.sourceId || await inspectFont(item, installedId) !== file.sourceId) continue;
      if (existing) return null;
      existing = item;
    }
    if (!existing) return null;
  }
  // A protected system face or collection can only have a Studio override.
  if (!existing && file.onlyExisting) return null;
  const target = existing || path.join(folder, file.fileName);
  const tmp = path.join(path.dirname(target), ".typer-" + randomUUID() + ".tmp");
  await fs.writeFile(tmp, bytes, { flag: "wx" });
  try {
    if (existing) await fs.rename(tmp, target);
    else await fs.link(tmp, target); // Exclusive creation, even on case-insensitive volumes.
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
  return target;
}

module.exports = { saveFixedFont };
