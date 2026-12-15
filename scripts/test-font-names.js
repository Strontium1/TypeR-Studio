// Checks that a font is found whatever the spelling of its PostScript name, and that a PSD
// saved again names it as Photoshop does (web/fonts.js). No browser: a computer and its fonts
// are simulated, with the names Photoshop 2026, macOS and Chrome gave fonts made for this.
//
//   node scripts/test-font-names.js
//
// A font's file gives it a PostScript name, which each program respells. For the file name
// "[UEE] HomeEducation-Regular":
//   Photoshop, and so a PSD   [UEE]-HomeEducation-Regular   (spaces become hyphens, "(" goes)
//   macOS, and so the browser UEE-HomeEducation-Regular     (brackets and the like go too)
const path = require("path");
const fs = require("fs");

const SOURCE = process.env.FONTS_JS || path.resolve(__dirname, "..", "web", "fonts.js");

// name: the PostScript name in the file; photoshop: what Photoshop 2026 calls the font
// (app.fonts[i].postScriptName); system: what macOS and Chrome's queryLocalFonts call it.
// All three read back from real fonts with these names. macName: a second name in the file,
// which macOS reads where Photoshop reads the first.
const FONTS = [
  { name: "[UEE]-HomeEducation-Regular", photoshop: "[UEE]-HomeEducation-Regular", system: "UEE-HomeEducation-Regular", family: "[UEE] Home Education" },
  { name: "[ZZC] HomeEducation-Regular", photoshop: "[ZZC]-HomeEducation-Regular", system: "ZZC-HomeEducation-Regular", family: "[ZZC] Home Education" },
  { name: "[ZZB] HomeEducation", photoshop: "[ZZB]-HomeEducation", system: "ZZB-HomeEducation", family: "[ZZB] Home Education" },
  { name: "[ZZG]HomeEducation", photoshop: "[ZZG]HomeEducation", system: "ZZGHomeEducation", family: "[ZZG] Home Education" },
  { name: "(ZZD)Home&Educ.ation-Régular", photoshop: "ZZD)Home&Educ.ation-Régular", system: "ZZDHome&Educ.ation-Rgular", family: "(ZZD) Home & Educ.ation", full: "(ZZD) Home & Educ.ation Regular" },
  { name: "ZZJ<Home>/Edu%cation{x}", photoshop: "ZZJ<Home>/Edu%cation{x}", system: "ZZJHomeEducationx", family: "ZZJ Home/Edu%cation" },
  { name: "ZZI Home Education", photoshop: "ZZI-Home-Education", system: "ZZI-Home-Education", family: "ZZI Home Education" },
  { name: "ZYB  Two   Spaces", photoshop: "ZYB--Two---Spaces", system: "ZYB--Two---Spaces", family: "ZYB Fam" },
  { name: "ZYA(B)C(D", photoshop: "ZYAB)CD", system: "ZYABCD", family: "ZYA Fam" },
  // Nothing special in these names: they stay as they are
  { name: "CCWildWords-Roman", photoshop: "CCWildWords-Roman", system: "CCWildWords-Roman", family: "CCWildWords", style: "Roman", full: "CCWildWords Roman" },
  { name: "AnimeAce2.0BB-Bold", photoshop: "AnimeAce2.0BB-Bold", system: "AnimeAce2.0BB-Bold", family: "Anime Ace 2.0 BB", style: "Bold", full: "Anime Ace 2.0 BB Bold" },
  // Two names in the file
  { name: "[ZZE]-HomeEducation-Regular", macName: "[ZZE] HomeEducation", photoshop: "[ZZE]-HomeEducation-Regular", system: "ZZE-HomeEducation", family: "[ZZE] Home Education" },
].map((font) => Object.assign({ style: "Regular", full: font.family }, font));

/* ------------------------------ a simulated computer ------------------------------ */

