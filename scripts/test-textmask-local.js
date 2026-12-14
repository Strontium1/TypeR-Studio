// Run with node scripts/test-textmask-local.js. No network or model required.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = (name) => fs.readFileSync(path.join(__dirname, "../web", name + ".js"), "utf8");

const worker = vm.createContext({ self: {}, importScripts() {} });
vm.runInContext(source("textmask-worker") + "\nthis.api = { paint, tiles, mergeBlocks };", worker);
const { paint, tiles, mergeBlocks } = worker.api;
const strips = [...tiles(800, 9000)];
assert.equal(strips[0].y, 0);
assert.equal(strips.at(-1).y + strips.at(-1).height, 9000);
for (let i = 1; i < strips.length; i++) assert.ok(strips[i].y < strips[i - 1].y + strips[i - 1].height);

// Duplicate box, separate box, below threshold. Only the first prototype is positive.
const boxes = { dims: [1, 6, 4], data: [
  2, 2, 6, 4,  4, 4, 4, 4,  4, 4, 4, 8,  4, 4, 4, 8,
  0.9, 0.8, 0.7, 0.1,  1, 1, -1, 1,
] };
const proto = { dims: [1, 1, 2, 2], data: [1, 1, 1, 1] };
const mask = new Uint8Array(16);
const tile = { x: 0, y: 1, width: 4, height: 2, sx: 2, sy: 2, padX: 0, padY: 2, inputW: 8, inputH: 8 };
assert.equal(paint(mask, 4, tile, boxes, proto, 0.2), 2);
assert.deepEqual([...mask], [0,0,0,0, 1,1,0,0, 1,1,0,0, 0,0,0,0]);

// One bubble, a lower-scoring SFX at the same place, a faint prediction
// and a sign. Undo padding, scaling and the strip's origin.
const output = { dims: [1, 40, 4], data: [
  10, 10, 30, 50,  14, 14, 14, 14,  8, 8, 8, 8,  8, 8, 8, 8,
  .9, .1, .1, .1,  .1, .1, .34, .1,  .1, .8, .1, .1,  .1, .1, .1, .6,
] };
output.data.push(...new Array(31 * 4).fill(0), 1, 0, 0, -1);
const planes = { dims: [1, 32, 11, 20], data: new Float32Array(32 * 11 * 20) };
for (let i = 0; i < 11 * 20; i++) planes.data[31 * 11 * 20 + i] = i < 3 * 20 ? 1 : -1;
const boxes4 = [];
paint(null, 40, { ...tile, width: 40, height: 20, y: 100, inputW: 80, inputH: 44 }, output, planes, .35, boxes4);
assert.deepEqual([...boxes4[0].mask], [1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0,0,0]);
assert.deepEqual([...boxes4[1].mask], [0,0,0,0, 1,1,1,1, 1,1,1,1, 1,1,1,1]);
assert.deepEqual(Array.from(boxes4, b => [b.left, b.top, b.right, b.bottom, b.type]), [[3,104,7,108,0], [23,104,27,108,3]]);
const whole = { ...boxes4[0], top: 80, bottom: 115, clipped: false };
const fragment = { ...whole, tile: {}, type: 1, top: 105, score: .99, clipped: true };
assert.deepEqual(Array.from(mergeBlocks([fragment, whole, boxes4[1]]), b => b.type), [0,3]);
assert.ok([...tiles(1400, 9800, 2048)].every(t => t.height <= 2048));

