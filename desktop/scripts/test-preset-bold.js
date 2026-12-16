// node scripts/test-preset-bold.js [packaged executable]
const assert = require("node:assert/strict");
const { withEditor } = require("./text-edit-fixture");

async function seed(page) {
  await page.evaluate(async () => {
    await TypeRApp.closePanel();
    const data = TypeRKit.freshTouchStorage("Legacy");
    const legacy = data.styles[0];
    Object.assign(legacy.textProps.layerText.textStyleRange[0].textStyle, { syntheticBold: false, extraBold: true });
    data.styles.push({ ...structuredClone(legacy), id: "untouched", name: "Untouched" });
    await TypeRKit.keep(TypeRKit.activeStoragePath(), JSON.stringify({ ...data, pasteOnClick: false, showTips: false, inlineTextShapeR: false,
      tabs: [{ id: "script", name: "Sample", text: "TEST", currentLineIndex: 0, images: [], usedLineStyles: {} }], currentTabId: "script", bottomHeight: 370 }));
    TypeRApp.startPanel();
  });
}

withEditor(async (page) => {
  const panel = page.frameLocator("#panel-frame");
  const add = panel.locator('[data-tour="add-style"]');
  const save = panel.locator(".style-edit-save");
  const name = panel.locator(".app-modal form input[type=text]").first();
  const bold = panel.getByRole("button", { name: /^(Faux|Extra) bold$/ });
  const row = (text) => panel.locator(".style-item").filter({ hasText: text });
  const edit = (text) => row(text).locator('[data-tour="edit-style"]').press("Enter");
  const commit = async () => {
    await save.press("Enter");
    await save.waitFor({ state: "hidden" });
  };
  const stored = async (name) => {
    // The panel persists edits after the modal closes.
    const handle = await page.waitForFunction(name => {
      const data = JSON.parse(TypeRKit.read(TypeRKit.activeStoragePath()));
      return data.styles.find(s => s.name === name)?.textProps.layerText.textStyleRange[0].textStyle;
    }, name);
    return handle.jsonValue();
  };
  const check = async state => {
    assert.equal(await bold.getAttribute("aria-pressed"), String(state !== "Off"), state);
    assert.equal(await bold.getAttribute("aria-label"), state === "Extra" ? "Extra bold" : "Faux bold");
  };

  await panel.locator(".app-body").waitFor();
  await seed(page);
  const layer = await page.evaluate(() => {
    const { ops } = TypeRPhotoshop;
    ops.newDocument({ name: "Styles.psd", width: 640, height: 400, resolution: 72, background: "white" });
    TypeRApp.setTool("text");
    const id = ops.newText(320, 200, "TEST").id;
    ops.setTextStyle([id], { size: 54 });
    return id;
  });
  const active = () => page.evaluate(() => JSON.parse(TypeRPhotoshop.host.getActiveLayerText()).textProps.layerText.textStyleRange);
  const history = () => page.evaluate(() => TypeRPhotoshop.app.doc.historyIndex);
  const before = await history();
  const line = panel.locator(".preview-line-text");
  const preview = () => line.evaluate(el => getComputedStyle(el).webkitTextStrokeWidth);
  const plain = await preview();
  await edit("Legacy");
  await check("Off");
  await bold.click();
  await check("Faux");
  await bold.click();
  await check("Extra");
  assert.equal(await preview(), plain, "An unsaved choice is confined to the editor");
  await panel.locator(".app-modal-header button").click();
  await panel.locator(".unsaved-changes-overlay .settings-confirm-danger").click();
  await save.waitFor({ state: "hidden" });
  assert.equal(await preview(), plain);
  assert.equal((await stored("Legacy")).extraBold, true, "Discard leaves the hidden flag in storage untouched");
  await edit("Legacy");
  await check("Off");
  await name.fill("Renamed");
  await commit();
  assert.equal(Boolean((await stored("Renamed")).extraBold), false, "Name-only save repairs the old Off preset");
  assert.equal((await stored("Untouched")).extraBold, true, "Untouched presets retain their original data");
  console.log("OK  only an explicit save cleans up the dormant flag");

  const cycle = async () => {
    let normalB;
    await check("Off");
    for (const method of ["click", "click", "Enter", "Space"]) {
      for (const state of ["Faux", "Extra", "Off"]) {
        if (method === "click") await bold.click();
        else await bold.press(method);
        await check(state);
        assert.ok(await bold.evaluate(b => b === b.ownerDocument.activeElement), "Keep B focused without submitting");
        const stroke = await bold.locator("svg").evaluate(svg => parseFloat(getComputedStyle(svg).strokeWidth));
        if (state === "Faux") normalB = stroke;
        if (state === "Extra") assert.ok(stroke > normalB, "Extra Bold has a heavier B icon");
        if (method !== "Space") {
          const title = state === "Extra" ? "Extra bold" : "Faux bold";
          await panel.locator(".global-tooltip.is-visible").filter({ hasText: title }).waitFor({ timeout: 2500 });
        }
      }
    }
  };
  await add.click();
  await name.fill("New weight");
  await cycle();
  await bold.click();
  await commit();
  const savedFaux = await stored("New weight");
  assert.ok(savedFaux.syntheticBold && !savedFaux.extraBold);
  const faux = await preview();
  assert.ok(parseFloat(faux) > parseFloat(plain));
  await edit("New weight");
  await check("Faux");
  await bold.click();
  await check("Extra");
  await commit();
  const extra = await preview();
  assert.ok(parseFloat(extra) > parseFloat(faux));
  assert.equal(await history(), before, "Save and Cancel leave the document alone");
  await edit("New weight");
  await check("Extra");
  await bold.click();
  await cycle();
  await commit();
  assert.equal(await preview(), plain);
  console.log("OK  both dialogs cycle with mouse, Enter and Space, and update the preview only on Save");

  // Copy one mixed layer in each order, keeping the original layer untouched.
  for (const first of [true, false]) {
    const label = first ? "Heavy first" : "Plain first";
    const expected = first ? "Extra" : "Off";
    await page.evaluate(({ layer, first }) => {
      const { ops } = TypeRPhotoshop;
      ops.setTextStyle([layer], { syntheticBold: first, extraBold: first, size: 45 }, null, null, [0, 2]);
      ops.setTextStyle([layer], { syntheticBold: !first, extraBold: !first }, null, null, [2, 4]);
    }, { layer, first });
    const original = await active();
    await add.click();
    await name.fill(label);
    await panel.locator(".style-edit-copy-btn").click();
    await panel.locator('.style-edit-size-preset input[value="45"]').first().waitFor();
    await check(expected);
    await commit();
    assert.equal(Boolean((await stored(label)).extraBold), first);
    assert.deepEqual(await active(), original);
    await edit(label);
    await check(expected);
    await panel.locator(".app-modal-header button").click();
    await save.waitFor({ state: "hidden" });
  }
  console.log("OK  Copy layer style preserves the first run and leaves the mixed layer intact");

  await page.evaluate(id => TypeRPhotoshop.ops.setTextStyle([id], { size: 62 }), layer);
  const apply = row("Heavy first").locator('[data-tour="apply-style"]');
  await apply.click({ modifiers: ["Control"] });
  assert.equal((await active())[0].textStyle.size, 62);
  assert.equal((await active())[0].textStyle.extraBold, true);
  await apply.click();
  assert.equal((await active())[0].textStyle.size, 45);
  await page.evaluate(id => TypeRApp.beginEdit(TypeRPhotoshop.app.doc.state.layers.find(l => l.id === id)), layer);
  const editor = page.locator("#editor");
  await editor.press("Control+Shift+b");
  assert.equal(Boolean((await active())[0].textStyle.syntheticBold), false);
  await editor.press("Control+Shift+b");
  const again = (await active())[0].textStyle;
  assert.ok(again.syntheticBold && !again.extraBold, "The typing shortcut returns to ordinary Faux Bold");
  await page.evaluate(() => TypeRApp.endEdit());
  console.log("OK  Ctrl+Apply keeps size, Apply uses preset size and the typing shortcut remains binary");
  // A live Electron window prompts on reload while its test document has unsaved changes.
  await page.evaluate(() => TypeRSession.flush());
  await page.waitForFunction(() => TypeRPhotoshop.app.docs.every(doc =>
    !TypeRPhotoshop.isDirty(doc) || TypeRSession.isKept(doc)), null, { timeout: 20000 });
  await page.reload();
  for (const [label, expected] of [["Heavy first", "Extra"], ["New weight", "Off"], ["Untouched", "Off"]]) {
    await edit(label);
    await check(expected);
    await panel.locator(".app-modal-header button").click();
    await save.waitFor({ state: "hidden" });
  }
  console.log("OK  a reload preserves saved choices and reads the untouched legacy preset as Off");
});
