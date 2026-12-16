// node scripts/test-text-{drags,colors}.js [packaged executable]
// With no executable, serve the checkout directly to headless Chromium (Edge on Windows).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, _electron } = require("playwright-core");

async function run(test) {
  const executablePath = process.argv[2];
  const desktop = path.resolve(__dirname, "..");
  let browser, electron;
  try {
    let page;
    if (executablePath) {
      const dist = path.join(desktop, "dist");
      fs.mkdirSync(dist, { recursive: true });
      const profile = fs.mkdtempSync(path.join(dist, "text-edit-"));
      const env = { ...process.env, TYPER_USER_DATA: profile, TYPER_TEST: "1", TYPER_TEST_API: "1",
        TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9" };
      delete env.ELECTRON_RUN_AS_NODE;
      electron = await _electron.launch({ executablePath, args: [], env });
      page = await electron.firstWindow();
      await page.route("https://**/*", route => route.abort());
      await electron.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        // Test windows start inactive. Paint and pointer checks need animation frames.
        win.webContents.setBackgroundThrottling(false);
        if (win.isMaximized()) win.unmaximize();
        win.setContentSize(1920, 1080);
      });
    } else {
      browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined });
      page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, serviceWorkers: "block" });
      const root = path.resolve(desktop, "..");
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        const file = path.resolve(root, "." + decodeURIComponent(url.pathname));
        if (url.origin !== "http://localhost" || !file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return route.abort();
        return route.fulfill({ path: file });
      });
      await page.goto("http://localhost/web/index.html");
    }
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"));
    if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(() => TypeRApp.setup.setPreferences({ workspace: "solo" }));
    page.setDefaultTimeout(10000);
    await test(page);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    if (electron) await electron.evaluate(({ app }) => app.exit(0)).catch(() => {});
  }
}

exports.withEditor = test => run(test).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
