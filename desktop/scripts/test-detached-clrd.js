// Regression tests for the detached "Base Image" + "CLRD" group helpers used by the batch-save
// CLRD action. Rebuild content after editing web/photoshop.js, then run from desktop/:
//   npm run content && node scripts/test-detached-clrd.js
// Pass a packaged executable as the first argument to test a build instead of the sources.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");

const desktop = path.resolve(__dirname, "..");
const work = path.join(desktop, "dist");
const executable = process.argv[2];

const near = (actual, expected, tolerance = 4) =>
  Array.isArray(expected)
    ? actual.length === expected.length && actual.every((value, i) => near(value, expected[i], tolerance))
    : Math.abs(actual - expected) <= tolerance;

async function main() {
  fs.mkdirSync(work, { recursive: true });
  const profile = fs.mkdtempSync(path.join(work, "detached-clrd-"));
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9" };
  delete env.ELECTRON_RUN_AS_NODE;
  let electron;
  try {
    electron = await _electron.launch({ executablePath: executable || require("electron"), args: executable ? [] : [desktop], env });
    const page = await electron.firstWindow();
    page.setDefaultTimeout(15000);
    await page.route("https://**/*", (route) => route.abort());
    await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"));
    await page.evaluate(() => document.querySelector("dialog.onboard .onboard__skip")?.click());
    await page.waitForFunction(() => window.TypeRApp?.booted);

    const report = await page.evaluate(async () => {
      const { ops, newCanvas, app } = window.TypeRPhotoshop;
      const W = 24, H = 16;
      const px = (canvas, x, y) => Array.from(canvas.getContext("2d").getImageData(x, y, 1, 1).data);
      const maskPx = (mask) => {
        if (!mask || !mask.canvas) return null;
        const c = mask.canvas;
        const sample = (x, y) => px(c, x, y)[0];
        return {
          size: [c.width, c.height],
          left: mask.left,
          top: mask.top,
          defaultColor: mask.defaultColor,
          tl: sample(0, 0),
          tr: sample(c.width - 1, 0),
          bl: sample(0, c.height - 1),
          br: sample(c.width - 1, c.height - 1),
          center: sample(Math.floor(c.width / 2), Math.floor(c.height / 2)),
        };
      };
      const snapshot = (doc) => ({
        width: doc.width,
        height: doc.height,
        names: doc.state.layers.map((l) => l.name),
        kinds: doc.state.layers.map((l) => l.kind),
        ids: doc.state.layers.map((l) => l.id),
        pixels: doc.state.layers.map((l) => (l.bitmap ? [px(l.bitmap, 6, 8), px(l.bitmap, 18, 8)] : null)),
        historyLength: doc.history.length,
        historyIndex: doc.historyIndex,
      });

      // A page with red on the left and transparency on the right: flattening must put white behind it.
      const src = ops.newDocument({ name: "Source", width: W, height: H, resolution: 72 });
      const art = newCanvas(W, H);
      const ctx = art.getContext("2d");
      ctx.fillStyle = "#c33";
      ctx.fillRect(0, 0, W / 2, H);
      ops.newLayer("Art", undefined, { bitmap: art });
      const before = snapshot(src);

      const detached = ops.detachedFlattenedCopy(src, "Base Image");
      const base = detached && detached.state && detached.state.layers[0];
      const copy = {
        exists: Boolean(detached && detached.state),
        inAppDocs: app.docs.some((d) => d.id === detached.id),
        isAppDoc: app.doc.id === detached.id,
        ...snapshot(detached),
        locked: base ? Boolean(base.locked) : null,
        isBackground: base ? Boolean(base.isBackground) : null,
        baseLeft: base && base.bitmap ? px(base.bitmap, 6, 8) : null,
        baseRight: base && base.bitmap ? px(base.bitmap, 18, 8) : null,
      };
      const afterCopy = snapshot(src);

      const cases = [];
      const inputs = [
        ["no-mask", null],
        ["white-mask", new Uint8Array(W * H).fill(1)],
        ["black-mask", new Uint8Array(W * H).fill(0)],
        // Two bars inside the page exercise both the offset and black pixels within the mask.
        ["split-mask", Uint8Array.from({ length: W * H }, (_, i) => {
          const x = i % W, y = Math.floor(i / W);
          return y >= 3 && y < 11 && (x >= 4 && x < 7 || x >= 12 && x < 15) ? 1 : 0;
        })],
      ];
      for (const [label, mask] of inputs) {
        const doc = ops.detachedFlattenedCopy(src, "Base Image");
        ops.addDetachedGroup(doc, "CLRD", mask);
        const g = doc.state.layers.find((l) => l.name === "CLRD");
        const b = doc.state.layers.find((l) => l.name === "Base Image");
        const entry = {
          label,
          groupId: g && g.id,
          groupKind: g && g.kind,
          names: doc.state.layers.map((l) => l.name),
          kinds: doc.state.layers.map((l) => l.kind),
          baseLeft: b && b.bitmap ? px(b.bitmap, 6, 8) : null,
          baseRight: b && b.bitmap ? px(b.bitmap, 18, 8) : null,
          mask: maskPx(g && g.mask),
        };

        const filename = label === "split-mask" ? "batch.psb" : "batch.psd";
        const bytes = await window.TypeRPSD.write(doc, filename);
        const read = await window.TypeRPSD.read(bytes, filename, new File([bytes], filename));
        const rg = read.layers.find((l) => l.name === "CLRD");
        const rb = read.layers.find((l) => l.name === "Base Image");
        entry.read = {
          names: read.layers.map((l) => l.name),
          kinds: read.layers.map((l) => l.kind),
          baseLeft: rb && rb.bitmap ? px(rb.bitmap, 6, 8) : null,
          baseRight: rb && rb.bitmap ? px(rb.bitmap, 18, 8) : null,
          mask: maskPx(rg && rg.mask),
        };
        cases.push(entry);
      }

      return { before, copy, afterCopy, cases, afterAll: snapshot(src) };
    });

    const { before, copy, afterCopy, cases, afterAll } = report;

    // detachedFlattenedCopy: one white-backed, unlocked raster with the exact name, detached from the app.
    assert.ok(copy.exists, "detachedFlattenedCopy returned a doc");
    assert.equal(copy.inAppDocs, false, "the copy is not added to app.docs");
    assert.equal(copy.isAppDoc, false, "the copy is not made the active doc");
    assert.deepEqual(copy.names, ["Base Image"], "the copy has one layer named exactly Base Image");
    assert.deepEqual(copy.kinds, ["raster"], "that layer is a raster");
    assert.equal(copy.locked, false, "the raster is unlocked");
    assert.equal(copy.isBackground, false, "the raster is a normal layer, not a Background");
    assert.equal(copy.width, before.width);
    assert.equal(copy.height, before.height);
    assert.ok(near(copy.baseLeft, [204, 51, 51, 255]), "source ink is in the flattened raster");
    assert.ok(near(copy.baseRight, [255, 255, 255, 255]), "transparent pages become white");
    assert.deepEqual(afterCopy, before, "detachedFlattenedCopy leaves the source untouched");

    // addDetachedGroup: an empty top group, an optional page-sized binary mask, the source still untouched.
    for (const entry of cases) {
      assert.deepEqual(entry.names, ["Base Image", "CLRD"], `${entry.label}: CLRD sits above Base Image`);
      assert.deepEqual(entry.kinds, ["raster", "group"], `${entry.label}: CLRD is a group`);
      assert.ok(entry.groupId, `${entry.label}: the CLRD group was added`);
      assert.equal(entry.groupKind, "group", `${entry.label}: CLRD is a group layer`);
      assert.ok(near(entry.baseLeft, [204, 51, 51, 255]), `${entry.label}: base image is unchanged`);
      assert.ok(near(entry.baseRight, [255, 255, 255, 255]), `${entry.label}: base image is unchanged`);

      // Masks are stored over the bounds of the 1s, black outside. An all-zero mask has no
      // occupied bounds, so it leaves the empty group without a mask at all.
      if (entry.label === "no-mask" || entry.label === "black-mask") {
        assert.equal(entry.mask, null, `${entry.label}: no mask is stored`);
      } else if (entry.label === "white-mask") {
        assert.deepEqual(entry.mask.size, [before.width, before.height], "white mask covers the page");
        assert.equal(entry.mask.left, 0);
        assert.equal(entry.mask.top, 0);
        for (const corner of ["tl", "tr", "bl", "br"]) assert.ok(entry.mask[corner] >= 250, `white mask reveals at ${corner}`);
      } else {
        assert.deepEqual(entry.mask.size, [11, 8], "split mask keeps only the occupied bounds");
        assert.equal(entry.mask.left, 4);
        assert.equal(entry.mask.top, 3);
        assert.equal(entry.mask.defaultColor, 0, "outside the mask is hidden");
        assert.equal(entry.mask.center, 0, "the gap between bars is hidden");
        for (const corner of ["tl", "tr", "bl", "br"]) assert.ok(entry.mask[corner] >= 250, "the 1s become white");
      }

      // Real PSD write/read roundtrip: the saved CLRD file keeps the structure and the pixels.
      assert.deepEqual(entry.read.names, entry.names, `${entry.label}: roundtrip keeps names and order`);
      assert.deepEqual(entry.read.kinds, entry.kinds, `${entry.label}: roundtrip keeps layer kinds`);
      assert.ok(near(entry.read.baseLeft, [204, 51, 51, 255]), `${entry.label}: roundtrip keeps base pixels`);
      assert.ok(near(entry.read.baseRight, [255, 255, 255, 255]), `${entry.label}: roundtrip keeps white backing`);
      assert.deepEqual(entry.read.mask, entry.mask, `${entry.label}: roundtrip keeps mask bounds, pixels and default color`);
    }
    assert.deepEqual(afterAll, before, "all detached operations leave the source untouched");

    console.log("ok: detachedFlattenedCopy and addDetachedGroup build a base image and masked CLRD groups that survive a PSD roundtrip");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    const child = electron?.process();
    if (child?.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      await electron.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await exited;
    }
    const resolved = fs.realpathSync(profile);
    assert.equal(path.dirname(resolved), fs.realpathSync(work));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
