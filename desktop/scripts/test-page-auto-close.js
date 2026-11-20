const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Run the actual host open and app close handlers. Dialog answers, PSD loading,
// and saving are simulated; no working documents or files are touched.
const read = name => fs.readFileSync(path.join(__dirname, "../../web", name), "utf8");
// Locate declarations by their head, not by their exact parameter list: the app's
// closeDoc signature is free to change without breaking these tests.
const extract = (source, start, end) => {
  const at = typeof start === "string" ? source.indexOf(start) : source.search(start);
  const stop = at < 0 ? -1 : source.indexOf(end, at);
  assert.ok(at >= 0 && stop > at, `source boundaries: ${start}`);
  return source.slice(at, stop).trim().replace(/,$/, "");
};
const open = extract(read("photoshop.js"), /openFile\(path, autoClose\b/, "// A document already open is read");
const close = extract(read("app.js"), /(?:const\s+closeDoc\s*=\s*(?:async\s*)?|function\s+closeDoc\s*)\(/, "// A picture on the clipboard");
const setup = () => vm.runInNewContext(`
  const previous = { id: 1, path: 'web-file://01.psd', name: '01.psd' };
  const app = { docs: [previous], doc: previous, files: new Map() };
  const fileSources = new Map();
  const focusLog = [];
  const setDoc = doc => { app.doc = doc; focusLog.push(doc && doc.path); };
  const emit = () => {};
  let answer = { also: true }, saveOK = true, saves = 0, questions = 0, dialogOptions = null;
  const PS = { isDirty: doc => !!doc.dirty, setActiveDoc: setDoc };
  const ui = { editor: { hidden: true } };
  const settleTransform = () => true;
  const savingDocs = new Map();
  const working = () => {};
  const T = text => text;
  const fill = text => text;
  const dialog = async (options) => { questions++; dialogOptions = options; return answer; };
  const save = async () => { saves++; return saveOK; };
  const ops = {
    closeDoc(doc) {
      app.docs.splice(app.docs.indexOf(doc), 1);
      if (app.doc === doc) setDoc(app.docs[0] || null);
    },
    async openBlob(file, name, path, handle) {
      if (file.fail) throw new Error('unreadable');
      const doc = { id: 2, name, path, handle };
      app.docs.push(doc); setDoc(doc); return doc;
    }
  };
  ${close}
  // The app exports TypeRApp.closeDocFromScript as a call to closeDoc with
  // { fromScript: true }; keep the harness faithful to that real branch.
  const closeDocFromScript = (doc = app.doc) => closeDoc(doc, { fromScript: true });
  const window = { TypeRApp: {
    closeDoc, closeDocFromScript, chapterHandle: path => fileSources.get(path)
  } };
  const host = { ${open} };
  ({app, previous, host, window, savingDocs, fileSources, focusLog,
    answer: value => { answer = value; }, saveOK: value => { saveOK = value; },
    dialogOptions: () => dialogOptions,
    counts: () => ({ saves, questions }) });
`, { console });

for (const alreadyOpen of [false, true]) {
  for (const autoClose of [false, true]) {
    test(`auto close ${autoClose}, destination already open ${alreadyOpen}`, async () => {
      const run = setup();
      const target = "web-file://02.psd";
      if (alreadyOpen) run.app.docs.push({ id: 2, path: target });
      else run.app.files.set(target, {});
      assert.equal(JSON.parse(await run.host.openFile(target, autoClose)).ok, true);
      assert.equal(run.app.docs.includes(run.previous), !autoClose);
      assert.equal(run.app.doc.path, target);
    });
  }
}

for (const choice of ["save", "discard", "cancel", "save failure"]) {
  test(`unsaved previous page: ${choice}`, async () => {
    const run = setup();
    run.previous.dirty = true;
    // Closing the temporarily activated old page may otherwise select this tab.
    run.app.docs.unshift({ id: 3, path: "web-file://unrelated.psd" });
    run.answer(choice === "cancel" ? null : { also: choice === "discard" });
    run.saveOK(choice !== "save failure");
    run.app.files.set("web-file://02.psd", {});
    await run.host.openFile("web-file://02.psd", true);
    assert.equal(run.app.docs.includes(run.previous), ["cancel", "save failure"].includes(choice));
    assert.equal(run.app.doc.path, "web-file://02.psd");
    assert.equal(run.counts().questions, 1);
    assert.equal(run.counts().saves, ["save", "save failure"].includes(choice) ? 1 : 0);
  });
}

// A script has already brought the destination to the front and the old page is
// dirty. Everything below exercises the explicit script-driven close in that
// state, watching every setDoc so a flicker back to the old page is visible.
const dirtyWithDestinationInFront = () => {
  const run = setup();
  const destination = { id: 2, path: "web-file://02.psd", name: "02.psd" };
  run.app.docs.push(destination);
  run.app.doc = destination;
  run.previous.dirty = true;
  run.focusFrom = run.focusLog.length;
  return { run, destination };
};

for (const choice of ["save", "discard", "cancel", "save failure"]) {
  test(`script-driven dirty auto-close (${choice}) keeps the destination in front`, async () => {
    const { run, destination } = dirtyWithDestinationInFront();
    run.answer(choice === "cancel" ? null : { also: choice === "discard" });
    run.saveOK(choice !== "save failure");
    await run.window.TypeRApp.closeDocFromScript(run.previous);
    // The old page must never take the front, not even for the question.
    const focusChanges = run.focusLog.slice(run.focusFrom);
    assert.equal(focusChanges.length, 0, `script-driven close must not activate the previous page: ${focusChanges.join(", ")}`);
    assert.equal(run.app.doc, destination);
    assert.equal(run.app.docs.includes(run.previous), ["cancel", "save failure"].includes(choice));
    assert.equal(run.counts().questions, 1);
    assert.equal(run.counts().saves, ["save", "save failure"].includes(choice) ? 1 : 0);
    // Still the same named prompt as an ordinary close.
    const asked = run.dialogOptions();
    assert.equal(asked.title, run.previous.name);
    assert.equal(asked.ok, "Save");
    assert.equal(asked.also, "Don't save");
  });
}

test("user-initiated close still activates the dirty page for its prompt", async () => {
  const { run, destination } = dirtyWithDestinationInFront();
  await run.window.TypeRApp.closeDoc(run.previous);
  assert.ok(run.focusLog.slice(run.focusFrom).includes(run.previous.path));
  assert.equal(run.app.doc, destination);
});

// Regression for the host side: a script-driven auto-close must go through the
// non-focusing close so the destination holds the front for the whole operation.
test("script-driven auto-close through openFile keeps the destination in front", async () => {
  const run = setup();
  run.previous.dirty = true;
  run.app.files.set("web-file://02.psd", {});
  run.answer({ also: true }); // Don't save
  assert.equal(JSON.parse(await run.host.openFile("web-file://02.psd", true)).ok, true);
  assert.equal(run.app.doc.path, "web-file://02.psd");
  assert.equal(run.app.docs.includes(run.previous), false);
  const flickers = run.focusLog.filter(active => active === run.previous.path);
  assert.equal(flickers.length, 0, "the previous page must never take the front during a script-driven close");
});

test("failed destination open and reopening the same page keep the previous page", async () => {
  const run = setup();
  assert.equal(JSON.parse(await run.host.openFile(run.previous.path, true)).ok, true);
  run.app.files.set("web-file://bad.psd", { fail: true });
  assert.equal(JSON.parse(await run.host.openFile("web-file://bad.psd", true)).ok, false);
  assert.equal(JSON.parse(await run.host.openFile("web-file://missing.psd", true)).ok, false);
  assert.equal(run.app.docs.length, 1);
  assert.equal(run.app.doc, run.previous);
});

test("auto close waits for an in-progress save", async () => {
  const run = setup();
  let finishSave;
  run.savingDocs.set(run.previous, new Promise(resolve => { finishSave = resolve; }));
  run.app.files.set("web-file://02.psd", {});
  const opening = run.host.openFile("web-file://02.psd", true);
  await Promise.resolve();
  assert.equal(run.app.docs.includes(run.previous), true);
  finishSave(true);
  await opening;
  assert.equal(run.app.docs.includes(run.previous), false);
});

test("session restoration preserves the auto close flag", async () => {
  const run = setup();
  run.window.TypeRSession = { restoring: () => Promise.resolve().then(() => {
    run.window.TypeRSession = null;
    run.app.files.set("web-file://02.psd", {});
  }) };
  assert.equal(JSON.parse(await run.host.openFile("web-file://02.psd", true)).ok, true);
  assert.equal(run.app.docs.includes(run.previous), false);
});

test("lazy last-session page keeps its writable handle and honors auto close", async () => {
  const run = setup();
  const handle = { getFile: async () => ({}) };
  run.fileSources.set("web-file://02.psd", handle);
  assert.equal(JSON.parse(await run.host.openFile("web-file://02.psd", true)).ok, true);
  assert.equal(run.app.doc.handle, handle);
  assert.equal(run.app.docs.includes(run.previous), false);
});

test("missing last-session file does not close the current page", async () => {
  const run = setup();
  run.fileSources.set("web-file://02.psd", { getFile: async () => { throw new Error("File moved or access lost"); } });
  assert.equal(JSON.parse(await run.host.openFile("web-file://02.psd", true)).ok, false);
  assert.equal(run.app.doc, run.previous);
});

test("restored unsaved document takes priority over the lazy disk source", async () => {
  const run = setup();
  let reads = 0;
  const restored = { id: 2, path: "web-file://02.psd", dirty: true };
  run.fileSources.set(restored.path, { getFile: async () => { reads++; return {}; } });
  run.window.TypeRSession = { restoring: () => Promise.resolve().then(() => {
    run.window.TypeRSession = null;
    run.app.docs.push(restored);
  }) };
  assert.equal(JSON.parse(await run.host.openFile(restored.path, true)).ok, true);
  assert.equal(run.app.doc, restored);
  assert.equal(reads, 0);
});
