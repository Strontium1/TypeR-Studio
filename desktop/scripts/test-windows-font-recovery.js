// Windows integration test using an isolated profile and a private font directory.
// Build the desktop content first. An optional argument selects a packaged executable.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { _electron } = require("playwright-core");

const desktop = path.resolve(__dirname, "..");
const packaged = process.argv[2];

const checkFontFinder = async () => {
  const stored = new Map();
  const state = { ok: false };
  const window = {
    TypeRFonts: { async addFiles() { return { added: [{ postScriptName: "Test-Regular" }] }; } },
    TypeRDesktop: { async installFonts() { return { ok: state.ok, message: "Registration failed" }; } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(desktop, "..", "web", "fontfinder.js"), "utf8"), {
    window,
    localStorage: { getItem: (key) => stored.get(key), setItem: (key, value) => stored.set(key, value) },
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(12) }),
  });
  const install = () => window.TypeRFontFinder.install({
    family: "Test", fonts: [{ id: 42, name: "Test Regular", file_name: "test.ttf" }],
  });
  await assert.rejects(install, /Registration failed/);
  assert.equal(stored.size, 0);
  state.ok = true;
  assert.equal((await install()).length, 1);
  assert.equal(stored.get("typer.fontViewer.installed.v1"), '["42"]');
  console.log("ok Font FindeR only records a successful Windows installation");
};

