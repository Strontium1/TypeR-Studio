// node scripts/test-preset-paste.js [packaged executable]
const assert = require("node:assert/strict");
const { withEditor } = require("./text-edit-fixture");

withEditor(async page => {
  const panel = page.frameLocator("#panel-frame");
  await panel.locator(".app-body").waitFor();
  for (const [smartPaste, heavy, script, expected] of [
    [false, false, "PLAIN **BOLD**", "PLAIN BOLD"],
    [true, false, "PLAIN **BOLD** [DEEP]", "PLAIN BOLD DEEP"],
    [true, true, "DEEP *ITALIC* [PLAIN]", "DEEP ITALIC PLAIN"],
  ]) {
    const mode = smartPaste ? "Smart Paste" : "Classic Paste";
    await page.evaluate(async ({ smartPaste, heavy, script }) => {
      await TypeRApp.closePanel();
      const data = TypeRKit.freshTouchStorage("Base");
      const base = data.styles[0];
      const alternate = { ...structuredClone(base), id: "alternate", name: "Alternate" };
      const style = s => s.textProps.layerText.textStyleRange[0].textStyle;
      // The ordinary preset has a stale flag. The other preset intentionally uses both.
      Object.assign(style(base), { syntheticBold: heavy, extraBold: true });
      style(alternate).extraBold = true;
      if (!heavy) style(alternate).syntheticBold = true;
      data.styles.push(alternate);
      await TypeRKit.keep(TypeRKit.activeStoragePath(), JSON.stringify({
        ...data, smartPaste, showTips: false, pasteOnClick: false, pastePointText: true,
        inlineTextShapeR: false, interpretMarkdown: true, currentTabId: "script",
        refontRules: [{ open: "[", close: "]", styleId: "alternate", keepMarkers: false }],
        tabs: [{ id: "script", name: "Sample", text: script, currentLineIndex: 0, images: [], usedLineStyles: {} }],
      }));
      TypeRApp.startPanel();
      const { ops } = TypeRPhotoshop;
      ops.newDocument({ name: "Formatted.psd", width: 900, height: 400, resolution: 72, background: "white" });
      ops.selectAll();
    }, { smartPaste, heavy, script });
    await panel.locator(".preview-line-text").filter({ hasText: heavy ? "ITALIC" : "BOLD" }).waitFor();
    await panel.locator('[data-tour="paste"]').click();
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.some(l => l.kind === "text"));
    const { text, history } = await page.evaluate(() => {
      const { app, host } = TypeRPhotoshop;
      return { text: JSON.parse(host.getActiveLayerText()).textProps.layerText, history: app.doc.history[app.doc.historyIndex].name };
    });
    // A silent fallback to Classic Paste would mask a Smart Paste regression.
    assert.equal(history, smartPaste ? "TyperTools Smart Paste" : "TyperTools Paste");
    const letters = text.textKey.replace(/\s/g, " ");
    assert.equal(letters, expected);
    for (const match of letters.matchAll(/\S+/g)) {
      const word = match[0];
      for (let i = match.index; i < match.index + word.length; i++) {
        const { textStyle } = text.textStyleRange.find(({ from, to }) => from <= i && i < to);
        assert.equal(!!textStyle.extraBold, ["DEEP", "ITALIC"].includes(word), mode + " Extra Bold on " + word);
        assert.equal(!!textStyle.syntheticBold, word !== "PLAIN", mode + " bold on " + word);
        if (word === "ITALIC") assert.ok(textStyle.syntheticItalic || /italic/i.test(textStyle.fontStyleName));
      }
    }
    console.log("OK  " + mode + " preserves the requested weights in " + script);
  }
});
