// Checks that every language of TypeR Studio is complete: the app's own sentences
// (web/strings/, its tool guides and its SFX tool), and the TypeR panel's: the plugin's locale
// (web/panel/locale/, copied from TypeR by sync-panel.sh) and what Studio says differently
// (web/panel-locale/web-text.json).
//
//   node scripts/test-locales.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const WEB = path.resolve(__dirname, "..", "web");
let failed = 0;
const fail = (text) => {
  failed++;
  console.log("✗ " + text);
};

// The languages the app offers (web/index.html), and the panel folder each one reads (bridge.js)
const html = fs.readFileSync(path.join(WEB, "index.html"), "utf8");
const languages = JSON.parse(html.match(/TYPER_SUPPORTED = (\[[^\]]*\])/)[1]).filter((lang) => lang !== "en");
const bridge = fs.readFileSync(path.join(WEB, "bridge.js"), "utf8");
const LOCALES = vm.runInNewContext("(" + bridge.match(/const LOCALES = (\{[^}]*\})/)[1] + ")");

// The app's sentences: a key one language has, every language has
const strings = {};
for (const lang of languages) {
  const context = { window: {} };
  vm.createContext(context);
  for (const part of ["", "sfx", "guide"]) {
    const file = path.join(WEB, "strings", part, lang + ".js");
    if (fs.existsSync(file)) vm.runInContext(fs.readFileSync(file, "utf8"), context);
    else fail(`web/strings/${part ? part + "/" : ""}${lang}.js is missing`);
  }
  strings[lang] = (context.window.TYPER_WEB_STRINGS || {})[lang] || {};
}
const allKeys = new Set(languages.flatMap((lang) => Object.keys(strings[lang])));
for (const lang of languages) {
  const missing = [...allKeys].filter((key) => !(key in strings[lang]));
  if (missing.length) fail(`${lang}: ${missing.length} sentence(s) of the app missing, such as ${JSON.stringify(missing.slice(0, 3))}`);
  for (const [key, value] of Object.entries(strings[lang])) {
    // A placeholder dropped or misspelt would show as {name}, or not at all
    const lost = (key.match(/\{[A-Za-z0-9_]+\}/g) || []).filter((token) => !value.includes(token));
    if (lost.length) fail(`${lang}: ${JSON.stringify(key).slice(0, 80)} loses ${lost.join(" ")}`);
  }
}

// The panel's sentences
const parseProperties = (text) => {
  const out = {};
  let key = null;
  let value = "";
  String(text).replace(/\r/g, "").split("\n").forEach((line) => {
    if (key === null && (line.startsWith("#") || !line.trim())) return;
    if (key !== null) value += line;
    else {
      const at = line.indexOf("=");
      if (at === -1) return;
      key = line.slice(0, at).trim();
      value = line.slice(at + 1);
    }
    if (value.endsWith("\\")) {
      value = value.slice(0, -1) + "\n";
      return;
    }
    out[key] = value;
    key = null;
    value = "";
  });
  return out;
};
const base = parseProperties(fs.readFileSync(path.join(WEB, "panel", "locale", "messages.properties"), "utf8"));
const panelTokens = (text) => (String(text).match(/\{[A-Za-z0-9_]+\}|<\/?[a-z][^>]*>|\|/g) || []).sort().join(" ");
const webText = JSON.parse(fs.readFileSync(path.join(WEB, "panel-locale", "web-text.json"), "utf8"));
for (const lang of languages) {
  const folder = LOCALES[lang];
  if (!folder) {
    fail(`${lang}: no panel language in bridge.js (LOCALES), the panel stays in English`);
    continue;
  }
  const file = path.join(WEB, "panel", "locale", folder, "messages.properties");
  if (!fs.existsSync(file)) {
    fail(`${lang}: ${path.relative(WEB, file)} is missing`);
    continue;
  }
  const local = parseProperties(fs.readFileSync(file, "utf8"));
  const missing = Object.keys(base).filter((key) => !(key in local));
  if (missing.length) fail(`${folder}: ${missing.length} sentence(s) of the panel missing, such as ${missing.slice(0, 5).join(", ")}`);
  for (const key of Object.keys(base)) {
    if (key in local && panelTokens(base[key]) !== panelTokens(local[key])) fail(`${folder}: ${key} doesn't keep the placeholders of the English`);
  }
  const extra = webText[folder] || {};
  const lacking = Object.keys(webText.en_US).filter((key) => !(key in extra));
  if (lacking.length) fail(`${folder}: web-text.json lacks ${lacking.join(", ")}`);
}

if (failed) {
  console.log(`${failed} problem(s).`);
  process.exit(1);
}
console.log(`All ${languages.length} languages are complete, in the app and in the TypeR panel.`);
