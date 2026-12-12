// Font FixeR. Coordinates stay in the target font's units, y up.
(() => {
  "use strict";
  const char = String.fromCodePoint;
  const unicode = code => "U+" + code.toString(16).toUpperCase().padStart(4, "0");
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const unit = n => clamp(Math.round(n), -16384, 16383);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  // Two consecutive quadratic controls imply an anchor halfway between them.
  function trace(ctx, contours) {
    ctx.beginPath();
    for (const ring of contours) {
      if (!ring.length) continue;
      const first = ring[0], last = ring.at(-1);
      const start = first.onCurve ? first : last.onCurve ? last : mid(last, first);
      ctx.moveTo(start.x, start.y);
      let control;
      for (const p of ring) {
        if (p.onCurve) {
          if (control) ctx.quadraticCurveTo(control.x, control.y, p.x, p.y);
          else ctx.lineTo(p.x, p.y);
          control = null;
        } else {
          if (control) {
            const m = mid(control, p);
            ctx.quadraticCurveTo(control.x, control.y, m.x, m.y);
          }
          control = p;
        }
      }
      if (control) ctx.quadraticCurveTo(control.x, control.y, start.x, start.y);
      ctx.closePath();
    }
  }

  function exchange(worker, data) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("Font FixeR timeout")), 60000);
      worker.onerror = error => {
        clearTimeout(timeout);
        reject(error);
      };
      worker.onmessage = event => {
        clearTimeout(timeout);
        if (event.data.error) reject(Error("Font FixeR"));
        else resolve(event.data);
      };
      worker.postMessage(data, data.buffer ? [data.buffer] : []);
    });
  }

  window.TypeRFontFixer = ({ Fonts, T, keyLabel, download, ICON }) => {
    if (document.querySelector(".fixer")) return;
    function make(tag, parent, cls = "", text = "") {
      const el = document.createElement(tag);
      el.className = cls;
      el.textContent = text;
      parent.append(el);
      return el;
    }
    function button(parent, label, action, keys, icon) {
      const el = make("button", parent, "btn", T(label));
      el.title = [T(label), keyLabel(keys)].filter(Boolean).join(" · ");
      el.setAttribute("aria-label", T(label));
      if (icon) el.innerHTML = ICON[icon];
      el.onclick = action;
      return el;
    }
    function field(parent, label, value = "", type = "text") {
      const el = make("input", parent);
      el.type = type;
      el.value = value;
      el.title = el.placeholder = T(label);
      el.setAttribute("aria-label", T(label));
      el.spellcheck = false;
      return el;
    }

    const dlg = make("dialog", document.body, "fixer");
    dlg.setAttribute("aria-label", "Font FixeR");
    const bar = make("header", dlg);
    make("strong", bar, "", "Font FixeR");
    const opened = new Map();
    const handlesByName = new Map();
    const target = picker(bar);
    const installed = button(bar, "Use Installed Fonts…", async () => {
      try {
        if (!await Fonts.useInstalled()) throw Error();
        refreshFonts();
        installed.hidden = true;
      } catch {
        notice(T("TypeR can't see the fonts on your computer yet."));
      }
    });
    installed.hidden = !Fonts.canListInstalled() || Fonts.installedListed();
    const status = make("span", bar, "ff-status");
    status.setAttribute("role", "status");
    const downloadTTF = button(bar, "Export", () => saveFont(true), "Shift+Cmd+S");
    downloadTTF.textContent += " .ttf";
    const save = button(bar, "Save", () => saveFont(), "Cmd+S");
    save.classList.add("btn--main");
    button(bar, "Close", close, "Esc", "close");

    let face, donor, code, glyph, clipboard, busy = false, saved = "", dirty = false;
    let edits = new Map(), past = [], future = [];
    let selected = new Set(), drag, zoom = 1, pan = { x: 0, y: 0 }, view, pen = false, drawing = [];
    const naming = make("div", dlg, "ff-naming");
    const body = make("div", dlg, "ff-body");
    const left = make("aside", body, "ff-left");
    const gridBar = make("div", left, "ff-row");
    const search = field(gridBar, "Character or U+…");
    const blocks = make("select", gridBar, "ff-blocks");
    blocks.hidden = true;
    blocks.title = T("Character or U+…");
    blocks.setAttribute("aria-label", "Unicode");
    blocks.add(new Option("U+…", ""));
    for (const sample of ["!?", "012", "ABC", "abc", "ÀÁÂ", "àáâ", "ĀāĂ", "ΑΒΓ", "АБВ", "אבג", "ابت", "अआइ", "กขค", "…“”", "€₡₢", "←↑→", "∀∁∂", "★☆☀", "、。〃", "あいう", "アイウ", "一丁丂", "가각간", "ＡＢＣ", "😀😁😂"]) {
      const c = sample.codePointAt(0);
      blocks.add(new Option(sample + "   " + unicode(c), String(c)));
    }
    blocks.onchange = () => {
      if (!blocks.value) return;
      search.value = "";
      changedOnly = false;
      choose(Number(blocks.value));
      blocks.value = "";
      grid.focus();
    };
    const expandGrid = button(gridBar, "Character grid", () => expand(!body.classList.contains("ff-wide")), "G", "fullScreen");
    const filters = make("div", left, "ff-row");
    let changedOnly = false;
    const all = button(filters, "All", () => filter(false));
    const changed = button(filters, "Edited", () => filter(true));
    const grid = make("div", left, "ff-grid");
    grid.tabIndex = 0;
    grid.setAttribute("aria-label", T("Character grid"));
    const spaceGrid = make("div", grid, "ff-spacer");
    const rows = make("div", spaceGrid, "ff-rows");
    const footer = make("div", left, "ff-row ff-count");
    const counter = make("strong", footer);
    const help = make("span", footer, "", T("Shift: range · Ctrl: add · Enter: edit").replace("Ctrl", keyLabel("Cmd")));
    help.title = [T("Copy") + " " + keyLabel("Cmd+C"), T("Paste") + " " + keyLabel("Cmd+V")].join(" · ");

    const center = make("main", body);
    const tools = make("div", center, "ff-row ff-tools");
    const id = make("strong", tools);
    const points = button(tools, "Point", () => mode(false), "V");
    const draw = button(tools, "Pen", () => mode(!pen), "P", "pen");
    const undo = button(tools, "Undo", () => history(false), "Cmd+Z", "undo");
    const redo = button(tools, "Redo", () => history(true), "Shift+Cmd+Z", "redo");
    const original = button(tools, "Original", () => { compare = !compare; paint(); });
    let compare = false;
    const surface = make("div", center, "ff-surface");
    const stage = make("canvas", surface, "ff-stage");
    const box = make("div", surface, "ff-frame");
    box.hidden = true;
    const readout = make("span", surface, "ff-readout");
    readout.hidden = true;
    const spin = make("span", box, "ff-spin", "↻");
    spin.title = T("Rotate") + " · ⇧ 15°";
    const handles = [];
    for (const u of [-1, 0, 1]) for (const v of [-1, 0, 1]) {
      if (!u && !v) continue;
      const el = make("span", box, "ff-handle");
      el.title = T("Scale");
      el.style.left = (u + 1) * 50 + "%";
      el.style.top = (v + 1) * 50 + "%";
      handles.push({ el, u, v });
    }
    stage.tabIndex = 0;
    const under = make("div", center, "ff-row ff-under");
    const hint = make("span", under);
    button(under, "−", () => magnify(0.8), "-").title = T("Zoom Out") + " · −";
    const fit = button(under, "100%", resetView, "0");
    button(under, "+", () => magnify(1.25), "+").title = T("Zoom In") + " · +";
    const sample = field(center, "Preview", "Aa Bb Cc   ÉTÉ !?   TypeR");
    const preview = make("canvas", center, "ff-preview");
    sample.oninput = previewText;

    const right = make("aside", body, "ff-right");
    const edit = make("section", right);
    const actions = make("div", edit, "ff-row");
    const copyButton = button(actions, "Copy", () => copySelection(), "Cmd+C");
    const paste = button(actions, "Paste", insert, "Cmd+V");
    const reset = button(actions, "Reset", () => record([...picked].map(c => [c, undefined])));
    const widthRow = make("label", edit, "ff-row", T("Advance width"));
    const width = field(widthRow, "Advance width", "", "number");
    width.min = 0;
    width.max = 32767;
    width.onchange = () => {
      if (width.value) change(g => { g.width = clamp(Math.round(+width.value), 0, 32767); });
      width.value = glyph.width;
    };
    const transformPanel = make("div", edit, "ff-transform");
    const free = button(transformPanel, "Free Transform", () => frame ? finishTransform(true) : beginTransform(), "T");
    const size = make("div", transformPanel, "ff-size");
    const dimensions = {};
    let frame = null, linked = true;
    function numeric(parent, key, label, suffix) {
      const row = make("label", parent, "ff-number");
      make("span", row, "", T(label));
      const input = dimensions[key] = field(row, label, key === "angle" ? 0 : 100, "number");
      input.step = "any";
      if (key !== "angle") { input.min = 1; input.max = 1000; }
      make("span", row, "", suffix);
      input.onfocus = () => {
        if (!frame) beginTransform();
        input.select();
      };
      input.oninput = () => {
        if (!frame || !input.value || !input.validity.valid) return;
        frame[key] = input.valueAsNumber;
        if (linked && key !== "angle") frame.sx = frame.sy = frame[key];
        previewTransform(input);
      };
      input.onblur = () => syncDimensions();
      input.onkeydown = e => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        const step = (e.shiftKey ? 10 : e.altKey ? 0.1 : 1) * (e.key === "ArrowUp" ? 1 : -1);
        input.value = rounded(key === "angle" ? frame.angle + step : clamp(frame[key] + step, 1, 1000));
        input.oninput();
      };
    }
    numeric(size, "sx", "Width", "%");
    const link = button(size, "Constrain Proportions", () => {
      linked = !linked;
      link.setAttribute("aria-pressed", String(linked));
      link.classList.toggle("active", linked);
      if (frame && linked) {
        frame.sy = frame.sx;
        previewTransform();
      }
    }, "", "link");
    link.classList.add("active");
    link.setAttribute("aria-pressed", "true");
    numeric(size, "sy", "Height", "%");
    numeric(transformPanel, "angle", "Rotate", "°");
    const confirmFrame = make("div", transformPanel, "ff-row");
    confirmFrame.hidden = true;
    button(confirmFrame, "Cancel", () => finishTransform(false), "Esc");
    button(confirmFrame, "Apply", () => finishTransform(true), T("Enter")).classList.add("btn--main");
    const addPoint = button(edit, "Add Anchor Point", subdivide, "Ins");
    const nodes = make("div", edit, "ff-row");
    const convert = button(nodes, "Convert Point", () => change(() => selected.forEach(p => { p.onCurve = !p.onCurve; })));
    const remove = button(nodes, "Delete", erase, "Backspace");
    const source = make("section", right);
    make("strong", source, "", T("Copy from"));
    const other = picker(source);
    const donorRow = make("div", source, "ff-row");
    const from = field(donorRow, "Character or U+…");
    const thumb = make("canvas", donorRow);
    const take = button(source, "Paste", () => {
      if (copySelection(donor || face)) insert();
    });
    from.oninput = showSource;
    const meta = make("section", right);
    make("strong", meta, "", T("Font"));
    // Keep the exact PostScript identity for a replacement. A manually named
    // copy and a copy made with the checkbox use the same save path.
    let baseline, generatedFamily = "", explicitCopy = false, originalHandle;
    const names = {};
    for (const [key, label] of Object.entries({ fontFamily: "Name", fontSubFamily: "Style", postScriptName: "PostScript", version: "Version", designer: "Designer", manufacturer: "Manufacturer", description: "Description", copyright: "Copyright" })) {
      const row = make("label", key === "fontFamily" ? naming : meta, "", T(label));
      const input = names[key] = field(row, label);
      input.maxLength = key === "postScriptName" ? 63 : 512;
      input.oninput = () => {
        if (key === "fontFamily") generatedFamily = "";
        syncIdentity(key);
      };
    }
    const option = make("label", naming, "ff-new");
    const newFont = make("input", option);
    newFont.type = "checkbox";
    option.append(T("Save as a new font"));
    newFont.onchange = () => {
      explicitCopy = newFont.checked;
      if (!explicitCopy) {
        for (const key of ["fontFamily", "fontSubFamily", "postScriptName"]) names[key].value = baseline[key];
        generatedFamily = "";
      }
      syncIdentity();
    };
    make("p", meta, "", T("Static TTF. Check the font license before sharing."));
    function suggestedPS(family, style) {
      const ascii = s => s.normalize("NFKD").replace(/[^a-zA-Z0-9]/g, "");
      const stem = ascii(family) || ascii(baseline?.postScriptName || "") || "TypeR";
      // Keep suffixes distinct even on a long family name.
      const short = stem.length > 40 ? stem.slice(0, 27) + stem.slice(-13) : stem;
      const ps = short + "-" + (ascii(style).slice(0, 17) || "Regular");
      return ps === baseline?.postScriptName ? ps + "-Fix" : ps;
    }
    function copyFamily() {
      const base = baseline.fontFamily.replace(/ Fix(?: \d+)?$/, "");
      for (let n = 1; ; n++) {
        const family = base + " Fix" + (n === 1 ? "" : " " + n);
        if (family !== baseline.fontFamily && !Fonts.get(suggestedPS(family, baseline.fontSubFamily))) return family;
      }
    }
    function syncIdentity(key) {
      const current = metadata();
      const otherChange = Object.keys(names).some(k => !["fontFamily", "fontSubFamily", "postScriptName"].includes(k) && current[k] !== baseline[k]);
      const sameStyle = current.fontSubFamily === baseline.fontSubFamily;
      const auto = (explicitCopy || otherChange) && sameStyle;
      const oldSuggestion = generatedFamily;
      if (auto && current.fontFamily === baseline.fontFamily && key !== "fontFamily") {
        names.fontFamily.value = generatedFamily = copyFamily();
      } else if (!auto && generatedFamily) {
        names.fontFamily.value = baseline.fontFamily;
        generatedFamily = "";
      }
      const family = names.fontFamily.value.trim();
      const renamed = family !== baseline.fontFamily || !sameStyle;
      if (key === "fontFamily" || key === "fontSubFamily" || generatedFamily !== oldSuggestion) {
        names.postScriptName.value = renamed ? suggestedPS(family, current.fontSubFamily) : baseline.postScriptName;
      }
      newFont.checked = explicitCopy || otherChange || renamed || names.postScriptName.value.trim() !== baseline.postScriptName;
      modified();
    }
    function metadata() {
      return Object.fromEntries(Object.entries(names).map(([k, input]) => [k, input.value.trim()]));
    }
    function snapshot() {
      return JSON.stringify([metadata(), [...edits]]);
    }
    function modified() {
      dirty = saved !== snapshot();
      save.textContent = T("Save") + (dirty ? " •" : "");
    }
    function notice(message) {
      status.textContent = status.title = message;
    }
    // Keep individual styles and temporary files selectable, even when they
    // share a family. Only load previews for rows visible in the menu.
    const previews = new Map();
    let dismissMenu;
    function previewFont(el, ps) {
      if (!ps) return;
      const file = opened.get(ps);
      if (file) {
        if (!previews.has(ps)) {
          const preview = new FontFace("FixerPreview" + previews.size, file.buffer);
          document.fonts.add(preview);
          previews.set(ps, preview);
        }
        el.style.fontFamily = previews.get(ps).family;
        return;
      }
      const font = Fonts.get(ps);
      if (!font) return;
      el.style.fontFamily = JSON.stringify(font.ready ? font.css : font.family);
      el.style.fontWeight = font.weight || 400;
      el.style.fontStyle = font.italic ? "italic" : "normal";
      if (!font.ready) Fonts.ensure(ps).then(ok => {
        if (ok && el.isConnected && Fonts.get(ps)?.ready) previewFont(el, ps);
      });
    }
    function picker(parent) {
      const wrap = make("div", parent, "ff-picker");
      const select = button(wrap, parent === bar ? "Font" : "Copy from", () => openMenu(choice));
      select.classList.add("ff-select");
      select.setAttribute("aria-haspopup", "listbox");
      const file = make("input", wrap);
      file.type = "file";
      file.hidden = true;
      file.accept = ".ttf,.otf,.ttc,.otc,.woff,.woff2";
      button(wrap, "Open…", async () => {
        if (parent !== bar || !window.showOpenFilePicker) return file.click();
        try {
          const [handle] = await window.showOpenFilePicker({
            id: "typer-fixer", types: [{ description: T("Font"), accept: { "font/ttf": file.accept.split(",") } }],
          });
          await load(choice, "", await handle.getFile(), handle);
        } catch (error) {
          if (error.name !== "AbortError") file.click();
        }
      }).title = T("Open…") + " TTF / OTF / TTC / OTC / WOFF / WOFF2";
      const choice = { select, value: "" };
      file.onchange = () => {
        if (file.files.length) load(choice, "", file.files[0]);
        file.value = "";
      };
      return choice;
    }
    function refreshFonts() {
      for (const { select, value } of [target, other]) {
        const name = opened.get(value)?.name || Fonts.get(value)?.name || T(select === other.select ? "Original" : "Font");
        select.title = name;
        select.dataset.ps = value;
        select.replaceChildren();
        previewFont(make("span", select, "", name), value);
      }
    }
    function openMenu(choice) {
      if (dismissMenu) { dismissMenu(); return; }
      const anchor = choice.select;
      const menu = make("div", dlg, "ff-menu");
      const query = field(menu, "Search fonts…");
      const list = make("div", menu);
      list.setAttribute("role", "listbox");
      const spacer = make("div", list);
      const rect = anchor.getBoundingClientRect();
      menu.style.left = clamp(rect.left, 5, innerWidth - menu.offsetWidth - 5) + "px";
      menu.style.top = clamp(rect.bottom + 4, 5, innerHeight - menu.offsetHeight - 5) + "px";
      anchor.setAttribute("aria-expanded", "true");
      const entries = [
        ...(choice === other ? [["", T("Original")]] : []),
        ...Array.from(opened, ([ps, file]) => [ps, file.name]),
        ...Fonts.list().map(f => [f.postScriptName, f.name]),
      ];
      let matches, cursor, start = -1;
      const height = 48;
      const outside = e => { if (!menu.contains(e.target) && !anchor.contains(e.target)) dismissMenu(); };
      dismissMenu = () => {
        menu.remove();
        anchor.setAttribute("aria-expanded", "false");
        dlg.removeEventListener("pointerdown", outside, true);
        window.removeEventListener("resize", dismissMenu);
        dismissMenu = null;
        anchor.focus({ preventScroll: true });
      };
      dlg.addEventListener("pointerdown", outside, true);
      window.addEventListener("resize", dismissMenu);
      function pick(i) {
        if (!matches[i]) return;
        const [ps] = matches[i];
        dismissMenu();
        if (ps !== choice.value) load(choice, ps);
      }
      function drawRows() {
        const first = Math.max(0, Math.floor(list.scrollTop / height) - 2);
        if (first !== start) {
          start = first;
          spacer.replaceChildren();
          for (let i = first; i < Math.min(matches.length, first + Math.ceil(list.clientHeight / height) + 5); i++) {
            const [ps, name] = matches[i];
            const row = make("button", spacer);
            row.type = "button";
            row.tabIndex = -1;
            row.dataset.ps = ps;
            row.setAttribute("role", "option");
            row.setAttribute("aria-selected", String(ps === choice.value));
            row.style.top = i * height + "px";
            row.title = name;
            make("span", row, "", name);
            previewFont(make("span", row, "", ps ? "Aa Bb 123" : ""), ps);
            row.onclick = () => pick(i);
          }
        }
        [...spacer.children].forEach((row, i) => row.classList.toggle("active", i + start === cursor));
      }
      function reveal() {
        if (cursor * height < list.scrollTop) list.scrollTop = cursor * height;
        else if ((cursor + 1) * height > list.scrollTop + list.clientHeight) list.scrollTop = (cursor + 1) * height - list.clientHeight;
        drawRows();
      }
      query.oninput = () => {
        const term = query.value.trim().toLowerCase();
        matches = entries.filter(([ps, name]) => (name + " " + ps).toLowerCase().includes(term));
        cursor = term ? 0 : Math.max(0, matches.findIndex(([ps]) => ps === choice.value));
        spacer.style.height = matches.length * height + "px";
        start = -1;
        reveal();
      };
      menu.onkeydown = e => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") dismissMenu();
        else if (e.key === "Enter") pick(cursor);
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          cursor = clamp(cursor + (e.key === "ArrowUp" ? -1 : 1), 0, Math.max(0, matches.length - 1));
          reveal();
        } else return;
        e.preventDefault();
      };
      list.onscroll = drawRows;
      query.oninput();
      query.focus();
    }
    function lock(value) {
      busy = value;
      naming.inert = body.inert = value || !face;
      for (const el of bar.querySelectorAll("button, select")) el.disabled = value;
      downloadTTF.disabled = save.disabled = value || !face;
    }
    const discard = () => (!dirty && !drawing.length) || confirm(T("Discard changes to this font?"));
    async function load(picker, ps, file, handle) {
      const main = picker === target;
      if (!main && !ps && !file) {
        donor = null;
        picker.value = "";
        refreshFonts();
        showSource();
        return;
      }
      if ((!ps && !file) || (main && !discard())) {
        refreshFonts();
        return;
      }
      lock(true);
      notice("…");
      let worker;
      try {
        if (file) {
          const faces = Fonts.editingFaces(await file.arrayBuffer(), file.name);
          if (!faces.length) throw Error();
          ps = "file:" + opened.size;
          if (faces.length === 1 && handle && /\.ttf$/i.test(file.name)) faces[0].handle = handle;
          for (const item of faces) opened.set("file:" + opened.size, item);
          refreshFonts();
        }
        const buffer = opened.has(ps) ? opened.get(ps).buffer.slice(0) : await Fonts.editingBuffer(ps);
        if (!buffer) throw Error();
        worker = new Worker("font-fixer-worker.js");
        const data = await exchange(worker, { buffer });
        picker.value = ps;
        refreshFonts();
        notice("");
        if (main) {
          face?.worker.terminate();
          face = { ...data, worker };
          fontCodes = null;
          edits = new Map();
          past = [];
          future = [];
          for (const key in names) names[key].value = data.name[key] || "";
          baseline = null;
          names.fontFamily.value ||= opened.get(ps)?.name || ps;
          names.fontSubFamily.value ||= "Regular";
          names.postScriptName.value ||= suggestedPS(names.fontFamily.value, names.fontSubFamily.value);
          baseline = metadata();
          originalHandle = opened.get(ps)?.handle || handlesByName.get(ps);
          newFont.checked = explicitCopy = false;
          generatedFamily = "";
          saved = snapshot();
          modified();
          search.value = "";
          changedOnly = false;
          if (code === undefined) choose(face.glyphs.has(65) ? 65 : Math.min(...face.glyphs.keys()));
          else choose(code, picked, true);
        } else {
          worker.terminate();
          donor = data;
          showSource();
        }
      } catch (error) {
        worker?.terminate();
        refreshFonts();
        notice(T("These font files couldn't be read:") + " " + (file?.name || opened.get(ps)?.name || ps));
        console.warn("Font FixeR", error);
      } finally {
        lock(false);
        if (face) grid.focus({ preventScroll: true });
      }
    }
    async function saveFont(exportOnly = false) {
      if (!face || busy) return;
      if (document.activeElement === width) width.blur();
      finishTransform(true);
      if (drawing.length) {
        notice(T("Click to place points, drag for a curve. Click the first point to close the path."));
        stage.focus();
        return;
      }
      const name = metadata();
      const ps = name.postScriptName;
      const copy = newFont.checked;
      const invalidPS = ps !== baseline.postScriptName && (!/^[\x21-\x7e]{1,63}$/.test(ps) || /[\[\](){}<>\/%]/.test(ps));
      for (const key of ["fontFamily", "fontSubFamily", "postScriptName"]) {
        if (!name[key] || (key === "postScriptName" && invalidPS)) {
          names[key].focus();
          notice(names[key].title + (key === "postScriptName" ? " · A-Z a-z 0-9 _ . -" : " ?"));
          return;
        }
      }
      if (!exportOnly && copy && (ps === baseline.postScriptName || Fonts.list().some(font => font.postScriptName.toLowerCase() === ps.toLowerCase()))) {
        names.postScriptName.focus();
        notice(T("Choose a different PostScript name."));
        return;
      }
      lock(true);
      notice(exportOnly ? T("Exporting…") : "…");
      const filename = ps.replace(/[<>:"/\\|?*]/g, "_") + ".ttf";
      try {
        const handle = !copy && !exportOnly && originalHandle;
        if (handle && await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw Error("No write permission");
        const { buffer, sourceId } = await exchange(face.worker, { edits, name });
        await new FontFace("FixerCheck", buffer).load();
        if (exportOnly) {
          download(new Blob([buffer], { type: "font/ttf" }), filename);
          notice("✓ " + filename);
        } else {
          const desktop = window.TypeRDesktop;
          const previous = Fonts.get(ps);
          if (handle) {
            const stream = await handle.createWritable();
            await stream.write(buffer);
            await stream.close();
          }
          let installed = false;
          if (desktop?.installFonts && (desktop.fixedFontInstall || copy)) {
            const result = await desktop.installFonts([{
              name: filename, displayName: name.fontFamily + " " + name.fontSubFamily,
              bytes: new Uint8Array(buffer), fixed: true, replace: copy ? null : baseline.postScriptName,
              sourceId: handle ? sourceId : face.sourceId,
              onlyExisting: !copy && (previous?.source === "local" || previous?.protectedFace),
            }]);
            if (!result?.ok) throw Error(result?.message || "Font installation failed");
            installed = result.count > 0;
          }
          await Fonts.saveEdited(buffer, filename, ps, !installed && (previous?.source === "local" || previous?.protectedFace));
          if (!copy && opened.has(target.value)) {
            const file = opened.get(target.value);
            file.buffer = buffer;
            const cached = previews.get(target.value);
            if (cached) document.fonts.delete(cached);
            previews.delete(target.value);
          }
          if (copy) originalHandle = null;
          if (handle) handlesByName.set(ps, handle);
          target.value = ps;
          face.sourceId = sourceId;
          baseline = name;
          newFont.checked = explicitCopy = false;
          generatedFamily = "";
          refreshFonts();
          notice("✓ " + (installed ? T("Saved and installed.") : T("Saved in TypeR Studio.")));
        }
        saved = snapshot();
        modified();
      } catch (error) {
        console.warn("Font FixeR", error);
        notice(T(exportOnly ? "Could not export this font." : "Could not save this font."));
      } finally {
        lock(false);
        grid.focus({ preventScroll: true });
      }
    }

    function parse(value) {
      value = value.normalize("NFC");
      if (/^U\+[\da-f]{1,6}$/i.test(value)) {
        const c = parseInt(value.slice(2), 16);
        if (c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff)) return c;
      }
      if ([...value].length === 1) return value.codePointAt(0);
    }
    // Every Unicode scalar has a stable slot. UTF-16 surrogate code units
    // are not characters. Avoid allocating a million nodes or a million-item array.
    const count = 0x110000 - 0x800;
    const slot = c => c < 0xe000 ? c : c - 0x800;
    const scalar = i => i < 0xd800 ? i : i + 0x800;
    const lookup = c => edits.get(c) || face.glyphs.get(c);
    const ascending = (a, b) => a - b;
    const rowHeight = 62;
    let fontCodes, columns = 8, filtered = null, anchor, picked = new Set(), firstRow = -1;
    const gridLength = () => filtered ? filtered.length : count;
    const at = i => filtered ? filtered[i] : scalar(i);
    const indexOf = c => filtered ? filtered.indexOf(c) : slot(c);
    function choose(c, selection = new Set([c]), keepAnchor = false) {
      finishTransform(true);
      picked = selection;
      if (!keepAnchor) anchor = c;
      code = c;
      glyph = structuredClone(lookup(c) || { contours: [], width: Math.round(face.em * 0.6) });
      from.value = char(c);
      id.textContent = char(c) + "  " + unicode(c);
      selected.clear();
      drag = null;
      pen = false;
      drawing = [];
      compare = false;
      resetView();
      renderGrid(true);
      refresh();
    }
    function selectCell(c, event) {
      if (event.shiftKey && indexOf(anchor) >= 0) {
        const a = indexOf(anchor), b = indexOf(c);
        const range = new Set();
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) range.add(at(i));
        choose(c, range, true);
      } else if (event.ctrlKey || event.metaKey) {
        const group = new Set(picked);
        if (!group.has(c)) group.add(c);
        else if (group.size > 1) group.delete(c);
        choose(group.has(c) ? c : group.values().next().value, group);
      } else choose(c);
      grid.focus({ preventScroll: true });
    }
    function filter(value) {
      search.value = "";
      changedOnly = value;
      if (value && edits.size && !edits.has(code)) choose([...edits.keys()].sort(ascending)[0]);
      else choose(code);
      grid.focus({ preventScroll: true });
    }
    search.oninput = () => {
      changedOnly = false;
      const c = parse(search.value);
      if (c !== undefined) choose(c);
      else if (search.value && !/^U\+/i.test(search.value)) {
        const group = new Set([...search.value.normalize("NFC")].map(ch => ch.codePointAt(0)));
        choose(group.values().next().value, group);
      } else renderGrid(true);
    };
    function expand(value) {
      body.classList.toggle("ff-wide", value);
      blocks.hidden = !value;
      changedOnly = false;
      if (value) filters.append(undo, redo);
      else {
        original.before(undo, redo);
        // An empty cell can still be opened for drawing. It joins the compact
        // grid on the first edit. Never leave hidden cells in a group selection.
        if (picked.size > 1) {
          const present = new Set([...picked].filter(lookup));
          if (!present.size) choose(code);
          else if (present.size !== picked.size) choose(present.has(code) ? code : present.values().next().value, present);
        }
      }
      expandGrid.innerHTML = ICON[value ? "fullScreenExit" : "fullScreen"];
      expandGrid.setAttribute("aria-pressed", String(value));
      expandGrid.title = T(value ? "Edit" : "Character grid") + " · G";
      renderGrid(true);
      (value ? grid : stage).focus({ preventScroll: true });
    }
    function renderGrid(reveal = false) {
      if (!face) return;
      if (changedOnly) filtered = [...edits.keys()].sort(ascending);
      else if (body.classList.contains("ff-wide")) filtered = null;
      else {
        fontCodes ??= [...new Set([...face.glyphs.keys(), ...edits.keys()])].sort(ascending);
        filtered = fontCodes;
      }
      columns = grid.clientWidth >= 740 ? 16 : grid.clientWidth >= 365 ? 8 : grid.clientWidth >= 275 ? 6 : 4;
      spaceGrid.style.height = Math.ceil(gridLength() / columns) * rowHeight + "px";
      grid.style.setProperty("--cols", columns);
      const index = reveal ? indexOf(code) : -1;
      if (index >= 0) {
        const top = Math.floor(index / columns) * rowHeight;
        if (top < grid.scrollTop || top + rowHeight > grid.scrollTop + grid.clientHeight) {
          grid.scrollTop = Math.max(0, top - Math.floor(grid.clientHeight / rowHeight / 2) * rowHeight);
        }
      }
      firstRow = -1;
      drawGrid();
      all.classList.toggle("active", !changedOnly);
      changed.disabled = !edits.size;
      changed.classList.toggle("active", changedOnly);
      changed.textContent = T("Edited") + " · " + edits.size;
      counter.textContent = picked.size + " · " + unicode(code);
      copyButton.disabled = ![...picked].some(lookup);
      reset.disabled = ![...picked].some(c => edits.has(c));
    }
    function drawGrid() {
      if (!face) return;
      const first = Math.max(0, Math.floor(grid.scrollTop / rowHeight) - 2);
      if (first === firstRow) return;
      firstRow = first;
      const last = Math.min(gridLength(), (first + Math.ceil(grid.clientHeight / rowHeight) + 5) * columns);
      const visible = new Set();
      const previous = new Map([...rows.children].map(tile => [Number(tile.dataset.code), tile]));
      const tiles = document.createDocumentFragment();
      for (let i = first * columns; i < last; i++) {
        const c = at(i);
        visible.add(c);
        const tile = previous.get(c) || make("button", tiles);
        tile.style.gridArea = (Math.floor(i / columns) - first + 1) + " / " + (i % columns + 1);
        tile.tabIndex = -1;
        tile.dataset.code = c;
        tile.title = char(c) + " · " + unicode(c);
        tile.setAttribute("aria-label", tile.title);
        tile.setAttribute("aria-pressed", String(picked.has(c)));
        tile.classList.toggle("active", picked.has(c));
        tile.classList.toggle("current", c === code);
        tile.classList.toggle("changed", edits.has(c));
        const g = lookup(c);
        if (previous.has(c) && tile.outline === g) continue;
        tile.outline = g;
        tile.replaceChildren();
        if (g?.contours.length) thumbnail(make("canvas", tile), g, face.em);
        else make("span", tile, g ? "" : "ff-missing", g ? "␣" : char(c));
        make("small", tile, "", unicode(c).slice(2));
      }
      rows.style.top = first * rowHeight + "px";
      for (const [c, tile] of previous) if (!visible.has(c)) tile.remove();
      rows.append(tiles);
    }
    grid.onscroll = drawGrid;
    grid.onmousedown = e => { if (e.shiftKey) e.preventDefault(); };
    grid.onclick = event => {
      const tile = event.target.closest("[data-code]");
      if (!tile) return;
      selectCell(+tile.dataset.code, event);
      if (event.detail === 2) expand(false);
    };
    function selectAllGlyphs() {
      const group = new Set(filtered || [...face.glyphs.keys(), ...edits.keys()]);
      if (group.size) choose(group.has(code) ? code : group.values().next().value, group);
    }
    function cellMenu(x, y, c) {
      dismissMenu?.();
      if (!picked.has(c)) choose(c);
      const menu = make("div", dlg, "menu__list menu__list--context");
      menu.setAttribute("role", "menu");
      const outside = e => { if (!menu.contains(e.target)) dismissMenu(); };
      dismissMenu = () => {
        dlg.removeEventListener("pointerdown", outside, true);
        window.removeEventListener("resize", dismissMenu);
        window.removeEventListener("blur", dismissMenu);
        grid.removeEventListener("wheel", dismissMenu);
        menu.remove();
        dismissMenu = null;
        grid.focus({ preventScroll: true });
      };
      dlg.addEventListener("pointerdown", outside, true);
      window.addEventListener("resize", dismissMenu);
      window.addEventListener("blur", dismissMenu);
      grid.addEventListener("wheel", dismissMenu);
      const command = (label, action, keys, disabled = false) => {
        const item = make("button", menu, "menu__item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.disabled = disabled;
        make("span", item, "", T(label));
        if (keys) make("kbd", item, "", keyLabel(keys));
        item.onclick = () => {
          dismissMenu();
          action();
        };
      };
      command("Modify", () => { choose(c); expand(false); }, T("Enter"), picked.size !== 1);
      make("div", menu, "menu__sep");
      command("Copy", () => copySelection(), "Cmd+C", copyButton.disabled);
      command("Paste", insert, "Cmd+V", paste.disabled);
      command("Reset", () => reset.click(), "", reset.disabled);
      command("Select All", selectAllGlyphs, "Cmd+A");
      make("div", menu, "menu__sep");
      command("Undo", () => history(false), "Cmd+Z", undo.disabled);
      command("Redo", () => history(true), "Shift+Cmd+Z", redo.disabled);
      menu.style.left = clamp(x, 8, innerWidth - menu.offsetWidth - 8) + "px";
      menu.style.top = clamp(y, 8, innerHeight - menu.offsetHeight - 8) + "px";
      const items = [...menu.querySelectorAll("button:enabled")];
      menu.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") { e.stopPropagation(); return; }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const step = e.key === "ArrowDown" ? 1 : -1;
          items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
        } else {
          dismissMenu();
          if (e.key !== "Escape" && e.key !== "Tab") return;
        }
        e.preventDefault();
        e.stopPropagation();
      };
      items[0].focus({ preventScroll: true });
    }
    grid.oncontextmenu = e => {
      const tile = e.target.closest("[data-code]");
      e.preventDefault();
      e.stopPropagation();
      if (tile) cellMenu(e.clientX, e.clientY, Number(tile.dataset.code));
    };
    function gridKey(e, key, cmd) {
      if (e.target !== grid) return false;
      if (key === "contextmenu" || (key === "f10" && e.shiftKey)) {
        const rect = (grid.querySelector(".current") || grid).getBoundingClientRect();
        cellMenu(rect.left, rect.bottom, code);
        return true;
      }
      if (cmd && key === "a") {
        selectAllGlyphs();
        return true;
      }
      if (key === "enter") { expand(false); return true; }
      const page = columns * Math.max(1, Math.floor(grid.clientHeight / rowHeight));
      const delta = { arrowleft: -1, arrowright: 1, arrowup: -columns, arrowdown: columns, pageup: -page, pagedown: page, home: -count, end: count }[key];
      if (typeof delta !== "number" || !gridLength()) return false;
      selectCell(at(clamp(indexOf(code) + delta, 0, gridLength() - 1)), { shiftKey: e.shiftKey });
      return true;
    }
    function refresh() {
      width.value = glyph.width;
      paste.disabled = !clipboard;
      undo.disabled = !past.length;
      redo.disabled = !future.length;
      showSource();
      paint();
      previewText();
    }
    function sourceGlyph() {
      const c = parse(from.value);
      return (donor || face).glyphs.get(c);
    }
    function showSource() {
      const g = sourceGlyph();
      const multiple = picked.size > 1;
      from.disabled = multiple;
      const source = (donor || face).glyphs;
      const n = multiple ? [...picked].filter(c => source.has(c)).length : Number(!!g);
      take.disabled = !n;
      thumbnail(thumb, g, (donor || face).em);
      take.textContent = T("Paste") + "   " + (multiple ? n : (g ? from.value : "∅") + " → " + char(code));
    }
    // Snapshots in the clipboard are independent of both workers and survive
    // switching fonts. An absent character occupies a slot but never erases a target.
    function copySelection(source = null) {
      const codes = [...picked].sort(ascending);
      const items = [];
      for (const c of codes) {
        const g = source ? source.glyphs.get(codes.length === 1 ? parse(from.value) : c) : lookup(c);
        if (g) items.push({ c, glyph: structuredClone(g) });
      }
      if (!items.length) { notice(T("The selected area is empty.")); return false; }
      clipboard = { codes, items, em: (source || face).em };
      paste.disabled = false;
      notice(T("Copied.") + " · " + items.length);
      return true;
    }
    function insert() {
      if (!clipboard) return;
      const { codes, items, em } = clipboard;
      const targets = [...picked].sort(ascending);
      const ratio = face.em / em;
      const pairs = [];
      if (targets.length === 1) {
        // Start at the selected cell and preserve all offsets, even for sparse selections.
        for (const item of items) {
          const i = slot(targets[0]) + slot(item.c) - slot(codes[0]);
          if (i >= count) { notice(T("Not enough target characters.")); return; }
          pairs.push([scalar(i), item.glyph]);
        }
      } else if (targets.length === codes.length) {
        const byCode = new Map(items.map(item => [item.c, item.glyph]));
        codes.forEach((c, i) => { if (byCode.has(c)) pairs.push([targets[i], byCode.get(c)]); });
      } else if (targets.length === items.length) {
        items.forEach((item, i) => pairs.push([targets[i], item.glyph]));
      } else if (codes.length === 1 && targets.length <= 65535) {
        for (const c of targets) pairs.push([c, items[0].glyph]);
      } else {
        notice(T("Select one starting cell or the same number of characters."));
        return;
      }
      const changes = pairs.map(([c, source]) => {
        const g = structuredClone(source);
        for (const p of g.contours.flat()) {
          p.x = unit(p.x * ratio);
          p.y = unit(p.y * ratio);
        }
        g.width = clamp(Math.round(g.width * ratio), 0, 32767);
        return [c, g];
      });
      record(changes);
      notice(T("Paste") + " · " + changes.length);
    }

    // One undo step per gesture, including a paste or reset spanning many cells.
    function record(changes, live = false) {
      const step = [];
      for (const [c, after] of changes) {
        const before = edits.get(c);
        if (before === after) continue;
        step.push({ c, before, after });
      }
      if (!step.length) return;
      past.push(step);
      if (past.length > 150) past.shift();
      future = [];
      apply(step, true, live);
    }
    function apply(step, forward, live = false) {
      for (const item of step) {
        const value = forward ? item.after : item.before;
        if (!face.glyphs.has(item.c) && edits.has(item.c) !== Boolean(value)) fontCodes = null;
        if (value) edits.set(item.c, value);
        else edits.delete(item.c);
      }
      if (live) { renderGrid(); refresh(); }
      else {
        const group = new Set(step.map(item => item.c));
        if (changedOnly && step.some(item => !edits.has(item.c))) changedOnly = false;
        choose(group.has(code) ? code : step[0].c, group);
      }
      modified();
    }
    function change(fn) {
      fn(glyph);
      record([[code, structuredClone(glyph)]], true);
    }
    function history(forward) {
      const step = (forward ? future : past).pop();
      if (!step) return;
      (forward ? past : future).push(step);
      apply(step, forward);
    }
    // Split the outgoing segment of a selected anchor (or the selected curve).
    // For consecutive controls, materialize their implied anchors first.
    function subdivide() {
      if (selected.size !== 1) return;
      const [point] = selected;
      const ring = glyph.contours.find(r => r.includes(point));
      if (!ring || ring.length < 2) return;
      change(() => {
        const index = ring.indexOf(point);
        ring.push(...ring.splice(0, index));
        const anchor = (a, b) => {
          const m = mid(a, b);
          return { x: unit(m.x), y: unit(m.y), onCurve: true };
        };
        let added;
        if (point.onCurve && ring[1].onCurve) {
          added = anchor(point, ring[1]);
          ring.splice(1, 0, added);
        } else {
          if (point.onCurve) ring.push(ring.shift());
          const control = ring[0];
          if (!ring.at(-1).onCurve) ring.push(anchor(ring.at(-1), control));
          if (!ring[1].onCurve) ring.splice(1, 0, anchor(control, ring[1]));
          const left = mid(ring.at(-1), control), right = mid(control, ring[1]);
          added = anchor(left, right);
          const handle = p => ({ x: unit(p.x), y: unit(p.y), onCurve: false });
          ring.splice(0, 1, handle(left), added, handle(right));
        }
        selected = new Set([added]);
      });
    }
    function erase() {
      if (!selected.size) return;
      change(g => {
        g.contours = g.contours.map(r => r.filter(p => !selected.has(p))).filter(r => r.length >= 2);
        selected.clear();
      });
    }
    function transform(fn) {
      const pts = selected.size ? [...selected] : glyph.contours.flat();
      if (!pts.length) return;
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
      const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
      change(() => {
        for (const p of pts) {
          const [dx, dy] = fn(p.x - x, p.y - y);
          p.x = unit(x + dx);
          p.y = unit(y + dy);
        }
      });
    }
    // Work in screen-oriented font units for the frame. Always project from
    // the initial points so repeated angle/scale changes don't accumulate rounding.
    const rounded = n => Math.round(n * 100) / 100;
    const turn = (x, y, angle) => {
      const a = angle * Math.PI / 180;
      return { x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) };
    };
    function syncDimensions(skip) {
      for (const [key, input] of Object.entries(dimensions)) {
        if (input !== skip) input.value = rounded(frame ? frame[key] : key === "angle" ? 0 : 100);
      }
    }
    function beginTransform() {
      if (frame || !glyph || free.disabled) return;
      const pts = selected.size > 1 ? [...selected] : glyph.contours.flat();
      const xs = pts.map(p => p.x), ys = pts.map(p => -p.y);
      const left = Math.min(...xs), top = Math.min(...ys);
      const w = Math.max(...xs) - left, h = Math.max(...ys) - top;
      const x = left + w / 2, y = top + h / 2;
      frame = { x, y, cx: x, cy: -y, w, h, angle: 0, sx: 100, sy: 100, start: pts.map(p => [p, p.x, p.y]) };
      pen = false;
      confirmFrame.hidden = false;
      free.classList.add("active");
      paint();
    }
    function previewTransform(skip) {
      const { x, y, cx, cy, sx, sy, angle, start } = frame;
      for (const [p, px, py] of start) {
        const d = turn((px - cx) * sx / 100, (cy - py) * sy / 100, angle);
        p.x = unit(x + d.x);
        p.y = unit(-y - d.y);
      }
      syncDimensions(skip);
      paint();
      previewText();
    }
    function finishTransform(apply) {
      if (!frame) return;
      const { start } = frame;
      frame = null;
      drag = null;
      confirmFrame.hidden = true;
      free.classList.remove("active");
      box.hidden = readout.hidden = true;
      syncDimensions();
      if (!apply) for (const [p, x, y] of start) Object.assign(p, { x, y });
      if (start.some(([p, x, y]) => p.x !== x || p.y !== y)) record([[code, structuredClone(glyph)]], true);
      else { paint(); previewText(); }
    }
    function drawFrame() {
      const { x, y, w, h, sx, sy, angle } = frame;
      box.hidden = false;
      box.style.left = view.x + x * view.s + "px";
      box.style.top = view.y + y * view.s + "px";
      box.style.width = Math.max(12, w * view.s * sx / 100) + "px";
      box.style.height = Math.max(12, h * view.s * sy / 100) + "px";
      box.style.transform = "translate(-50%, -50%) rotate(" + angle + "deg)";
      for (const handle of handles) {
        const direction = Math.atan2(handle.v, handle.u) * 180 / Math.PI + angle;
        handle.el.style.cursor = ["ew", "nwse", "ns", "nesw"][(Math.round(direction / 45) % 4 + 4) % 4] + "-resize";
      }
    }
    function dragFrame(at, event) {
      const { initial, origin, handle } = drag;
      const dx = at.x - origin.x, dy = origin.y - at.y;
      const rotating = handle === spin || handle === stage;
      const grip = handles.find(h => h.el === handle);
      if (handle === box) {
        frame.x = initial.x + dx;
        frame.y = initial.y + dy;
      } else if (rotating) {
        const angle = p => Math.atan2(-p.y - initial.y, p.x - initial.x);
        let degrees = initial.angle + (angle(at) - angle(origin)) * 180 / Math.PI;
        if (event.shiftKey) degrees = Math.round(degrees / 15) * 15;
        frame.angle = ((degrees % 360 + 540) % 360) - 180;
      } else if (grip) {
        const { u, v } = grip;
        const delta = turn(dx, dy, -initial.angle);
        const centered = event.altKey ? 2 : 1;
        const dw = u * delta.x * centered, dh = v * delta.y * centered;
        let sx = initial.sx + (initial.w ? 100 * dw / initial.w : 0);
        let sy = initial.sy + (initial.h ? 100 * dh / initial.h : 0);
        if (linked !== event.shiftKey) {
          const w = initial.w * initial.sx / 100, h = initial.h * initial.sy / 100;
          const factor = 1 + (dw * w + dh * h) / (u * u * w * w + v * v * h * h || 1);
          sx = initial.sx * factor;
          sy = initial.sy * factor;
        }
        frame.sx = clamp(sx, 1, 1000);
        frame.sy = clamp(sy, 1, 1000);
        const offset = turn(u * initial.w * (frame.sx - initial.sx) / 200, v * initial.h * (frame.sy - initial.sy) / 200, initial.angle);
        frame.x = initial.x + (event.altKey ? 0 : offset.x);
        frame.y = initial.y + (event.altKey ? 0 : offset.y);
      }
      previewTransform();
      readout.hidden = false;
      readout.textContent = rotating ? rounded(frame.angle) + "°" : grip
        ? rounded(frame.sx) + "% × " + rounded(frame.sy) + "%"
        : "X " + unit(frame.x - frame.cx) + "   Y " + unit(-frame.y - frame.cy);
      readout.style.left = clamp(view.x + at.x * view.s + 16, 5, stage.clientWidth - readout.offsetWidth - 5) + "px";
      readout.style.top = clamp(view.y - at.y * view.s - 34, 5, stage.clientHeight - readout.offsetHeight - 5) + "px";
    }

    function thumbnail(canvas, g, em) {
      canvas.width = canvas.height = 100;
      if (!g) return;
      const ctx = canvas.getContext("2d");
      const s = 85 / Math.max(em, g.width);
      ctx.translate(50 - g.width * s / 2, 78);
      ctx.scale(s, -s);
      trace(ctx, g.contours);
      ctx.fillStyle = getComputedStyle(dlg).color;
      ctx.fill();
    }
    function context(canvas) {
      const ratio = devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * ratio);
      canvas.height = Math.round(canvas.clientHeight * ratio);
      const ctx = canvas.getContext("2d");
      ctx.scale(ratio, ratio);
      return ctx;
    }
    let letters = [];
    preview.title = T("Character");
    preview.onclick = e => {
      const letter = letters.find(l => e.offsetX >= l.x && e.offsetX < l.end);
      if (!letter) return;
      if (!edits.has(letter.code)) changedOnly = false;
      choose(letter.code);
      stage.focus();
    };
    function previewText() {
      if (!face || !preview.clientWidth) return;
      const live = c => c === code ? glyph : lookup(c);
      const ctx = context(preview);
      const str = [...sample.value.normalize("NFC")].slice(0, 160);
      // Include overhangs and tall accents, even while the user is dragging.
      // Keep the baseline stable for ordinary letters and use the same positions
      // for drawing and click-to-edit.
      const em = face.em;
      let penX = 0, left = 0, right = em, bottom = -0.22 * em, top = 0.86 * em;
      const runs = str.map(ch => {
        const c = ch.codePointAt(0), g = live(c), x = penX;
        for (const ring of g?.contours || []) {
          for (const p of ring) {
            left = Math.min(left, x + p.x);
            right = Math.max(right, x + p.x);
            bottom = Math.min(bottom, p.y);
            top = Math.max(top, p.y);
          }
        }
        penX += g?.width ?? em / 2;
        return { c, g, x, end: penX };
      });
      const scale = Math.min(55 / em, (preview.clientWidth - 20) / (Math.max(right, penX) - left),
        (preview.clientHeight - 10) / (top - bottom));
      const origin = 10 - left * scale;
      ctx.translate(origin, preview.clientHeight / 2 + scale * (top + bottom) / 2);
      ctx.scale(scale, -scale);
      letters = [];
      for (const { c, g, x, end } of runs) {
        ctx.fillStyle = edits.has(c) ? "#1976d2" : "#222";
        if (g) { trace(ctx, g.contours); ctx.fill(); }
        else { ctx.lineWidth = 1 / scale; ctx.strokeRect(0, 0, em * 0.4, em * 0.6); }
        letters.push({ x: origin + x * scale, end: origin + end * scale, code: c });
        ctx.translate(end - x, 0);
      }
    }
    function resetView() {
      zoom = 1;
      pan = { x: 0, y: 0 };
      paint();
    }
    function magnify(factor, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
      const next = clamp(zoom * factor, 0.25, 16);
      pan.x += (x - stage.clientWidth / 2 - pan.x) * (1 - next / zoom);
      pan.y += (y - stage.clientHeight / 2 - pan.y) * (1 - next / zoom);
      zoom = next;
      paint();
    }
    function mode(value) {
      pen = value;
      notice("");
      drawing = [];
      selected.clear();
      paint();
    }
    function paint() {
      if (!glyph || !stage.clientWidth) return;
      const ctx = context(stage), w = stage.clientWidth, h = stage.clientHeight;
      const em = face.em, s = zoom * Math.min(w / Math.max(em * 1.15, glyph.width * 1.3), h / (em * 1.32));
      const x = w / 2 - glyph.width * s / 2 + pan.x, y = h / 2 + em * s * 0.32 + pan.y;
      view = { x, y, s };
      fit.textContent = Math.round(zoom * 100) + "%";
      free.disabled = !glyph.contours.length || !!drawing.length;
      for (const input of Object.values(dimensions)) input.disabled = free.disabled;
      addPoint.disabled = selected.size !== 1;
      convert.disabled = remove.disabled = !selected.size;
      points.classList.toggle("active", !pen && !frame);
      draw.classList.toggle("active", pen);
      original.classList.toggle("active", compare);
      hint.textContent = frame ? T("Drag a handle to resize it, or just outside a corner to rotate it.") : T(pen ? "Click to place points, drag for a curve. Click the first point to close the path." : "Drag points or the shape. Shift selects more. Space pans.");
      ctx.translate(x, y);
      ctx.scale(s, -s);
      function line(a, b, color) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1 / s;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (const v of [0, glyph.width]) line({ x: v, y: y / s }, { x: v, y: (y - h) / s }, "#a8c9ea");
      for (const v of [0, em * 0.5, em * 0.7, em, -em * 0.2]) {
        line({ x: -x / s, y: v }, { x: (w - x) / s, y: v }, v ? "#d9dde2" : "#5c9ddd");
      }
      if (compare) {
        trace(ctx, face.glyphs.get(code)?.contours || []);
        ctx.fillStyle = "#ee9e56aa";
        ctx.fill();
      }
      trace(ctx, glyph.contours);
      ctx.fillStyle = compare ? "#16294199" : "#243043";
      ctx.fill();
      ctx.strokeStyle = "#1976d2";
      ctx.lineWidth = 1 / s;
      ctx.stroke();
      surface.classList.toggle("is-transforming", !!frame);
      if (frame) { drawFrame(); return; }
      for (const ring of [...glyph.contours, drawing]) {
        ring.forEach((p, i) => {
          const q = ring[(i + 1) % ring.length];
          if (ring === drawing ? i + 1 < ring.length : !p.onCurve || !q.onCurve) line(p, q, "#78a5d7");
        });
        for (const p of ring) {
          const r = (selected.has(p) ? 4.5 : 3.2) / s;
          ctx.beginPath();
          if (p.onCurve) ctx.rect(p.x - r, p.y - r, 2 * r, 2 * r);
          else ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
          ctx.fillStyle = selected.has(p) ? "#ffac39" : p.onCurve ? "#fff" : "#79ccff";
          ctx.fill();
          ctx.strokeStyle = "#1269b1";
          ctx.stroke();
        }
      }
      if (drag?.box) {
        ctx.fillStyle = "#288edf33";
        ctx.fillRect(drag.x, drag.y, drag.box.x - drag.x, drag.box.y - drag.y);
      }
    }

    let space = false;
    const position = e => {
      const rect = stage.getBoundingClientRect();
      return { x: (e.clientX - rect.left - view.x) / view.s, y: (view.y - e.clientY + rect.top) / view.s };
    };
    function finishPath() {
      if (drawing.length < 3) return;
      notice("");
      const ring = drawing;
      drawing = [];
      change(g => g.contours.push(ring));
    }
    dlg.addEventListener("pointerdown", e => {
      if (frame && ![surface, transformPanel, under, original].some(el => el.contains(e.target))) finishTransform(true);
    }, true);
    surface.onpointerdown = e => {
      if (drag || !face || e.button > 1) return;
      stage.focus();
      stage.setPointerCapture(e.pointerId);
      const at = position(e);
      const near = p => Math.hypot(p.x - at.x, p.y - at.y) * view.s < 8;
      if (space || e.button === 1) {
        drag = { pan: true, x: e.clientX - pan.x, y: e.clientY - pan.y };
      } else if (frame) {
        drag = { initial: { ...frame }, origin: at, handle: e.target };
      } else if (pen) {
        if (drawing.length >= 3 && near(drawing[0])) finishPath();
        else {
          drawing.push({ x: unit(at.x), y: unit(at.y), onCurve: true });
          drag = { pen: true, ...at };
        }
      } else {
        const pts = glyph.contours.flat();
        const hit = pts.find(near);
        const ctx = stage.getContext("2d");
        trace(ctx, glyph.contours);
        const inside = ctx.isPointInPath(e.offsetX * devicePixelRatio, e.offsetY * devicePixelRatio);
        if (hit) {
          if (e.shiftKey && selected.has(hit)) selected.delete(hit);
          else {
            if (!e.shiftKey && !selected.has(hit)) selected.clear();
            selected.add(hit);
          }
        } else if (!e.shiftKey) selected.clear();
        if (!hit && !inside) drag = { ...at, box: at, before: new Set(selected) };
        else drag = { ...at, start: (hit ? [...selected] : pts).map(p => [p, p.x, p.y]) };
      }
      paint();
    };
    stage.onpointermove = e => {
      if (!drag || !stage.hasPointerCapture(e.pointerId)) return;
      const at = position(e);
      if (drag.pan) pan = { x: e.clientX - drag.x, y: e.clientY - drag.y };
      else if (drag.initial) { dragFrame(at, e); return; }
      else if (drag.box) {
        drag.box = at;
        selected = new Set(drag.before);
        for (const p of glyph.contours.flat()) {
          if ((p.x - drag.x) * (p.x - at.x) <= 0 && (p.y - drag.y) * (p.y - at.y) <= 0) selected.add(p);
        }
      } else if (drag.pen) {
        if (!drag.control && Math.hypot(at.x - drag.x, at.y - drag.y) * view.s > 4) {
          drag.control = { onCurve: false };
          drawing.splice(drawing.length - 1, 0, drag.control);
        }
        if (drag.control) Object.assign(drag.control, { x: unit(at.x), y: unit(at.y) });
      } else {
        for (const [p, x, y] of drag.start) {
          p.x = unit(x + at.x - drag.x);
          p.y = unit(y + at.y - drag.y);
        }
        previewText();
      }
      paint();
    };
    stage.onlostpointercapture = () => {
      readout.hidden = true;
      const moved = drag?.start?.some(([p, x, y]) => p.x !== x || p.y !== y);
      drag = null;
      if (moved) record([[code, structuredClone(glyph)]], true);
      else paint();
    };
    surface.onwheel = e => {
      e.preventDefault();
      // Trackpads deliver many fractional deltas per gesture. Integrate the
      // distance, with a separate scale for a pinch reported as Ctrl+wheel.
      const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1);
      const amount = clamp(pixels * (e.ctrlKey ? 0.008 : 0.0012), -0.18, 0.18);
      const rect = stage.getBoundingClientRect();
      if (amount) magnify(Math.exp(-amount), e.clientX - rect.left, e.clientY - rect.top);
    };
    // An input losing focus (or a disabled Save button) can leave focus on
    // the page. Never let the document underneath receive the font's Save.
    function saveShortcut(e) {
      if (!dlg.open || !(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      e.stopPropagation();
      if (!drag && !e.repeat) saveFont(e.shiftKey);
    }
    window.addEventListener("keydown", saveShortcut, true);
    dlg.onkeydown = e => {
      e.stopPropagation();
      if (busy) { e.preventDefault(); return; }
      const cmd = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (frame) {
        if (key === "enter" && (e.target === link || confirmFrame.contains(e.target))) return;
        if (key === "escape" || key === "enter") {
          e.preventDefault();
          finishTransform(key === "enter");
          stage.focus();
          return;
        }
        if (e.target.tagName !== "INPUT") {
          if (cmd && key === "z") { e.preventDefault(); finishTransform(false); return; }
          if (key.startsWith("arrow")) {
            e.preventDefault();
            const step = e.shiftKey ? 10 : 1;
            frame.x += key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
            frame.y += key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
            previewTransform();
            return;
          }
          if (key === "t" && !cmd) { e.preventDefault(); finishTransform(true); return; }
          if (key !== " " && !["+", "-", "=", "0", "shift", "alt", "control", "meta", "tab"].includes(key)) finishTransform(true);
        }
      }
      if (/INPUT|SELECT/.test(e.target.tagName)) {
        if (key === "enter" && e.target.tagName === "INPUT") (e.target === search || body.classList.contains("ff-wide") ? grid : stage).focus();
        return;
      }
      if (!face || drag) return;
      if (gridKey(e, key, cmd)) { e.preventDefault(); return; }
      if (cmd && key === "z") history(e.shiftKey);
      else if (cmd && key === "c") copySelection();
      else if (cmd && key === "v") insert();
      else if (cmd && key === "a") { selected = new Set(glyph.contours.flat()); paint(); }
      else if (cmd) return;
      else if (key === "g") expand(!body.classList.contains("ff-wide"));
      else if (key === "escape" && body.classList.contains("ff-wide")) expand(false);
      else if (body.classList.contains("ff-wide")) return;
      else if (key === "escape" && pen) mode(false);
      else if (key === "t") { stage.focus(); beginTransform(); }
      else if (key === "insert") subdivide();
      else if (key === "enter" && pen) finishPath();
      else if (key === "p" || key === "v") mode(key === "p");
      else if (key === " " && e.target === stage) space = true;
      else if (key === "backspace" || key === "delete") {
        if (pen) { drawing.pop(); paint(); }
        else erase();
      } else if (key.startsWith("arrow")) {
        const n = e.shiftKey ? 10 : 1;
        const dx = key === "arrowleft" ? -n : key === "arrowright" ? n : 0;
        const dy = key === "arrowdown" ? -n : key === "arrowup" ? n : 0;
        transform((x, y) => [x + dx, y + dy]);
      } else if (key === "+" || key === "=" || key === "-") magnify(key === "-" ? 0.8 : 1.25);
      else if (key === "0") resetView();
      else return;
      e.preventDefault();
    };
    dlg.onkeyup = e => { e.stopPropagation(); if (e.key === " ") space = false; };
    dlg.oncancel = e => { e.preventDefault(); close(); };
    function warnBeforeLeaving(event) {
      if (!dirty && !drawing.length && !frame) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warnBeforeLeaving);
    function close() {
      finishTransform(true);
      if (busy || !discard()) return;
      window.removeEventListener("keydown", saveShortcut, true);
      window.removeEventListener("beforeunload", warnBeforeLeaving);
      dismissMenu?.();
      for (const font of previews.values()) document.fonts.delete(font);
      observer.disconnect();
      face?.worker.terminate();
      dlg.close();
      dlg.remove();
    }
    const observer = new ResizeObserver(() => { renderGrid(true); paint(); previewText(); });
    observer.observe(stage);
    observer.observe(grid);
    refreshFonts();
    dlg.showModal();
    load(target, Fonts.BUILTIN[0].postScriptName);
  };
})();
