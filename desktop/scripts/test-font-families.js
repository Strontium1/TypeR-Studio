// Checks Windows typographic-family grouping through the real desktop IPC and picker.
// Run npm run content, then node scripts/test-font-families.js from desktop.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { _electron } = require("playwright-core");
const packaged = process.argv[2];
const electronPath = packaged || require("electron");

const DESKTOP = path.resolve(__dirname, "..");
const FAMILY = "TypeR Fixture Story";
const FACES = [
  { suffix: "Regular", family: "TypeR Fixture Story Windows Roman", style: "Regular", fullName: "TypeR Fixture Story Default Face" },
  { suffix: "Italic", family: "TypeR Fixture Story Windows Oblique", style: "Italic", fullName: "TypeR Fixture Story Slanted Face" },
  { suffix: "Outline", family: "TypeR Fixture Story Windows Hollow", style: "Outline", fullName: "TypeR Fixture Story Hollow Face" },
  { suffix: "OutlineIta", family: "TypeR Fixture Story Windows Hollow", style: "Outline Italic", fullName: "TypeR Fixture Story Hollow Slanted Face" },
].map((face) => ({ ...face, postScriptName: `TypeRFixtureStory-${face.suffix}` }));
const [, ITALIC, , OUTLINE_ITALIC] = FACES;
const FONT_FIELD = "#options button.font-field.obar__wide";
const STYLE_SELECT = '#options select[aria-label="Font style"]';
const FAVORITES = "typer.web.favoriteFonts";
const favoritesOnly = '.font-menu__filter';
const favoriteStar = '.font-menu__star';

// An SFNT file with just a name table, so no licensed font or system install is required.
const fontFile = ({ family, style, fullName, postScriptName }) => {
  const records = [
    [1, family], [2, style], [4, fullName], [6, postScriptName],
    [16, FAMILY], [17, style],
  ];
  const names = records.map(([, name]) => Buffer.from(name, "utf16le").swap16());
  const tableHeader = Buffer.alloc(6 + 12 * records.length);
  tableHeader.writeUInt16BE(records.length, 2);
  tableHeader.writeUInt16BE(tableHeader.length, 4);
  let offset = 0;
  records.forEach(([id], index) => {
    const at = 6 + 12 * index;
    tableHeader.writeUInt16BE(3, at);
    tableHeader.writeUInt16BE(1, at + 2);
    tableHeader.writeUInt16BE(0x0409, at + 4);
    tableHeader.writeUInt16BE(id, at + 6);
    tableHeader.writeUInt16BE(names[index].length, at + 8);
    tableHeader.writeUInt16BE(offset, at + 10);
    offset += names[index].length;
  });
  const table = Buffer.concat([tableHeader, ...names]);
  const fileHeader = Buffer.alloc(28);
  fileHeader.writeUInt32BE(0x00010000, 0);
  fileHeader.writeUInt16BE(1, 4);
  fileHeader.write("name", 12, "ascii");
  fileHeader.writeUInt32BE(fileHeader.length, 20);
  fileHeader.writeUInt32BE(table.length, 24);
  return Buffer.concat([fileHeader, table]);
};

