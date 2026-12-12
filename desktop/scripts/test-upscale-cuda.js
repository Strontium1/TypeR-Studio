// Run with Node. --download checks cancellation and resume of the private
// interpreter download without installing the multi-GB runtime.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "typer-cuda-test-"));
// Keep Electron's profile locks and the real desktop settings out of this fixture.
const app = { getPath: () => root, on() {}, whenReady: () => Promise.resolve() };
require.cache[require.resolve("electron")] = { exports: { app } };
const cuda = require("../src/upscale-cuda");
const manifest = require("../src/upscale-cuda.json");
const { download, isChecked } = require("../src/local-ai");

async function run() {
  const id = "GPU-12345678-1111-2222-3333-123456789abc";
  const line = id + ", NVIDIA GeForce RTX 3060 Ti, 8.6, 572.83, Default, 8192";
  const gpu = { uuid: id, name: "NVIDIA GeForce RTX 3060 Ti", driver: "572.83", rtx: true };
  assert.deepEqual(cuda.compatible(line, "win32"), gpu);
  assert.deepEqual(cuda.compatible("N/A\r\n" + line, "win32"), gpu);
  assert.deepEqual(cuda.compatible(line.replace("572.83", "570.124.06"), "linux"), { ...gpu, driver: "570.124.06" });
  const gtx = line.replace("RTX 3060 Ti", "GTX 1660").replace("8.6", "7.5");
  assert.equal(cuda.compatible(gtx, "win32").rtx, false);
  assert.deepEqual(cuda.compatible(gtx + "\n" + line, "win32"), gpu);
  assert.equal(cuda.status(root, cuda.compatible(gtx, "win32")).trt, undefined);
  await assert.rejects(cuda.install(root, gpu, new AbortController().signal, () => {}, true), /TensorRT unavailable/);
  assert.equal(cuda.compatible(line.replace("572.83", "570.124.05"), "linux"), null);
  for (const [part, value] of [["Default", "Prohibited"], ["572.83", "572.60"], ["8.6", "6.1"], ["8192", "1024"], [id, "N/A"]]) {
    assert.equal(cuda.compatible(line.replace(part, value), "win32"), null);
  }
  assert.equal(cuda.compatible("", "win32"), null);
  for (const [platform, files] of Object.entries(manifest)) {
    assert.equal(files.length, 14);
    const trt = require("../src/upscale-trt.json")[platform];
    assert.equal(trt.length, 2);
    for (const file of [...files, ...trt]) {
      assert.match(file.sha256, /^[0-9a-f]{64}$/);
      assert.ok(file.size > 0 && file.installed > 0);
      assert.ok(file.url.startsWith("https://"));
    }
    const info = cuda.status(root, gpu);
    if (platform === process.platform) {
      assert.equal(info.download, files.reduce((n, f) => n + f.size, 0));
      assert.equal(info.size, files.reduce((n, f) => n + f.installed, 0));
      assert.ok(info.peak > info.size);
      assert.equal(info.ready, false);
      assert.equal(info.trt.available, true);
      assert.equal(info.trt.ready, false);
      assert.equal(info.trt.download, trt.reduce((n, f) => n + f.size, 0));
      assert.equal(info.trt.size, trt.reduce((n, f) => n + f.installed, 0));
      assert.equal(info.trt.peak, info.trt.size + trt[1].size);
    }
  }
  assert.equal(cuda.status(root, null), null);
  await assert.rejects(cuda.install(root, null, new AbortController().signal, () => {}), /unavailable/);
  const marker = path.join(root, "page.png");
  fs.writeFileSync(marker, "keep");
  if (process.argv.includes("--download") && manifest[process.platform]) {
    const controller = new AbortController();
    await assert.rejects(cuda.install(root, gpu, controller.signal, p => {
      // Wait until more than the first buffered write has reached disk.
      if (p.loaded >= 1024 * 1024) controller.abort();
    }));
    const info = cuda.status(root, gpu);
    assert.ok(info.present && !info.ready);
    const dir = path.join(root, fs.readdirSync(root).find(name => name.startsWith("cuda-")));
    const file = manifest[process.platform][0];
    const target = path.join(dir, "download");
    let start;
    await download(file, target, new AbortController().signal, bytes => { start ??= bytes; });
    assert.ok(start > 0);
    assert.ok(isChecked(target, file));
    assert.equal(crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex"), file.sha256);
    await cuda.remove(root);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(cuda.status(root, null), null);
  }
  assert.equal(fs.readFileSync(marker, "utf8"), "keep");
  console.log("CUDA checks passed");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