async function checkChoice() {
  let prefs = '{"confidence":0.4}';
  let calls = 0, terminated = 0;
  const window = {
    localStorage: { getItem: () => prefs, setItem: (_, value) => { prefs = value; } },
    addEventListener() {},
  };
  const model = Uint8Array.of(1,0,0,0,0,0,0,0,0);
  const box = { left: 0, top: 0, right: 3, bottom: 3, type: 0, mask: model };
  class Worker {
    constructor(url, options) { this.name = options.name; }
    postMessage({ confidence }) {
      if (this.name === "typer") {
        assert.equal(confidence, .35);
        this.onmessage({ data: { blocks: [{ ...box }] } });
        return;
      }
      assert.equal(confidence, 0.4);
      this.onmessage({ data: { error: "model unavailable" } });
    }
    terminate() { terminated++; }
  }
  vm.runInNewContext(source("textmask"), {
    window, Worker, document: { addEventListener() {} }, clearTimeout, setTimeout,
    fetch() { calls++; throw Error("unexpected request"); },
  });
  const api = window.TypeRTextMask;
  assert.equal(api.load().engine, "typer");
  assert.equal(api.load().confidence, .35);
  assert.deepEqual([...api.load().types], [true,true,true,false]);
  prefs = '{"local":false}';
  assert.equal(api.load().engine, "typer");
  prefs = '{"local":true,"confidence":0.4}';
  assert.equal(api.load().engine, "safink");
  api.setEngine("typer");
  api.watch();
  const data = new Uint8ClampedArray(36).fill(255);
  data.fill(0, 16, 19);
  const page = { data, width: 3, height: 3 };
  const { blocks } = await api.detect(page);
  const types = api.load().types;
  assert.deepEqual([...api.combineBlocks(page, blocks, types)], [0,0,0,0,1,0,0,0,0]);
  const changed = api.correctBlock(blocks, blocks[0], 3);
  assert.equal(changed[0].mask, blocks[0].mask);
  assert.equal(blocks[0].type, 0);
  assert.ok(!api.combineBlocks(page, changed, types).some(Boolean));
  types[3] = true;
  api.setTypes(types);
  assert.equal(api.combineBlocks(page, changed, api.load().types)[4], 1);
  assert.equal(api.correctBlock(changed, changed[0], -1).length, 0);
  for (box.type of [1, 2, 3]) {
    const found = await api.detect(page);
    assert.deepEqual([...found.blocks[0].mask], [...model]);
  }
  const grown = await api.detect(page, { grow: 1 });
  assert.deepEqual([...grown.blocks[0].mask], [1,1,0,1,1,0,0,0,0]);
  for (box.mask of [new Uint8Array(9), new Uint8Array(9).fill(1), new Uint8Array(2)]) {
    assert.deepEqual([...(await api.detect(page)).blocks[0].mask], [...blocks[0].mask]);
  }
  // A bubble on paper with art in its box
  box.type = 0;
  box.mask = new Uint8Array([0,0,0,0,1,0,0,0,0]);
  data.fill(0, 20, 23);
  assert.deepEqual([...(await api.detect(page)).blocks[0].mask], [0,0,0,0,1,0,0,0,0]);
  box.mask = model;
  for (let i = 0; i < 9; i++) data[i * 4] = i * 28;
  assert.deepEqual([...(await api.detect(page)).blocks[0].mask], [...model]);
  box.mask = new Uint8Array(9);
  assert.ok((await api.detect(page)).blocks[0].mask.some(Boolean));
  api.setEngine("safink");
  assert.equal(JSON.parse(prefs).engine, "safink");
  assert.equal(JSON.parse(prefs).local, undefined);
  assert.deepEqual(JSON.parse(prefs).types, [true,true,true,true]);
  await assert.rejects(api.detect(page), /model unavailable/);
  assert.equal(terminated, 2);
  assert.equal(calls, 0);
  vm.runInNewContext(source("textmask"), { window });
  assert.equal(window.TypeRTextMask.load().engine, "safink");
  assert.deepEqual([...window.TypeRTextMask.load().types], [true,true,true,true]);
}
checkChoice().then(() => console.log("Local text detection checks passed."));

