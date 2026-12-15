const fs = require("node:fs/promises");
const path = require("node:path");

const FONT_FILE = /\.(ttf|otf|ttc|otc)$/i;
const COLLECTION = 0x74746366; // ttcf
const SFNT = new Set([0x00010000, 0x4f54544f, 0x74727565]); // TrueType, OTTO, true
const NAME_TABLE = 0x6e616d65; // name
const NAME_IDS = new Set([1, 2, 4, 6, 16, 17]);
const utf16 = new TextDecoder("utf-16be", { fatal: true });
const macRoman = new TextDecoder("macintosh");
const FONT_READERS = 8;
const MAX_FACES = 256;
const MAX_TABLES = 1024;
const MAX_NAME_BYTES = 1024 * 1024;

const readAt = async (file, size, offset, length) => {
  if (offset < 0 || length <= 0 || offset > size - length) return null;
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, offset);
  return bytesRead === length ? buffer : null;
};

const readNameTable = (table) => {
  if (!table || table.length < 6) return null;
  const format = table.readUInt16BE(0);
  const count = table.readUInt16BE(2);
  const storage = table.readUInt16BE(4);
  const recordsEnd = 6 + count * 12;
  if (format > 1 || storage < recordsEnd || storage > table.length) return null;
  if (format === 1 && (storage < recordsEnd + 2 ||
      recordsEnd + 2 + table.readUInt16BE(recordsEnd) * 4 > storage)) return null;

  const names = new Map();
  for (let record = 6; record < recordsEnd; record += 12) {
    const id = table.readUInt16BE(record + 6);
    if (!NAME_IDS.has(id)) continue;
    const platform = table.readUInt16BE(record);
    const encoding = table.readUInt16BE(record + 2);
    const language = table.readUInt16BE(record + 4);
    const windows = platform === 3 && (encoding === 0 || encoding === 1 || encoding === 10);
    const mac = platform === 1 && encoding === 0;
    if (!windows && !mac && platform !== 0) continue;
    let priority;
    if (windows && language === 0x0409) priority = 6;
    else if (windows && (language & 0x03ff) === 9) priority = 5;
    else if (mac && language === 0) priority = 4;
    else if (platform === 0) priority = 3;
    else if (windows) priority = 2;
    else priority = 1;
    if (priority <= (names.get(id)?.priority ?? 0)) continue;

    const length = table.readUInt16BE(record + 8);
    const offset = storage + table.readUInt16BE(record + 10);
    if (length === 0 || offset > table.length - length) continue;
    try {
      const bytes = table.subarray(offset, offset + length);
      const name = (mac ? macRoman : utf16).decode(bytes);
      if (name.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(name)) {
        names.set(id, { priority, value: id === 6 ? name : name.trim() });
      }
    } catch {
      // A malformed string should not hide another language's record.
    }
  }
  const family = names.get(16)?.value || names.get(1)?.value;
  const style = names.get(17)?.value || names.get(2)?.value;
  const postScriptName = names.get(6)?.value;
  if (!family || !style || !postScriptName) return null;
  return { postScriptName, family, style, fullName: names.get(4)?.value || "" };
};

const readFace = async (file, size, offset, header) => {
  if (!header || !SFNT.has(header.readUInt32BE(0))) return null;
  const tableCount = header.readUInt16BE(4);
  if (tableCount > MAX_TABLES) return null;
  const directory = await readAt(file, size, offset + 12, tableCount * 16);
  if (!directory) return null;
  for (let entry = 0; entry < directory.length; entry += 16) {
    if (directory.readUInt32BE(entry) !== NAME_TABLE) continue;
    const length = directory.readUInt32BE(entry + 12);
    if (length > MAX_NAME_BYTES) return null;
    const table = await readAt(file, size, directory.readUInt32BE(entry + 8), length);
    return readNameTable(table);
  }
  return null;
};

const readFaces = async (file, size) => {
  const header = await readAt(file, size, 0, 12);
  if (!header) return [];
  if (header.readUInt32BE(0) !== COLLECTION) {
    const face = await readFace(file, size, 0, header);
    return face ? [face] : [];
  }

  const version = header.readUInt32BE(4);
  const count = header.readUInt32BE(8);
  if ((version !== 0x00010000 && version !== 0x00020000) || count > MAX_FACES) return [];
  const offsets = await readAt(file, size, 12, count * 4);
  if (!offsets) return [];
  const faces = [];
  const visited = new Set();
  const headerEnd = 12 + offsets.length + (version === 0x00020000 ? 12 : 0);
  for (let entry = 0; entry < offsets.length; entry += 4) {
    const offset = offsets.readUInt32BE(entry);
    if (offset < headerEnd || visited.has(offset)) continue;
    visited.add(offset);
    const face = await readFace(file, size, offset, await readAt(file, size, offset, 12));
    if (face) faces.push(face);
  }
  return faces;
};

const fileKey = (stat) => stat.size + ":" + Math.round(stat.mtimeMs);
const sameFile = (before, after) => after.isFile() && fileKey(before) === fileKey(after) &&
  before.dev === after.dev && before.ino === after.ino && before.ctimeMs === after.ctimeMs;

const readFont = async (filename, key) => {
  try {
    const before = await fs.lstat(filename);
    if (!before.isFile() || fileKey(before) !== key) return null;
    const file = await fs.open(filename, "r");
    try {
      const opened = await file.stat();
      if (!sameFile(before, opened)) return null;
      const faces = await readFaces(file, opened.size);
      return sameFile(opened, await file.stat()) ? faces : null;
    } finally {
      await file.close();
    }
  } catch {
    // The file may have disappeared or become inaccessible since the folder scan.
    return null;
  }
};

const collectNames = (files) => {
  const names = new Map();
  const conflicts = new Set();
  for (const { faces } of files) {
    for (const face of faces) {
      const ps = face.postScriptName;
      if (conflicts.has(ps)) continue;
      const previous = names.get(ps);
      if (previous && (previous.family !== face.family || previous.style !== face.style ||
          (previous.fullName && face.fullName && previous.fullName !== face.fullName))) {
        conflicts.add(ps);
        names.delete(ps);
      } else if (!previous?.fullName) {
        names.set(ps, face);
      }
    }
  }
  return [...names.values()];
};

// Keep only names for files in the latest folder snapshot. Queue concurrent scans so one
// refresh cannot overwrite a newer cache or open another set of font files in parallel.
const createFontFamilyReader = () => {
  let cache = new Map();
  let pending = Promise.resolve();
  const scan = async (files) => {
    const entries = [...files];
    const current = new Map();
    let next = 0;

    const readNext = async () => {
      while (next < entries.length) {
        const [filename, key] = entries[next++];
        if (!path.isAbsolute(filename) || !FONT_FILE.test(filename)) continue;
        const cached = cache.get(filename);
        if (cached?.key === key) {
          current.set(filename, cached);
          continue;
        }
        const faces = await readFont(filename, key);
        if (faces) current.set(filename, { key, faces });
      }
    };
    await Promise.all(Array.from({ length: Math.min(FONT_READERS, entries.length) }, readNext));
    cache = current;
    return collectNames(entries.map(([filename]) => current.get(filename)).filter(Boolean));
  };
  return (files) => {
    const result = pending.then(() => scan(files));
    pending = result.catch(() => {});
    return result;
  };
};

module.exports = { createFontFamilyReader };
