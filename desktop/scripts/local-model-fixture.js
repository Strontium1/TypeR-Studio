// The local-model suites only write below desktop/dist. Pass a cache directory
// explicitly to run live tests. Only model files are copied into the new profile.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { _electron } = require("playwright-core");

const desktop = path.resolve(__dirname, "..");
const dist = path.join(desktop, "dist");
const newProfile = () => {
  fs.mkdirSync(dist, { recursive: true });
  return fs.mkdtempSync(path.join(dist, "test-local-models-"));
};
const clean = (profile) => {
  const real = fs.realpathSync(profile);
  assert.equal(path.dirname(real), fs.realpathSync(dist));
  assert.match(path.basename(real), /^test-local-models-[a-zA-Z0-9]+$/);
  fs.rmSync(real, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
};
const copyModels = (source, profile, models) => {
  if (models.includes("lama-manga")) {
    const root = path.join("Service Worker", "CacheStorage");
    const origin = fs.readdirSync(path.join(source, root)).find((name) => {
      const file = path.join(source, root, name, "index.txt");
      return fs.existsSync(file) && fs.readFileSync(file).includes("typer-models-1");
    });
    assert.ok(origin, "LaMa cache was not found");
    const directory = path.join(root, origin);
    const index = fs.readFileSync(path.join(source, directory, "index.txt")).toString("latin1");
    const id = /typer-models-1..([a-f0-9-]{36})/.exec(index)?.[1];
    assert.ok(id, "LaMa cache identifier was not found");
    fs.cpSync(path.join(source, directory, id), path.join(profile, directory, id), { recursive: true });
    fs.copyFileSync(path.join(source, directory, "index.txt"), path.join(profile, directory, "index.txt"));
  }
  if (models.some((model) => model.startsWith("flux"))) {
    const ai = path.join(source, "local-ai");
    const target = path.join(profile, "local-ai");
    fs.cpSync(path.join(ai, "engine"), path.join(target, "engine"), { recursive: true });
    fs.mkdirSync(path.join(target, "models"));
    for (const file of fs.readdirSync(path.join(ai, "models"))) {
      if (!/\.(gguf|safetensors)(\.ok)?$/i.test(file)) continue;
      if (/^(flux-2-|Qwen3-)/i.test(file) && !models.includes("flux2-klein-4b")) continue;
      if (/^(flux3-|Qwen3VL-)/i.test(file) && !models.includes("flux3-klein")) continue;
      fs.copyFileSync(path.join(ai, "models", file), path.join(target, "models", file));
    }
  }
};
const boot = async (page) => {
  await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"));
  await page.evaluate(() => document.querySelector("dialog.onboard .onboard__skip")?.click());
  await page.waitForFunction(() => window.TypeRApp?.booted);
};
const launch = async (profile, exe, flags = []) => {
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: profile,
    TYPER_LOCAL_AI_DIR: path.join(profile, "local-ai"), TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9" };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: exe || require("electron"), args: exe ? flags : [...flags, desktop], env });
  try {
    await app.evaluate(({ BrowserWindow, session }) => {
      BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive = BrowserWindow.prototype.focus = function () {};
      BrowserWindow.getAllWindows().forEach(win => win.hide());
      session.defaultSession.webRequest.onBeforeRequest({ urls: ["https://*/*", "http://*/*"] }, (_, done) => done({ cancel: true }));
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await boot(page);
    // Keep the unrelated first-time workspace offer out of multi-page tests.
    await page.evaluate(() => localStorage.setItem("typer.web.flowOffered", "1"));
    return { app, page, errors };
  } catch (error) {
    await app.close();
    throw error;
  }
};
module.exports = { newProfile, clean, copyModels, boot, launch };
