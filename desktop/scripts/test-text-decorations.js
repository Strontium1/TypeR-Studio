// Exercise both toolbars, page rendering and editable PSD ranges in a disposable profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright-core");
const desktop = path.resolve(__dirname, "..");
const work = fs.mkdtempSync(path.join(desktop, "dist", "decorations-"));
const env = { ...process.env, TYPER_TEST: "1", TYPER_NO_UPDATE: "1", TYPER_USER_DATA: path.join(work, "profile") };
delete env.ELECTRON_RUN_AS_NODE;

async function run() {
  const executable = process.argv[2];
  const app = await _electron.launch({ executablePath: executable || require("electron"), args: executable ? [] : [desktop], env });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(7000);
    await page.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 60000 });
    if (await page.$("dialog.onboard[open]")) await page.click("dialog.onboard .onboard__skip");
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(async () => {
      await window.TypeRApp.closePanel();
      window.TypeRApp.startPanel();
      window.TypeRApp.setup.setPreferences({ workspace: "solo" });
      const { ops } = window.TypeRPhotoshop;
      ops.newDocument({ name: "Sample.psd", width: 480, height: 200 });
      ops.newText(220, 100, "One two three");
    });
    if (await page.locator("dialog.modal--flow-offer[open]").isVisible()) await page.keyboard.press("Escape");
    const panel = page.frameLocator('iframe[src*="panel/index.html"]');
    const input = panel.locator("textarea.text-area");
    await input.evaluate(el => {
      el.focus();
      document.execCommand("selectAll");
      document.execCommand("insertText", false, "One two three");
    });
    await input.evaluate(el => el.setSelectionRange(4, 4));
    for (let i = 0; i < 3; i++) await input.press("Shift+ArrowRight");
    const toolbar = panel.locator(".text-format-toolbar");
    const button = name => toolbar.getByRole("button", { name, exact: true });
    await input.press("Control+u");
    assert.equal(await input.inputValue(), "One ++two++ three");
    await button("Strikethrough").click();
    assert.equal(await input.inputValue(), "One ++~~two~~++ three");
    assert.deepEqual(await toolbar.locator("button").evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label") || n.textContent)),
      ["Bold", "Italic", "Underline", "Strikethrough", "Refine"]);
    await button("Strikethrough").click();
    assert.equal(await input.inputValue(), "One ++two++ three");
    await input.press("Control+Shift+x");
    await input.evaluate(el => el.blur());
    const preview = panel.locator(".text-line-text span").filter({ hasText: /^two$/ }).first();
    assert.equal(await preview.evaluate(el => el.style.textDecoration), "underline line-through");
    await panel.locator(".text-line-insert svg").first().evaluate(el => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await page.waitForFunction(() => TypeRApp.activeLayer().params.layerText.textStyleRange.some(r =>
      r.from === 4 && r.to === 7 && r.textStyle.strikethrough === "xHeightStrikethroughOn" && r.textStyle.underline === "underlineOnLeftInVertical"));
    console.log("Passed script toolbar order, toggles, preview and paste to layer");

    await page.evaluate(() => { TypeRWorkspace.setVisible("character", true); TypeRApp.beginEdit(TypeRApp.activeLayer()); });
    const editor = page.locator("#editor");
    await editor.evaluate(el => { el.focus(); el.setSelectionRange(4, 7); el.dispatchEvent(new Event("select")); });
    const rendered = () => page.evaluate(() => TypeRApp.flattened(TypeRPhotoshop.app.doc).toDataURL());
    const both = await rendered();
    const character = name => page.locator("#character").getByRole("button", { name, exact: true, includeHidden: true });
    for (const name of ["Underline", "Strikethrough"]) {
      await character(name).click();
      assert.equal(await character(name).getAttribute("aria-pressed"), "false");
      assert.notEqual(await rendered(), both);
      await character(name).click();
      assert.equal(await character(name).getAttribute("aria-pressed"), "true");
    }
    assert.equal(await rendered(), both);
    await page.evaluate(() => TypeRApp.endEdit());
    const fields = await page.evaluate(async () => {
      const doc = TypeRPhotoshop.app.doc;
      const raw = await TypeRPSD.write(doc, "Sample.psd");
      const loaded = await TypeRPSD.read(raw, "Sample.psd");
      const layer = loaded.layers.find(l => l.kind === "text");
      const lt = layer.params.layerText;
      return lt.textStyleRange.map(r => [lt.textKey.slice(r.from, r.to), r.textStyle.underline, r.textStyle.strikethrough]);
    });
    assert.deepEqual(fields, [["One ", "underlineOff", "strikethroughOff"], ["two", "underlineOnLeftInVertical", "xHeightStrikethroughOn"], [" three", "underlineOff", "strikethroughOff"]]);
    console.log("Passed Character selection, rendered pixels and editable PSD round trip");
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
