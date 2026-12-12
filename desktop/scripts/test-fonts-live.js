// A font installed while the app is open is there at once, without starting the app again: its
// file is put in the font folder (a folder of the test's own, TYPER_TEST_FONTS) and the page
// must find it, by itself and with Reload Fonts.
//
//   npm run content && node scripts/test-fonts-live.js <font.ttf> <its PostScript name>

const fs = require("fs");
const os = require("os");
const path = require("path");
const { _electron } = require("playwright-core");
const electronPath = require("electron");

const DESKTOP = path.resolve(__dirname, "..");
const [fontFile, ps] = process.argv.slice(2);
if (!fontFile || !ps) {
  console.log("Usage: node scripts/test-fonts-live.js <font.ttf> <its PostScript name>");
  process.exit(2);
}
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "typer-fonts-live-"));
const FONTS = path.join(WORK, "fonts");
fs.mkdirSync(FONTS);
let failed = 0;
const step = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};

const main = async () => {
  const clean = { ...process.env };
  delete clean.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [DESKTOP],
    env: { ...clean, TYPER_TEST: "1", TYPER_USER_DATA: path.join(WORK, "profile"), TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9", TYPER_TEST_FONTS: FONTS },
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
    await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || (window.TypeRApp && window.TypeRApp.booted), null, { timeout: 30000 });
    if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
    await page.waitForFunction(() => window.TypeRApp && window.TypeRApp.booted, null, { timeout: 30000 });

    const missing = await page.evaluate(async (name) => {
      await window.TypeRFonts.ensure(name);
      return window.TypeRFonts.isMissing(name);
    }, ps);
    step("the font is missing before it's installed", missing);

    // The missing fonts dialog of a PSD just opened, with its Reload Fonts button
    await page.evaluate((name) => window.TypeRPhotoshop.app.listeners.forEach((listener) => listener("psd-opened", { doc: { name: "page.psd" }, missing: [name], notes: {} })), ps);
    await page.waitForSelector("#modal[open] .ff-reload .ff-btn", { timeout: 10000 });
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "missing-before.png") });

    // Installed while the app is open: seen without a click
    fs.copyFileSync(fontFile, path.join(FONTS, path.basename(fontFile)));
    const seen = await page.waitForFunction((name) => !window.TypeRFonts.isMissing(name) && window.TypeRFonts.get(name) && window.TypeRFonts.get(name).ready, ps, { timeout: 10000 }).then(() => true, () => false);
    step("found by itself once its file is in the font folder", seen);
    const ticked = await page.waitForSelector("#modal .ff-chip--done", { timeout: 3000 }).then(() => true, () => false);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "missing-after.png") });
    step("the missing fonts dialog ticks it", ticked);
    const closed = await page.waitForFunction(() => !document.getElementById("modal").open, null, { timeout: 5000 }).then(() => true, () => false);
    step("the dialog closes once every font is there", closed);
    const drawn = await page.evaluate((name) => {
      const font = window.TypeRFonts.get(name);
      return document.fonts.check(`16px "${font.css}"`) && Boolean(font.url) && font.family !== name;
    }, ps);
    step("loaded under its own family, with its file", drawn);

    // Reload Fonts, from the File menu: nothing new now
    const menu = await page.evaluate(() => window.TypeRApp.MENUS.some(([, items]) => items.some((item) => item && item.label === "Reload Fonts")));
    step("File > Reload Fonts is in the menus", menu);
    const again = await page.evaluate(() => window.TypeRFonts.refreshInstalled(true));
    step("Reload Fonts finds nothing more the second time", again.added === 0, JSON.stringify(again));
    step("no page error", errors.length === 0, errors.join(" | "));
  } finally {
    await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
    fs.rmSync(WORK, { recursive: true, force: true });
  }
};

main().then(() => process.exit(failed ? 1 : 0), (error) => {
  console.error(error);
  process.exit(1);
});
