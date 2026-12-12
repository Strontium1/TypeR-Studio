// Exercise the real installer in a temporary user font folder.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { _electron } = require("playwright-core");

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "typer-fixer-"));
  const folder = path.join(root, "fonts");
  fs.mkdirSync(folder);
  const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_FONTS: folder, TYPER_USER_DATA: path.join(root, "profile"), TYPER_NO_UPDATE: "1", TYPER_UPDATE_SITE: "http://127.0.0.1:9" };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: require("electron"), args: [path.resolve(__dirname, "..")], env });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    await page.waitForFunction(() => window.TypeRApp?.booted || document.querySelector("dialog.onboard[open]"));
    await page.evaluate(() => {
      for (const [key, value] of [["onboarding", "done"], ["flowOffered", "1"], ["betaNotice", "1"]]) localStorage.setItem("typer.web." + key, value);
    });
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.keyboard.press("ControlOrMeta+Shift+f");
    const modal = page.locator(".fixer");
    const ready = () => modal.locator(".ff-body:not([inert])").waitFor();
    await ready();
    assert.equal(await page.evaluate(() => window.TypeRDesktop.fixedFontInstall), true);
    const save = async () => {
      await modal.locator("header .btn--main").click();
      await ready();
      assert.match(await modal.locator(".ff-status").innerText(), /✓/);
    };
    await modal.locator(".ff-new input").check();
    await save();
    const [filename] = fs.readdirSync(folder);
    assert.match(filename, /Fix.*\.ttf$/);
    const original = path.join(folder, "Unrelated filename.ttf");
    fs.renameSync(path.join(folder, filename), original);
    const before = fs.readFileSync(original);
    await modal.locator(".ff-stage").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await save();
    assert.deepEqual(fs.readdirSync(folder), [path.basename(original)]);
    assert.notDeepEqual(fs.readFileSync(original), before);
    // A second version shares the PostScript name. Follow the edited
    // version across successive saves, regardless of directory order.
    const duplicate = path.join(folder, "Another version.TTF");
    fs.writeFileSync(duplicate, before);
    const edit = async () => {
      await modal.locator(".ff-stage").focus();
      await page.keyboard.press("Shift+ArrowRight");
      await save();
    };
    for (let i = 0; i < 2; i++) {
      const current = fs.readFileSync(original);
      await edit();
      assert.notDeepEqual(fs.readFileSync(original), current);
      assert.deepEqual(fs.readFileSync(duplicate), before);
    }
    const identical = fs.readFileSync(original);
    fs.writeFileSync(duplicate, identical);
    await edit();
    assert.match(await modal.locator(".ff-status").innerText(), /TypeR Studio/);
    for (const file of [original, duplicate]) assert.deepEqual(fs.readFileSync(file), identical);
    await modal.locator(".ff-naming input[type=text]").fill("TypeR Desktop Test");
    await save();
    assert.equal(fs.readdirSync(folder).length, 3);
    console.log("Font FixeR desktop install and replacement OK");
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    fs.rmSync(root, { force: true, recursive: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