const run = async () => {
  const temp = fs.realpathSync(os.tmpdir());
  const work = fs.mkdtempSync(path.join(temp, "typer-font-families-"));
  const folder = path.join(work, "fonts");
  fs.mkdirSync(folder);
  const env = {
    ...process.env,
    TYPER_TEST: "1",
    TYPER_NO_UPDATE: "1",
    TYPER_UPDATE_SITE: "http://127.0.0.1:9",
    TYPER_USER_DATA: path.join(work, "profile"),
    TYPER_TEST_FONTS: folder,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  let electron;
  const errors = [];
  try {
    const launch = async () => {
      electron = await _electron.launch({
        executablePath: electronPath,
        args: [...(packaged ? [] : [DESKTOP]), "--host-resolver-rules=MAP * ~NOTFOUND"],
        env,
      });
      const page = await electron.firstWindow();
      page.setDefaultTimeout(15000);
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.addInitScript(({ faces, favoriteKey, favoriteFamily }) => {
        localStorage.setItem("typer.web.flowOffered", "1");
        localStorage.setItem("typer.web.betaNotice", "1");
        localStorage.setItem("typer.web.onboarding", "done");
        if (!localStorage.getItem(favoriteKey)) {
          localStorage.setItem(favoriteKey, JSON.stringify({ families: [favoriteFamily] }));
        }
        // The fixtures have no glyph tables. Give only their CSS aliases a
        // drawable Windows face so checkTextToolFont keeps the selected style.
        const NativeFace = window.FontFace;
        window.FontFace = class extends NativeFace {
          constructor(family, source, descriptors) {
            super(family, (family.startsWith("TR-TypeRFixtureStory-") || family.startsWith("TR-ZZScroll")) ? 'local("Arial")' : source, descriptors);
          }
        };
        const scrollFaces = Array.from({ length: 120 }, (_, index) => {
          const family = "ZZ Scroll " + String(index).padStart(3, "0");
          return { family, fullName: family, style: "Regular", postScriptName: family.replaceAll(" ", "") };
        });
        window.queryLocalFonts = async () => faces.concat(scrollFaces).map(({ postScriptName, family, style, fullName }) => ({
          postscriptName: postScriptName, family, style, fullName,
        }));
      }, { faces: FACES, favoriteKey: FAVORITES, favoriteFamily: ITALIC.family });
      return page;
    };
    let page = await launch();

    const openTextTool = async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.TypeRApp?.booted && window.TypeRFonts?.installedListed());
      await page.evaluate(async () => {
        if (!window.TypeRPhotoshop.app.doc) {
          const canvas = document.createElement("canvas");
          canvas.width = 400;
          canvas.height = 500;
          await window.TypeRPhotoshop.ops.loadImage(canvas.toDataURL("image/png"), "font-families.png");
        }
        window.TypeRApp.setTool("text");
      });
    };
    const field = page.locator(FONT_FIELD).first();
    const styles = page.locator(STYLE_SELECT);
    const search = page.locator(".font-menu__search");
    const rows = page.locator(".font-menu__item:visible");
    const row = (family) => page.locator(`.font-menu__item[data-family="${family}"]:visible`);
    const openPicker = async (query) => {
      await field.click();
      await search.fill(query);
    };
    const visibleFamilies = () => rows.evaluateAll((items) => items.map((item) => item.dataset.family).sort());
    const currentFamily = (family) => page.waitForFunction(({ selector, family }) => (
      document.querySelector(selector)?.textContent === family
    ), { selector: FONT_FIELD, family });
    const rawFonts = () => page.evaluate(() => window.TypeRFonts.list().map((font) => (
      [font.postScriptName, font.family, font.style]
    )));

    await openTextTool();
    const raw = await rawFonts();
    assert.deepEqual(raw.filter(([ps]) => ps.startsWith("TypeRFixtureStory-")).sort(), FACES.map((face) => (
      [face.postScriptName, face.family, face.style]
    )).sort());
    await openPicker(FAMILY);
    assert.deepEqual(await visibleFamilies(), [...new Set(FACES.map((face) => face.family))].sort());
    await row(ITALIC.family).locator(".font-menu__name").click();
    await currentFamily(ITALIC.family);
    assert.equal(await styles.inputValue(), ITALIC.postScriptName);

    FACES.forEach((face) => fs.writeFileSync(path.join(folder, `${face.suffix}.ttf`), fontFile(face)));
    await openTextTool();
    const metadata = await page.evaluate(() => window.TypeRDesktop.fontFamilies());
    assert.deepEqual(metadata.map(({ postScriptName, family, style, fullName }) => [postScriptName, family, style, fullName]).sort(),
      FACES.map((face) => [face.postScriptName, FAMILY, face.style, face.fullName]).sort());
    await currentFamily(FAMILY);
    assert.equal(await styles.inputValue(), ITALIC.postScriptName);
    const options = await styles.locator("option").evaluateAll((items) => items.map((item) => [item.value, item.textContent]).sort());
    assert.deepEqual(options, FACES.map((face) => [face.postScriptName, face.style]).sort());

    await openPicker("Windows Oblique");
    assert.deepEqual(await visibleFamilies(), [FAMILY]);
    await search.fill("Hollow Slanted Face");
    assert.deepEqual(await visibleFamilies(), [FAMILY]);
    await search.fill(FAMILY);
    const star = row(FAMILY).locator(favoriteStar);
    assert.equal(await star.getAttribute("aria-pressed"), "true");
    await page.locator(favoritesOnly).click();
    assert.deepEqual(await visibleFamilies(), [FAMILY]);
    await star.click();
    assert.equal(await star.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).families, FAVORITES), []);
    await search.press("Escape");

    await styles.selectOption(OUTLINE_ITALIC.postScriptName);
    const selected = await page.evaluate(() => {
      const { font, family, style } = window.TypeRPhotoshop.app.textDefaults;
      return [font, family, style];
    });
    assert.deepEqual(selected, [OUTLINE_ITALIC.postScriptName, OUTLINE_ITALIC.family, OUTLINE_ITALIC.style]);
    assert.deepEqual(await rawFonts(), raw);

    await openTextTool();
    await currentFamily(FAMILY);
    assert.equal(await styles.inputValue(), OUTLINE_ITALIC.postScriptName);
    await openPicker(FAMILY);
    assert.equal(await row(FAMILY).locator(favoriteStar).getAttribute("aria-pressed"), "false");
    assert.deepEqual(await rawFonts(), raw);

    const flyout = page.locator(".font-menu__flyout");
    const name = row(FAMILY).locator(".font-menu__name");
    await search.hover();
    await name.hover();
    await page.waitForTimeout(120);
    assert.equal(await flyout.isVisible(), false);
    await flyout.waitFor({ timeout: 1800 });
    assert.deepEqual((await flyout.locator(".font-menu__name").allTextContents()).sort(), FACES.map(f => f.style).sort());
    await name.click();
    assert.equal(await flyout.isVisible(), false);
    assert.equal(await styles.inputValue(), FACES[0].postScriptName);

    const arrow = row(FAMILY).locator(".font-menu__arrow");
    const variant = (face) => flyout.locator('[data-ps="' + face.postScriptName + '"]');
    await openPicker(FAMILY);
    await arrow.click();
    assert.equal(await flyout.isVisible(), true);
    // A delayed Windows directory notification may follow the initial scan.
    // An identical inventory must not close the user's newly opened styles.
    fs.writeFileSync(path.join(folder, "Italic.ttf"), fontFile(ITALIC));
    await page.waitForTimeout(1950);
    assert.ok(await flyout.isVisible(), "An unchanged font inventory keeps the open flyout");
    await variant(OUTLINE_ITALIC).locator(".font-menu__name").click();
    assert.equal(await field.getAttribute("aria-expanded"), "false");
    assert.equal(await styles.inputValue(), OUTLINE_ITALIC.postScriptName);
    await openPicker(FAMILY);
    await search.press("ArrowRight");
    await search.press("ArrowDown");
    await search.press("ArrowLeft");
    assert.equal(await flyout.isVisible(), false);
    await search.press("ArrowRight");
    await search.press("ArrowDown");
    await search.press("Enter");
    assert.equal(await styles.inputValue(), ITALIC.postScriptName);

    // A style keeps its family in the filter, independently of a direct pin.
    await openPicker(FAMILY);
    await arrow.click();
    const pin = variant(OUTLINE_ITALIC).locator(favoriteStar);
    assert.equal(await pin.count(), 1);
    await pin.click();
    assert.equal(await star.getAttribute("aria-pressed"), "false");
    assert.match(await star.getAttribute("aria-label"), /style/i);
    await star.click();
    await page.locator(favoritesOnly).click();
    await search.press("Escape");
    await openTextTool();
    await currentFamily(FAMILY);
    await openPicker("");
    assert.equal(await page.locator(favoritesOnly).getAttribute("aria-pressed"), "true");
    assert.deepEqual(await visibleFamilies(), [FAMILY]);
    assert.equal(await star.getAttribute("aria-pressed"), "true");
    await star.click();
    await arrow.click();
    assert.equal(await flyout.locator(".font-menu__name").first().textContent(), "Outline Italic");
    assert.equal(await pin.getAttribute("aria-pressed"), "true");
    await pin.click();
    assert.equal(await page.locator(favoritesOnly).getAttribute("aria-pressed"), "false");
    await name.click();
    assert.equal(await styles.inputValue(), FACES[0].postScriptName);


    // Pass over a neighboring row on the way to the last style.
    await openPicker("");
    assert.equal(await row("Bangers").locator(".font-menu__arrow").isVisible(), false);
    await name.hover();
    await flyout.waitFor({ timeout: 1600 });
    const end = await variant(OUTLINE_ITALIC).locator(".font-menu__name").boundingBox();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 20 });
    await page.waitForTimeout(210);
    assert.ok(await variant(OUTLINE_ITALIC).isVisible(), "Stay on the same family during a diagonal crossing");
    await search.press("Escape");
    await openPicker("Wildjess");
    await row("Wildjess").locator(".font-menu__name").hover();
    await page.mouse.wheel(0, 80);
    await page.waitForTimeout(520);
    assert.equal(await flyout.isVisible(), false, "Scrolling cancels opening");
    await row("Wildjess").locator(".font-menu__arrow").hover();
    assert.equal(await flyout.locator(".font-menu__name").first().textContent(), "Normal");
    await search.press("Escape");

    // With one search result the path to the last style can pass below the list.
    await openPicker(FAMILY);
    await name.hover();
    await flyout.waitFor({ timeout: 1600 });
    const last = await variant(OUTLINE_ITALIC).locator(".font-menu__name").boundingBox();
    await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 42 });
    assert.ok(await variant(OUTLINE_ITALIC).isVisible(), "Stay open across the gap below a short list");
    await search.press("Escape");

    // A short filtered list cannot actually scroll. Cross multiple windows
    // in ordinary wheel-sized steps, then reverse into recycled rows.
    await openPicker("ZZ Scroll");
    const list = page.locator(".font-menu__list");
    const scrolling = await list.evaluate(async (list) => {
      const frame = () => new Promise(requestAnimationFrame);
      const labels = () => Array.from(list.querySelectorAll(".font-menu__item .font-menu__name"));
      const initial = labels().map(label => label.textContent);
      for (let step = 0; step < 16; step++) {
        list.scrollTop += 90;
        await frame();
      }
      await frame();
      const deferred = labels().filter(label => !label.style.fontFamily).length;
      list.scrollTop -= 120;
      return { initial, deferred, top: list.scrollTop };
    });
    assert.equal(scrolling.top, 1320);
    assert.ok(scrolling.deferred > 0, "Do not synchronously match every new font during ordinary scrolling");
    const settled = () => page.waitForFunction(() => {
      const names = [...document.querySelectorAll(".font-menu__item .font-menu__name")];
      return names.length && names.every(label => label.style.fontFamily.includes(label.textContent));
    });
    await settled();
    assert.ok((await visibleFamilies()).includes("ZZ Scroll 044"));
    assert.equal(await flyout.isVisible(), false);
    await list.evaluate(list => { list.scrollTop = 0; });
    await row("ZZ Scroll 000").waitFor();
    await settled();
    assert.deepEqual(await visibleFamilies(), scrolling.initial.sort());
    await list.evaluate(list => { list.scrollTop = 2400; });
    await search.fill(FAMILY);
    await page.waitForTimeout(350);
    assert.deepEqual(await visibleFamilies(), [FAMILY]);
    await search.press("Escape");

    // Verify a real process restart using the same isolated profile.
    const delaySetting = async () => {
      await page.keyboard.press("Control+k");
      await page.locator("#modal[open] .settings__pane").first().waitFor({ timeout: 3000 });
      const input = page.locator(".set__row").filter({ hasText: "Style flyout delay" }).locator("input");
      assert.equal(await input.count(), 1);
      return input;
    };
    const delay = await delaySetting();
    assert.equal(await delay.inputValue(), "400");
    await delay.fill("900");
    await page.locator("#modal[open] .modal__foot .btn--main").click();
    await openPicker(FAMILY);
    await arrow.click();
    await pin.click();
    await page.locator(favoritesOnly).click();
    await search.press("Escape");
    await electron.close();
    page = await launch();
    await openTextTool();
    await currentFamily(FAMILY);
    assert.equal(await (await delaySetting()).inputValue(), "900");
    await page.keyboard.press("Escape");
    await page.locator(FONT_FIELD).first().click();
    assert.equal(await page.locator(favoritesOnly).getAttribute("aria-pressed"), "true");
    const restored = row(FAMILY);
    assert.match(await restored.locator(favoriteStar).getAttribute("aria-label"), /style/i);
    await restored.locator(".font-menu__name").hover();
    await page.waitForTimeout(530);
    assert.equal(await page.locator(".font-menu__flyout").isVisible(), false);
    await page.locator(".font-menu__flyout").waitFor({ timeout: 1700 });
    assert.equal(await page.locator(".font-menu__style .font-menu__name").first().textContent(), "Outline Italic");
    await page.keyboard.press("Escape");

    // Narrow viewports need a way back even when the flyout covers the list.
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setDeviceMetricsOverride", { width: 412, height: 740, deviceScaleFactor: 1, mobile: false });
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    const tap = async locator => {
      const box = await locator.boundingBox();
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await page.locator(FONT_FIELD).first().click();
    await tap(restored.locator(".font-menu__arrow"));
    const back = page.locator(".font-menu__flyout button[aria-label='Back']");
    await back.waitFor({ timeout: 1300 });
    await tap(back);
    await back.waitFor({ state: "hidden" });
    assert.ok(await restored.isVisible());
    await tap(restored.locator(".font-menu__arrow"));
    await back.waitFor();
    await tap(page.locator(".font-menu__style .font-menu__name").first());
    await page.waitForFunction(({ selector, ps }) => document.querySelector(selector)?.value === ps,
      { selector: STYLE_SELECT, ps: OUTLINE_ITALIC.postScriptName }, { timeout: 2000 });
    await session.detach();

    // Loading a new face should keep the other text layers' rendered layouts.
    // A fallback or an explicit refresh must still repaint.
    const reuse = await page.evaluate(async () => {
      const Fonts = window.TypeRFonts;
      const { app, ops, layoutLayer } = window.TypeRPhotoshop;
      const doc = app.doc;
      ops.newText(150, 180, "Keep this text");
      const layer = doc.state.layers.find(layer => doc.state.activeIds.includes(layer.id));
      ops.undo();
      const other = { ...layer, params: structuredClone(layer.params) };
      const style = other.params.layerText.textStyleRange[0].textStyle;
      style.fontPostScriptName = "ZZScroll101";
      const layout = layer => layoutLayer(layer, doc).relative;
      const first = layout(layer);
      const fallback = layout(other);
      await Fonts.ensure(style.fontPostScriptName);
      const second = layout(layer);
      const resolved = layout(other);
      document.fonts.add(await new FontFace("TR-ZZScroll102", 'local("Arial")').load());
      await Fonts.ensure("ZZScroll102");
      const afterCollision = layout(layer);
      Fonts.refresh();
      return {
        loaded: Fonts.get(style.fontPostScriptName).ready,
        unchanged: first === second,
        recovered: fallback !== resolved,
        collision: second !== afterCollision,
        refreshed: afterCollision !== layout(layer),
      };
    });
    assert.deepEqual(reuse, { loaded: true, unchanged: true, recovered: true, collision: true, refreshed: true });

    assert.deepEqual(errors, []);
    console.log("ok  Windows font families, style identities, scrolling, layout reuse, search, flyout, touch, keyboard, settings and saved favourites after restart");
  } finally {
    if (electron) await electron.close();
    if (path.dirname(work) === temp) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
};

if (process.platform === "win32") {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  console.log("skip  Windows font-family regression test");
}
