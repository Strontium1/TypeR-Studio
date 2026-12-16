// node scripts/test-preset-previews.js [packaged executable]
// Set TYPER_TEST_FONT to repeat the italic case with a local Bold OTF or TTF.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { withEditor } = require("./text-edit-fixture");

const sample = "PREVIEW";
const weightNames = ["Off", "Faux Bold", "Extra Bold"];

async function seed(page, face) {
  await page.evaluate(async ({ sample, face }) => {
    await TypeRApp.closePanel();
    await TypeRFonts.ready([face.postScriptName]);
    const preset = TypeRKit.freshTouchStorage(sample).styles[0];
    const styles = [preset, ...[0, 1, 2].map(weight => {
      const style = structuredClone(preset);
      const text = style.textProps.layerText.textStyleRange[0].textStyle;
      Object.assign(text, {
        fontPostScriptName: face.postScriptName,
        fontName: face.family,
        fontStyleName: face.style,
        syntheticItalic: face.syntheticItalic,
        syntheticBold: weight > 0,
        extraBold: weight === 2,
      });
      return { ...style, id: "weight-" + weight, folder: "samples", order: weight };
    })];
    preset.name = "Control";
    await TypeRKit.keep("/typer/storage", JSON.stringify({
      ...TypeRKit.freshStorage(false),
      styles,
      currentStyleId: preset.id,
      folders: [{ id: "samples", name: "Samples" }],
      bottomHeight: 350,
      inlineTextShapeR: false,
      tabs: [{ id: "script", name: "Example", text: sample, currentLineIndex: 0, images: [], usedLineStyles: {} }],
      currentTabId: "script",
    }));
    TypeRApp.startPanel();
  }, { sample, face });
}

async function ink(page, target, inset = 0) {
  await target.evaluate(async element => {
    await element.ownerDocument.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const png = await target.screenshot({ animations: "disabled", scale: "css" });
  const metrics = await page.evaluate(async ({ bytes, inset }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))]));
    const canvas = document.createElement("canvas");
    const { width, height } = bitmap;
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    // Count antialiased ink by contrast with the background, excluding any sample frame.
    const colors = new Map();
    const pixel = (x, y) => {
      const i = (y * width + x) * 4;
      return (data[i] << 16) + (data[i + 1] << 8) + data[i + 2];
    };
    for (let y = inset; y < height - inset; y++) {
      for (let x = inset; x < width - inset; x++) {
        const rgb = pixel(x, y);
        colors.set(rgb, (colors.get(rgb) || 0) + 1);
      }
    }
    const [background] = [...colors].sort((a, b) => b[1] - a[1])[0];
    const distance = new Map();
    for (const rgb of colors.keys()) {
      const delta = [0, 8, 16].reduce((sum, shift) =>
        sum + Math.abs(((rgb >> shift) & 255) - ((background >> shift) & 255)), 0);
      distance.set(rgb, delta / (255 * 3));
    }
    let contrast = 0;
    let edgeInk = 0;
    for (let y = inset; y < height - inset; y++) {
      for (let x = inset; x < width - inset; x++) {
        const delta = distance.get(pixel(x, y));
        contrast += delta;
        if (x === inset || y === inset || x === width - 1 - inset || y === height - 1 - inset) edgeInk = Math.max(edgeInk, delta);
      }
    }
    return { contrast, width, height, edgeInk };
  }, { bytes: png.toString("base64"), inset });
  return { ...metrics, pixels: createHash("sha256").update(png).digest("hex") };
}

async function samplePreview(page, target, glyphs, face, inset) {
  const picture = await ink(page, target, inset);
  const css = await glyphs.evaluate(element => {
    const style = getComputedStyle(element);
    const range = document.createRange();
    range.selectNodeContents(element);
    const { width, height } = range.getBoundingClientRect();
    return {
      glyphWidth: width,
      glyphHeight: height,
      family: style.fontFamily,
      italic: /italic|oblique/.test(style.fontStyle),
      lines: Array.from(range.getClientRects()).filter(rect => rect.width > 0).length,
    };
  });
  assert.ok(css.family.toLowerCase().includes(face.family.toLowerCase()), "The preview should use " + face.family + " (got " + css.family + ")");
  if (face.syntheticItalic) assert.ok(css.italic, "The preview should keep the preset or layer's italic");
  return { ...picture, lines: css.lines, glyphWidth: css.glyphWidth, glyphHeight: css.glyphHeight };
}

async function createLayers(page) {
  return page.evaluate(sample => {
    const { ops } = TypeRPhotoshop;
    const styles = JSON.parse(TypeRKit.read("/typer/storage")).styles;
    ops.newDocument({ name: "Preview.psd", width: 600, height: 600, resolution: 72, background: "white" });
    const ids = styles.filter(style => style.folder === "samples").map((style, index) => {
      const look = ops.newTextLook({ style, direction: "ltr" });
      return ops.newText(300, 80 + index * 140, sample, null, "horizontal", look).id;
    });
    ops.clearActiveLayers();
    return ids;
  }, sample);
}

