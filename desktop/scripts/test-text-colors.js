const assert = require("node:assert/strict");
const { withEditor } = require("./text-edit-fixture");

const foreground = (page) => page.locator(".swatch--fg");
const characterColour = (page) => page.locator("#character input[aria-label='Text colour']");
const typeColour = (page) => page.locator("#options input[aria-label='Text colour']");
const pickerHex = (page) => page.locator(".picker__hex input");

async function pickColour(page, field, hex, action = "OK") {
  await field.click();
  await pickerHex(page).fill(hex.slice(1));
  await page.getByRole("button", { name: action, exact: true }).click();
}

function textColours(page, id) {
  return page.evaluate((id) => {
    const layer = TypeRPhotoshop.app.doc.state.layers.find((item) => item.id === id);
    return layer.params.layerText.textStyleRange.flatMap(({ from, to, textStyle: { color } }) => {
      const hex = "#" + [color.red, color.green, color.blue].map((channel) => channel.toString(16).padStart(2, "0")).join("");
      return Array(to - from).fill(hex);
    });
  }, id);
}

const solid = (hex) => Array(4).fill(hex);
const historyIndex = (page) => page.evaluate(() => TypeRPhotoshop.app.doc.historyIndex);

async function canvasPoint(page, docX, docY) {
  return page.evaluate(([docX, docY]) => {
    const rect = document.querySelector(".stage").getBoundingClientRect();
    const [x, y] = TypeRApp.toScreen(docX, docY);
    return [rect.left + x, rect.top + y];
  }, [docX, docY]);
}

