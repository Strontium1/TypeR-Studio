// node scripts/test-preset-transfer.js [packaged executable]
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { withEditor } = require("./text-edit-fixture");

const folderName = "Transfer fixtures";
const styles = [
  sample("Regular fixture", "REG", false, false),
  sample("Faux Bold fixture", "FAUX", true, false),
  sample("Extra Bold fixture", "EXTRA", true, true),
];

function sample(name, prefix, syntheticBold, extraBold) {
  return {
    name,
    textType: "inherit",
    prefixes: [prefix],
    stroke: { enabled: true, size: 2, color: { red: 235, green: 222, blue: 205 } },
    textProps: {
      typeUnit: "pixelsUnit",
      layerText: {
        antiAlias: "antiAliasSmooth",
        textStyleRange: [{
          from: 0,
          to: 1,
          textStyle: {
            fontPostScriptName: "WildjessNormal",
            fontName: "Wildjess",
            fontStyleName: "Normal",
            size: 32,
            autoLeading: true,
            color: { red: 25, green: 47, blue: 130 },
            syntheticItalic: true,
            syntheticBold,
            extraBold,
          },
        }],
        paragraphStyleRange: [{ from: 0, to: 1, paragraphStyle: { alignment: "center" } }],
      },
    },
  };
}

function verifyExport(buffer, description) {
  const data = JSON.parse(buffer.toString("utf8"));
  assert.equal(data.name, folderName, description);
  assert.deepEqual(data.exportedStyles.map(({ name, textType, prefixes, stroke, textProps }) => ({
    name, textType, prefixes, stroke, textProps,
  })), styles, description);
}

async function importFolder(page, panel, file) {
  await panel.locator(".folders-list").click({ button: "right" });
  const chooser = page.waitForEvent("filechooser");
  await panel.getByRole("menuitem", { name: "Import a style", exact: true }).click();
  await (await chooser).setFiles(file);
}

async function exportFolder(page, panel, folder, format) {
  const option = format === "json" ? "Styles only (.json)" : "Styles and fonts (.zip)";
  await folder.locator(".folder-header").hover();
  await folder.getByTitle("Export folder", { exact: true }).click();
  const choose = panel.getByRole("dialog", { name: "Export folder" }).getByRole("button", { name: option });
  const filename = folderName + "." + format;
  if (process.argv[2]) return captureElectronDownload(page, choose, filename);
  const [result] = await Promise.all([page.waitForEvent("download"), choose.click()]);
  assert.equal(result.suggestedFilename(), filename);
  return fs.readFile(await result.path());
}

async function captureElectronDownload(page, choose, filename) {
  // Playwright's Electron session doesn't redirect native downloads into its artifact path.
  // Capture the file at the download link so this test leaves the user's Downloads alone.
  await page.evaluate((filename) => {
    const click = HTMLAnchorElement.prototype.click;
    window.presetTransferDownload = { restore: () => { HTMLAnchorElement.prototype.click = click; } };
    HTMLAnchorElement.prototype.click = function () {
      if (this.download !== filename) return click.call(this);
      window.presetTransferDownload.bytes = fetch(this.href)
        .then((response) => response.arrayBuffer())
        .then((buffer) => Array.from(new Uint8Array(buffer)));
    };
  }, filename);
  try {
    await choose.click();
    await page.waitForFunction(() => Boolean(window.presetTransferDownload.bytes));
    return Buffer.from(await page.evaluate(() => window.presetTransferDownload.bytes));
  } finally {
    await page.evaluate(() => {
      window.presetTransferDownload.restore();
      delete window.presetTransferDownload;
    });
  }
}

withEditor(async (page) => {
  const panel = page.frameLocator("#panel-frame");
  const folders = panel.locator(".folder-item").filter({
    has: panel.locator(".folder-title").getByText(folderName, { exact: true }),
  });
  const jsonFile = (buffer) => ({ name: folderName + ".json", mimeType: "application/json", buffer });
  const fixture = Buffer.from(JSON.stringify({ name: folderName, exportedStyles: styles }));

  await importFolder(page, panel, jsonFile(fixture));
  const original = folders.nth(0);
  await original.waitFor();
  const json = await exportFolder(page, panel, original, "json");
  verifyExport(json, "JSON export retains all three weights and the committed style options");

  await importFolder(page, panel, jsonFile(json));
  const fromJson = folders.nth(1);
  await fromJson.waitFor();
  verifyExport(await exportFolder(page, panel, fromJson, "json"), "JSON reimport preserves the preset fields");
  console.log("OK  preset folder JSON round trip preserves Regular, Faux Bold and Extra Bold");

  const zip = await exportFolder(page, panel, original, "zip");
  assert.equal(zip.readUInt32LE(0), 0x04034b50, "The styles-and-fonts option emits a ZIP");

  await importFolder(page, panel, { name: folderName + ".zip", mimeType: "application/zip", buffer: zip });
  // The fixture uses Wildjess, which is bundled separately from the ZIP.
  await page.getByText("1 folder(s), 3 style(s) and 0 font(s) imported.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await folders.nth(2).waitFor();
  await page.reload();
  for (const index of [1, 2]) {
    const imported = folders.nth(index);
    await imported.waitFor();
    verifyExport(await exportFolder(page, panel, imported, "json"), "Imported " + (index === 1 ? "JSON" : "ZIP") + " retains the same preset fields after reload");
  }
  assert.equal(await folders.count(), 3);
  console.log("OK  native ZIP round trip and reload preserve all weights and style options");
});
