const fs = require("node:fs/promises");
const path = require("node:path");

const fontExtension = /\.(?:ttf|otf|ttc|otc)$/i;
const fontSignatures = new Set([0x00010000, 0x4f54544f, 0x74746366, 0x74727565]);
const revisionOf = (stat) => [stat.size, stat.mtimeMs, stat.ctimeMs].join("/");

// Chromium keeps its first font enumeration. Track files in the Windows-managed
// font folders so later additions can reach this renderer without relaunching.
const createWindowsFontFiles = (folders, limit) => {
  let indexed = new Map();
  const list = async () => {
    const current = new Map();
    await Promise.all(folders.map(async (folder, index) => {
      const root = await fs.realpath(folder).catch(() => null);
      if (!root) return;
      const files = await fs.readdir(root, { withFileTypes: true });
      await Promise.all(files.filter((file) => file.isFile() && fontExtension.test(file.name)).map(async (file) => {
        const target = path.join(root, file.name);
        const stat = await fs.lstat(target).catch(() => null);
        if (!stat?.isFile() || stat.size < 12 || stat.size > limit) return;
        current.set(index + "/" + file.name, { root, target, revision: revisionOf(stat) });
      }));
    }));
    indexed = current;
    return Array.from(current, ([id, file]) => ({ id, revision: file.revision }));
  };

  const read = async (id, revision) => {
    const file = indexed.get(id);
    if (!file || file.revision !== revision) return null;
    const resolved = await fs.realpath(file.target).catch(() => null);
    if (!resolved || path.dirname(resolved).toLowerCase() !== file.root.toLowerCase()) return null;
    const handle = await fs.open(resolved, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 12 || stat.size > limit || revisionOf(stat) !== revision) return null;
      const header = Buffer.alloc(4);
      const { bytesRead } = await handle.read(header, 0, 4, 0);
      if (bytesRead !== 4 || !fontSignatures.has(header.readUInt32BE())) return null;
      const bytes = Buffer.alloc(stat.size);
      const result = await handle.read(bytes, 0, bytes.length, 0);
      return result.bytesRead === bytes.length && revisionOf(await handle.stat()) === revision ? bytes : null;
    } finally {
      await handle.close();
    }
  };

  return { list, read };
};

module.exports = { createWindowsFontFiles };
