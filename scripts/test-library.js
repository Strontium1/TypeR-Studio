// Run with desktop dependencies installed and CHROME pointing to Chrome.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

(async () => {
  const { page, browser, server } = await boot({ profile: "library-" + process.pid, dpr: 1 });
  try {
    const formats = await page.evaluate(async () => {
      const { ops, newCanvas } = TypeRPhotoshop;
      ops.newDocument({ name: "test", width: 640, height: 480, resolution: 72, background: "transparent" });
      TypeRLibrary.show();
      const canvas = newCanvas(80, 60);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "rgba(255,0,0,.5)";
      ctx.fillRect(0, 0, 80, 60);
      const files = [];
      for (const ext of ["jpeg", "webp", "png"]) {
        const blob = await new Promise((ok) => canvas.toBlob(ok, "image/" + ext));
        files.push(new File([blob], "mark." + ext, { type: blob.type }));
      }
      await TypeRLibrary.importFiles(files);
      return files.map((file) => TypeRLibrary.takes(file.name));
    });
    assert.deepEqual(formats, [false, false, false]);
    const tiles = page.locator(".library__tile");
    assert.equal(await tiles.count(), 3);
    await tiles.last().dblclick();
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.at(-1).name === "mark");
    await page.keyboard.press("Enter");
    const placed = await page.evaluate(() => {
      const { app, newCanvas, paintDoc } = TypeRPhotoshop;
      const ctx = newCanvas(640, 480).getContext("2d");
      paintDoc(app.doc, ctx);
      return [...ctx.getImageData(320, 240, 1, 1).data];
    });
    assert.deepEqual(placed, [255, 0, 0, 128]);
    await page.getByTitle("Add Layers or Selection to Library").click();
    await tiles.nth(3).waitFor();
    assert.match(await tiles.last().getAttribute("title"), /80 × 60/);
    await page.evaluate(() => TypeRPhotoshop.ops.selectMask(new Uint8Array(400).fill(1), 20, 20, 310, 230, "test"));
    await page.getByTitle("Add Layers or Selection to Library").click();
    await tiles.nth(4).waitFor();
    assert.match(await tiles.last().getAttribute("title"), /20 × 20/);
    await page.locator(".library__search").fill("selection");
    assert.equal(await tiles.count(), 1);
    await tiles.first().click({ button: "right" });
    await page.getByText("Rename", { exact: true }).last().click();
    await page.locator(".library__search:visible").fill("Watermark");
    await page.keyboard.press("Enter");
    await page.evaluate(() => TypeRPhotoshop.ops.newDocument({ name: "larger", width: 1280, height: 960, resolution: 72 }));
    await tiles.last().dblclick();
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.at(-1).name === "Watermark");
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => {
      const { app, newCanvas, paintDoc, alphaBounds } = TypeRPhotoshop;
      const canvas = newCanvas(1280, 960);
      paintDoc(app.doc, canvas.getContext("2d"));
      return alphaBounds(canvas);
    }), { left: 620, top: 460, right: 660, bottom: 500 });
    // A real worker job, then two crossing strokes of its result. The
    // intersection must retain the exact coverage of a single fill.
    await page.evaluate(async () => {
      const { app, ops, newCanvas } = TypeRPhotoshop;
      ops.newDocument({ name: "Screen", width: 640, height: 480, resolution: 72 });
      const bitmap = newCanvas(160, 160);
      const ctx = bitmap.getContext("2d");
      for (let y = 0; y < 160; y += 8) for (let x = 0; x < 160; x += 8) {
        ctx.beginPath();
        ctx.arc(x + 4, y + 4, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ops.newLayer("Sample", undefined, { bitmap, left: 0, top: 0 });
      ops.selectMask(new Uint8Array(160 * 160).fill(1), 160, 160, 0, 0, "test");
      await TypeRLibrary.copyTone();
      ops.deselect();
      ops.newLayer("Strokes");
      Object.assign(app.doc.view, { zoom: 1, x: 0, y: 0, fitted: false });
      TypeRApp.viewChanged();
    });
    await page.locator(".library__tones").getByText("Brush", { exact: true }).click();
    const stage = await page.locator("#stage").boundingBox();
    const drag = async (x, y, endX, endY) => {
      await page.mouse.move(stage.x + x, stage.y + y);
      await page.mouse.down();
      await page.mouse.move(stage.x + endX, stage.y + endY, { steps: 8 });
      await page.mouse.up();
    };
    await drag(180, 240, 380, 240);
    await drag(280, 160, 280, 320);
    const difference = await page.evaluate(() => {
      const { app, newCanvas, paintDoc } = TypeRPhotoshop;
      const ctx = newCanvas(640, 480).getContext("2d");
      paintDoc(app.doc, ctx);
      const data = ctx.getImageData(270, 230, 20, 20).data;
      const { paperAt } = TypeRLibrary.preset().brush;
      let error = 0;
      for (let i = 0; i < 400; i++) {
        const a = paperAt(270 + i % 20, 230 + Math.floor(i / 20));
        error = Math.max(error, Math.abs(data[4 * i + 3] - Math.round(255 * a)));
      }
      return error;
    });
    assert.ok(difference <= 1, "overlapping strokes changed the dots");
    await page.locator(".library__tones").getByText("Gradient", { exact: true }).click();
    const history = () => page.evaluate(() => TypeRPhotoshop.app.doc.historyIndex);
    const before = await history();
    await drag(100, 200, 400, 200);
    assert.equal(await history(), before + 1);
    await page.evaluate(() => TypeRPhotoshop.ops.undo());
    assert.equal(await history(), before);
    console.log("Library OK");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