// Optional integration check with the same headless Chrome as the demos.
// node scripts/test-textmask-local.js --ui
// Only the model's output is synthetic. The selection, masks, history,
// worker lifetime, menus and storage all go through the editor.
async function checkEditor() {
  const { boot } = require("./whats-new-demos/harness");
  process.env.PORT = "0";
  const { browser, page, server, context } = await boot({ profile: "text-types-" + process.pid, dpr: 1 });
  try {
    await context.route("**/textmask-worker.js", (route) => route.fulfill({
      contentType: "text/javascript",
      body: `self.onmessage = () => self.postMessage({ blocks: [
        { type: 0, left: 50, top: 50, right: 100, bottom: 100 },
        { type: 2, left: 120, top: 140, right: 170, bottom: 200, mask: new Uint8Array(3000).fill(1, 1250, 1300) },
        { type: 3, left: 200, top: 200, right: 250, bottom: 240 }
      ] });`,
    }));
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 300;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 300, 300);
      ctx.fillStyle = "black";
      for (const [x, y] of [[70, 70], [140, 160], [220, 220]]) ctx.fillRect(x, y, 10, 10);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await TypeRPhotoshop.ops.openBlob(new File([blob], "types.png"), "types.png");
      TypeRApp.setTool("lasso");
    });
    const detect = async () => {
      await page.locator("#ctxbar .ctxbar__gen").filter({ hasText: "Detect Text" }).click();
      await page.waitForSelector(".text-block");
    };
    const pixels = () => page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      const full = ops.selectionFullMask(app.doc.state.selection);
      return [[10,10],[75,75],[145,165],[225,225]].map(([x,y]) => full?.[y * 300 + x] || 0);
    });
    await detect();
    assert.deepEqual(await pixels(), [0,1,1,0]);
    await page.locator("#ctxbar .text-types input").nth(2).click();
    assert.deepEqual(await pixels(), [0,1,0,0]);
    await page.locator('.text-block[data-kind="2"]').click();
    await page.keyboard.press("2");
    assert.deepEqual(await pixels(), [0,1,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.lasso([[2,2],[22,2],[22,22],[2,22]], "add"));
    await page.keyboard.press("Alt+1");
    assert.deepEqual(await pixels(), [1,0,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.undo());
    assert.deepEqual(await pixels(), [1,1,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.redo());
    assert.deepEqual(await pixels(), [1,0,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.deselect());
    await detect();
    assert.deepEqual(await pixels(), [0,0,1,0]);
    await page.locator('.text-block[data-kind="1"]').click();
    await page.keyboard.press("Delete");
    assert.deepEqual(await pixels(), [0,0,0,0]);
    await page.locator("#ctxbar .text-types input").nth(3).click();
    assert.deepEqual(await pixels(), [0,0,0,1]);
    // The cleanup margin switch is visible only with the desktop Gemini bridge.
    await page.addInitScript(() => {
      window.TypeRDesktop = { gemini: { status: async () => ({ connected: false }), onState() {} } };
    });
    await page.reload();
    assert.deepEqual(await page.evaluate(() => TypeRTextMask.load().types), [false,true,false,true]);
    console.log("Text selection and history checks passed.");
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 900;
      canvas.height = 1100;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "black";
      ctx.fillRect(100, 290, 400, 30);
      ctx.fillRect(200, 560, 100, 60);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await TypeRApp.openFiles([new File([blob], "Selection fixture.png", { type: "image/png" })]);
    });
    await checkSelectionEngines(page);
  } finally {
    await browser.close();
    server.close();
  }
}

