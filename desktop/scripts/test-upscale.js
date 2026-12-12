// env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/test-upscale.js /path/to/TypeR-MangaJaNai
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { files, status } = require("../src/upscale");
const dir = path.resolve(process.argv[2]);
app.whenReady().then(async () => {
  assert.ok(status(dir).ready);
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  await win.loadFile(path.resolve(__dirname, "../../web/upscale-worker.js"));
  const source = fs.readFileSync(path.resolve(__dirname, "../../web/upscale-worker.js"), "utf8");
  const paths = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, path.join(dir, f.name)]));
  const results = await win.webContents.executeJavaScript(`(${run})(${JSON.stringify(source)},${JSON.stringify(paths)})`);
  for (const [key, width, height, tiles, device, pixel] of results) {
    console.log({ key, width, height, tiles, device, pixel });
    assert.ok(["1200", "color"].includes(key));
    assert.deepEqual([width, height, tiles], [58, 802, device === "CPU" ? 3 : 2]);
    assert.ok(pixel[0] > 100 && pixel[3] === 255);
    assert.ok(key === "color" ? pixel[0] > pixel[2] + 50 : pixel[0] === pixel[2]);
  }
  assert.deepEqual(results.map(r => r[0]), ["1200", "color"]);
}).then(() => app.exit(0), e => { console.error(e); app.exit(1); });

async function run(source, paths) {
  const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
  const read = key => new Uint8Array(require("fs").readFileSync(paths[key]));
  let device, tiles, count;
  function call(message) {
    return new Promise((resolve, reject) => {
      worker.onerror = e => reject(Error(e.message));
      worker.onmessage = ({ data }) => {
        if (data.done) { device = data.device; tiles = data.done; count = data.count; }
        else if (data.error) reject(Error(data.error));
        else resolve(data.value);
      };
      worker.postMessage(message);
    });
  }
  await call({ runtime: read("runtime"), wasm: read("wasm") });
  for (const [height, expected] of [[1250, 1200], [1251, 1300], [1390, 1400], [1500, 1500], [1760, 1600], [1984, 1920], [2200, 2048]]) {
    const page = new OffscreenCanvas(13, height);
    page.getContext("2d").fillRect(0, 0, 13, height);
    const scan = await call({ file: await page.convertToBlob(), scan: true });
    if (scan.key !== String(expected)) throw Error("Wrong model for " + height);
  }
  const results = [];
  for (const fill of ["#bbbbbb", "#e05c30"]) {
    const canvas = new OffscreenCanvas(29, 401);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const file = await canvas.convertToBlob();
    const { key } = await call({ file, scan: true });
    await call({ model: read(key) });
    const output = await createImageBitmap(await call({ file, mono: key !== "color" }));
    // Sample the bottom strip, where a short final tile must reflect earlier rows.
    ctx.drawImage(output, 0, -798);
    if (tiles !== count) throw Error("Incomplete progress");
    results.push([key, output.width, output.height, tiles, device, [...ctx.getImageData(1, 1, 1, 1).data]]);
  }
  // Tiny ONNX Resize graphs with arbitrary I/O names, created for this test.
  // Dynamic RGB NCHW, fixed 96px grayscale, and dynamic RGBA NHWC.
  const examples = [
    [4, "CAk6xgEKZgoFaW1hZ2UKAAoEem9vbRIIdXBzY2FsZWQiBlJlc2l6ZSovCh5jb29yZGluYXRlX3RyYW5zZm9ybWF0aW9uX21vZGUiCmFzeW1tZXRyaWOgAQMqEgoEbW9kZSIHbmVhcmVzdKABAxIDUkdCKhwIBBABIhAAAIA/AACAPwAAgEAAAIBAQgR6b29tWhsKBWltYWdlEhIKEAgBEgwKAggBCgIIAwoACgBiHAoIdXBzY2FsZWQSEAoOCAESCgoCCAEKAAoACgBCBAoAEBE="],
    [3, "CAk6ywEKZgoFaW1hZ2UKAAoEem9vbRIIdXBzY2FsZWQiBlJlc2l6ZSovCh5jb29yZGluYXRlX3RyYW5zZm9ybWF0aW9uX21vZGUiCmFzeW1tZXRyaWOgAQMqEgoEbW9kZSIHbmVhcmVzdKABAxIER3JheSocCAQQASIQAACAPwAAgD8AAEBAAABAQEIEem9vbVofCgVpbWFnZRIWChQIARIQCgIIAQoCCAEKAghgCgIIYGIcCgh1cHNjYWxlZBIQCg4IARIKCgIIAQoACgAKAEIECgAQEQ=="],
    [2, "CAk6yAEKZgoFaW1hZ2UKAAoEem9vbRIIdXBzY2FsZWQiBlJlc2l6ZSovCh5jb29yZGluYXRlX3RyYW5zZm9ybWF0aW9uX21vZGUiCmFzeW1tZXRyaWOgAQMqEgoEbW9kZSIHbmVhcmVzdKABAxIFQWxwaGEqHAgEEAEiEAAAgD8AAABAAAAAQAAAgD9CBHpvb21aGwoFaW1hZ2USEgoQCAESDAoCCAEKAAoACgIIBGIcCgh1cHNjYWxlZBIQCg4IARIKCgIIAQoACgAKAEIECgAQEQ=="],
  ];
  const image = new OffscreenCanvas(43, 107);
  const context = image.getContext("2d");
  context.fillStyle = "#993322";
  context.fillRect(0, 0, image.width, image.height);
  const file = await image.convertToBlob();
  for (const [scale, encoded] of examples) {
    const metadata = await call({ model: Uint8Array.fromBase64(encoded), imported: true });
    if (metadata.scale !== scale) throw Error("Wrong native scale");
    for (const target of [scale, 1.5]) {
      const output = await createImageBitmap(await call({ file, target }));
      if (output.width !== Math.round(43 * target) || output.height !== Math.round(107 * target)) throw Error("Wrong output size");
      context.drawImage(output, 0, 0);
      const [r, g, b, a] = context.getImageData(5, 5, 1, 1).data;
      if (a !== 255 || (scale === 3 ? r !== g || g !== b : r < g + 70)) throw Error("Wrong color");
      output.close();
    }
  }
  worker.terminate();
  return results;
}
