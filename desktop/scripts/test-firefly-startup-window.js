// Windows regression for an Adobe session restored before the editor first shows.
// Run after building content. An optional executable path tests a packaged copy.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { _electron } = require("playwright-core");

async function main() {
  if (process.platform !== "win32") return console.log("Windows-only Firefly startup check");
  const desktop = path.resolve(__dirname, "..");
  const executablePath = process.argv[2] || require("electron");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "typer-firefly-startup-"));
  const env = { ...process.env, TYPER_TEST: "1", TYPER_USER_DATA: profile, TYPER_NO_UPDATE: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  let electron;
  try {
    electron = await _electron.launch({ executablePath, args: process.argv[2] ? [] : [desktop], env });
    const page = await electron.firstWindow();
    await page.waitForFunction(() => Boolean(window.TypeRDesktop?.firefly));
    await page.evaluate(() => window.TypeRDesktop.firefly.status());
    await electron.evaluate(async ({ app, BrowserWindow, session }) => {
      const assert = process.getBuiltinModule("node:assert/strict");
      const requireApp = process.getBuiltinModule("node:module").createRequire(`${app.getAppPath()}/package.json`);
      const { createFirefly } = requireApp("./src/firefly");
      const adobe = session.fromPartition("persist:typer-adobe-firefly");
      await adobe.protocol.handle("https", request => {
        const url = new URL(request.url);
        if (url.origin === "https://firefly.adobe.com") {
          return new Response(`<script>
            window.adobeIMS = {
              isSignedInUser: () => true,
              getAccessToken: () => ({ token: 'test-token', expire: Date.now() + 3600000 })
            };
          </script>`, { headers: { "Content-Type": "text/html" } });
        }
        if (url.href === "https://firefly.adobe.io/v1/credits/balance" && request.headers.get("Authorization") === "Bearer test-token") {
          return Response.json({ total: { quota: { total: 250, available: 188 } } });
        }
        return new Response("Unexpected test request", { status: 403 });
      });
      await adobe.cookies.set({ url: "https://ims-na1.adobelogin.com", name: "fixture", value: "test" });

      const editor = new BrowserWindow({ show: false, title: "Firefly startup test" });
      const firefly = createFirefly({ parent: () => editor });
      try {
        await editor.loadURL("data:text/html,<p>Disposable editor</p>");
        assert.equal(editor.isVisible(), false);
        const existing = new Set(BrowserWindow.getAllWindows());
        assert.deepEqual(await firefly.status(), { connected: false, connecting: false });
        const created = BrowserWindow.getAllWindows().filter(window => !existing.has(window));
        assert.equal(created.length, 1, "Adobe should restore once before the editor shows");
        const [login] = created;
        assert.equal(Boolean(login.getParentWindow()), false, "The Windows Firefly helper must have no owner");
        assert.equal(login.isVisible(), false);

        editor.maximize();
        if (!editor.isVisible()) editor.showInactive();
        assert.equal(editor.isMaximized(), true);
        assert.equal(login.isVisible(), false);
        const deadline = Date.now() + 10000;
        while (!(await firefly.status()).connected) {
          if (Date.now() >= deadline) throw new Error("Adobe account did not restore");
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        const { status, total, remaining } = await firefly.credits();
        assert.deepEqual({ status, total, remaining }, { status: "ready", total: 250, remaining: 188 });

        const connection = firefly.connect();
        assert.equal(login.isVisible(), true);
        login.close();
        assert.equal((await connection).kind, "cancelled");
        assert.equal(login.isVisible(), false);
        assert.equal((await firefly.connect()).ok, true);
        assert.equal(login.isVisible(), false);
        firefly.close();
        assert.equal(login.isDestroyed(), true, "Closing the connector must destroy its independent window");
      } finally {
        firefly.close();
        editor.destroy();
      }
    });
    console.log("ok independent Firefly window, maximized startup, restored credits, sign-in, cancel, and cleanup");
  } finally {
    await electron?.close();
    const resolved = fs.realpathSync(profile);
    if (path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) || !path.basename(resolved).startsWith("typer-firefly-startup-")) throw new Error("Unexpected test profile path");
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
