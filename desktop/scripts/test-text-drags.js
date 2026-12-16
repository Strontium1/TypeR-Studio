// Exercise the same border drags at several type sizes without loading a user's projects.
// Set TYPER_TEST_FONT to a local OTF or TTF to repeat with a particular face.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { withEditor } = require("./text-edit-fixture");
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

withEditor(async page => {
  const font = process.env.TYPER_TEST_FONT;
  if (font) {
    await page.evaluate(async ({ name, data }) => {
      const file = new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name);
      const { added: [face] } = await TypeRFonts.addFiles([file]);
      Object.assign(TypeRPhotoshop.app.textDefaults, { font: face.postScriptName, family: face.family, style: face.style });
    }, { name: path.basename(font), data: fs.readFileSync(font).toString("base64") });
  }
  await page.evaluate(async () => {
    const { app, ops } = TypeRPhotoshop;
    await TypeRFonts.ready([app.textDefaults.font]);
    ops.newDocument({ name: "Gestures.psd", width: 2000, height: 2800, resolution: 300, background: "white" });
    TypeRApp.setTool("text");
  });
  await paint(page);

  async function edit(size, zoom) {
    await page.evaluate(({ size, zoom }) => {
      const { app, ops } = TypeRPhotoshop;
      TypeRApp.endEdit();
      const rect = document.getElementById("stage").getBoundingClientRect();
      Object.assign(app.doc.view, { zoom, x: rect.width / 2 - 1000 * zoom, y: rect.height / 2 - 1400 * zoom, fitted: false });
      app.textDefaults.size = size;
      const layer = ops.newText(1000, 1400 + size * 1.4, "TEST");
      TypeRApp.beginEdit(layer);
    }, { size, zoom });
    await paint(page);
    return page.locator("#layer-box").boundingBox();
  }

  async function drag(x, y, dx = 60, dy = 25) {
    await page.mouse.move(x, y);
    const cursor = await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
    await paint(page);
    return cursor;
  }

  const editing = () => page.evaluate(() => TypeRApp.isEditing() && document.activeElement.id === "editor");
  const angle = () => page.evaluate(() => TypeRPhotoshop.turnOf(TypeRApp.activeLayer()));
  const command = process.platform === "darwin" ? "Meta" : "Control";
  const undo = async () => {
    await page.keyboard.press(command + "+z");
    await paint(page);
  };
  const checkMove = async (before, x, y) => {
    const cursor = await drag(x, y);
    const after = await page.locator("#layer-box").boundingBox();
    assert.ok(after && Math.abs(after.x - before.x - 60) <= 1 && Math.abs(after.y - before.y - 25) <= 1,
      `move failed, ${JSON.stringify({ before, after, cursor })}`);
    assert.equal(cursor, "move");
    assert.ok(await editing());
    await undo();
    assert.deepEqual(await page.locator("#layer-box").boundingBox(), before);
  };
  for (const size of [50, 300]) {
    for (const zoom of [0.382, 0.181, 0.444, 0.516]) {
      const box = await edit(size, zoom);
      const x = box.x + box.width * 0.73;
      await checkMove(box, x, box.y - 40);
      assert.match(await drag(x, box.y - 18), /^url\(/);
      assert.ok(Math.abs(await angle()) > 0.01);
      assert.ok(await editing());
      await undo();
      assert.equal(await angle(), 0);
      assert.deepEqual(await page.locator("#layer-box").boundingBox(), box);
      console.log("PASS move, rotate and undo", size, "pt at", zoom);
    }
  }

  // A zoom can move the frame out from under a stationary mouse.
  const large = await edit(300, 0.382);
  const x = large.x + large.width * 0.73;
  const y = large.y - 40;
  const cursorAt = (x, y) => page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]);
  await page.mouse.move(x, y);
  assert.equal(await cursorAt(x, y), "move");
  await page.evaluate(() => TypeRApp.zoomTo(0.1));
  await paint(page);
  assert.equal(await cursorAt(x, y), "text", "zoom must update the cursor before the next mouse movement");
  console.log("PASS stationary cursor after zoom");

  const box = await edit(100, 0.382);
  const topX = box.x + box.width * 0.72;
  const middle = box.y + box.height / 2;
  await page.mouse.move(topX, middle);
  await page.keyboard.down(command);
  assert.equal(await cursorAt(topX, middle), "move", "Ctrl inside the frame");
  await checkMove(box, topX, middle);
  await page.keyboard.up(command);
  await page.mouse.move(topX, box.y - 90);
  await page.keyboard.down(command);
  assert.match(await cursorAt(topX, box.y - 90), /^url\(/);
  await drag(topX, box.y - 90);
  await page.keyboard.up(command);
  assert.ok(Math.abs(await angle()) > 0.01);
  await undo();
  assert.deepEqual(await page.locator("#layer-box").boundingBox(), box);
  console.log("PASS Ctrl/Cmd inside moves and outside rotates");

  // Pressing in the word and dragging through the right edge should select, never turn.
  await drag(box.x + box.width / 2, middle, box.width / 2 + 40, 0);
  assert.equal(await cursorAt(box.x + box.width + 40, middle), "move", "release restores the drag cursor");
  const selection = await page.locator("#editor").evaluate(e => [e.selectionStart, e.selectionEnd]);
  assert.ok(selection[0] > 0 && selection[0] < selection[1] && selection[1] === 4, JSON.stringify(selection));
  assert.deepEqual(await page.locator("#layer-box").boundingBox(), box);
  await page.keyboard.type("X");
  assert.equal(await page.locator("#editor").inputValue(), "TEST".slice(0, selection[0]) + "X");
  await undo();
  console.log("PASS text selection across border, typing and undo");

  const sizeOf = () => page.evaluate(() => TypeRApp.activeLayer().params.layerText.textStyleRange[0].textStyle.size);
  const right = box.x + box.width;
  assert.match(await drag(right, box.y, 55, -20), /resize/);
  assert.ok(await page.locator("#layer-box.box--paragraph").isVisible());
  assert.equal(await sizeOf(), 100);
  await undo();
  await page.keyboard.down(command);
  await drag(right, box.y, 55, -20);
  await page.keyboard.up(command);
  assert.ok(await sizeOf() > 100);
  await undo();
  assert.equal(await sizeOf(), 100);
  console.log("PASS top-right handle resizes the box or scales letters with Ctrl/Cmd");

  // Keep the bottom edge accessible, and use an integer-aligned paragraph frame
  // to check both sides of the two exact cutoffs without rounding the glyph bounds.
  await page.evaluate(() => {
    const { app, ops } = TypeRPhotoshop;
    TypeRApp.endEdit();
    const bar = TypeRApp.MENUS.find(([name]) => name === "Window")[1].find(item => item?.label === "Contextual Task Bar");
    if (bar.check()) bar.action();
    const rect = document.getElementById("stage").getBoundingClientRect();
    Object.assign(app.doc.view, { x: Math.floor(rect.width / 2) - 500, y: Math.floor(rect.height / 2) - 700, zoom: 0.5 });
    app.textDefaults.size = 38;
    TypeRApp.beginEdit(ops.newText(600, 1100, "TEST", { width: 800, height: 500, autoHeight: false }));
  });
  await paint(page);
  const para = await page.locator("#layer-box.box--paragraph").boundingBox();
  // Playwright includes the one-pixel SVG stroke in the bottom and right bounds.
  const bottomEdge = para.y + para.height - 1;
  const rightEdge = para.x + para.width - 1;
  const px = para.x + 90;
  const py = para.y + 75;
  for (const offset of [22, 23, 70, 71]) {
    for (const [x, y] of [[px, para.y - offset], [px, bottomEdge + offset],
      [para.x - offset, py], [rightEdge + offset, py]]) {
      await page.mouse.move(x, y);
      const cursor = await cursorAt(x, y);
      if (offset === 22) assert.match(cursor, /^url\(/, "rotate at 22 px");
      else assert.equal(cursor, offset === 71 ? "text" : "move", "cursor at " + offset + " px");
    }
  }
  for (const x of [para.x, rightEdge]) {
    for (const y of [para.y, bottomEdge]) {
      await page.mouse.move(x, y);
      assert.match(await cursorAt(x, y), /resize/);
    }
  }
  await checkMove(para, px, bottomEdge + 40);
  console.log("PASS paragraph handles and all sides at 22, 23, 70 and 71 px");

  // Keep typing in a rotated frame. Measure from its actual handles.
  await page.keyboard.down("Shift");
  await drag(px, para.y - 18, 125, 0);
  await page.keyboard.up("Shift");
  const degrees = await angle() * 180 / Math.PI;
  assert.ok(Math.abs(degrees) > 1 && Math.abs(degrees - Math.round(degrees / 15) * 15) < 0.01);
  const corners = () => page.locator("#handles .handle--turned").evaluateAll(nodes => nodes.slice(0, 2).map(node => {
    const r = node.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  }));
  const [[ax, ay], [bx, by]] = await corners();
  const theta = await angle();
  const above = d => [ax + (bx - ax) / 4 + Math.sin(theta) * d, ay + (by - ay) / 4 - Math.cos(theta) * d];
  assert.equal(await drag(...above(40)), "move");
  const [[cx, cy]] = await corners();
  assert.ok(Math.abs(cx - ax - 60) <= 1 && Math.abs(cy - ay - 25) <= 1);
  await undo();
  assert.match(await drag(...above(18)), /^url\(/);
  assert.ok(Math.abs(await angle() - theta) > 0.01);
  await undo();
  await page.mouse.click(...above(40));
  assert.equal(await page.evaluate(() => TypeRApp.isEditing()), false);
  console.log("PASS Shift snapping, turned frame move and rotation, click to finish");

  // Even when the handles are close together the middle must still take a caret.
  const tiny = await edit(6, 0.02);
  const center = [tiny.x + tiny.width / 2, tiny.y + tiny.height / 2];
  await page.mouse.move(...center);
  assert.equal(await cursorAt(...center), "text");
  await page.mouse.click(...center);
  assert.ok(await page.locator("#editor").evaluate(e => e.selectionStart === e.selectionEnd));
  console.log("PASS small text keeps an editable center");
});