withEditor(async (page) => {
  const text = await page.evaluate(() => {
    const { ops } = TypeRPhotoshop;
    ops.newDocument({ name: "Colour test.psd", width: 640, height: 400, resolution: 72, background: "white" });
    TypeRApp.setTool("text");
    return ops.newText(320, 240, "TEST").id;
  });
  const historyBefore = await historyIndex(page);
  await pickColour(page, foreground(page), "#4f691b");
  assert.equal(await foreground(page).inputValue(), "#4f691b");
  assert.deepEqual(await textColours(page, text), solid("#000000"), "Changing foreground leaves the selected layer's letters intact");
  assert.equal(await historyIndex(page), historyBefore);
  console.log("OK  foreground picker preserves selected text and its history");

  await page.evaluate((text) => {
    const { app, ops } = TypeRPhotoshop;
    ops.setTextStyle([text], { color: { red: 20, green: 90, blue: 140 } }, null, null, [0, 2]);
    TypeRApp.beginEdit(app.doc.state.layers.find((layer) => layer.id === text));
  }, text);
  await page.locator("#editor").press("Home");
  await characterColour(page).click();
  await pickerHex(page).fill("e52468");
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#canvas");
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 229 && data[i + 1] === 36 && data[i + 2] === 104) return true;
    }
    return false;
  });
  const foregroundDuringPreview = await foreground(page).inputValue();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(foregroundDuringPreview, "#4f691b", "Text preview changes only its target");
  assert.equal(await foreground(page).inputValue(), "#4f691b", "Cancelling mixed text preview preserves foreground");
  assert.deepEqual(await textColours(page, text), ["#145a8c", "#145a8c", "#000000", "#000000"]);
  console.log("OK  cancelling a preview restores both text colours and preserves foreground");

  await page.evaluate(() => {
    TypeRApp.swatches.add("#6385b9");
    TypeRApp.swatches.add("#dd6c34");
    TypeRWorkspace.setVisible("swatches", true);
  });
  const blue = page.getByRole("option", { name: "#6385B9", exact: true });
  const orange = page.getByRole("option", { name: "#DD6C34", exact: true });
  await page.locator("#editor").press("Shift+ArrowRight");
  await blue.click();
  assert.equal(await foreground(page).inputValue(), "#4f691b", "Saved swatch during typing leaves foreground intact");
  assert.deepEqual(await textColours(page, text), ["#6385b9", "#145a8c", "#000000", "#000000"]);
  await page.evaluate(() => TypeRApp.endEdit());
  await blue.press("Enter");
  assert.deepEqual(await textColours(page, text), solid("#6385b9"), "Key activation in Type targets the selected text layer");
  assert.equal(await foreground(page).inputValue(), "#4f691b");
  await page.evaluate(() => TypeRApp.setTool("brush"));
  await orange.press("Enter");
  assert.equal(await foreground(page).inputValue(), "#dd6c34");
  assert.deepEqual(await textColours(page, text), solid("#6385b9"), "The brush and a selected text layer keep their own colours");
  await blue.click({ modifiers: ["Alt"] });
  assert.equal(await page.locator(".swatch--bg").inputValue(), "#6385b9");
  assert.equal(await foreground(page).inputValue(), "#dd6c34");
  console.log("OK  swatches follow the active tool and selection by mouse and keyboard");

  await page.evaluate((text) => {
    TypeRApp.setTool("text");
    TypeRApp.beginEdit(TypeRPhotoshop.app.doc.state.layers.find((layer) => layer.id === text));
  }, text);
  const editor = page.locator("#editor");
  await editor.press("Home");
  const beforeCaretEdit = await historyIndex(page);
  await pickColour(page, foreground(page), "#ffffff");
  assert.deepEqual(await textColours(page, text), solid("#6385b9"), "Foreground leaves the caret's text layer intact");
  assert.equal(await characterColour(page).inputValue(), "#6385b9");
  await pickColour(page, foreground(page), "#dd6c34");
  assert.equal(await historyIndex(page), beforeCaretEdit);
  await pickColour(page, characterColour(page), "#832a64");
  assert.equal(await historyIndex(page), beforeCaretEdit + 1);
  assert.equal(await foreground(page).inputValue(), "#dd6c34");
  assert.equal(await characterColour(page).inputValue(), "#832a64");
  assert.equal(await typeColour(page).inputValue(), "#832a64");
  assert.deepEqual(await textColours(page, text), solid("#832a64"), "A caret without a highlight changes the whole layer");
  await editor.press("Home");
  await editor.press("Shift+ArrowRight");
  await foreground(page).click();
  await pickerHex(page).fill("43a085");
  await page.waitForFunction(() => document.querySelector(".swatch--fg").value === "#43a085");
  assert.deepEqual(await textColours(page, text), solid("#832a64"), "Foreground preview leaves highlighted letters intact");
  await pickerHex(page).press("Escape");
  assert.equal(await foreground(page).inputValue(), "#dd6c34");
  assert.deepEqual(await editor.evaluate(e => [e.selectionStart, e.selectionEnd]), [0, 1]);
  await pickColour(page, typeColour(page), "#237a31");
  assert.deepEqual(await textColours(page, text), ["#237a31", "#832a64", "#832a64", "#832a64"]);
  await page.evaluate(() => TypeRPhotoshop.ops.undo());
  assert.deepEqual(await textColours(page, text), solid("#832a64"), "The last color edit undoes in a single step");
  await page.evaluate(() => TypeRPhotoshop.ops.redo());
  const mixed = await textColours(page, text);
  assert.deepEqual(mixed, ["#237a31", "#832a64", "#832a64", "#832a64"]);
  assert.equal(await foreground(page).inputValue(), "#dd6c34");
  await editor.press("Home");
  const beforeUntouched = await historyIndex(page);
  await characterColour(page).click();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  assert.equal(await historyIndex(page), beforeUntouched, "An untouched picker does not replace mixed colours");
  assert.deepEqual(await textColours(page, text), mixed);
  await characterColour(page).click();
  await pickerHex(page).fill("9433be");
  await pickerHex(page).press("Escape");
  assert.equal(await historyIndex(page), beforeUntouched);
  assert.deepEqual(await textColours(page, text), mixed, "Escape leaves mixed text and preceding commits intact");
  await page.evaluate(() => TypeRApp.endEdit());
  const savedColours = await page.evaluate(async () => {
    const doc = TypeRPhotoshop.app.doc;
    const read = await TypeRPSD.read(await TypeRPSD.write(doc), doc.name);
    const layer = read.layers.find((item) => item.kind === "text" && item.params.layerText.textKey === "TEST");
    return layer.params.layerText.textStyleRange.flatMap(({ from, to, textStyle }) => {
      const { red, green, blue } = textStyle.color;
      const hex = "#" + [red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("");
      return Array(to - from).fill(hex);
    });
  });
  assert.deepEqual(savedColours, mixed, "Each character keeps its colour through a PSD write/read");
  await characterColour(page).click();
  await page.getByRole("button", { name: "current", exact: true }).click();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  assert.deepEqual(await textColours(page, text), solid("#237a31"), "Explicitly choosing the displayed colour applies it to mixed text");
  await page.evaluate(() => TypeRPhotoshop.ops.undo());
  console.log("OK  caret and highlighted ranges, undo/redo, Escape, no-op OK, and mixed PSD colours");

  const inherited = await page.evaluate((text) => {
    const { app, ops } = TypeRPhotoshop;
    const layer = app.doc.state.layers.find((item) => item.id === text);
    const look = ops.newTextLook({ layer });
    const copy = ops.newText(490, 100, "COPY", null, undefined, look);
    ops.selectLayer(text, true);
    return copy.id;
  }, text);
  assert.deepEqual(await textColours(page, inherited), solid("#237a31"), "A new text with an inherited style keeps its colour");
  await pickColour(page, characterColour(page), "#4067b0");
  assert.deepEqual(await textColours(page, text), solid("#4067b0"));
  assert.deepEqual(await textColours(page, inherited), solid("#4067b0"));
  assert.equal(await foreground(page).inputValue(), "#dd6c34", "Multi-layer text edits leave foreground intact");

  await page.evaluate(() => TypeRPhotoshop.ops.clearActiveLayers());
  assert.equal(await characterColour(page).count(), 0);
  await pickColour(page, foreground(page), "#333728");
  assert.equal(await typeColour(page).inputValue(), "#333728");
  await pickColour(page, typeColour(page), "#d32143");
  assert.equal(await foreground(page).inputValue(), "#d32143", "Idle Type colour sets foreground for the next plain text");
  await page.mouse.click(...await canvasPoint(page, 160, 280));
  await editor.fill("FRESH");
  const fresh = await page.evaluate(() => {
    TypeRApp.endEdit();
    return TypeRPhotoshop.app.doc.state.layers.find((layer) => layer.name === "FRESH").id;
  });
  assert.deepEqual(await textColours(page, fresh), Array(5).fill("#d32143"));

  await page.evaluate(() => {
    TypeRApp.setTool("brush");
    TypeRPhotoshop.ops.newLayer("Brush colour");
  });
  await page.mouse.click(...await canvasPoint(page, 90, 90));
  const pixel = await page.evaluate(() => TypeRPhotoshop.ops.pickColor(90, 90));
  assert.deepEqual(pixel, { r: 211, g: 33, b: 67 }, "The brush paints with the current foreground");
  console.log("OK  multi-layer edits, inherited style, idle Type colour, fresh text and brush paint");

  await page.evaluate((text) => {
    TypeRApp.setTool("eyedropper");
    TypeRPhotoshop.ops.selectLayer(text);
  }, text);
  await page.mouse.click(...await canvasPoint(page, 560, 240));
  assert.equal(await foreground(page).inputValue(), "#ffffff");
  assert.deepEqual(await textColours(page, text), solid("#4067b0"));
  await page.keyboard.press("x");
  assert.equal(await foreground(page).inputValue(), "#6385b9");
  await page.keyboard.press("d");
  assert.equal(await foreground(page).inputValue(), "#000000");
  assert.deepEqual(await textColours(page, text), solid("#4067b0"));
  await page.keyboard.press("Alt+Backspace");
  assert.deepEqual(await textColours(page, text), solid("#000000"), "Explicit foreground fill still colours the selected text");
  console.log("OK  eyedropper, swap and reset preserve existing text, and explicit fill recolours it");
});
