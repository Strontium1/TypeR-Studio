// Offline, real controls and models, only synthetic documents and private cache copies.
// node scripts/test-local-controls.js <profile> <exe or --dev> [--screenshots]
const assert = require("node:assert/strict");
const path = require("node:path");
const { newProfile, clean, launch, copyModels } = require("./local-model-fixture");
const source = process.argv[2];
const exe = process.argv[3] === "--dev" ? undefined : process.argv[3];
const lama = "lama-manga";
const flux = "flux2-klein-4b";

async function main() {
  assert.ok(source && process.argv[3]);
  const profile = newProfile();
  let app, page;
  const shot = async (name) => {
    if (!page || page.isClosed() || !process.argv.includes("--screenshots")) return;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const image = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      return image.toPNG().toString("base64");
    });
    require("node:fs").writeFileSync(path.join(__dirname, "../dist/local-" + name + ".png"), Buffer.from(png, "base64"));
  };
  try {
    copyModels(source, profile, [lama, flux]);
    const run = await launch(profile, exe);
    ({ app, page } = run);
    await app.evaluate(({ dialog, BrowserWindow }) => {
      dialog.showMessageBoxSync = () => 0;
      BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
    });
    page.setDefaultTimeout(30000);
    const status = page.locator("#status-local");
    const tip = page.locator("#local-model-tip");
    const popup = page.locator("#local-model-popup");
    const picker = popup.locator("select");
    const tool = page.locator("#ctxbar");
    const prompt = tool.locator(".ctxbar__prompt");
    const action = where => page.locator(".local-model--" + where + " .local-model__action");
    const label = (where, text) => page.waitForFunction(({ where, text }) => {
      return document.querySelector(".local-model--" + where + " .local-model__action")?.textContent === text;
    }, { where, text });
    const phase = async (value) => {
      await page.waitForFunction(phase => {
        const state = window.TypeRGenerative.localState();
        return (state.phase === phase && !state.operation && !state.busy) || state.phase === "error";
      }, value, { timeout: 210000 });
      const state = await page.evaluate(() => window.TypeRGenerative.localState());
      assert.equal(state.phase, value, state.error || JSON.stringify(state));
    };
    const settings = async (model) => {
      await page.evaluate(() => { window.TypeRApp.MENUS.flatMap(entry => entry[1] || []).find(entry => entry?.label === "Settings…").action(); });
      await page.locator(".settings__nav button").filter({ hasText: /^Generative Fill$/ }).click();
      const selects = page.locator(".gensettings .set__card").first().locator("select");
      if (await selects.nth(0).inputValue() !== "local") await selects.nth(0).selectOption("local");
      await selects.nth(1).selectOption(model);
    };
    const save = async () => {
      await page.locator(".modal__foot .btn--main").click();
      await page.locator(".gensettings").waitFor({ state: "hidden" });
    };
    const documentState = () => page.evaluate(() => {
      const { app } = window.TypeRPhotoshop;
      const { count, usd } = window.TypeRGenerative.spent();
      return { docs: app.docs.length, layers: app.doc?.state.layers.length, history: app.doc?.history?.length,
        tray: document.querySelectorAll(".gentray__job").length, spent: { count, usd } };
    });
    const open = name => page.evaluate(async name => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 768;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 768, 768);
      ctx.fillStyle = "black";
      for (let i = 0; i < 768; i += 20) ctx.fillRect(0, i, 768, 2);
      ctx.fillRect(350, 350, 61, 48);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await window.TypeRApp.openFiles([new File([blob], name + ".png", { type: "image/png" })]);
      const { ops } = window.TypeRPhotoshop;
      ops.quietSelection(ops.maskSelection(new Uint8ClampedArray(160 * 160).fill(255), 160, 160, 304, 304), "Synthetic selection");
    }, name);
    const before = await documentState();
    const saved = await page.evaluate(() => window.TypeRGenerative.load());
    await status.click();
    await picker.selectOption(lama);
    await label("popup", "Load Model");
    await action("popup").dblclick();
    await label("popup", "Loading…");
    assert.ok(await action("popup").isDisabled());
    await picker.press("Escape");
    await status.hover();
    assert.match(await tip.textContent(), /Loading LaMa Manga.*Device unknown/);
    await shot("loading");
    await phase("ready");
    assert.equal(await status.textContent(), "LaMa Manga");
    assert.match(await tip.textContent(), /LaMa Manga.*(GPU|CPU).*Loaded/);
    assert.deepEqual(await documentState(), before, "warm-up has no impact on the editor");
    await status.click();
    assert.equal(await picker.inputValue(), lama);
    await label("popup", "Unload Model");
    await shot("popover");
    await picker.selectOption(flux);
    await label("popup", "Load Model");
    assert.equal(await status.textContent(), "LaMa Manga");
    await picker.press("Escape");
    assert.deepEqual(await page.evaluate(() => window.TypeRGenerative.load()), saved);
    console.log("ok popover preload, live hover, cloud provider, no warm-up side effects, rapid clicks");
    await settings(lama);
    await label("settings", "Unload Model");
    await shot("settings");
    await page.locator(".gensettings .set__card").first().locator("select").nth(1).selectOption(flux);
    await label("settings", "Load Model");
    await save();
    await open("Synthetic page one");
    await tool.getByRole("button", { name: "Generative Fill", exact: true }).click();
    await label("toolbar", "Load Model");
    assert.equal(await status.textContent(), "LaMa Manga");
    await prompt.fill("Preserve this prompt");
    const prior = await documentState();
    await action("toolbar").click();
    await label("toolbar", "Loading…");
    assert.ok(await action("toolbar").isDisabled());
    await prompt.focus();
    await prompt.evaluate(el => { window.testPrompt = el; el.setSelectionRange(3, 9); });
    await phase("ready");
    await label("toolbar", "Unload Model");
    assert.deepEqual(await prompt.evaluate(el => [el === window.testPrompt, document.activeElement === el, el.value, el.selectionStart, el.selectionEnd]),
      [true, true, "Preserve this prompt", 3, 9]);
    assert.deepEqual(await documentState(), prior, "warm-up does not create layers or jobs");
    assert.equal(await status.textContent(), "FLUX.2 Klein 4B");
    await status.hover();
    assert.match(await tip.textContent(), /FLUX.*(Vulkan|CPU|Metal).*Loaded/);
    await shot("toolbar");
    await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.unmaximize(); win.setSize(800, 620); });
    await page.waitForFunction(() => window.innerWidth <= 800);
    await status.click();
    await label("popup", "Unload Model");
    await shot("narrow");
    const layout = await page.evaluate(() => {
      const inside = (query, outer) => {
        const rect = document.querySelector(query).getBoundingClientRect();
        const box = outer ? document.querySelector(outer).getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        return rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 && rect.width > 12;
      };
      return [inside("#status-local", "#status"), inside("#local-model-popup"), inside("#ctxbar .local-model__action", "#ctxbar"),
        inside("#ctxbar .btn--main", "#ctxbar"), document.querySelector("#ctxbar").scrollWidth <= document.querySelector("#ctxbar").clientWidth + 1];
    });
    assert.ok(layout.every(Boolean), JSON.stringify(layout));
    await picker.press("Escape");
    console.log("ok switching from toolbar, prompt value, focus, selection, actual device, narrow layout");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1230, 790));
    await open("Synthetic page two");
    assert.equal(await status.textContent(), "FLUX.2 Klein 4B");
    await settings(flux);
    await label("settings", "Unload Model");
    await action("settings").click();
    await label("settings", "Load Model");
    await phase("idle");
    await save();
    await label("toolbar", "Load Model");
    assert.equal(await status.textContent(), "No model loaded");
    assert.equal(await tip.textContent(), "No model loaded");
    await tool.locator(".ctxbar__model").click();
    await page.locator(".menu__item").filter({ hasText: "LaMa Manga" }).click();
    await label("toolbar", "Load Model");
    const count = (await documentState()).layers;
    await tool.locator(".btn--main").click();
    await page.waitForFunction(() => window.TypeRGenerative.localState().phase === "loading");
    await status.click();
    await label("popup", "Loading…");
    assert.ok(await action("popup").isDisabled());
    await picker.press("Escape");
    await phase("ready");
    await page.waitForFunction(count => window.TypeRPhotoshop.app.doc.state.layers.length > count, count);
    assert.equal(await status.textContent(), "LaMa Manga");
    console.log("ok page switch, settings unload, automatic cold Generate, inpainting layer and busy state");
    await status.click();
    await label("popup", "Unload Model");
    await action("popup").click();
    await label("popup", "Load Model");
    await phase("idle");
    await picker.press("Escape");
    await settings(lama);
    await label("settings", "Load Model");
    await action("settings").press("Enter");
    await label("settings", "Loading…");
    await save();
    await phase("ready");
    await settings(lama);
    await label("settings", "Unload Model");
    await page.locator(".local-model--settings button").filter({ hasText: /^Remove$/ }).click();
    await label("settings", "Download");
    await phase("idle");
    await save();
    await status.click();
    assert.equal(await picker.inputValue(), lama);
    await label("popup", "Download");
    assert.equal(await page.evaluate(() => window.TypeRGenerative.localReady()), false);
    assert.deepEqual(run.errors, []);
    console.log("ok popup unload, offline keyboard load, reopening Settings, removing only the test copy");
  } catch (error) {
    if (page && !page.isClosed()) {
      await shot("failure").catch(() => {});
      console.error(await page.evaluate(() => ({ state: window.TypeRGenerative?.localState(), toolbar: document.querySelector("#ctxbar")?.innerText,
        settings: document.querySelector(".gensettings__local")?.innerText, popup: document.querySelector("#local-model-popup")?.innerText })));
    }
    throw error;
  } finally {
    if (app) await app.close();
    clean(profile);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
