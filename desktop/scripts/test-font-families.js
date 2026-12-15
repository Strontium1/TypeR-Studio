// Checks Windows typographic-family grouping through the real desktop IPC and picker.
// Run npm run content, then node scripts/test-font-families.js from desktop.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { _electron } = require("playwright-core");
const electronPath = require("electron");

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
    electron = await _electron.launch({
      executablePath: electronPath,
      args: [DESKTOP, "--host-resolver-rules=MAP * ~NOTFOUND"],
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
          super(family, family.startsWith("TR-TypeRFixtureStory-") ? 'local("Arial")' : source, descriptors);
        }
      };
      window.queryLocalFonts = async () => faces.map(({ postScriptName, family, style, fullName }) => ({
        postscriptName: postScriptName, family, style, fullName,
      }));
    }, { faces: FACES, favoriteKey: FAVORITES, favoriteFamily: ITALIC.family });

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
    assert.deepEqual(errors, []);
    console.log("ok  Windows font families, style identities, search, and saved favorites");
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
