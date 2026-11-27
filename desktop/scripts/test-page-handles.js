const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Exercise the real chapter setup, panel-file lookup, and Save branch. Stub PSD
// decoding/encoding and disk writes so this never touches anyone's working pages.
const read = name => fs.readFileSync(path.join(__dirname, "../../web", name), "utf8");
const editor = read("app.js");
const photoshop = read("photoshop.js");
const between = (source, start, end) => {
  const at = typeof start === "string" ? source.indexOf(start) : source.search(start);
  const stop = source.indexOf(end, at);
  assert.ok(at >= 0 && stop > at, `source boundaries: ${start}`);
  return source.slice(at, stop).trim().replace(/,$/, "");
};
const methods = [
  between(photoshop, "async openBlob(file, name, path, handle,", "// A file read for Batch Save"),
  between(photoshop, "fileWritten(doc, file) {", "    fileStamp,"),
  between(photoshop, "rememberHandle(file, handle) {", "fontsReady() {"),
  between(photoshop, /openFile\(path, autoClose\b/, "// A document already open is read"),
].join(",\n");
const setup = () => vm.runInNewContext(`
  const app = { docs: [], files: new Map() };
  ${between(photoshop, "const fileStamp = (file) =>", "\n")}
  ${between(photoshop, "const fileHandles = new Map();", "\n")}
  ${between(photoshop, "const handleKey = (file) =>", "\n")}
  const setDoc = doc => { app.doc = doc; };
  const emit = () => {};
  const refuseIfTooLarge = () => {};
  const window = { TypeRPSD: { read: async () => ({}) } };
  const ops = { fileStamp, ${methods} };
  ops.addDoc = doc => { app.docs.push(doc); setDoc(doc); return doc; };
  ops.markSaved = () => {};
  const host = ops;
  let chapter = null;
  const PAGE_FILES = /\\.(psd|psb|png|jpe?g|webp)$/i;
  const NATURAL_ORDER = new Intl.Collator(undefined, { numeric: true });
  const renderStatus = () => {};
  const renderMenusState = () => {};
  const panelBridge = () => null;
  const Shell = { touch: true };
  const toast = () => {};
  const T = text => text;
  const fill = text => text;
  const pageOf = () => -1;
  const pageKey = page => "web-file://" + page.file.name;
  const Flow = null;
  const keepChapter = () => {};
  ${between(editor, "const setPages = (entries, fromPanel,", "const goToPage =")}
  const ui = { editor: { hidden: true } };
  const changedOnDisk = async () => false;
  const savingNote = () => ({ done() {} });
  const buildPsd = async () => ({ blob: 'encoded PSD', savedId: 1 });
  const writes = [];
  const writeTo = async (handle, blob) => writes.push({ handle, blob });
  let saveAsCount = 0;
  const saveAsNow = async () => { saveAsCount++; return true; };
  ${between(editor, "const saveNow = async (doc,", "const save = oneSaveAtATime")}
  ({ app, ops, setPages, saveNow, writes, saveAsCount: () => saveAsCount });
`, { console });

const pageFile = name => {
  const bytes = new Uint8Array(26);
  new DataView(bytes.buffer).setUint32(0, 0x38425053);
  return new File([bytes], name, { lastModified: 12345 });
};

for (const extension of ["psd", "psb"]) {
  test(`chapter ${extension} opened through panel retains its original Save destination`, async () => {
    const run = setup();
    const files = [pageFile(`01.${extension}`), pageFile(`02.${extension}`)];
    const handles = files.map(file => ({ getFile: async () => file }));
    run.setPages(files.map((file, i) => ({ file, handle: handles[i] })));
    // The panel receives new File objects with matching metadata, not the handles.
    for (const file of files) {
      run.ops.registerFile(new File([file], file.name, { lastModified: file.lastModified }));
    }
    for (let i = 0; i < files.length; i++) {
      await run.ops.openFile(`web-file://${files[i].name}`);
      assert.equal(run.app.doc.handle, handles[i]);
      assert.equal(await run.saveNow(run.app.doc), true);
      assert.equal(run.writes[i].handle, handles[i]);
    }
    assert.equal(run.saveAsCount(), 0);
  });
}

test("read-only chapter files still use Save As", async () => {
  const run = setup();
  const files = [pageFile("01.psd"), pageFile("02.psd")];
  run.setPages(files, true);
  files.forEach(file => run.ops.registerFile(file));
  await run.ops.openFile("web-file://02.psd");
  assert.equal(run.app.doc.handle, null);
  await run.saveNow(run.app.doc);
  assert.equal(run.saveAsCount(), 1);
  assert.equal(run.writes.length, 0);
});

test("Save followed by close and panel reopen retains the handle for the new file stamp", async () => {
  const run = setup();
  let file = pageFile("01.psd");
  const handle = { getFile: async () => file };
  run.setPages([{ file, handle }, { file: pageFile("02.psd"), handle: null }]);
  await run.ops.openBlob(file, file.name, undefined, handle);
  for (let i = 0; i < 3; i++) {
    // A real PSD write changes its size and modification time.
    file = new File([file, new Uint8Array(1)], file.name, { lastModified: file.lastModified + 1 });
    assert.equal(await run.saveNow(run.app.doc), true);
    run.app.docs.length = 0; // Auto close removes the saved tab.
    await run.ops.openFile("web-file://01.psd");
    assert.equal(run.app.doc.handle, handle, "reopening the saved file must retain its handle");
  }
  assert.equal(run.saveAsCount(), 0);
});