// Exercise the real menu, preprocessing, PNG encoder, block filters and margin changes.
// Only inference and the remote service are simulated. A solid answer forces clipping
// at the edges and inside the hole, even when the cleanup margin grows.
async function checkSelectionEngines(page) {
  const { results, width, height } = await page.evaluate(async () => {
    const { app, ops } = TypeRPhotoshop;
    const command = label => TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.label === label).action();
    const source = ops.reshapePage();
    const worker = window.Worker, request = window.fetch;
    const settings = TypeRGenerative.load(), prefs = localStorage.getItem("typer.web.textmask");
    const inputs = [], results = [];
    const inspect = ({ data, width, height, referenceSize }) => {
      let ink = 0, hidden = 0;
      for (let i = 0; i < width * height; i++) {
        const x = i % width, y = Math.floor(i / width);
        if (data[4 * i] < 100) ink++;
        if (x >= 90 && x < 180 && y >= 20 && y < 90 && data[4 * i] !== 255) hidden++;
      }
      inputs.push({ width, height, ink, hidden, referenceSize });
    };
    window.Worker = class {
      constructor(url, options) { this.engine = options.name; }
      terminate() {}
      postMessage(input) {
        inspect(input);
        const { width, height } = input;
        const mask = new Uint8Array(width * height).fill(1);
        const blocks = [{ left: 0, top: 0, right: width, bottom: height, type: 0, mask }];
        if (width === 580) blocks.push({ left: 100, top: 30, right: 160, bottom: 70, type: 1 });
        this.onmessage({ data: this.engine === "typer" ? { blocks } : { mask } });
      }
    };
    window.fetch = async (url, options) => {
      if (String(url).endsWith("/health")) return Response.json({ status: "ok" });
      if (!String(url).includes("/v1/mask?")) return request(url, options);
      const bitmap = await createImageBitmap(options.body.get("file"));
      const { width, height } = bitmap;
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      inspect(ctx.getImageData(0, 0, width, height));
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, width, height);
      return new Response(await canvas.convertToBlob());
    };
    try {
      for (const engine of ["typer", "safink", "online"]) {
        localStorage.setItem("typer.web.textmask", JSON.stringify({ engine, url: "http://127.0.0.1:18790" }));
        TypeRGenerative.save({ ...settings, service: "gemini", oneGeneration: false });
        ops.quietSelection(null, "Clear");
        await command("Text");
        const whole = inputs.pop();
        ops.rectangle(80, 250, 660, 370, "new");
        ops.rectangle(170, 270, 260, 340, "subtract");
        const allowed = ops.selectionFullMask(app.doc.state.selection);
        const check = () => {
          const selection = app.doc.state.selection;
          if (selection?.source !== "text") return false;
          const selected = ops.selectionFullMask(selection);
          return selected.some(Boolean) && !selected.some((v, i) => v && !allowed[i]);
        };
        await command("Text");
        const crop = inputs.pop();
        const clipped = check();
        command("One Generation");
        const margin = TypeRGenerative.load().oneGeneration && check();
        let filtered = true, positioned = true;
        if (engine === "typer") {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const frames = document.querySelectorAll(".text-block");
          const [x, y] = TypeRApp.toScreen(80, 250);
          positioned = frames.length === 1 && Math.abs(parseFloat(frames[0].style.left) - x) < 1 &&
            Math.abs(parseFloat(frames[0].style.top) - y) < 1;
          const toggle = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "1", code: "Digit1", altKey: true, bubbles: true }));
          toggle();
          filtered = !app.doc.state.selection;
          toggle();
          filtered &&= check();
        }
        results.push({ engine, whole, crop, clipped, margin, filtered, positioned });
      }
    } finally {
      window.Worker = worker;
      window.fetch = request;
      TypeRGenerative.save(settings);
      if (prefs === null) localStorage.removeItem("typer.web.textmask");
      else localStorage.setItem("typer.web.textmask", prefs);
    }
    return { results, width: source.width, height: source.height };
  });
  for (const result of results) {
    const { whole, crop, engine } = result;
    assert.deepEqual([whole.width, whole.height], [width, height]);
    assert(crop && crop.width === 580 && crop.height === 120 && crop.ink && !crop.hidden, JSON.stringify(result));
    assert.equal(whole.referenceSize, undefined);
    if (engine !== "online") assert.equal(crop.referenceSize, 1100);
    assert(result.clipped && result.margin && result.filtered && result.positioned, JSON.stringify(result));
    console.log("ok", engine, "selection input, clipping and margin changes");
  }
}

if (process.argv.includes("--ui")) checkEditor();
