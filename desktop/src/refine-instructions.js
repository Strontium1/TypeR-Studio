const fs = require("node:fs/promises");
const path = require("node:path");

async function readInstructions(root, directory) {
  const rootReal = await fs.realpath(root), dirReal = await fs.realpath(directory);
  const relative = path.relative(rootReal, dirReal);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("The chapter folder is outside the manga root.");
  }
  const dirs = [rootReal];
  let cursor = rootReal;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    dirs.push(cursor);
  }
  const files = [];
  for (const dir of dirs) {
    const file = path.join(dir, "AGENTS.md");
    try {
      const realFile = await fs.realpath(file);
      const relativeFile = path.relative(rootReal, realFile);
      if (relativeFile === ".." || relativeFile.startsWith(`..${path.sep}`) || path.isAbsolute(relativeFile)) {
        throw new Error(`Instruction file escapes the manga root: ${file}`);
      }
      const stat = await fs.stat(realFile);
      if (stat.isFile()) files.push({ path: realFile, text: await fs.readFile(realFile, "utf8") });
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return files;
}

module.exports = { readInstructions };
