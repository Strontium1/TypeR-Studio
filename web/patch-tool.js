// The Patch Tool (Shift+J, after the Spot Healing Brush), as Photoshop's: draw around an area
// (or select it any other way), then drag the selection.
// - Source: the area selected is replaced with what the selection is dragged onto, its tones
//   made to meet what surrounds it. Drawn around a text, dragged onto the bubble's blank: the
//   text is gone, the bubble's shading carries on.
// - Destination: what is selected is laid where it is dragged, and the selection goes with it.
// Shown live as the selection is dragged. The work is photoshop.js's (ops.patch), the healing
// patch-blend.js's, in a worker; Content-Aware makes the area again from where it is dragged,
// with Content-Aware Fill. App.js draws the outline (a lasso, with Shift to add and Alt to take
// away) and hands this file a drag that starts inside the selection.
(function () {
  "use strict";

  const PS = window.TypeRPhotoshop;
  if (!PS) return;
  const { app, ops } = PS;
  const App = () => window.TypeRApp;
  const T = (text) => (window.TypeRApp ? window.TypeRApp.T(text) : text);
  const $ = (id) => document.getElementById(id);

  /* ------------------------------ settings ------------------------------ */

  const STORE = "typer.web.patch";
  const prefs = (() => {
    const out = { mode: "normal", direction: "source", transparent: false, diffusion: 5, sampleAll: true };
    try {
      Object.assign(out, JSON.parse(window.localStorage.getItem(STORE)) || {});
    } catch (error) {
      // Defaults
    }
    out.diffusion = Math.max(1, Math.min(7, Math.round(Number(out.diffusion)) || 5));
    return out;
  })();
  const keepPrefs = () => {
    try {
      window.localStorage.setItem(STORE, JSON.stringify(prefs));
    } catch (error) {
      // Only a preference
    }
  };

  /* ------------------------------ the preview ------------------------------ */

  // What the patch will look like, over the page, until it is done: a picture of the area it
  // takes, its tones bent as the healing will bend them, cut to the selection, where it goes.
  // Under the selection's outline.
  const host = document.createElement("canvas");
  host.className = "patch-preview";
  host.hidden = true;
  const stage = $("stage");
  if (stage) stage.insertBefore(host, $("over"));
  // { picture, x, y, width, height, doc, key, working }: what is shown, in the page's pixels
  let shown = null;

  // The healing's bending is worked out this small (by the real blend), on each frame of a drag
  const LOW = 96;
  const canvas = (width, height, fast) => {
    const el = document.createElement("canvas");
    el.width = Math.max(1, width);
    el.height = Math.max(1, height);
    el.ctx = el.getContext("2d", fast ? { willReadFrequently: true } : undefined);
    return el;
  };
  // What a preview needs that stays the same through a drag, made once (a "kit"): the sizes,
  // the canvases drawn again at each frame, the selection small, the side that doesn't move
  const kitOf = (job) => {
    const b = job.selection.bounds;
    const show = Math.min(1, 2048 / Math.max(b.width, b.height));
    const low = Math.min(1, LOW / Math.max(b.width, b.height));
    // The area read is the selection's bounds and `pad` page pixels around: the edge the patch
    // meets, one small pixel wide
    const pad = Math.ceil(1 / low);
    const area = { width: b.width + pad * 2, height: b.height + pad * 2 };
    const lw = Math.max(3, Math.round(area.width * low));
    const lh = Math.max(3, Math.round(area.height * low));
    const kit = { b, pad, area, lw, lh, sx: lw / area.width, sy: lh / area.height, full: canvas(area.width, area.height), small: canvas(lw, lh, true), picture: canvas(Math.round(b.width * show), Math.round(b.height * show)) };
    const clip = ops.selectionClip(job.selection);
    const mask = canvas(lw, lh, true);
    mask.ctx.setTransform(kit.sx, 0, 0, kit.sy, pad * kit.sx, pad * kit.sy);
    if (clip.canvas) mask.ctx.drawImage(clip.canvas, clip.x - b.left, clip.y - b.top);
    else mask.ctx.fillRect(clip.x - b.left, clip.y - b.top, clip.width, clip.height);
    const alpha = mask.ctx.getImageData(0, 0, lw, lh).data;
    // Anything selected at all is patched, as ops.patch does
    kit.mask = new Uint8Array(lw * lh);
    for (let i = 0; i < kit.mask.length; i++) kit.mask[i] = alpha[i * 4 + 3] ? 255 : 0;
    kit.clip = clip;
    // The diffusion, as many small pixels as it is page pixels
    const Blend = window.TypeRPatchBlend;
    if (Blend) {
      const wanted = Blend.DIFFUSION_RADIUS[job.diffusion] * low;
      let best = 1;
      for (let d = 1; d <= 7; d++) if (Math.abs(Blend.DIFFUSION_RADIUS[d] - wanted) < Math.abs(Blend.DIFFUSION_RADIUS[best] - wanted)) best = d;
      kit.diffusion = best;
    }
    // Source: the selection stays and the source moves. Destination: the other way round, and
    // what is shown, the selection's own content, is read once.
    const still = job.direction === "destination" ? "source" : "target";
    kit[still] = readSide(job, kit, [0, 0], canvas(area.width, area.height));
    return kit;
  };
  // The page as the patch reads it around the selection moved by `at`, on `full` (what is off
  // the page is the edge pixel next to it, as ops.patch reads it), and small
  const readSide = (job, kit, at, full) => {
    const { b, pad, area } = kit;
    const doc = job.doc;
    const left = b.left + at[0] - pad;
    const top = b.top + at[1] - pad;
    const ctx = full.ctx;
    ctx.clearRect(0, 0, area.width, area.height);
    ops.patchArea(doc, job.layerId, job.sampleAll, { left, top, width: area.width, height: area.height }, ctx);
    const l = Math.max(0, -left);
    const t = Math.max(0, -top);
    const r = Math.max(0, left + area.width - doc.width);
    const btm = Math.max(0, top + area.height - doc.height);
    if (l && l < area.width) ctx.drawImage(full, l, 0, 1, area.height, 0, 0, l, area.height);
    if (r && r < area.width) ctx.drawImage(full, area.width - r - 1, 0, 1, area.height, area.width - r, 0, r, area.height);
    if (t && t < area.height) ctx.drawImage(full, 0, t, area.width, 1, 0, 0, area.width, t);
    if (btm && btm < area.height) ctx.drawImage(full, 0, area.height - btm - 1, area.width, 1, 0, area.height - btm, area.width, btm);
    const small = kit.small.ctx;
    small.clearRect(0, 0, kit.lw, kit.lh);
    small.drawImage(full, 0, 0, kit.lw, kit.lh);
    return { full, data: small.getImageData(0, 0, kit.lw, kit.lh).data };
  };
  // How the healing will bend the source's tones, as two small pictures: what it adds and what
  // it takes away. Null when it can't be told here (Content-Aware, transparent pixels).
  const toneOf = (job, kit, target, source) => {
    const Blend = window.TypeRPatchBlend;
    if (!Blend || job.mode === "content") return null;
    for (let i = 3; i < target.length; i += 4) if (target[i] < 255 || source[i] < 255) return null;
    const { lw, lh, mask } = kit;
    const out = Blend.blend({ width: lw, height: lh, target, source, mask, mode: job.transparent ? "transparent" : "normal", diffusion: kit.diffusion });
    if (!kit.plus) {
      kit.plus = canvas(lw, lh);
      kit.minus = canvas(lw, lh);
      kit.plusData = new ImageData(lw, lh);
      kit.minusData = new ImageData(lw, lh);
    }
    const plus = kit.plusData.data;
    const minus = kit.minusData.data;
    for (let i = 0; i < mask.length; i++) {
      for (let c = 0; c < 3; c++) {
        // Beyond the selection, what the bending meets at its edge: drawn larger, the inside
        // fades into that and not into nothing
        const change = (mask[i] ? out[i * 4 + c] : target[i * 4 + c]) - source[i * 4 + c];
        plus[i * 4 + c] = Math.max(0, change);
        minus[i * 4 + c] = Math.max(0, -change);
      }
      plus[i * 4 + 3] = 255;
      minus[i * 4 + 3] = 255;
    }
    kit.plus.ctx.putImageData(kit.plusData, 0, 0);
    kit.minus.ctx.putImageData(kit.minusData, 0, 0);
    return kit;
  };
  // The picture of the patch for `job` where it is now: the side that moves read again (one
  // drawing of the page), the bending worked out small, laid on the content at full size
  const previewOf = (job) => {
    if (!job.kit) job.kit = kitOf(job);
    const kit = job.kit;
    const { b, pad, picture } = kit;
    const toDestination = job.direction === "destination";
    const moving = readSide(job, kit, job.offset, kit.full);
    const target = toDestination ? moving : kit.target;
    const source = toDestination ? kit.source : moving;
    const ctx = picture.ctx;
    const kx = picture.width / b.width;
    const ky = picture.height / b.height;
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(source.full, pad, pad, b.width, b.height, 0, 0, picture.width, picture.height);
    let tone = null;
    try {
      tone = toneOf(job, kit, target.data, source.data);
    } catch (error) {
      tone = null;
    }
    if (tone) {
      // Added, then taken away: white minus it, plus what is taken away, white minus that
      const lay = (image) => ctx.drawImage(image, -pad * kx, -pad * ky, kit.area.width * kx, kit.area.height * ky);
      ctx.globalCompositeOperation = "lighter";
      lay(kit.plus);
      ctx.globalCompositeOperation = "difference";
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, picture.width, picture.height);
      ctx.globalCompositeOperation = "lighter";
      lay(kit.minus);
      ctx.globalCompositeOperation = "difference";
      ctx.fillRect(0, 0, picture.width, picture.height);
    }
    ctx.globalCompositeOperation = "destination-in";
    ctx.setTransform(kx, 0, 0, ky, 0, 0);
    const clip = kit.clip;
    if (clip.canvas) ctx.drawImage(clip.canvas, clip.x - b.left, clip.y - b.top);
    else ctx.fillRect(clip.x - b.left, clip.y - b.top, clip.width, clip.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    const at = toDestination ? job.offset : [0, 0];
    return { picture, x: b.left + at[0], y: b.top + at[1], width: b.width, height: b.height };
  };

  const place = () => {
    if (!shown || !app.doc || shown.doc !== app.doc) {
      host.hidden = true;
      return;
    }
    const v = App().view();
    if (host.dataset.drawn !== shown.key) {
      if (host.width !== shown.picture.width || host.height !== shown.picture.height) {
        host.width = shown.picture.width;
        host.height = shown.picture.height;
      }
      const ctx = host.getContext("2d");
      ctx.clearRect(0, 0, host.width, host.height);
      ctx.drawImage(shown.picture, 0, 0);
      host.dataset.drawn = shown.key;
    }
    Object.assign(host.style, { left: `${v.x + shown.x * v.zoom}px`, top: `${v.y + shown.y * v.zoom}px`, width: `${shown.width * v.zoom}px`, height: `${shown.height * v.zoom}px` });
    host.classList.toggle("is-pixelated", v.zoom >= 2);
    host.classList.toggle("is-working", Boolean(shown.working));
    host.hidden = false;
  };
  let keys = 0;
  const show = (job, working) => {
    shown = Object.assign(previewOf(job), { doc: job.doc, key: String(++keys), working });
    place();
  };
  const hide = () => {
    shown = null;
    host.hidden = true;
  };
  // The selection's outline goes where the drag is, as it does with a selection tool's drag
  const moveAnts = (offset) => {
    ["ants-a", "ants-b"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      if (offset) el.setAttribute("transform", `translate(${offset[0]} ${offset[1]})`);
      else el.removeAttribute("transform");
    });
  };

  /* ------------------------------ the patches ------------------------------ */

  // Patches let go, done one after the other, each on the page the last one left
  const jobs = [];
  let patching = false;
  // The drag under way, if any: its preview is what shows once the patches are done
  let dragging = null;
  const OUTCOMES = {
    none: "Nothing to patch from here.",
    hidden: "Patched, but on a hidden layer. Show it in the Layers panel to see the result.",
  };
  const runPatches = async () => {
    if (patching) return;
    patching = true;
    while (jobs.length) {
      const job = jobs[0];
      // A page closed meanwhile isn't drawn again
      if (!dragging && app.docs.includes(job.doc)) show(job, true);
      const started = performance.now();
      try {
        const outcome = await ops.patch(job, (fraction) => {
          // Only a long one says how far it is
          if (performance.now() - started > 700) App().working(`${T("Patching…")} ${Math.round(fraction * 100)}%`);
        });
        if (OUTCOMES[outcome]) App().toast(T(OUTCOMES[outcome]), outcome === "hidden");
      } catch (error) {
        console.warn("TypeR web: the Patch Tool failed", error);
        App().toast(T("The patch didn't go through."), true);
      }
      // Laid at the destination, the outline waited there; the selection is there now
      if (job.direction === "destination" && job.doc === app.doc && !dragging) moveAnts(null);
      App().working(null);
      jobs.shift();
      // The page has changed: what the next previews read is read again
      jobs.forEach((other) => {
        if (other.doc === job.doc) other.kit = null;
      });
      if (dragging) dragging.kit = null;
      if (dragging && dragging.moved) show(dragging, false);
      else if (!jobs.length) hide();
      App().schedule(false);
    }
    patching = false;
  };

  /* ------------------------------ the drag ------------------------------ */

  const down = (event, point, base) => {
    const doc = app.doc;
    if (!doc || !doc.state.selection || App().pixelsOnly()) return null;
    // A patch laid at its destination still on its way: the selection is about to move there
    if (jobs.some((job) => job.doc === doc && job.direction === "destination")) return null;
    const layer = App().activeLayer();
    const onPixels = layer && layer.kind === "raster" && !layer.adjustment;
    const onto = onPixels ? layer : doc.state.layers.find((item) => item.clean);
    if (onto && PS.lockOf(onto, "pixels")) {
      App().toast(T("This layer is locked."));
      return null;
    }
    dragging = Object.assign(base, {
      kind: "patch",
      doc,
      selection: doc.state.selection,
      start: point,
      offset: [0, 0],
      layerId: onPixels ? layer.id : null,
      sampleAll: prefs.sampleAll || !onPixels,
      mode: prefs.mode,
      direction: prefs.direction,
      transparent: prefs.transparent,
      diffusion: prefs.diffusion,
      kit: null,
    });
    return dragging;
  };
  const move = (gesture, event, point) => {
    if (gesture.doc !== app.doc || gesture.ended) return;
    let dx = point[0] - gesture.start[0];
    let dy = point[1] - gesture.start[1];
    // Shift: along a line, every 45°
    if (event.shiftKey) {
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const length = Math.hypot(dx, dy);
      dx = Math.cos(angle) * length;
      dy = Math.sin(angle) * length;
    }
    const offset = ops.patchOffset(gesture.selection, dx, dy);
    if (!gesture.moved && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 3) gesture.moved = true;
    if (!gesture.moved || (offset[0] === gesture.offset[0] && offset[1] === gesture.offset[1] && gesture.shown)) return;
    gesture.offset = offset;
    moveAnts(offset);
    App().hud(`Δ ${offset[0]}, ${offset[1]} px`, event);
    if (gesture.frame) return;
    // At most once a frame: the page is drawn again for each picture
    gesture.frame = window.requestAnimationFrame(() => {
      gesture.frame = 0;
      if (gesture.ended || gesture.doc !== app.doc) return;
      gesture.shown = true;
      show(gesture, false);
    });
  };
  const up = (gesture, cancelled) => {
    gesture.ended = true;
    if (dragging === gesture) dragging = null;
    if (gesture.frame) window.cancelAnimationFrame(gesture.frame);
    App().hud(null);
    const moved = gesture.moved && (gesture.offset[0] || gesture.offset[1]);
    if (cancelled || !moved || gesture.doc !== app.doc || !app.docs.includes(gesture.doc)) {
      moveAnts(null);
      if (jobs.length && app.docs.includes(jobs[0].doc)) show(jobs[0], true);
      else hide();
      App().schedule(false);
      return;
    }
    const job = { doc: gesture.doc, selection: gesture.selection, dx: gesture.offset[0], dy: gesture.offset[1], offset: gesture.offset, layerId: gesture.layerId, sampleAll: gesture.sampleAll, mode: gesture.mode, direction: gesture.direction, transparent: gesture.transparent, diffusion: gesture.diffusion, kit: gesture.kit };
    // Laid at the destination, the outline stays where it was dropped until the patch is there
    if (job.direction !== "destination") moveAnts(null);
    // What was shown while dragging is what is being done
    if (shown && !jobs.length) {
      shown.working = true;
      place();
    }
    jobs.push(job);
    runPatches();
  };

  /* ------------------------------ the options bar ------------------------------ */

  const select = (label, options, value, onChange) => {
    const el = document.createElement("select");
    options.forEach(([id, text]) => {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = T(text);
      el.appendChild(option);
    });
    el.value = value;
    el.addEventListener("change", () => {
      el.blur();
      onChange(el.value);
    });
    const wrap = document.createElement("label");
    const name = document.createElement("span");
    name.style.color = "var(--muted)";
    name.textContent = label;
    wrap.append(name, el);
    return wrap;
  };
  const changed = (key, value) => {
    prefs[key] = value;
    keepPrefs();
    App().renderOptions();
  };
  const options = (bar) => {
    bar.appendChild(select(T("Patch"), [["normal", "Normal"], ["content", "Content-Aware"]], prefs.mode, (value) => changed("mode", value)));
    const directions = document.createElement("span");
    directions.className = "obar__group patch-direction";
    [["source", "Source", "Replace the selection with where you drag it"], ["destination", "Destination", "Lay the selection where you drag it"]].forEach(([id, name, title]) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "btn btn--small" + (prefs.direction === id ? " is-on" : "");
      el.textContent = T(name);
      el.title = T(title);
      el.setAttribute("aria-pressed", String(prefs.direction === id));
      el.addEventListener("click", () => changed("direction", id));
      directions.appendChild(el);
    });
    bar.appendChild(directions);
    if (prefs.mode === "normal") {
      bar.appendChild(App().checkbox(T("Transparent"), prefs.transparent, (on) => changed("transparent", on)));
      const diffusion = App().numberInput(prefs.diffusion, 1, 7, (value) => {
        prefs.diffusion = Math.max(1, Math.min(7, Math.round(value) || 5));
        keepPrefs();
      });
      diffusion.title = T("Low: fine grain stays sharp up to the edge. High: smoother on flat tones and screentones.");
      bar.appendChild(App().scrubbed(T("Diffusion"), diffusion));
    }
    bar.appendChild(App().checkbox(T("Sample all layers"), prefs.sampleAll, (on) => changed("sampleAll", on)));
  };

  /* ------------------------------ what app.js calls ------------------------------ */

  window.TypeRPatchTool = {
    down,
    move,
    up: (gesture, event, point, cancelled) => up(gesture, cancelled),
    // A second finger, or Esc: the drag is let go, nothing patched
    cancel(gesture) {
      if (gesture && gesture.kind === "patch") up(gesture, true);
    },
    // Drawn with the page: the preview follows the view
    drawOverlay: place,
    options,
  };
})();
