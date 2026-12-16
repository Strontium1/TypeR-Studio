const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { withEditor } = require("./text-edit-fixture");

const activeText = (page) => page.evaluate(() => JSON.parse(TypeRPhotoshop.host.getActiveLayerText()));
const ranges = (layer) => layer.textProps.layerText.textStyleRange;
const firstStyle = (layer) => ranges(layer)[0].textStyle;
const weight = (style) => style.syntheticBold ? (style.extraBold ? "Extra Bold" : "Faux Bold") : "Off";
const weights = (layer) => ranges(layer).map(({ textStyle }) => weight(textStyle));

async function apply(page, style, preserveActiveTextSize = false) {
  const result = await page.evaluate(({ style, preserveActiveTextSize }) => {
    const { host } = TypeRPhotoshop;
    const before = JSON.stringify(style);
    const status = host.setActiveLayerText({ style, preserveActiveTextSize });
    return { status, preservedPreset: JSON.stringify(style) === before };
  }, { style, preserveActiveTextSize });
  assert.deepEqual(result, { status: "", preservedPreset: true });
  return activeText(page);
}

async function paste(page, style, text, richTextRuns) {
  const result = await page.evaluate(async (data) => {
    const { host, ops } = TypeRPhotoshop;
    ops.selectAll();
    return host.createTextLayerInSelection(data, true);
  }, { style, text, richTextRuns });
  assert.equal(result, "");
  return activeText(page);
}

function inkCoverage(page, id) {
  return page.evaluate((id) => {
    const { app, drawTextLayer } = TypeRPhotoshop;
    const doc = app.doc;
    const layer = structuredClone(doc.state.layers.find((item) => item.id === id));
    // Align the samples to the same pixel grid, independent of how Apply centers each.
    layer.params.layerText.textClickPoint = { horizontal: 50, vertical: 50 };
    const canvas = document.createElement("canvas");
    canvas.width = doc.width;
    canvas.height = doc.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    drawTextLayer(ctx, layer, doc);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data.reduce((sum, value, index) =>
      index % 4 === 3 ? sum + value : sum, 0);
  }, id);
}

