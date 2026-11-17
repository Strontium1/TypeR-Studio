// Offline service replay through the real Detect Text command and batch review.
// No real profile, external requests, or writes to source pages. Run after content.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const desktop = path.resolve(__dirname, "..");
const profile = fs.mkdtempSync(path.join(desktop, "dist/text-mask-test-"));

async function main() {
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  let electron, child;
  try {
    electron = await _electron.launch({ executablePath: process.argv[2] || require("electron"), args: process.argv[2] ? [] : [desktop], env });
    child = electron.process();
    await electron.evaluate(({ BrowserWindow }) => {
      BrowserWindow.prototype.show = function () {};
      BrowserWindow.prototype.showInactive = function () {};
      BrowserWindow.getAllWindows().forEach(win => win.hide());
    });
    const page = await electron.firstWindow();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**/*", route => route.abort());
    await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"));
    await page.evaluate(() => document.querySelector("dialog.onboard .onboard__skip")?.click());
    await page.waitForFunction(() => window.TypeRApp?.booted);
    const png = await page.evaluate(async () => {
      localStorage.setItem("typer.web.textmask", JSON.stringify({ url: "http://127.0.0.1:18790" }));
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 800;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white"; ctx.fillRect(0, 0, 800, 800);
      ctx.fillStyle = "black";
      for (let y = 100; y < 300; y += 25) {
        ctx.fillRect(100, y, 22, 18); ctx.fillRect(138, y, 22, 18);
        ctx.fillRect(128, y, 3, 7); // missed ruby
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await TypeRApp.openFiles([new File([blob], "Synthetic text.png", { type: "image/png" })]);
      ctx.fillStyle = "black"; ctx.fillRect(0, 0, 800, 800);
      ctx.fillStyle = "white"; ctx.fillRect(96, 96, 30, 210); ctx.fillRect(136, 96, 30, 210);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    let requests = 0;
    await page.route("http://127.0.0.1:18790/v1/mask?**", async route => {
      requests++;
      assert.equal(route.request().method(), "POST");
      await route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(png, "base64"), headers: { "x-detections": "2" } });
    });
    await page.evaluate(() => {
      TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.id === "Select: Text").action();
    });
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.selection);
    const check = async () => {
      const result = await page.evaluate(() => {
        const { ops, app } = TypeRPhotoshop;
        const mask = ops.selectionFullMask(app.doc.state.selection);
        return { ruby: mask[100 * 800 + 129], channel: mask[200 * 800 + 130], outside: mask[200 * 800 + 180] };
      });
      assert.deepEqual(result, { ruby: 1, channel: 1, outside: 0 });
    };
    await check();
    assert.equal(requests, 1);
    console.log("ok Detect Text: service reply decoded, missed ruby and inter-column channel selected, outside unchanged");
    await page.evaluate(() => {
      localStorage.setItem("typer.web.textBatch", JSON.stringify({ which: "plain" }));
      TypeRPhotoshop.ops.quietSelection(null, "Clear"); TypeRApp.startTextBatch();
    });
    await page.waitForSelector(".tbatch");
    await page.evaluate(() => {
      [...document.querySelectorAll(".modal__foot button")].find(button => button.textContent.includes("Review Page by Page")).click();
    });
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.selection);
    await check();
    assert.equal(requests, 2);
    console.log("ok batch review: same gap completion applied to the service reply");
    assert.deepEqual(errors, []);
  } finally {
    if (electron && child?.exitCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      await electron.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await exited;
    }
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
