// node scripts/test-tiff.js (same Chrome and desktop dependencies as the demos)
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

// A WhiteIsZero, 3 × 2 strip, turned clockwise. No TIFF encoder needed.
function fixture(compression = 1, strip = [0, 1, 2, 3, 4, 5], photo = 0, samples = 1) {
  const tags = [
    [256, 3], [257, 2], [258, compression === 4 ? 1 : 8], [259, compression], [262, photo], [273, 0, 4], [274, 6],
    [277, samples], [278, 2], [279, strip.length], [282, 0, 5], [296, 2],
  ];
  const end = 8 + 2 + tags.length * 12 + 4;
  const bytes = Buffer.alloc(end + 8 + strip.length);
  bytes.write("II*");
  bytes.writeUInt32LE(8, 4);
  bytes.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, value, type = 3], i) => {
    const at = 10 + i * 12;
    bytes.writeUInt16LE(tag, at);
    bytes.writeUInt16LE(type, at + 2);
    bytes.writeUInt32LE(1, at + 4);
    bytes.writeUInt32LE(tag === 273 ? end + 8 : tag === 282 ? end : value, at + 8);
  });
  bytes.writeUInt32LE(600, end);
  bytes.writeUInt32LE(1, end + 4);
  bytes.set(strip, end + 8);
  return [...bytes];
}

async function run() {
  const { page, browser, server } = await boot({ profile: "-tiff-" + process.pid });
  try {
    // Single strips written by Pillow. The G4 one encodes 011 / 101.
    const fixtures = [
      fixture(),
      fixture(5, [128, 0, 0, 32, 32, 24, 16, 11, 1]),
      fixture(32773, [2, 0, 1, 2, 2, 3, 4, 5]),
      fixture(8, [120, 156, 99, 96, 100, 98, 102, 97, 5, 0, 0, 41, 0, 16]),
      fixture(4, [10, 130, 80, 1, 0, 16]),
      // RGB and a channel saved beside it, which is no transparency
      fixture(1, [0, 1, 2, 3, 4, 5].flatMap((red) => [red, 9, 9, 0]), 2, 4),
    ];
    const result = await page.evaluate(async ([source, ...strips]) => {
      const file = (name, bytes = source) => new File([new Uint8Array(bytes)], name);
      const one = file("01.TIF"), two = file("02.tiff");
      const { ops, app } = TypeRPhotoshop;
      const describe = (doc) => {
        const ctx = doc.state.layers[0].bitmap.getContext("2d");
        const pixels = ctx.getImageData(0, 0, doc.width, doc.height).data;
        return [doc.width, doc.height, doc.resolution, ...pixels.filter((_, i) => i % 4 === 0)];
      };
      const batch = [];
      for (const bytes of strips) {
        const detached = await ops.readDetached(file(two.name, bytes), two.name);
        batch.push(describe(detached));
        ops.dropDetached(detached);
      }
      const broken = file("bad.tif", source.slice(0, -1));
      const refused = await ops.readDetached(broken, broken.name).then(() => false, (error) => error.tiff);
      const worker = new Worker("flow-worker.js");
      const ask = (ask) => new Promise((resolve, reject) => {
        worker.onerror = reject;
        worker.onmessage = ({ data }) => {
          if (!data.ready) data.error ? reject(new Error(data.error)) : resolve(data);
        };
        worker.postMessage({ id: 1, ask, file: two, longest: 100 });
      });
      const { size } = await ask("size");
      const { bitmap } = await ask("picture");
      const picture = [bitmap.width, bitmap.height];
      bitmap.close();
      worker.terminate();
      await TypeRApp.openChapter([two, one]);
      const chapter = TypeRApp.chapter().pages.map((page) => page.name);
      TypeRSession.flush();
      return { batch, refused, size, picture, chapter, opened: describe(app.doc) };
    }, fixtures);
    const pixels = [2, 3, 600, 252, 255, 251, 254, 250, 253];
    assert.deepEqual(result, { batch: [pixels, pixels, pixels, [2, 3, 600, 0, 255, 255, 0, 0, 0], [2, 3, 600, 3, 0, 4, 1, 5, 2]], refused: true, size: [2, 3], picture: [2, 3], chapter: ["01.TIF", "02.tiff"], opened: pixels });
    await page.waitForFunction(() => TypeRSession.isKept(TypeRPhotoshop.app.doc));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted && !TypeRSession.restoring());
    assert.deepEqual(await page.evaluate(() => {
      const doc = TypeRPhotoshop.app.doc;
      return [doc.name, doc.width, doc.height, doc.resolution];
    }), ["01.TIF", 2, 3, 600]);
    assert.deepEqual(await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const original = await root.getFileHandle("01.TIF", { create: true });
      window.showSaveFilePicker = async () => original;
      const refused = !(await TypeRApp.save());
      const untouched = (await original.getFile()).size === 0;
      let target;
      window.showSaveFilePicker = async ({ suggestedName }) => (target = await root.getFileHandle(suggestedName, { create: true }));
      await TypeRApp.save();
      return [refused, untouched, target.name, await (await target.getFile()).slice(0, 4).text()];
    }), [true, true, "01.psd", "8BPS"]);
    console.log("TIFF pages, Flow, chapter, session, PSD saving and truncated file OK");
  } finally {
    await browser.unrouteAll({ behavior: "ignoreErrors" });
    await browser.close();
    server.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