withEditor(async (page) => {
  const font = process.env.TYPER_TEST_FONT;
  const testFont = font ? { name: path.basename(font), data: fs.readFileSync(font).toString("base64") } : null;
  const original = await page.evaluate(async (testFont) => {
    const { app, host, ops } = TypeRPhotoshop;
    if (testFont) {
      const file = new File([Uint8Array.from(atob(testFont.data), (char) => char.charCodeAt(0))], testFont.name);
      const { added: [face] } = await TypeRFonts.addFiles([file]);
      Object.assign(app.textDefaults, { font: face.postScriptName, family: face.family, style: face.style });
    } else {
      Object.assign(app.textDefaults, { font: "WildjessNormal", family: "Wildjess", style: "Normal" });
    }
    await TypeRFonts.ready([app.textDefaults.font]);
    ops.newDocument({ name: "Preset test.psd", width: 640, height: 400, resolution: 72, background: "white" });
    TypeRApp.setTool("text");
    ops.newText(320, 200, "TEST");
    return JSON.parse(host.getActiveLayerText());
  }, testFont);

  const legacy = structuredClone(original);
  Object.assign(firstStyle(legacy), { syntheticBold: false, extraBold: true, size: 2 * firstStyle(original).size });
  const applied = await apply(page, legacy, true);
  assert.equal(weight(firstStyle(applied)), "Off");
  assert.equal(firstStyle(applied).size, firstStyle(original).size, "Apply with keep-size retains the layer's size");
  assert.equal(Boolean(firstStyle(applied).extraBold), false, "Applying an old Off preset must clear the leftover weight in the new run");
  console.log("OK  applying an old Off preset at the layer's size drops its leftover Extra Bold");

  const character = page.locator("#character");
  const offInk = await inkCoverage(page, original.layerId);
  await character.getByRole("button", { name: "Faux bold", exact: true }).click();
  const faux = await activeText(page);
  const fauxInk = await inkCoverage(page, original.layerId);
  await character.getByRole("button", { name: "Faux bold", exact: true }).click();
  const extra = await activeText(page);
  const extraInk = await inkCoverage(page, original.layerId);
  assert.deepEqual([weight(firstStyle(faux)), weight(firstStyle(extra))], ["Faux Bold", "Extra Bold"]);
  assert.ok(offInk < fauxInk && fauxInk < extraInk, "Character gives each effect visibly more ink at the same font and size");

  await page.evaluate(() => TypeRPhotoshop.ops.newText(500, 250, "TEST"));
  for (const [preset, expected] of [[original, offInk], [faux, fauxInk], [extra, extraInk]]) {
    const target = await apply(page, preset);
    assert.equal(firstStyle(target).size, firstStyle(original).size);
    assert.equal(firstStyle(target).fontPostScriptName, firstStyle(original).fontPostScriptName);
    assert.equal(await inkCoverage(page, target.layerId), expected, "A copied preset renders at the weight set in Character");
  }
  await page.evaluate(() => TypeRPhotoshop.ops.undo());
  assert.deepEqual(weights(await activeText(page)), ["Faux Bold"]);
  await page.evaluate(() => TypeRPhotoshop.ops.redo());
  assert.deepEqual(weights(await activeText(page)), ["Extra Bold"]);
  console.log("OK  applying copied Character weights preserves the face and renders the same ink, with undo and redo");

  for (const [preset, expected] of [[original, "Off"], [legacy, "Off"], [faux, "Faux Bold"], [extra, "Extra Bold"]]) {
    const pasted = await paste(page, preset, "PLAIN");
    assert.deepEqual(weights(pasted), [expected]);
    assert.equal(pasted.textProps.layerText.textKey, "PLAIN");
  }

  const bold = { text: "MARKED", bold: true, italic: true };
  const unmarked = { text: "PLAIN" };
  for (const segments of [[unmarked, bold], [bold, unmarked]]) {
    const pasted = await paste(page, legacy, segments.map((run) => run.text).join(" "), [
      { ...segments[0], text: segments[0].text + " " }, segments[1],
    ]);
    assert.deepEqual(weights(pasted), segments.map((run) => run.bold ? "Faux Bold" : "Off"));
    assert.equal(ranges(pasted).find(({ textStyle }) => textStyle.syntheticBold).textStyle.syntheticItalic, true);
  }

  for (const [preset, expected] of [[faux, "Faux Bold"], [extra, "Extra Bold"]]) {
    const tagged = await paste(page, preset, "TAGGED", [
      { text: "TAGGED", textStyle: { extraBold: true, syntheticItalic: true } },
    ]);
    assert.deepEqual(weights(tagged), [expected], "An orphan overlay flag leaves the preset's valid bold weight alone");
    assert.equal(firstStyle(tagged).syntheticItalic, true);
  }

  const mixed = await paste(page, extra, "DEEP MARKED", [
    { text: "DEEP " }, { ...bold, textStyle: { syntheticBold: false } },
  ]);
  assert.deepEqual(weights(mixed), ["Extra Bold", "Faux Bold"],
    "Markdown bold must not revive Extra Bold disabled by an inline style");
  const present = (id) => page.evaluate((id) => TypeRPhotoshop.app.doc.state.layers.some((layer) => layer.id === id), id);
  await page.evaluate(() => TypeRPhotoshop.ops.undo());
  assert.equal(await present(mixed.layerId), false);
  await page.evaluate(() => TypeRPhotoshop.ops.redo());
  assert.deepEqual(weights(await activeText(page)), ["Extra Bold", "Faux Bold"]);
  console.log("OK  both mixed run orders preserve inline bold and italic, with paste undo and redo");

  const reopened = await page.evaluate(async (id) => {
    const { app, host, ops } = TypeRPhotoshop;
    ops.setTextStroke([id], { enabled: true, size: 5, opacity: 100, position: "outer", color: { r: 32, g: 90, b: 140 } });
    const bytes = await TypeRPSD.write(app.doc);
    const name = "Reopened preset test.psd";
    const reopened = await ops.openBlob(new File([bytes], name), name);
    const mixed = reopened.state.layers.find((layer) => layer.kind === "text" && layer.params.layerText.textKey === "DEEP MARKED");
    if (!mixed) throw new Error("The PSD lost its editable mixed-weight text layer");
    ops.selectLayer(mixed.id);
    const snapshot = JSON.parse(host.getActiveLayerText());
    ops.setText(mixed.id, "DEEP EDITED");
    return { snapshot, editedText: JSON.parse(host.getActiveLayerText()).textProps.layerText.textKey };
  }, mixed.layerId);
  assert.deepEqual(weights(reopened.snapshot), ["Extra Bold", "Faux Bold"]);
  assert.deepEqual(ranges(reopened.snapshot).map(({ from, to }) => [from, to]), [[0, 5], [5, 11]]);
  assert.equal(ranges(reopened.snapshot)[1].textStyle.syntheticItalic, true);
  assert.equal(reopened.snapshot.stroke.size, 5);
  assert.deepEqual(reopened.snapshot.stroke.color, { r: 32, g: 90, b: 140 });
  assert.equal(reopened.editedText, "DEEP EDITED");
  console.log("OK  the reopened PSD keeps editable mixed weight and italic runs with a separate layer stroke");
});