async function checkPreviews(page, panel, face, failures) {
  await seed(page, face);
  const folder = panel.locator(".folder-header").filter({ hasText: "Samples" });
  await folder.click();
  const names = panel.locator(".style-name").filter({ hasText: sample });
  await names.last().waitFor();
  assert.equal(await names.count(), weightNames.length);
  const line = panel.locator(".preview-line-text");
  const nameSamples = [];
  const lineSamples = [];
  for (let i = 0; i < weightNames.length; i++) {
    const name = names.nth(i);
    nameSamples.push(await samplePreview(page, name, name.locator("span"), face));
  }

  const script = panel.locator(".text-line-text").filter({ hasText: sample }).first();
  await script.waitFor();
  const scriptBefore = await ink(page, script);
  for (let i = 0; i < weightNames.length; i++) {
    const name = names.nth(i);
    await name.click();
    await panel.locator(".style-item.m-current .style-name").filter({ hasText: sample }).waitFor();
    assert.equal(await line.innerText(), sample);
    lineSamples.push(await samplePreview(page, line, line.locator("span").first(), face));
  }
  assert.deepEqual(await ink(page, script), scriptBefore, "Changing the preset should leave the editable script row alone");

  await folder.getByTitle("Edit folder", { exact: true }).click();
  const aa = panel.locator('.folder-style-preview[title="' + sample + '"]');
  await aa.last().waitFor();
  assert.equal(await aa.count(), weightNames.length);
  const folderSamples = [];
  for (let i = 0; i < weightNames.length; i++) {
    const target = aa.nth(i);
    assert.equal(await target.innerText(), "Aa");
    assert.equal(await target.locator("span").evaluate(el => getComputedStyle(el).fontWeight), "400",
      "A checked folder row should not add browser bold on top of the selected face");
    folderSamples.push(await samplePreview(page, target, target.locator("span"), face, 3));
  }
  await panel.locator(".app-modal").getByTitle("Close", { exact: true }).click();

  const ids = await createLayers(page);
  await panel.getByRole("button", { name: "TextShapeR", exact: true }).click();
  const suggestion = panel.locator(".preview-textshaper-choice").first().locator(".preview-textshaper-text");
  const noLayer = panel.getByText("Select a text layer first.", { exact: true });
  const shaperSamples = [];
  for (const id of ids) {
    await page.evaluate(() => TypeRPhotoshop.ops.clearActiveLayers());
    await noLayer.waitFor();
    await page.evaluate(id => TypeRPhotoshop.ops.selectLayer(id), id);
    await suggestion.waitFor();
    assert.equal(await suggestion.innerText(), sample);
    shaperSamples.push(await samplePreview(page, suggestion, suggestion.locator(".preview-textshaper-line"), face, 2));
  }

  const control = panel.locator(".style-item").filter({ hasText: "Control" });
  await control.locator("[data-tour='edit-style']").click();
  const modal = panel.locator(".app-modal");
  await modal.locator('input[type="text"]').first().fill("Saved control");
  await modal.getByRole("button", { name: "Save", exact: true }).click();
  await panel.locator(".style-item.m-current").filter({ hasText: "Saved control" }).waitFor();
  const afterSave = await samplePreview(page, suggestion, suggestion.locator(".preview-textshaper-line"), face, 2);
  assert.deepEqual(afterSave, shaperSamples[2], "Saving another preset should preserve the selected layer's suggestion");

  const previews = new Map([
    ["Saved style name", nameSamples], ["Current line", lineSamples],
    ["Edit folder Aa", folderSamples], ["TextShapeR suggestion", shaperSamples],
  ]);
  for (const [surface, samples] of previews) {
    const values = samples.map(({ contrast }) => contrast);
    const [off, faux, extra] = values;
    const detail = face.postScriptName + " " + surface + " (Off, Faux Bold, Extra Bold) " +
      values.map(value => value.toFixed(1)).join(", ");
    if (!(off > 0 && faux > off * 1.03 && extra > faux * 1.03)) failures.push(detail);
    else console.log("PASS " + detail);
    assert.ok(samples.every(({ lines }) => lines === 1), surface + " should keep the sample on one line");
    const edges = samples.map(({ edgeInk }) => edgeInk);
    if (edges.some(value => value > 0.1)) failures.push(face.postScriptName + " " + surface + " glyphs reach the crop edge (" + edges.map(x => x.toFixed(2)).join(", ") + ")");
    const [first] = samples;
    const dimensions = ["width", "height", "glyphWidth", "glyphHeight"];
    if (samples.some(state => dimensions.some(key => Math.abs(state[key] - first[key]) > 1))) {
      failures.push(face.postScriptName + " " + surface + " changes size or fit (" +
        samples.map(state => state.glyphWidth.toFixed(1) + " × " + state.glyphHeight.toFixed(1)).join(", ") + ")");
    }
  }
  return previews;
}

withEditor(async page => {
  const panel = page.frameLocator("#panel-frame");
  await panel.locator(".app-body").waitFor();
  const normal = { postScriptName: "WildjessNormal", family: "Wildjess", style: "Normal" };
  let bold = { postScriptName: "WildjessBoldItalic", family: "Wildjess", style: "BoldItalic" };
  const font = process.env.TYPER_TEST_FONT;
  if (font) {
    bold = await page.evaluate(async ({ name, data }) => {
      const file = new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name);
      const { added: [face] } = await TypeRFonts.addFiles([file]);
      return { postScriptName: face.postScriptName, family: face.family, style: face.style, syntheticItalic: !face.italic };
    }, { name: path.basename(font), data: fs.readFileSync(font).toString("base64") });
  }
  const failures = [];
  const normalPreviews = await checkPreviews(page, panel, normal, failures);
  const boldPreviews = await checkPreviews(page, panel, bold, failures);
  for (const [surface, [regular]] of normalPreviews) {
    const [boldFace] = boldPreviews.get(surface);
    if (Math.abs(regular.contrast - boldFace.contrast) <= 0.5) {
      failures.push(surface + " should show a different face with " + bold.postScriptName + " when the effect is Off");
    }
  }
  assert.deepEqual(failures, [], "Preview rendering regressions");
});