// A font file with nothing but its names
const fileOf = (font) => {
  const records = [[3, 1, font.family], [3, 2, font.style], [3, 4, font.full], [3, 6, font.name]];
  if (font.macName) records.unshift([1, 6, font.macName]);
  const strings = records.map(([platform, , text]) => (platform === 1 ? Buffer.from(text, "latin1") : Buffer.from(text, "utf16le").swap16()));
  const head = Buffer.alloc(6 + records.length * 12);
  head.writeUInt16BE(records.length, 2);
  head.writeUInt16BE(head.length, 4);
  let at = 0;
  records.forEach(([platform, id], i) => {
    const entry = 6 + i * 12;
    head.writeUInt16BE(platform, entry);
    head.writeUInt16BE(platform === 3 ? 1 : 0, entry + 2);
    head.writeUInt16BE(platform === 3 ? 0x409 : 0, entry + 4);
    head.writeUInt16BE(id, entry + 6);
    head.writeUInt16BE(strings[i].length, entry + 8);
    head.writeUInt16BE(at, entry + 10);
    at += strings[i].length;
  });
  const table = Buffer.concat([head, ...strings]);
  const file = Buffer.alloc(28 + table.length);
  file.writeUInt32BE(0x00010000, 0);
  file.writeUInt16BE(1, 4);
  file.write("name", 12, "latin1");
  file.writeUInt32BE(28, 20);
  file.writeUInt32BE(table.length, 24);
  table.copy(file, 28);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
};

