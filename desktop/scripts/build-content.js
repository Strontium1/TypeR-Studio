// Puts a copy of the site's app in content/: what the desktop app opens with, even on a first
// launch with no connection.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { REPO, describe } = require("./site-files");
const pkg = require("../package.json");
const textModel = require("./text-model");

const standaloneText = !process.argv.includes("--regular-install");
const hasModel = fs.existsSync(textModel.model);
if (!standaloneText && !hasModel) {
  throw new Error("Run npm run text-model before building TypeR for the regular installation.");
}

const target = path.resolve(__dirname, "..", "content");
fs.rmSync(target, { recursive: true, force: true });

const { files } = describe();
for (const file of Object.keys(files)) {
  const to = path.join(target, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(REPO, file), to);
}

// The detector loads all its assets from the desktop's own content directory.
if (hasModel) {
  const runtime = path.dirname(require.resolve("onnxruntime-web/webgpu"));
  const notices = path.resolve(__dirname, "../third-party/onnxruntime");
  const assets = new Map([
    [textModel.name, fs.readFileSync(textModel.model)],
    ...["ort.webgpu.min.mjs", "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"]
      .map((file) => [file, fs.readFileSync(path.join(runtime, file))]),
    ["ONNX-Runtime-LICENSE.txt", fs.readFileSync(path.join(notices, "LICENSE"))],
    ["ONNX-Runtime-ThirdPartyNotices.txt", fs.readFileSync(path.join(notices, "ThirdPartyNotices.txt"))],
  ]);
  textModel.verify(assets.get(textModel.name));
  const folder = "web/local-text-assets";
  fs.mkdirSync(path.join(target, folder), { recursive: true });
  for (const [name, data] of assets) {
    const file = folder + "/" + name;
    fs.writeFileSync(path.join(target, file), data);
    files[file] = { size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") };
  }
} else {
  console.warn("Local detection assets are missing. Run npm run text-model and rebuild content.");
}
const id = crypto.createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);
fs.writeFileSync(path.join(target, "content.json"), JSON.stringify({
  id, builtAt: Date.now(), minShell: pkg.minContentShell, localTextDetection: true, standaloneText, files,
}));

const bytes = Object.values(files).reduce((total, file) => total + file.size, 0);
console.log(`Content ${id}: ${Object.keys(files).length} files, ${(bytes / 1048576).toFixed(1)} MB.`);
