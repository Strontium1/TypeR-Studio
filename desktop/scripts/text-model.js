const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const name = "comictextdetector.pt.onnx";
const model = path.resolve(__dirname, "../text-model", name);
const url = "https://github.com/zyddnys/manga-image-translator/releases/download/beta-0.2.1/" + name;
const sha256 = "1a86ace74961413cbd650002e7bb4dcec4980ffa21b2f19b86933372071d718f";

function verify(data) {
  if (crypto.createHash("sha256").update(data).digest("hex") !== sha256) {
    throw new Error("The Comic Text Detector model has an unexpected SHA-256.");
  }
}

async function install(source) {
  if (fs.existsSync(model)) {
    verify(fs.readFileSync(model));
    console.log("Comic Text Detector is ready at " + model);
    return;
  }
  let bytes;
  if (source) {
    bytes = fs.readFileSync(source);
  } else {
    const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error("Comic Text Detector download returned HTTP " + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  verify(bytes);
  fs.mkdirSync(path.dirname(model), { recursive: true });
  const temporary = model + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(temporary, bytes);
    fs.renameSync(temporary, model);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  console.log("Comic Text Detector is ready at " + model);
}

if (require.main === module) {
  install(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { model, name, verify };
