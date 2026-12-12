// Run with desktop's dependencies installed and CHROME pointing to a Chrome executable.
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ profile: "export-" + process.pid });
  try {
    // Bypass only the choices that require a person. Keep the actual writers and encoders.
    const source = fs.readFileSync(path.join(__dirname, "../web/app.js"), "utf8")
      .replace("window.TypeRApp = {", "window.TypeRApp = { exportInDesign, nextPaint,")
      .replace("const choice = await askBatchSave();", "const choice = { ...window.batch, items: openForBatch() };")
      .replace("const quality = await askQuality(type, T(\"Export\"));", "const quality = 95;");
    await page.route("**/web/app.js", (route) => route.fulfill({ contentType: "application/javascript", body: source }));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(async () => {
      const { app, ops } = TypeRPhotoshop;
      const canvas = (width, color) => {
        const c = document.createElement("canvas");
        c.width = width;
        c.height = 64;
        c.getContext("2d").fillStyle = color;
        c.getContext("2d").fillRect(0, 0, width, 64);
        return c;
      };
      for (const [name, color] of [["one.png", "red"], ["two.png", "blue"]]) {
        const blob = await new Promise((done) => canvas(64, color).toBlob(done));
        await ops.openBlob(new File([blob], name), name);
        ops.newLayer("TypeR Clean", undefined, { clean: true, bitmap: canvas(32, "white") });
      }
      window.pages = app.docs.slice();
      window.folder = await navigator.storage.getDirectory();
    });
    await page.evaluate(async () => {
      let painted = false;
      requestAnimationFrame(() => { painted = true; });
      await TypeRApp.nextPaint();
      if (!painted) throw new Error("Visible progress skipped its frame");
    });
    for (const mode of ["before", "during"]) {
      for (const command of ["saveAs", "save", "png", "jpeg", "webp", "all", "idml", "batch", "action"]) {
        const result = await page.evaluate(async ({ mode, command }) => {
          const A = TypeRApp;
          const { app, ops, paintDoc } = TypeRPhotoshop;
          const [one, two] = pages;
          A.switchDoc(one);
          const root = await folder.getDirectoryHandle(crypto.randomUUID(), { create: true });
          const encoded = [];
          const toBlob = HTMLCanvasElement.prototype.toBlob;
          let picked = false;
          let encodedBeforePicker = false;
          window.showSaveFilePicker = ({ suggestedName }) => {
            picked = true;
            return root.getFileHandle(suggestedName, { create: true });
          };
          const downloads = [];
          HTMLAnchorElement.prototype.click = function () {
            downloads.push(fetch(this.href).then(async (r) => new File([await r.blob()], this.download)));
          };
          const action = command === "action" ? TypeRATN.action("Flatten", [TypeRATN.make.flattenImage()]) : null;
          window.batch = { root, action, settings: { formats: { png: true }, fit: { png: { on: true, width: 16 } } } };
          const frame = window.requestAnimationFrame;
          const paused = [];
          const batchJob = ["batch", "action"].includes(command);
          const image = ["png", "jpeg", "webp"].includes(command);
          HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
            if (image && !picked) encodedBeforePicker = true;
            if (batchJob && this.width === 16) encoded.push(this);
            return toBlob.call(this, callback, ...args);
          };
          let hidden = false;
          Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
          const hide = () => {
            hidden = true;
            document.dispatchEvent(new Event("visibilitychange"));
          };
          window.requestAnimationFrame = (fn) => {
            // Let the first batch page finish, then hide while waiting for the next frame.
            if (!hidden && batchJob && !encoded.length) return frame(fn);
            paused.push(fn);
            if (!hidden) queueMicrotask(hide);
            return -paused.length;
          };
          if (mode === "before") hide();
          const run = () => {
            if (command === "saveAs") return A.saveAs();
            if (command === "save") return A.save();
            if (command === "all") return A.exportAllPages("image/png");
            if (command === "idml") return A.exportInDesign();
            if (["batch", "action"].includes(command)) return A.batchSave();
            return A.exportImage("image/" + command);
          };
          if (command === "save") ops.newLayer("Saved after Save As");
          const job = run();
          if (["saveAs", "save", "png", "jpeg", "webp"].includes(command)) {
            if (!hidden) hide();
            A.switchDoc(two);
          }
          const stalled = await Promise.race([job.then(() => false), new Promise((done) => setTimeout(() => done(true), 2000))]);
          HTMLCanvasElement.prototype.toBlob = toBlob;
          window.requestAnimationFrame = frame;

          delete document.hidden;
          document.dispatchEvent(new Event("visibilitychange"));
          paused.forEach((fn) => frame(fn));
          await job;
          const files = await Promise.all(downloads);
          if (command === "save") files.push(await one.handle.getFile());
          for await (const handle of root.values()) files.push(await handle.getFile());
          const pictures = [];
          for (const file of files) {
            if (file.name.endsWith(".idml")) {
              const zip = TypeRKit.zipEntries(await file.arrayBuffer());
              for (const entry of zip.entries.filter((e) => e.name.startsWith("Spreads/"))) {
                const xml = new TextDecoder().decode(await zip.read(entry));
                const data = xml.match(/<!\[CDATA\[(iVBOR[^\]]+)/)[1];
                pictures.push(await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob()));
              }
            } else if (file.name.endsWith(".psd")) {
              const doc = await ops.readDetached(file, file.name);
              if (command === "save" && !doc.state.layers.some((layer) => layer.name === "Saved after Save As")) throw new Error("Stale PSD");
              const c = document.createElement("canvas");
              c.width = doc.width;
              c.height = doc.height;
              paintDoc(doc, c.getContext("2d"), { keep: true });
              pictures.push(c);
              ops.dropDetached(doc);
            } else pictures.push(await createImageBitmap(file));
          }
          const pixels = pictures.map((picture) => {
            const c = document.createElement("canvas").getContext("2d");
            c.drawImage(picture, 0, 0);
            const pixel = (x) => [...c.getImageData(picture.width * x, picture.height / 2, 1, 1).data];
            return [pixel(0.25), pixel(0.75)];
          });
          const retained = batchJob && (encoded.length !== 2 || encoded.some((c) => c.width || c.height));
          return { stalled, pixels, hidden, retained, encodedBeforePicker };
        }, { mode, command });
        const many = ["all", "batch", "action", "idml"].includes(command);
        const colors = result.pixels.map(([clean, art]) => {
          if (clean.some((v) => v < 235) || art[3] !== 255 || art[1] > 20) return "?";
          return art[0] > 235 && art[2] < 20 ? "R" : art[2] > 235 && art[0] < 20 ? "B" : "?";
        }).sort().join("");
        const pass = result.hidden && !result.stalled && !result.retained && !result.encodedBeforePicker && colors === (many ? "BR" : "R");
        console.log(command, mode, pass ? "OK" : JSON.stringify(result));
        if (!pass) process.exitCode = 1;
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