// TypeR's fonts, on a computer that has `installed`. As Chrome does on a Mac, local() finds a
// font by the system's spelling of its PostScript name or by its full name, and by nothing else.
const computer = (installed, listable) => {
  const window = {};
  const sandbox = {
    window,
    document: { fonts: { add() {}, load: () => Promise.resolve([]) } },
    navigator: {},
    console: { warn() {}, log() {} },
    URL: { createObjectURL: () => "blob:font", revokeObjectURL() {} },
    Blob: class { constructor(parts) { this.parts = parts; } },
    queueMicrotask,
    setTimeout,
    FontFace: class {
      constructor(family, source) {
        this.family = family;
        this.source = source;
      }
      load() {
        if (typeof this.source !== "string") return Promise.resolve(this);
        const names = Array.from(this.source.matchAll(/local\("([^"]*)"\)/g)).map((found) => found[1]);
        return installed.some((font) => names.includes(font.system) || names.includes(font.full)) ? Promise.resolve(this) : Promise.reject(new Error("No such font"));
      }
    },
  };
  if (listable) {
    window.queryLocalFonts = async () => installed.map((font) => ({
      postscriptName: font.system,
      fullName: font.full,
      family: font.family,
      style: font.style,
      blob: async () => ({ arrayBuffer: async () => fileOf(font) }),
    }));
  }
  new Function(...Object.keys(sandbox), fs.readFileSync(SOURCE, "utf8"))(...Object.values(sandbox));
  return window.TypeRFonts;
};
const settle = () => new Promise((done) => setTimeout(done, 5));

/* ------------------------------ what TypeR does with a PSD ------------------------------ */

// Opening a PSD whose text is set in `name` (web/psd.js, read): the name the text has in
// TypeR, and whether its font is said missing
const openPsd = async (Fonts, name) => {
  await Fonts.ready([name]);
  const missing = Fonts.isMissing(name);
  const font = Fonts.match ? Fonts.match(name) : null;
  if (font && font.postScriptName !== name) {
    Fonts.psdNamed(font.postScriptName, name);
    return { ps: font.postScriptName, family: font.family, missing };
  }
  const known = Fonts.get(name);
  return { ps: name, family: known ? known.family : name, missing };
};
// The text is drawn: its font is loaded, and its measures asked for
const draw = async (Fonts, ps) => {
  const font = Fonts.resolve({ fontPostScriptName: ps });
  await Fonts.ensure(ps);
  Fonts.measuresOf(Fonts.resolve({ fontPostScriptName: ps }));
  await settle();
  return font;
};
// Saving it (web/psd.js, write): the name the PSD gets
const savePsd = (Fonts, ps) => (Fonts.psdNameOf ? Fonts.psdNameOf(ps) : ps);

let failed = 0;
let passed = 0;
const check = (ok, text, detail) => {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${text}${detail ? `\n       ${detail}` : ""}`);
  }
};
const section = async (title, run) => {
  const before = failed;
  await run();
  console.log(`${failed === before ? "ok  " : "FAIL"} ${title}`);
};

(async () => {
  await section("A PSD from Photoshop opens with its font found (the computer's fonts listed)", async () => {
    const Fonts = computer(FONTS, true);
    await Fonts.useInstalled();
    for (const font of FONTS) {
      const text = await openPsd(Fonts, font.photoshop);
      check(!text.missing, `${font.photoshop} is found`, "said missing");
      check(text.family === font.family, `${font.photoshop} is shown under its family`, `shown as ${text.family}`);
      await draw(Fonts, text.ps);
      check(savePsd(Fonts, text.ps) === font.photoshop, `${font.photoshop} is saved under that name`, `saved as ${savePsd(Fonts, text.ps)}`);
    }
  });

  await section("A PSD from Photoshop opens with its font found (fonts not listed: by name alone)", async () => {
    // A file with two names is only found once the fonts are listed: see below
    const single = FONTS.filter((font) => !font.macName);
    const Fonts = computer(single, false);
    for (const font of single) {
      const text = await openPsd(Fonts, font.photoshop);
      check(!text.missing, `${font.photoshop} is found`, "said missing");
      await draw(Fonts, text.ps);
      check(savePsd(Fonts, text.ps) === font.photoshop, `${font.photoshop} is saved under that name`, `saved as ${savePsd(Fonts, text.ps)}`);
    }
  });

  await section("A font not found by name is found once the computer's fonts are listed", async () => {
    const Fonts = computer(FONTS, true);
    const font = FONTS.find((item) => item.macName);
    await Fonts.ready([font.photoshop]);
    check(Fonts.isMissing(font.photoshop), `${font.photoshop} isn't found by its name alone`);
    await Fonts.useInstalled();
    Fonts.resolve({ fontPostScriptName: font.photoshop, fontName: font.photoshop, fontStyleName: "Regular" });
    await settle();
    check(!Fonts.isMissing(font.photoshop), `${font.photoshop} is found once listed`, "still said missing");
    check(Fonts.resolve({ fontPostScriptName: font.photoshop }).postScriptName === font.system, `${font.photoshop} is drawn with the computer's font`);
  });

  await section("A font chosen in TypeR's list is saved under the name Photoshop knows", async () => {
    const Fonts = computer(FONTS, true);
    await Fonts.useInstalled();
    // The file with two names keeps the computer's: which of the two Photoshop reads isn't known from here
    for (const font of FONTS.filter((item) => !item.macName)) {
      const listed = Fonts.list().find((item) => item.family === font.family && item.style === font.style);
      check(Boolean(listed), `${font.family} is in the list`);
      if (!listed) continue;
      await draw(Fonts, listed.postScriptName);
      check(savePsd(Fonts, listed.postScriptName) === font.photoshop, `${font.family} is saved as ${font.photoshop}`, `saved as ${savePsd(Fonts, listed.postScriptName)}`);
    }
  });

  await section("A font file loaded into TypeR is saved under the name Photoshop knows, and found again", async () => {
    const Fonts = computer([], false);
    for (const font of FONTS) {
      const { added } = await Fonts.addFiles([{ name: `${font.family}.ttf`, buffer: fileOf(font) }]);
      check(added.length === 1, `${font.family}'s file is loaded`);
      if (!added.length) continue;
      check(savePsd(Fonts, added[0].postScriptName) === font.photoshop, `${font.family} is saved as ${font.photoshop}`, `saved as ${savePsd(Fonts, added[0].postScriptName)}`);
      const text = await openPsd(Fonts, font.photoshop);
      check(!text.missing && text.family === font.family, `${font.photoshop} is found in a PSD`, text.missing ? "said missing" : `shown as ${text.family}`);
    }
  });

  await section("The font list shows a font once, loaded by name before the fonts were listed or not", async () => {
    const Fonts = computer(FONTS, true);
    const font = FONTS[0];
    await openPsd(Fonts, font.photoshop);
    await Fonts.useInstalled();
    const shown = Fonts.list().filter((item) => item.postScriptName === font.photoshop || item.postScriptName === font.system);
    check(shown.length === 1 && shown[0].family === font.family, `${font.family} is listed once`, `listed as ${shown.map((item) => item.family).join(", ")}`);
    check(!Fonts.isMissing(font.photoshop), `${font.photoshop} is still found`);
  });

  await section("Typographic labels group only verified faces without changing PSD names", async () => {
    const regular = { system: "Ink-Regular", full: "Ink Regular", family: "Ink Regular", style: "Regular" };
    const outline = { system: "Ink-Outline", full: "Ink Outline", family: "Ink Outline", style: "Regular" };
    const Fonts = computer([regular, outline], true);
    await Fonts.useInstalled();
    const labels = new Map([
      [regular.system, { family: "Ink", style: "Regular", fullName: regular.full }],
      [outline.system, { family: "Ink", style: "Outline", fullName: outline.full }],
    ]);
    const list = Fonts.list();
    const names = Fonts.pickerNames(list, labels);
    check(names.size === 2 && names.get(outline.system)?.style === "Outline", "preferred style disambiguates two Regular faces");
    check(Fonts.get(outline.system).family === outline.family, "the raw family is unchanged");
    check(savePsd(Fonts, outline.system) === outline.system, "the PSD retains the exact face");
    check(!Fonts.pickerNames(list, new Map()).size, "no guessing from suffixes without metadata");
    check(!Fonts.pickerNames(list.map((face) => ({ ...face, source: "file" })), labels).size, "imports keep priority");
    labels.get(outline.system).style = "Regular";
    check(!Fonts.pickerNames(list, labels).size, "duplicate preferred styles do not merge distinct families");
    labels.get(outline.system).fullName = "Unrelated";
    check(!Fonts.pickerNames(list, labels).has(outline.system), "a mismatched file does not rename the face");
  });

  await section("The spellings TypeR already took for the same font still are", async () => {
    const Fonts = computer(FONTS, true);
    await Fonts.useInstalled();
    await Fonts.ready(["CCWildWords-Roman", "AnimeAce2.0BB-Bold"]);
    for (const [asked, wanted] of [["CCWildWordsRoman", "CCWildWords-Roman"], ["CCWildWords_Roman", "CCWildWords-Roman"], ["ccwildwords roman", "CCWildWords-Roman"], ["AnimeAce2.0BB_Bold", "AnimeAce2.0BB-Bold"], ["AnimeAce20BB-Bold", "AnimeAce2.0BB-Bold"]]) {
      await Fonts.ready([asked]);
      const got = Fonts.resolve({ fontPostScriptName: asked });
      check(!Fonts.isMissing(asked) && got.postScriptName === wanted, `${asked} is ${wanted}`, `got ${got.postScriptName || "another font"}`);
    }
    const byFamily = Fonts.resolve({ fontPostScriptName: "Whatever", fontName: "CCWildWords", fontStyleName: "Roman" });
    check(byFamily.postScriptName === "CCWildWords-Roman", "a font is still found by its family and style");
    check(Fonts.resolve({ fontPostScriptName: "WildjessNormal" }).postScriptName === "WildjessNormal", "a built-in font is itself");
  });

  await section("A font the computer doesn't have is still missing, and keeps its name", async () => {
    const Fonts = computer(FONTS, true);
    await Fonts.useInstalled();
    for (const name of ["[UEE]-SchoolEducation-Regular", "NoSuchFont-Bold", "[]", "UEE", "HomeEducation-Regular"]) {
      const text = await openPsd(Fonts, name);
      check(text.missing, `${name} is missing`, `taken for ${text.ps}`);
      check(savePsd(Fonts, text.ps) === name, `${name} is saved under its name`, `saved as ${savePsd(Fonts, text.ps)}`);
    }
  });

  console.log(`\n${passed} checks passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
