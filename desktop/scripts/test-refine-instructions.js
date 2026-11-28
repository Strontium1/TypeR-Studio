const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { readInstructions } = require("../src/refine-instructions");

test("read the applicable instruction files in order and reload edits and removals", async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "typer-refine-instructions-"));
  t.after(async () => {
    if (path.dirname(work) !== os.tmpdir() || !path.basename(work).startsWith("typer-refine-instructions-")) throw new Error("Unexpected fixture path");
    await fs.rm(work, { recursive: true, force: true });
  });
  const root = path.join(work, "Manga");
  const series = path.join(root, "Series");
  const chapter = path.join(series, "Chapter 1");
  await fs.mkdir(chapter, { recursive: true });
  const files = [root, series, chapter].map(dir => path.join(dir, "AGENTS.md"));
  await Promise.all(files.map((file, index) => fs.writeFile(file, `rule ${index}`)));
  assert.deepEqual((await readInstructions(root, chapter)).map(item => item.text), ["rule 0", "rule 1", "rule 2"]);
  await fs.writeFile(files[1], "new series rules");
  await fs.unlink(files[2]);
  assert.deepEqual((await readInstructions(root, chapter)).map(item => item.text), ["rule 0", "new series rules"]);
  await assert.rejects(readInstructions(chapter, series), /outside the manga root/);
});