const main = async () => {
  await checkFontFinder();
  assert.equal(process.platform, "win32");
  const dist = path.join(desktop, "dist");
  fs.mkdirSync(dist, { recursive: true });
  const root = fs.realpathSync(dist);
  const work = fs.mkdtempSync(path.join(root, "windows-font-recovery-test-"));
  const fontsPath = path.join(work, "Fonts");
  fs.mkdirSync(fontsPath);
  let app;
  try {
    const env = {
      ...process.env,
      TYPER_TEST: "1",
      TYPER_TEST_API: "1",
      TYPER_NO_UPDATE: "1",
      TYPER_USER_DATA: path.join(work, "profile"),
      TYPER_TEST_FONTS: fontsPath,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({
      executablePath: packaged ? path.resolve(packaged) : require("electron"),
      args: packaged ? [] : [desktop],
      env,
    });
    const page = await app.firstWindow();
    const poll = { polling: 100, timeout: 30000 };
    await page.route(/^https?:/, (route) => route.abort());
    await page.addInitScript(() => {
      const state = { hidden: true, allowArialBytes: false, queries: 0 };
      window.fontTest = state;
      localStorage.setItem("typer.web.textTool", JSON.stringify({ font: "ArialMT", family: "Arial", style: "Regular" }));
      Object.defineProperty(document, "visibilityState", { get: () => state.hidden ? "hidden" : "visible" });
      const original = window.queryLocalFonts.bind(window);
      window.queryLocalFonts = async () => {
        state.queries++;
        if (state.hidden) throw new DOMException("Page needs to be visible.", "SecurityError");
        const omitted = new Set(["Tahoma", "Cambria", "CambriaMath"]);
        return (await original()).filter((entry) => !omitted.has(entry.postscriptName)).map((entry) => {
          if (entry.postscriptName !== "ArialMT") return entry;
          return {
            postscriptName: entry.postscriptName, family: entry.family, style: entry.style, fullName: entry.fullName,
            async blob() {
              if (!state.allowArialBytes) throw new Error("Injected temporary font data failure");
              return entry.blob();
            },
          };
        });
      };
      const NativeFontFace = window.FontFace;
      window.FontFace = class extends NativeFontFace {
        constructor(family, source, descriptors) {
          super(family, source, descriptors);
          this.rejectLocal = (family === "TR-ArialMT" || family === "TR-Tahoma") && typeof source === "string";
        }
        load() {
          return this.rejectLocal ? Promise.reject(new Error("Injected local() failure")) : super.load();
        }
      };
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"), null, poll);
    await page.evaluate(() => document.querySelector("dialog.onboard .onboard__skip")?.click());
    await page.waitForFunction(() => window.TypeRApp?.booted, null, poll);
    const initial = await page.evaluate(() => ({
      listed: TypeRFonts.installedListed(), queries: fontTest.queries, chosen: TypeRPhotoshop.app.textDefaults.font,
    }));
    assert.deepEqual(initial, { listed: false, queries: 0, chosen: "ArialMT" });
    await page.evaluate(() => {
      fontTest.hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => TypeRFonts.installedListed() && TypeRFonts.get("ArialMT"), null, poll);
    console.log("ok a hidden startup preserves the chosen font and scans once visible");

    const before = await page.evaluate(async () => {
      const loaded = await TypeRFonts.ensure("ArialMT");
      return { loaded, missing: TypeRFonts.isMissing("ArialMT"), start: performance.timeOrigin };
    });
    assert.equal(before.loaded, false);
    assert.equal(before.missing, true);

    const refreshFromMenu = async () => {
      await page.getByRole("menuitem", { name: "Text", exact: true }).click();
      await page.getByRole("menuitem", { name: /^Fonts/ }).press("ArrowRight");
      await page.getByRole("menuitem", { name: "Use Installed Fonts\u2026", exact: true }).click();
    };
    await page.evaluate(() => { fontTest.allowArialBytes = true; });
    await refreshFromMenu();
    await page.waitForFunction(() => TypeRFonts.get("ArialMT")?.ready, null, poll);
    const recovered = await page.evaluate(async () => ({
      missing: TypeRFonts.isMissing("ArialMT"),
      ready: await TypeRFonts.ensure("ArialMT"),
      binary: TypeRFonts.get("ArialMT").src instanceof ArrayBuffer,
      start: performance.timeOrigin,
    }));
    assert.deepEqual(recovered, { missing: false, ready: true, binary: true, start: before.start });
    console.log("ok a failed Arial face recovers through Text > Fonts > Use Installed Fonts in the same renderer");

    assert.equal(await page.evaluate(() => Boolean(TypeRFonts.get("Tahoma"))), false);
    fs.copyFileSync(path.join(process.env.SystemRoot, "Fonts", "tahoma.ttf"), path.join(fontsPath, "tahoma.ttf"));
    await refreshFromMenu();
    await page.waitForFunction(() => TypeRFonts.get("Tahoma"), null, poll);
    const discovered = await page.evaluate(async () => ({
      ready: await TypeRFonts.ensure("Tahoma"),
      binary: TypeRFonts.get("Tahoma").src instanceof ArrayBuffer,
      start: performance.timeOrigin,
    }));
    assert.deepEqual(discovered, { ready: true, binary: true, start: before.start });
    assert.equal(await page.evaluate(() => TypeRDesktop.readWindowsFont("not-indexed", "0")), null);
    console.log("ok a newly added font file loads despite an unchanged Chromium font list");

    fs.copyFileSync(path.join(process.env.SystemRoot, "Fonts", "cambria.ttc"), path.join(fontsPath, "cambria.ttc"));
    await refreshFromMenu();
    await page.waitForFunction(() => TypeRFonts.get("Cambria") && TypeRFonts.get("CambriaMath"), null, poll);
    const collection = await page.evaluate(async () => {
      const regular = await TypeRFonts.ensure("Cambria");
      const math = await TypeRFonts.ensure("CambriaMath");
      const first = TypeRFonts.get("Cambria").src;
      const second = TypeRFonts.get("CambriaMath").src;
      return regular && math && first instanceof ArrayBuffer && second instanceof ArrayBuffer && first !== second;
    });
    assert.equal(collection, true);
    console.log("ok the Windows refresh loads distinct faces from one TrueType collection");
  } finally {
    if (app) await app.close();
    const resolved = fs.realpathSync(work);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith("windows-font-recovery-test-")) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    }
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
