// Detect Text and Remove Text: the page, without its texts, goes to a text detection model
// (TypeR or SafInk on this device, or SafInk via Temizle), which answers with where the letters are. That becomes a selection;
// Remove Text then splits it into its areas, paints those on a plain background (one colour or a
// smooth shading) back itself and has Generative Fill redraw only those over the art (app.js does
// the asking and the showing).
//
// No key: each install gets its own anonymous token from the service (/v1/device), so each
// person has their own limit. On for everyone: `typer.web.textmask` in localStorage can hold
// { on: false } to hide it on a device, and { confidence } (0.05 to 0.95, lower catches more). For
// tests, { url } sends the pages through a relay instead (scripts/text-mask-proxy.js).
(function () {
  "use strict";

  const STORE = "typer.web.textmask";
  const STORE_DEVICE = "typer.web.textmask.device";
  const API = "https://temizle.saficizgi.com";
  // The service takes up to 15 MB a page
  const MAX_BYTES = 14.5e6;
  const DEFAULT_CONFIDENCE = 0.2;
  const TYPER_CONFIDENCE = 0.35;

  const bundled = window.location?.protocol === "typer:";
  const engines = ["typer", "safink", "online"];
  if (bundled) engines.push("comic");
  const bundledConfidence = () => {
    try {
      const value = JSON.parse(window.localStorage.getItem(STORE))?.localConfidence;
      if (Number.isFinite(value)) return Math.min(0.95, Math.max(0.05, value));
    } catch (error) {}
    return 0.50;
  };
  const session = {};
  const load = () => {
    let saved = {};
    try {
      saved = JSON.parse(window.localStorage.getItem(STORE)) || {};
    } catch (error) {
      saved = {};
    }
    saved = { ...saved, ...session };
    const engine = engines.includes(saved.engine) ? saved.engine : bundled ? "comic" : saved.local === true ? "safink" : "typer";
    const types = [true, true, true, false].map((fallback, i) => typeof saved.types?.[i] === "boolean" ? saved.types[i] : fallback);
    const url = typeof saved.url === "string" && /^https?:\/\//.test(saved.url.trim()) ? saved.url.trim().replace(/\/+$/, "") : "";
    const confidence = Number.isFinite(saved.confidence) ? Math.min(0.95, Math.max(0.05, saved.confidence)) : DEFAULT_CONFIDENCE;
    return { engine, types, on: saved.on !== false || Boolean(url), url: url || API, relay: Boolean(url) && url !== API, confidence: engine === "comic" ? bundledConfidence() : engine === "typer" ? TYPER_CONFIDENCE : confidence };
  };
  const enabled = () => load().on;

  /* -------------------------- this install's token -------------------------- */

  const readDevice = () => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORE_DEVICE));
      if (saved && typeof saved.install === "string") return saved;
    } catch (error) {
      // A new install id, then
    }
    return null;
  };
  const newInstall = () => (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (window.crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  // Asked once, then kept until a day before it ends (about a month); asked again when refused
  let asking = null;
  const tokenOf = async (renew, signal) => {
    let device = readDevice();
    if (!renew && device && device.token && device.expires * 1000 - Date.now() > 864e5) return device.token;
    if (asking) return asking;
    asking = (async () => {
      const install = device ? device.install : newInstall();
      let response;
      try {
        response = await fetch(`${API}/v1/device`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ install_id: install }), signal });
      } catch (error) {
        if (error && error.name === "AbortError") throw error;
        throw new TextMaskError("network", String((error && error.message) || error));
      }
      if (!response.ok) await readError(response);
      const answer = await response.json();
      if (!answer || typeof answer.token !== "string") throw new TextMaskError("other", "No token came back.");
      device = { install, token: answer.token, expires: Number(answer.expires_at) || Date.now() / 1000 + 864e3 };
      try {
        window.localStorage.setItem(STORE_DEVICE, JSON.stringify(device));
      } catch (error) {
        // Kept for this session only
      }
      return device.token;
    })();
    try {
      return await asking;
    } finally {
      asking = null;
    }
  };

  class TextMaskError extends Error {
    constructor(kind, detail, retry) {
      super(detail || kind);
      this.kind = kind;
      this.detail = detail || "";
      this.retry = retry || 0;
    }
  }

  const blobOf = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  // The page as the service takes it: PNG, or JPEG when too heavy, or smaller as a last resort
  const encode = async (page) => {
    const canvas = document.createElement("canvas");
    canvas.width = page.width;
    canvas.height = page.height;
    canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(page.data), page.width, page.height), 0, 0);
    let blob = await blobOf(canvas, "image/png");
    if (blob && blob.size <= MAX_BYTES) return blob;
    blob = await blobOf(canvas, "image/jpeg", 0.92);
    if (blob && blob.size <= MAX_BYTES) return blob;
    const scale = Math.sqrt(MAX_BYTES / ((blob && blob.size) || MAX_BYTES * 2)) * 0.9;
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(page.width * scale));
    small.height = Math.max(1, Math.round(page.height * scale));
    const sctx = small.getContext("2d");
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(canvas, 0, 0, small.width, small.height);
    blob = await blobOf(small, "image/jpeg", 0.9);
    if (!blob || blob.size > MAX_BYTES) throw new TextMaskError("big");
    return blob;
  };

  const readError = async (response) => {
    let detail = "";
    try {
      const text = await response.text();
      try {
        const json = JSON.parse(text);
        detail = typeof json.detail === "string" ? json.detail : Array.isArray(json.detail) ? json.detail.map((one) => one.msg || "").join("; ") : text;
      } catch (error) {
        detail = text;
      }
    } catch (error) {
      detail = "";
    }
    detail = String(detail || response.statusText || response.status).slice(0, 200);
    const status = response.status;
    const retry = Number(response.headers.get("retry-after")) || 0;
    if (status === 401 || status === 403) throw new TextMaskError("key", detail);
    if (status === 429 || /rate limit|too many|quota/i.test(detail)) throw new TextMaskError("quota", detail, retry);
    if (status === 413) throw new TextMaskError("big", detail);
    throw new TextMaskError("other", detail);
  };

  // Where the letters are on `page` ({ data: RGBA, width, height }): one byte a pixel over the
  // page, 1 on a letter. Resolves with { mask, count, seconds }.
  // Serialize single-page and batch requests so cancelling one never stops another.
  let worker = null, workerEngine;
  let idleTimer;
  let queue = Promise.resolve();
  const release = () => {
    if (worker) worker.terminate();
    worker = null;
  };
  const detectLocal = (page, engine, confidence, signal, progress, referenceSize) => {
    const job = queue.then(() => new Promise((resolve, reject) => {
      if (signal) signal.throwIfAborted();
      clearTimeout(idleTimer);
      if (workerEngine !== engine) release();
      workerEngine = engine;
      if (!worker) worker = new Worker("textmask-worker.js", { name: engine });
      const abort = () => fail(signal.reason);
      const finish = () => {
        if (signal) signal.removeEventListener("abort", abort);
        worker.onmessage = worker.onerror = null;
      };
      const fail = (error) => {
        finish();
        release();
        reject(error);
      };
      if (signal) signal.addEventListener("abort", abort, { once: true });
      worker.onerror = (event) => fail(new TextMaskError("local", event.message));
      worker.onmessage = ({ data }) => {
        if (data.progress) {
          if (progress) progress(data.progress);
          return;
        }
        if (data.error) return fail(new TextMaskError(data.kind || "local", data.error));
        finish();
        idleTimer = setTimeout(release, 60000);
        resolve(data);
      };
      // The editor keeps its own pixels for selection refinement.
      try {
        const data = new Uint8ClampedArray(page.data);
        worker.postMessage({ data, width: page.width, height: page.height, confidence, referenceSize }, [data.buffer]);
      } catch (error) {
        fail(error);
      }
    }));
    queue = job.catch(() => {});
    return job;
  };

  let bundledWorker = null;
  let bundledQueue = Promise.resolve();
  const detectBundled = (page, { signal, confidence = bundledConfidence(), referenceSize } = {}) => {
    const task = bundledQueue.then(() => new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const thread = bundledWorker ||= new Worker("text-detection-worker.js");
      const cleanup = () => {
        signal?.removeEventListener("abort", abort);
        thread.onmessage = null;
        thread.onerror = null;
        thread.onmessageerror = null;
      };
      const fail = (error) => {
        cleanup();
        thread.terminate();
        bundledWorker = null;
        reject(error);
      };
      const abort = () => fail(signal.reason);
      thread.onerror = () => fail(new Error("The local detection worker could not start."));
      thread.onmessageerror = () => fail(new Error("The local detection worker returned an unreadable result."));
      thread.onmessage = ({ data }) => {
        if (data.error) {
          fail(new Error(data.error));
          return;
        }
        if (!(data.mask instanceof ArrayBuffer) || data.mask.byteLength !== page.width * page.height) {
          fail(new Error("The local detector returned a mask of the wrong size."));
          return;
        }
        cleanup();
        const mask = new Uint8Array(data.mask);
        try {
          ellipses(mask, page.data, page.width, page.height);
        } catch (error) {
          console.warn("TypeR web: the dots of the page could not be looked for", error);
        }
        resolve({ mask, device: data.device, seconds: data.seconds });
      };
      signal?.addEventListener("abort", abort, { once: true });
      try {
        // The editor still needs this composite for selection and background separation.
        const rgba = new Uint8ClampedArray(page.data).buffer;
        thread.postMessage({ rgba, width: page.width, height: page.height, confidence, referenceSize }, [rgba]);
      } catch (error) {
        fail(error);
      }
    }));
    bundledQueue = task.catch(() => {});
    return task;
  };

  const detect = async (page, { signal, confidence, engine = load().engine, progress, grow = 0, referenceSize } = {}) => {
    if (engine === "comic") return detectBundled(page, { signal, confidence, referenceSize });
    const config = load();
    const wanted = engine === "typer" ? TYPER_CONFIDENCE : Number.isFinite(confidence) ? confidence : config.confidence;
    const result = engine === "online" ? await detectRemote(page, config, wanted, signal) : await detectLocal(page, engine, wanted, signal, progress, referenceSize);
    if (result.blocks) {
      result.blocks = prepareBlocks(page, result.blocks, grow);
      return result;
    }
    try {
      ellipses(result.mask, page.data, page.width, page.height);
    } catch (error) {
      console.warn("TypeR web: the dots of the page could not be looked for", error);
    }
    return result;
  };

  const detectRemote = async (page, config, wanted, signal) => {
    const blob = await encode(page);
    // A relay adds its own key; the service itself takes this install's token
    const send = async (renew) => {
      const form = new FormData();
      form.append("file", blob, blob.type === "image/png" ? "page.png" : "page.jpg");
      const headers = config.relay ? {} : { Authorization: `Bearer ${await tokenOf(renew, signal)}` };
      try {
        return await fetch(`${config.url}/v1/mask?confidence=${wanted.toFixed(2)}`, { method: "POST", headers, body: form, signal });
      } catch (error) {
        if (error && error.name === "AbortError") throw error;
        throw new TextMaskError("network", String((error && error.message) || error));
      }
    };
    let response;
    try {
      response = await send(false);
    } catch (error) {
      if (error && error.kind === "network") checkHealth();
      throw error;
    }
    // A token refused (ended, or the service's keys changed): a new one, once
    if ((response.status === 401 || response.status === 403) && !config.relay) response = await send(true);
    if (!response.ok) await readError(response);
    misses = 0;
    setHealth("up");
    let bitmap;
    try {
      bitmap = await createImageBitmap(await response.blob());
    } catch (error) {
      throw new TextMaskError("other", "The mask that came back could not be read.");
    }
    // Same size as the page, unless it was sent smaller: drawn back at the page's size
    const canvas = document.createElement("canvas");
    canvas.width = page.width;
    canvas.height = page.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, page.width, page.height);
    ctx.drawImage(bitmap, 0, 0, page.width, page.height);
    if (bitmap.close) bitmap.close();
    const data = ctx.getImageData(0, 0, page.width, page.height).data;
    const mask = new Uint8Array(page.width * page.height);
    for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4] >= 128 ? 1 : 0;
    const count = response.headers.get("x-detections");
    const seconds = response.headers.get("x-seg-seconds");
    return { mask, count: count === null ? null : Number(count), seconds: seconds === null ? null : Number(seconds) };
  };

  /* --------------------------- the dots the model leaves --------------------------- */

  // A balloon that only says "……" is often not seen as text by the model: its dots are found
  // here, by what they are. Small dark marks about as wide as tall, three to twelve of the same
  // size in a row or a column, evenly spaced, alone on a light background: nothing dark beside
  // the row (a tone's dots have neighbours all around, a dotted line goes on). Their pixels are
  // added to `mask` (one byte a pixel), which is returned; `rgba`, the page.
  const DARK = 128;
  const ellipses = (mask, rgba, w, h) => {
    const size = w * h;
    if (!rgba || rgba.length < size * 4 || mask.length !== size) return mask;
    // A dot's size goes with the page's: its long side, but not a webtoon's strip, many screens
    // long with letters no larger
    const side = Math.min(Math.max(w, h), Math.min(w, h) * 1.5);
    const least = Math.max(2, Math.round(side * 0.0012));
    const most = Math.max(8, Math.round(side * 0.012));
    const lum = (i) => rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114;
    const dark = new Uint8Array(size);
    for (let i = 0; i < size; i++) dark[i] = lum(i) < DARK ? 1 : 0;
    // The dark marks, each with its number; only the small ones are kept as dots
    const label = new Int32Array(size);
    const stack = new Int32Array(size);
    const dots = [];
    let next = 0;
    for (let start = 0; start < size; start++) {
      if (!dark[start] || label[start]) continue;
      next += 1;
      let top = 0;
      let count = 0;
      let x0 = w;
      let y0 = h;
      let x1 = -1;
      let y1 = -1;
      stack[top++] = start;
      label[start] = next;
      while (top) {
        const i = stack[--top];
        const x = i % w;
        const y = (i - x) / w;
        count++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        const ya = y > 0 ? y - 1 : 0;
        const yb = y < h - 1 ? y + 1 : y;
        const xa = x > 0 ? x - 1 : 0;
        const xb = x < w - 1 ? x + 1 : x;
        for (let ny = ya; ny <= yb; ny++) {
          for (let nx = xa; nx <= xb; nx++) {
            const n = ny * w + nx;
            if (dark[n] && !label[n]) { label[n] = next; stack[top++] = n; }
          }
        }
      }
      const bw = x1 - x0 + 1;
      const bh = y1 - y0 + 1;
      if (bw < least || bh < least || bw > most || bh > most) continue;
      if (bw > bh * 1.7 || bh > bw * 1.7 || count < bw * bh * 0.55) continue;
      dots.push({ id: next, x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, d: (bw + bh) / 2 });
    }
    if (dots.length < 3) return mask;
    // Nothing dark just beside a dot, across the row it would be in: most of a tone's dots stop here
    const clear = (dot, row) => {
      const reach = Math.ceil(dot.d * 1.5);
      const left = row ? dot.x0 : Math.max(0, dot.x0 - reach);
      const right = row ? dot.x1 : Math.min(w - 1, dot.x1 + reach);
      const up = row ? Math.max(0, dot.y0 - reach) : dot.y0;
      const down = row ? Math.min(h - 1, dot.y1 + reach) : dot.y1;
      for (let y = up; y <= down; y++) {
        for (let x = left; x <= right; x++) {
          const i = y * w + x;
          if (dark[i] && label[i] !== dot.id && !mask[i]) return false;
        }
      }
      return true;
    };
    // Rows first, then columns (`u` along, `v` across)
    const found = [];
    const used = new Set();
    [["cx", "cy"], ["cy", "cx"]].forEach(([u, v]) => {
      const sorted = dots.filter((dot) => !used.has(dot.id) && clear(dot, u === "cx")).sort((a, b) => a[u] - b[u]);
      const taken = new Set();
      sorted.forEach((first, at) => {
        if (taken.has(first.id)) return;
        const chain = [first];
        let step = 0;
        for (let k = at + 1; k < sorted.length; k++) {
          const last = chain[chain.length - 1];
          const dot = sorted[k];
          const gap = dot[u] - last[u];
          if (gap > last.d * 3.5 || (step && gap > step * 1.3)) break;
          if (taken.has(dot.id) || Math.abs(dot[v] - last[v]) > last.d * 0.35 || Math.abs(dot.d - last.d) > last.d * 0.35) continue;
          if (gap < last.d * 1.15 || (step && gap < step * 0.7)) continue;
          if (!step) step = gap;
          chain.push(dot);
        }
        if (chain.length < 3 || chain.length > 12) return;
        // Alone: around the row, only the light background, the row's own dots and text already found
        const d = Math.max(...chain.map((dot) => dot.d));
        const mine = new Set(chain.map((dot) => dot.id));
        const left = Math.max(0, Math.floor(Math.min(...chain.map((dot) => dot.x0)) - (u === "cx" ? d : d * 1.5)));
        const right = Math.min(w - 1, Math.ceil(Math.max(...chain.map((dot) => dot.x1)) + (u === "cx" ? d : d * 1.5)));
        const up = Math.max(0, Math.floor(Math.min(...chain.map((dot) => dot.y0)) - (u === "cx" ? d * 1.5 : d)));
        const down = Math.min(h - 1, Math.ceil(Math.max(...chain.map((dot) => dot.y1)) + (u === "cx" ? d * 1.5 : d)));
        let around = 0;
        let light = 0;
        for (let y = up; y <= down; y++) {
          for (let x = left; x <= right; x++) {
            const i = y * w + x;
            if (mask[i] || mine.has(label[i])) continue;
            if (dark[i]) return;
            around++;
            if (lum(i) >= LIGHT) light++;
          }
        }
        if (!around || light < around * 0.9) return;
        chain.forEach((dot) => { taken.add(dot.id); used.add(dot.id); });
        found.push(chain);
      });
    });
    if (!found.length) return mask;
    found.forEach((chain) => chain.forEach((dot) => {
      for (let y = dot.y0; y <= dot.y1; y++) {
        for (let x = dot.x0; x <= dot.x1; x++) if (label[y * w + x] === dot.id) mask[y * w + x] = 1;
      }
    }));
    return mask;
  };

  /* ------------------------------ the mask's areas ------------------------------ */

  // `mask` grown by `r` pixels each way (a square), one byte a pixel
  const dilate = (mask, w, h, r) => {
    if (r <= 0) return mask.slice();
    const across = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let count = 0;
      for (let x = 0; x <= Math.min(r, w - 1); x++) count += mask[row + x];
      for (let x = 0; x < w; x++) {
        across[row + x] = count > 0 ? 1 : 0;
        if (x + r + 1 < w) count += mask[row + x + r + 1];
        if (x - r >= 0) count -= mask[row + x - r];
      }
    }
    const out = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) {
      let count = 0;
      for (let y = 0; y <= Math.min(r, h - 1); y++) count += across[y * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = count > 0 ? 1 : 0;
        if (y + r + 1 < h) count += across[(y + r + 1) * w + x];
        if (y - r >= 0) count -= across[(y - r) * w + x];
      }
    }
    return out;
  };

  // Close narrow channels between substantial parallel text runs. Both sides must
  // already be detected: unlike extra dilation this cannot expand the outside edge.
  // Local run widths let ruby spacing follow the lettering. Sustained support along
  // the writing direction keeps isolated tips and staggered captions apart.
  const bridge = (mask, rgba, w, h) => {
    const out = mask.slice();
    const size = Math.min(Math.max(w, h), 1.45 * Math.min(w, h));
    const limit = Math.max(2, Math.round(size * 0.02));
    for (const vertical of [true, false]) {
      const across = vertical ? w : h;
      const along = vertical ? h : w;
      const index = (x, y) => vertical ? y * w + x : x * w + y;
      const gaps = new Uint8Array(w * h);
      for (let y = 0; y < along; y++) {
        let previous = null;
        for (let x = 0; x < across;) {
          if (!mask[index(x, y)]) { x++; continue; }
          const start = x;
          while (x < across && mask[index(x, y)]) x++;
          const length = x - start;
          if (previous) {
            const gap = start - previous.end;
            const narrow = Math.min(length, previous.length);
            if (gap > 0 && gap <= limit && gap <= narrow * 1.25 &&
                Math.max(length, previous.length) <= narrow * 3) {
              for (let k = previous.end; k < start; k++) gaps[index(k, y)] = 1;
            }
          }
          previous = { end: x, length };
        }
      }
      for (const area of split(gaps, w, h, 0, 1)) {
        const breadth = vertical ? area.width : area.height;
        const length = vertical ? area.height : area.width;
        if (length < Math.max(6, breadth * 2)) continue;
        // A long connected dark stroke in the channel may be a balloon outline
        // or panel rule. Ruby consists of small separate glyphs. Keep such art.
        if (rgba) {
          const ink = new Uint8Array(area.data.length);
          for (let y = 0; y < area.height; y++) {
            for (let x = 0; x < area.width; x++) {
              const j = y * area.width + x;
              const i = ((area.top + y) * w + area.left + x) * 4;
              if (area.data[j] && rgba[i + 3] >= 128 &&
                  rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114 < 100) ink[j] = 1;
            }
          }
          const strokes = split(ink, area.width, area.height, 0, 1);
          if (strokes.some(stroke => (vertical ? stroke.height : stroke.width) >= Math.max(12, breadth * 3))) continue;
        }
        for (let y = 0; y < area.height; y++) {
          for (let x = 0; x < area.width; x++) {
            if (area.data[y * area.width + x]) out[(area.top + y) * w + area.left + x] = 1;
          }
        }
      }
    }
    return out;
  };

  // Keep fine punctuation on plain bubble backgrounds.
  const letterMask = ({ data, width }, { left, top, right, bottom, type, mask: model }) => {
    const w = right - left, h = bottom - top;
    let ink = 0;
    if (model?.length === w * h) {
      for (const pixel of model) ink += pixel;
    }
    const usable = ink >= w * h * 0.005 && ink < w * h * 0.95;
    if (usable && type !== 0) return model;
    const bins = new Uint32Array(4096);
    let peak = 0, background = 0, samples = 0;
    const at = (x, y) => 4 * ((top + y) * width + left + x);
    const sample = (p) => {
      const key = (data[p] >> 4) * 256 + (data[p + 1] >> 4) * 16 + (data[p + 2] >> 4);
      samples++;
      if (++bins[key] > peak) {
        peak = bins[key];
        background = p;
      }
    };
    for (let x = 0; x < w; x++) { sample(at(x, 0)); sample(at(x, h - 1)); }
    for (let y = 0; y < h; y++) { sample(at(0, y)); sample(at(w - 1, y)); }
    const distance = (a, b) => Math.max(Math.abs(data[a] - data[b]), Math.abs(data[a + 1] - data[b + 1]), Math.abs(data[a + 2] - data[b + 2]));
    const plain = peak > samples * 0.56;
    if (usable && !plain) return model;
    const mask = new Uint8Array(w * h);
    const r = Math.max(2, Math.min(7, Math.round(Math.min(w, h) / 24)));
    let count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = at(x, y);
        const ink = plain ? distance(p, background) > 32 : Math.max(
          distance(p, at(Math.max(0, x - r), y)), distance(p, at(Math.min(w - 1, x + r), y)),
          distance(p, at(x, Math.max(0, y - r))), distance(p, at(x, Math.min(h - 1, y + r)))
        ) > 72;
        if (ink) { mask[y * w + x] = 1; count++; }
      }
    }
    if (count < mask.length * (plain ? 0.012 : 0.065)) return mask.fill(1);
    // Much more than the letters: art caught in the box. The model misses some dots of a lone ellipsis.
    if (plain) return usable && ink > w * h * 0.1 && count > 1.5 * ink ? model : mask;
    // Fill short runs enclosed by edges in two directions, without spanning
    // long spaces between lines or the empty corners of diagonal lettering.
    const enclosed = new Uint8Array(mask.length);
    const bridge = (start, step, n) => {
      let last = -1;
      for (let i = 0; i < n; i++) {
        if (!mask[start + i * step]) continue;
        if (last >= 0 && i - last <= 5 * r) {
          for (let j = last + 1; j < i; j++) enclosed[start + j * step]++;
        }
        last = i;
      }
    };
    for (let y = 0; y < h; y++) bridge(y * w, 1, w);
    for (let x = 0; x < w; x++) bridge(x, w, h);
    for (let i = 0; i < mask.length; i++) if (enclosed[i] === 2) mask[i] = 1;
    return mask;
  };

  // Keep the grown masks cropped, including their fringe beyond the box.
  const prepareBlocks = (page, blocks, grow) => blocks.map((box) => {
    const x = Math.max(0, box.left - grow), y = Math.max(0, box.top - grow);
    const w = Math.min(page.width, box.right + grow) - x, h = Math.min(page.height, box.bottom + grow) - y;
    const letters = letterMask(page, box);
    const stride = box.right - box.left;
    // A prediction in a lasso hole must not grow back into the selection or
    // leave a clickable block for a region that wasn't sent to the model.
    if (page.inside) {
      for (let j = 0; j < box.bottom - box.top; j++) {
        const row = (j + box.top) * page.width + box.left;
        for (let i = 0; i < stride; i++) letters[j * stride + i] &= page.inside[row + i];
      }
      if (!letters.some(Boolean)) return null;
    }
    if (!grow) return { ...box, x, y, w, h, mask: letters };
    const mask = new Uint8Array(w * h);
    for (let j = 0; j < box.bottom - box.top; j++) {
      mask.set(letters.subarray(j * stride, (j + 1) * stride), (j + box.top - y) * w + box.left - x);
    }
    return { ...box, x, y, w, h, mask: dilate(mask, w, h, grow) };
  }).filter(Boolean);
  const correctBlock = (blocks, block, type) => type < 0
    ? blocks.filter((b) => b !== block)
    : blocks.map((b) => b === block ? { ...b, type } : b);
  const combineBlocks = ({ width, height }, blocks, types) => {
    const full = new Uint8Array(width * height);
    for (const { type, x, y, w, h, mask } of blocks) {
      if (!types[type]) continue;
      for (let j = 0; j < h; j++) {
        const row = (y + j) * width + x;
        for (let i = 0; i < w; i++) full[row + i] |= mask[j * w + i];
      }
    }
    return full;
  };

  // The areas of `mask`: the parts no further than `link` pixels apart go together (the letters
  // of a balloon, of a sound effect). Each is { left, top, width, height, data, count }, its
  // `data` one byte a pixel over its bounds, from `mask` only. Parts of fewer than `least`
  // pixels are left out: nothing a person would call text.
  const split = (mask, w, h, link, least = 12) => {
    const grouped = link > 0 ? dilate(mask, w, h, link) : mask;
    const labels = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    const boxes = [];
    let next = 0;
    for (let start = 0; start < labels.length; start++) {
      if (!grouped[start] || labels[start]) continue;
      next += 1;
      const box = { left: w, top: h, right: -1, bottom: -1, count: 0 };
      let top = 0;
      stack[top++] = start;
      labels[start] = next;
      while (top) {
        const i = stack[--top];
        const x = i % w;
        const y = (i - x) / w;
        if (mask[i]) {
          box.count++;
          if (x < box.left) box.left = x;
          if (x > box.right) box.right = x;
          if (y < box.top) box.top = y;
          if (y > box.bottom) box.bottom = y;
        }
        if (x > 0 && grouped[i - 1] && !labels[i - 1]) { labels[i - 1] = next; stack[top++] = i - 1; }
        if (x < w - 1 && grouped[i + 1] && !labels[i + 1]) { labels[i + 1] = next; stack[top++] = i + 1; }
        if (y > 0 && grouped[i - w] && !labels[i - w]) { labels[i - w] = next; stack[top++] = i - w; }
        if (y < h - 1 && grouped[i + w] && !labels[i + w]) { labels[i + w] = next; stack[top++] = i + w; }
      }
      boxes[next] = box;
    }
    const areas = [];
    for (let label = 1; label <= next; label++) {
      const box = boxes[label];
      if (box.count < least) continue;
      const width = box.right - box.left + 1;
      const height = box.bottom - box.top + 1;
      const data = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) {
        const from = (box.top + y) * w + box.left;
        for (let x = 0; x < width; x++) {
          if (mask[from + x] && labels[from + x] === label) data[y * width + x] = 1;
        }
      }
      areas.push({ left: box.left, top: box.top, width, height, data, count: box.count });
    }
    return areas;
  };

  // A pixel this light (0 to 255) is the paper or a balloon's inside, not a line
  const LIGHT = 200;
  // A text with less of the light around it than this is on the art: its background tells nothing
  const LIT = 0.3;
  // How much two texts' backgrounds must have in common to be the same one
  const SAME = 0.4;

  // The light parts of the page `rgba`, apart from the letters (`cores`), each with its number:
  // one balloon's inside, the paper around it. Kept with the page's pixels, which don't change
  // between two clicks, and let go with them.
  const regionsKept = new WeakMap();
  const lightRegions = (rgba, cores, w, h) => {
    const kept = regionsKept.get(rgba);
    if (kept && kept.cores === cores && kept.region.length === w * h) return kept.region;
    const size = w * h;
    const light = new Uint8Array(size);
    for (let i = 0; i < size; i++) light[i] = !cores[i] && rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114 >= LIGHT ? 1 : 0;
    const region = new Int32Array(size);
    const stack = new Int32Array(size);
    let next = 0;
    for (let start = 0; start < size; start++) {
      if (region[start] || !light[start]) continue;
      next += 1;
      let top = 0;
      stack[top++] = start;
      region[start] = next;
      while (top) {
        const j = stack[--top];
        const x = j % w;
        if (x > 0 && light[j - 1] && !region[j - 1]) { region[j - 1] = next; stack[top++] = j - 1; }
        if (x < w - 1 && light[j + 1] && !region[j + 1]) { region[j + 1] = next; stack[top++] = j + 1; }
        if (j >= w && light[j - w] && !region[j - w]) { region[j - w] = next; stack[top++] = j - w; }
        if (j < size - w && light[j + w] && !region[j + w]) { region[j + w] = next; stack[top++] = j + w; }
      }
    }
    regionsKept.set(rgba, { cores, region });
    return region;
  };

  // The texts of `full` one by one, as a click leaves them out after Detect Text: its areas (see
  // split), each split again where it joins texts on different backgrounds. Grown, a sound
  // effect over a balloon's outline and the words inside, or two balloons side by side, touch:
  // the eye still tells them apart, by the white of each balloon, cut from the page around it by
  // its outline. `cores`: where the detection found letters, before they were grown (one byte a
  // pixel over the page), which tells the texts apart; `rgba`, the page. Without them, the areas
  // of split.
  const textAreas = (full, rgba, w, h, link, cores) => {
    const areas = split(full, w, h, link);
    if (!cores || !rgba || cores.length !== w * h) return areas;
    let region = null;
    const regionAt = (i) => {
      if (!region) region = lightRegions(rgba, cores, w, h);
      return region[i];
    };
    const out = [];
    areas.forEach((area) => {
      // The area in a window a little larger, so what lies around it is there too
      const pad = link + 1;
      const left = Math.max(0, area.left - pad);
      const top = Math.max(0, area.top - pad);
      const bw = Math.min(w, area.left + area.width + pad) - left;
      const bh = Math.min(h, area.top + area.height + pad) - top;
      const mine = new Uint8Array(bw * bh);
      const core = new Uint8Array(bw * bh);
      for (let y = 0; y < area.height; y++) {
        for (let x = 0; x < area.width; x++) {
          if (!area.data[y * area.width + x]) continue;
          const i = (area.top - top + y) * bw + area.left - left + x;
          mine[i] = 1;
          core[i] = cores[(area.top + y) * w + area.left + x];
        }
      }
      // Its letters, in pieces (a word, a balloon's lines when they touch)
      const seeds = split(core, bw, bh, 0, 1);
      if (seeds.length < 2) {
        out.push(area);
        return;
      }
      // Each pixel of the area goes with the piece it's nearest to
      const reach = link > 0 ? dilate(mine, bw, bh, link) : mine;
      const owner = new Int32Array(bw * bh);
      const queue = new Int32Array(bw * bh);
      let tail = 0;
      seeds.forEach((seed, k) => {
        for (let y = 0; y < seed.height; y++) {
          for (let x = 0; x < seed.width; x++) {
            if (!seed.data[y * seed.width + x]) continue;
            const i = (seed.top + y) * bw + seed.left + x;
            owner[i] = k + 1;
            queue[tail++] = i;
          }
        }
      });
      const last = bw * (bh - 1);
      for (let head = 0; head < tail; head++) {
        const i = queue[head];
        const x = i % bw;
        const o = owner[i];
        if (x > 0 && reach[i - 1] && !owner[i - 1]) { owner[i - 1] = o; queue[tail++] = i - 1; }
        if (x < bw - 1 && reach[i + 1] && !owner[i + 1]) { owner[i + 1] = o; queue[tail++] = i + 1; }
        if (i >= bw && reach[i - bw] && !owner[i - bw]) { owner[i - bw] = o; queue[tail++] = i - bw; }
        if (i < last && reach[i + bw] && !owner[i + bw]) { owner[i + bw] = o; queue[tail++] = i + bw; }
      }
      // What lies just outside each piece's part of the area: how much is light, in which parts
      // of the page; and which pieces touch
      const n = seeds.length;
      const around = new Float64Array(n + 1);
      const lit = new Float64Array(n + 1);
      const homes = Array.from({ length: n + 1 }, () => new Map());
      const touch = new Set();
      const look = (i, q, qx, qy) => {
        const o = owner[i];
        if (reach[q] && owner[q] !== o) touch.add(Math.min(o, owner[q]) * (n + 1) + Math.max(o, owner[q]));
        if (!mine[i] || mine[q]) return;
        around[o]++;
        const r = regionAt((top + qy) * w + left + qx);
        if (!r) return;
        lit[o]++;
        homes[o].set(r, (homes[o].get(r) || 0) + 1);
      };
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const i = y * bw + x;
          if (!reach[i]) continue;
          if (x > 0) look(i, i - 1, x - 1, y);
          if (x < bw - 1) look(i, i + 1, x + 1, y);
          if (y > 0) look(i, i - bw, x, y - 1);
          if (y < bh - 1) look(i, i + bw, x, y + 1);
        }
      }
      // Two pieces that touch are one text, unless both are on a light background and not the same
      const parent = Array.from({ length: n + 1 }, (_, k) => k);
      const find = (k) => (parent[k] === k ? k : (parent[k] = find(parent[k])));
      const placed = (k) => around[k] > 0 && lit[k] >= LIT * around[k];
      const same = (a, b) => {
        let shared = 0;
        homes[a].forEach((count, r) => { shared += Math.min(count / lit[a], (homes[b].get(r) || 0) / lit[b]); });
        return shared >= SAME;
      };
      touch.forEach((key) => {
        const a = Math.floor(key / (n + 1));
        const b = key % (n + 1);
        // A pixel no piece reached: the area stays whole
        if (!a) return;
        if (!placed(a) || !placed(b) || same(a, b)) parent[find(a)] = find(b);
      });
      const group = new Map();
      for (let k = 1; k <= n; k++) if (!group.has(find(k))) group.set(find(k), group.size + 1);
      if (group.size < 2 || owner.some((o, i) => mine[i] && !o)) {
        out.push(area);
        return;
      }
      const boxes = Array.from({ length: group.size + 1 }, () => ({ left: bw, top: bh, right: -1, bottom: -1, count: 0 }));
      const of = new Uint8Array(bw * bh);
      for (let i = 0; i < bw * bh; i++) {
        if (!mine[i]) continue;
        const g = group.get(find(owner[i]));
        of[i] = g;
        const box = boxes[g];
        const x = i % bw;
        const y = (i - x) / bw;
        box.count++;
        if (x < box.left) box.left = x;
        if (x > box.right) box.right = x;
        if (y < box.top) box.top = y;
        if (y > box.bottom) box.bottom = y;
      }
      for (let g = 1; g <= group.size; g++) {
        const box = boxes[g];
        const width = box.right - box.left + 1;
        const height = box.bottom - box.top + 1;
        const data = new Uint8Array(width * height);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) if (of[(box.top + y) * bw + box.left + x] === g) data[y * width + x] = 1;
        }
        out.push({ left: left + box.left, top: top + box.top, width, height, data, count: box.count });
      }
    });
    return out;
  };

  /* ------------------ what can be painted over without the model ------------------ */

  // How far, on each channel, a pixel may be from the background and still be the background
  // (the grain of a scan, of a JPEG)
  const TOLERANCE = 20;
  // The pixels this close to the letters are the ones the paint will meet: nearly all of them
  // must be the background
  const NEAR = 2;
  // A line the selection comes up to beside the letters (a panel's border, a caption's box, a
  // balloon's outline) covers a long stretch of what is near them, in one piece; the grain of a
  // tone or a hatching across it, only short bits. A piece this long (in pixels) is a line, not
  // the art: it isn't held against the background, as long as such lines cover no more than
  // LINE_SHARE of what is near the letters. Whether it runs on under them is told afterwards.
  // Its length counts in bands (the band follows the page's size, as lines and grain do).
  const LINE = 4;
  const LINE_SHARE = 0.5;
  // What comes from outside the area (an outline) may go deeper in than its edge, as long as it
  // keeps at least this many pixels from the letters
  const CLEAR = 3;

  // Pale screentone can be mostly paper, especially next to a white text outline.
  // Look across the entire band for small ink islands repeating at the same offset.
  // Connected strokes (balloon borders, rules) and random scan dust don't count.
  const hasTone = (at, count, use, line, bw, band, marks, queue) => {
    marks.fill(0);
    for (let s = 0; s < count; s++) if (!use[s] && !line[s]) marks[at[s]] = 1;
    let dots = 0, pixels = 0;
    const maxSize = Math.max(9, Math.round(band * band / 4));
    for (let s = 0; s < count; s++) {
      const start = at[s];
      if (marks[start] !== 1) continue;
      let size = 1;
      queue[0] = start;
      marks[start] = 0;
      for (let head = 0; head < size; head++) {
        const i = queue[head], x = i % bw;
        for (let row = i - bw; row <= i + bw; row += bw) {
          if (row < 0 || row >= marks.length) continue;
          for (let n = row - (x > 0 ? 1 : 0); n <= row + (x + 1 < bw ? 1 : 0); n++) {
            if (marks[n] !== 1) continue;
            marks[n] = 0;
            queue[size++] = n;
          }
        }
      }
      if (size > maxSize) continue;
      dots++;
      pixels += size;
      for (let k = 0; k < size; k++) marks[queue[k]] = dots + 1;
    }
    if (dots < 8 || pixels < count * 0.015) return false;
    let length = 0;
    for (let s = 0; s < count; s++) if (marks[at[s]] > 1) queue[length++] = at[s];
    // Count pairs along rows and columns. A rotated dot grid also repeats along
    // these axes at common manga screen angles. Require more than chance overlap.
    const needed = Math.max(6, Math.ceil(pixels * Math.max(0.18, pixels / count + 0.09)));
    for (let step = 3; step <= Math.min(16, band + 2); step++) {
      let across = 0, down = 0;
      for (let k = 0; k < length; k++) {
        const i = queue[k];
        const right = marks[i + step], below = marks[i + step * bw];
        if (i % bw + step < bw && right > 1 && right !== marks[i]) across++;
        if (below > 1 && below !== marks[i]) down++;
      }
      if (across >= needed || down >= needed) return true;
    }
    return false;
  };

  // The rules in a window of `bw` by `bh` pixels (see plainOf): what isn't the background (`off`)
  // in runs at least `long` pixels along a row or a column, no more than `thick` pixels across
  // (a black label, a filled box, isn't a rule), in pieces that go on well outside the area, `far`
  // pixels from it at least (`dist`, `inside` on it): a letter's stroke, even one the detection
  // cut short (a long dash), stays within the area or barely leaves it. 1 on a rule.
  const rulesOf = (bw, bh, off, dist, inside, far, long, thick) => {
    const size = bw * bh;
    const offs = new Uint8Array(size);
    for (let i = 0; i < size; i++) offs[i] = off(i) ? 1 : 0;
    // Along `n` lines of `m` pixels (`at(line, k)`, the pixel), the long runs, kept where they're thin
    const runs = (n, m, at) => {
      const marked = new Uint8Array(size);
      for (let line = 0; line < n; line++) {
        let start = 0;
        for (let k = 0; k <= m; k++) {
          if (k < m && offs[at(line, k)]) continue;
          if (k - start >= long) for (let j = start; j < k; j++) marked[at(line, j)] = 1;
          start = k + 1;
        }
      }
      // Across: no more than `thick` marked pixels in a row
      const thin = new Uint8Array(size);
      for (let k = 0; k < m; k++) {
        let start = 0;
        for (let line = 0; line <= n; line++) {
          if (line < n && marked[at(line, k)]) continue;
          if (line - start <= thick) for (let j = start; j < line; j++) thin[at(j, k)] = 1;
          start = line + 1;
        }
      }
      return thin;
    };
    const across = runs(bh, bw, (y, x) => y * bw + x);
    const down = runs(bw, bh, (x, y) => y * bw + x);
    const rule = new Uint8Array(size);
    const stack = new Int32Array(size);
    const piece = new Int32Array(size);
    for (let start = 0; start < size; start++) {
      if (rule[start] || !(across[start] || down[start])) continue;
      // Marked 2 while its piece is gathered, then 1 if it reaches outside the area, 0 if not
      let top = 0;
      let count = 0;
      let outside = false;
      stack[top++] = start;
      rule[start] = 2;
      while (top) {
        const i = stack[--top];
        piece[count++] = i;
        const x0 = i % bw;
        const y0 = (i - x0) / bw;
        if (dist[i] !== inside && (dist[i] >= far || !dist[i] || !x0 || !y0 || x0 === bw - 1 || y0 === bh - 1)) outside = true;
        for (let ny = Math.max(0, y0 - 1); ny <= Math.min(bh - 1, y0 + 1); ny++) {
          for (let nx = Math.max(0, x0 - 1); nx <= Math.min(bw - 1, x0 + 1); nx++) {
            const n = ny * bw + nx;
            if (rule[n] || !(across[n] || down[n])) continue;
            rule[n] = 2;
            stack[top++] = n;
          }
        }
      }
      for (let k = 0; k < count; k++) rule[piece[k]] = outside ? 1 : 4;
    }
    for (let i = 0; i < size; i++) if (rule[i] !== 1) rule[i] = 0;
    return rule;
  };

  // Least squares: the six numbers of a smooth shading (1, u, v, u², uv, v²) for each channel,
  // from the samples `use` keeps. Null when they can't be told apart (too few, all in a line).
  const fitShading = (count, us, vs, colours, use) => {
    const ata = new Float64Array(36);
    const aty = new Float64Array(18);
    const t = new Float64Array(6);
    let n = 0;
    for (let s = 0; s < count; s++) {
      if (!use[s]) continue;
      n++;
      const u = us[s];
      const v = vs[s];
      t[0] = 1; t[1] = u; t[2] = v; t[3] = u * u; t[4] = u * v; t[5] = v * v;
      for (let i = 0; i < 6; i++) {
        for (let j = i; j < 6; j++) ata[i * 6 + j] += t[i] * t[j];
        for (let c = 0; c < 3; c++) aty[i * 3 + c] += t[i] * colours[s * 3 + c];
      }
    }
    if (n < 12) return null;
    for (let i = 0; i < 6; i++) for (let j = 0; j < i; j++) ata[i * 6 + j] = ata[j * 6 + i];
    // A touch of ridge, so a shading the samples barely tell stays flat rather than wild
    for (let i = 0; i < 6; i++) ata[i * 6 + i] += n * (i ? 1e-3 : 1e-9);
    // Gaussian elimination, the three channels at once
    for (let col = 0; col < 6; col++) {
      let pivot = col;
      for (let row = col + 1; row < 6; row++) if (Math.abs(ata[row * 6 + col]) > Math.abs(ata[pivot * 6 + col])) pivot = row;
      if (Math.abs(ata[pivot * 6 + col]) < 1e-12) return null;
      if (pivot !== col) {
        for (let k = 0; k < 6; k++) [ata[col * 6 + k], ata[pivot * 6 + k]] = [ata[pivot * 6 + k], ata[col * 6 + k]];
        for (let c = 0; c < 3; c++) [aty[col * 3 + c], aty[pivot * 3 + c]] = [aty[pivot * 3 + c], aty[col * 3 + c]];
      }
      for (let row = 0; row < 6; row++) {
        if (row === col) continue;
        const f = ata[row * 6 + col] / ata[col * 6 + col];
        if (!f) continue;
        for (let k = col; k < 6; k++) ata[row * 6 + k] -= f * ata[col * 6 + k];
        for (let c = 0; c < 3; c++) aty[row * 3 + c] -= f * aty[col * 3 + c];
      }
    }
    const coef = new Float64Array(18);
    for (let i = 0; i < 6; i++) for (let c = 0; c < 3; c++) coef[i * 3 + c] = aty[i * 3 + c] / ata[i * 6 + i];
    return (u, v, c) => coef[c] + coef[3 + c] * u + coef[6 + c] * v + coef[9 + c] * u * u + coef[12 + c] * u * v + coef[15 + c] * v * v;
  };

  // What is known of a field (three numbers a pixel, where `known`), carried smoothly into the
  // rest: averaged on coarser and coarser grids, then brought back down (push-pull)
  const carry = (values, known, w, h) => {
    const levels = [{ w, h, sum: values, weight: Float32Array.from(known) }];
    for (let i = 0; i < w * h; i++) if (!known[i]) values[i * 3] = values[i * 3 + 1] = values[i * 3 + 2] = 0;
    while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
      const fine = levels[levels.length - 1];
      const cw = Math.ceil(fine.w / 2);
      const ch = Math.ceil(fine.h / 2);
      const sum = new Float32Array(cw * ch * 3);
      const weight = new Float32Array(cw * ch);
      for (let y = 0; y < fine.h; y++) {
        for (let x = 0; x < fine.w; x++) {
          const i = y * fine.w + x;
          if (!fine.weight[i]) continue;
          const j = (y >> 1) * cw + (x >> 1);
          weight[j] += fine.weight[i];
          for (let c = 0; c < 3; c++) sum[j * 3 + c] += fine.sum[i * 3 + c];
        }
      }
      levels.push({ w: cw, h: ch, sum, weight });
    }
    // Back down: where a grid knew nothing, the coarser one's answer, blended between its cells
    let above = null;
    for (let n = levels.length - 1; n >= 0; n--) {
      const level = levels[n];
      const out = new Float32Array(level.w * level.h * 3);
      for (let y = 0; y < level.h; y++) {
        for (let x = 0; x < level.w; x++) {
          const i = y * level.w + x;
          if (level.weight[i]) {
            for (let c = 0; c < 3; c++) out[i * 3 + c] = level.sum[i * 3 + c] / level.weight[i];
            continue;
          }
          if (!above) continue;
          const coarse = levels[n + 1];
          const fx = Math.max(0, Math.min(coarse.w - 1, (x + 0.5) / 2 - 0.5));
          const fy = Math.max(0, Math.min(coarse.h - 1, (y + 0.5) / 2 - 0.5));
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          const x1 = Math.min(coarse.w - 1, x0 + 1);
          const y1 = Math.min(coarse.h - 1, y0 + 1);
          const tx = fx - x0;
          const ty = fy - y0;
          for (let c = 0; c < 3; c++) {
            const top = above[(y0 * coarse.w + x0) * 3 + c] * (1 - tx) + above[(y0 * coarse.w + x1) * 3 + c] * tx;
            const bottom = above[(y1 * coarse.w + x0) * 3 + c] * (1 - tx) + above[(y1 * coarse.w + x1) * 3 + c] * tx;
            out[i * 3 + c] = top * (1 - ty) + bottom * ty;
          }
        }
      }
      above = out;
    }
    return above;
  };

  // Whether `area` lies on a plain background, one that paint can give back exactly: one colour
  // (a white, a black, a pink balloon) or a smooth shading (a gradient balloon, a sky). Read from
  // a band of `band` pixels around it, the other letters (`all`) left out: most of what is near
  // the letters must be that background. Lines may come up to the area, as a balloon's outline
  // does when the letters are close to it: they are left as they are, unpainted, if they stop
  // within its edge (`margin` pixels deep, how far the letters' area was grown), or go deeper
  // while keeping clear of the letters. One that comes up to them runs under them (the art), and
  // only the model can draw it on.
  // { plain, colour: { r, g, b }, data }, `data` the pixels to paint over the area's bounds; a
  // shading also gives `pixels`, RGBA over the area's bounds, the colour to paint at each.
  const plainOf = (area, rgba, w, h, all, band = 6, margin = band) => {
    const no = { plain: false, colour: null };
    const left = Math.max(0, area.left - band);
    const top = Math.max(0, area.top - band);
    const right = Math.min(w, area.left + area.width + band);
    const bottom = Math.min(h, area.top + area.height + band);
    const bw = right - left;
    const bh = bottom - top;
    const ax = area.left - left;
    const ay = area.top - top;
    // How far each pixel of the window is from the area (ON on it, 0 further than `band`)
    const ON = 255;
    const dist = new Uint8Array(bw * bh);
    const queue = new Int32Array(bw * bh);
    let tail = 0;
    for (let y = 0; y < area.height; y++) {
      for (let x = 0; x < area.width; x++) {
        if (!area.data[y * area.width + x]) continue;
        const i = (ay + y) * bw + ax + x;
        dist[i] = ON;
        queue[tail++] = i;
      }
    }
    const inArea = tail;
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      const d = dist[i] === ON ? 0 : dist[i];
      if (d >= band) continue;
      const x = i % bw;
      const y = (i - x) / bw;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(bh - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(bw - 1, x + 1); nx++) {
          const n = ny * bw + nx;
          if (dist[n]) continue;
          dist[n] = d + 1;
          queue[tail++] = n;
        }
      }
    }
    // The samples: where they are (u, v around the area's middle), how far, their colour
    const cx = area.left + area.width / 2;
    const cy = area.top + area.height / 2;
    const scale = Math.max(area.width, area.height) / 2 + band;
    const count0 = tail - inArea;
    const at = new Int32Array(count0);
    const us = new Float32Array(count0);
    const vs = new Float32Array(count0);
    const ds = new Uint8Array(count0);
    const colours = new Float32Array(count0 * 3);
    let count = 0;
    for (let k = inArea; k < tail; k++) {
      const i = queue[k];
      const x = i % bw;
      const y = (i - x) / bw;
      const page = (top + y) * w + left + x;
      if (all && all[page]) continue;
      at[count] = i;
      us[count] = (left + x - cx) / scale;
      vs[count] = (top + y - cy) / scale;
      ds[count] = dist[i];
      colours[count * 3] = rgba[page * 4];
      colours[count * 3 + 1] = rgba[page * 4 + 1];
      colours[count * 3 + 2] = rgba[page * 4 + 2];
      count++;
    }
    const use = new Uint8Array(count);
    let nearCount = 0;
    for (let s = 0; s < count; s++) if (ds[s] <= NEAR) { use[s] = 1; nearCount++; }
    if (nearCount < 12) return no;
    // The samples on a line along the letters (see LINE), left out of the judging
    const line = new Uint8Array(count);
    // How well a background explains the samples: the share of those near the letters, and of
    // the whole band, it explains, and how closely it explains those near the letters. Those it
    // explains (no further off than `tolerance`) are marked in `use`.
    const judge = (bg, tolerance = TOLERANCE) => {
      let near = 0, nearIn = 0, all = 0, inBand = 0, error = 0;
      for (let s = 0; s < count; s++) {
        if (line[s]) {
          use[s] = 0;
          continue;
        }
        let worst = 0;
        for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(colours[s * 3 + c] - bg(us[s], vs[s], c)));
        use[s] = worst <= tolerance ? 1 : 0;
        const fits = worst <= TOLERANCE;
        all++;
        if (fits) inBand++;
        if (ds[s] <= NEAR) {
          near++;
          if (fits) {
            nearIn++;
            error += worst;
          }
        }
      }
      const result = { near: near ? nearIn / near : 0, band: all ? inBand / all : 0, error: nearIn ? error / nearIn : TOLERANCE };
      // The grain of a scan, of a JPEG, of a page made bigger or smaller stays well within 5 levels
      // on average; a screentone that a smaller or softer page has blurred into a grey doesn't
      result.ok = result.near >= 0.85 && result.band >= 0.6 && result.error <= 5;
      return result;
    };
    // One colour: the middle of what is near the letters
    const median = [0, 1, 2].map((c) => {
      const values = [];
      for (let s = 0; s < count; s++) if (ds[s] <= NEAR) values.push(colours[s * 3 + c]);
      values.sort((a, b) => a - b);
      return values[values.length >> 1];
    });
    // What is near the letters without being that colour, in pieces: the long ones are lines
    const sampleAt = new Int32Array(bw * bh).fill(-1);
    for (let s = 0; s < count; s++) {
      if (ds[s] > NEAR) continue;
      let worst = 0;
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(colours[s * 3 + c] - median[c]));
      if (worst > TOLERANCE) sampleAt[at[s]] = s;
    }
    const piece = new Int32Array(nearCount);
    let lined = 0;
    for (let s = 0; s < count; s++) {
      if (sampleAt[at[s]] !== s || line[s]) continue;
      // Marked 2 while its piece is gathered, then 1 if it is long enough, 3 if not
      let size = 0;
      line[s] = 2;
      piece[size++] = s;
      for (let head = 0; head < size; head++) {
        const i = at[piece[head]];
        const x = i % bw;
        const y = (i - x) / bw;
        for (let ny = Math.max(0, y - 1); ny <= Math.min(bh - 1, y + 1); ny++) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(bw - 1, x + 1); nx++) {
            const n = sampleAt[ny * bw + nx];
            if (n < 0 || line[n]) continue;
            line[n] = 2;
            piece[size++] = n;
          }
        }
      }
      const long = size >= LINE * band;
      for (let k = 0; k < size; k++) line[piece[k]] = long ? 1 : 3;
      if (long) lined += size;
    }
    // Only the lines are left marked, and none if they are too much of it
    for (let s = 0; s < count; s++) if (line[s] !== 1 || lined > nearCount * LINE_SHARE) line[s] = 0;
    const flatAt = (u, v, c) => median[c];
    const flat = judge(flatAt);
    // A shading: fitted to what is near the letters, then again and again to what it explains
    // all around, more and more closely, so an outline or the art beside the balloon soon has no
    // say in it
    for (let s = 0; s < count; s++) use[s] = ds[s] <= NEAR && !line[s] ? 1 : 0;
    let shading = null;
    let smooth = null;
    for (const tolerance of [TOLERANCE * 4, TOLERANCE * 2, TOLERANCE, TOLERANCE]) {
      const fitted = fitShading(count, us, vs, colours, use);
      if (!fitted) break;
      shading = fitted;
      smooth = judge(shading, tolerance);
    }
    // The shading over the area: if it barely changes, one colour does as well
    let spread = 0;
    if (smooth && smooth.ok) {
      const low = [255, 255, 255];
      const high = [0, 0, 0];
      for (let y = 0; y < area.height; y++) {
        for (let x = 0; x < area.width; x++) {
          if (!area.data[y * area.width + x]) continue;
          const u = (area.left + x - cx) / scale;
          const v = (area.top + y - cy) / scale;
          for (let c = 0; c < 3; c++) {
            const value = shading(u, v, c);
            if (value < low[c]) low[c] = value;
            if (value > high[c]) high[c] = value;
          }
        }
      }
      spread = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
      // A shading that strays far from every colour around it is guessing, not giving back
      for (let c = 0; c < 3 && smooth.ok; c++) {
        let least = 255;
        let most = 0;
        for (let s = 0; s < count; s++) {
          if (!use[s]) continue;
          least = Math.min(least, colours[s * 3 + c]);
          most = Math.max(most, colours[s * 3 + c]);
        }
        if (low[c] < least - TOLERANCE || high[c] > most + TOLERANCE) smooth.ok = false;
      }
    }
    let bg = null;
    if (flat.ok && (!smooth || !smooth.ok || spread <= 6 || flat.error <= smooth.error + 1)) bg = flatAt;
    else if (smooth && smooth.ok) bg = shading;
    if (!bg) return no;
    // Which samples it explains, in `use`
    judge(bg);
    // Reuse the sample map and the free end of the flood queue. Its first
    // inArea entries are still needed to find the inside edge below.
    if (hasTone(at, count, use, line, bw, band, sampleAt, queue.subarray(inArea))) return no;
    // What comes up to the area without being the background (`use` tells, for the chosen one):
    // followed into the area through the pixels that aren't the background either, no deeper
    // than its edge (but see below). The area's pixels, each with how deep in it it is.
    const depth = new Uint16Array(bw * bh);
    const limit = margin + 1;
    tail = 0;
    for (let k = 0; k < inArea; k++) {
      const i = queue[k];
      const x = i % bw;
      const y = (i - x) / bw;
      if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1 || dist[i - 1] !== ON || dist[i + 1] !== ON || dist[i - bw] !== ON || dist[i + bw] !== ON) {
        depth[i] = 1;
        queue[tail++] = i;
      }
    }
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      const x = i % bw;
      const y = (i - x) / bw;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(bh - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(bw - 1, x + 1); nx++) {
          const n = ny * bw + nx;
          if (dist[n] !== ON || depth[n]) continue;
          depth[n] = depth[i] + 1;
          queue[tail++] = n;
        }
      }
    }
    const off = (i) => {
      const x = i % bw;
      const y = (i - x) / bw;
      const page = ((top + y) * w + left + x) * 4;
      const u = (left + x - cx) / scale;
      const v = (top + y - cy) / scale;
      for (let c = 0; c < 3; c++) if (Math.abs(rgba[page + c] - bg(u, v, c)) > TOLERANCE) return true;
      return false;
    };
    let kept = null;
    let deepest = 0;
    // `rules`: pixels kept as they are (3), however deep they run, the BFS going on from them
    const follow = (rules) => {
      kept = new Uint8Array(bw * bh);
      deepest = 0;
      tail = 0;
      if (rules) {
        for (let i = 0; i < bw * bh; i++) {
          if (!rules[i]) continue;
          kept[i] = 3;
          queue[tail++] = i;
        }
      }
      for (let s = 0; s < count; s++) {
        if (ds[s] !== 1 || use[s] || kept[at[s]]) continue;
        kept[at[s]] = 2;
        queue[tail++] = at[s];
      }
      for (let head = 0; head < tail; head++) {
        const i = queue[head];
        const x = i % bw;
        const y = (i - x) / bw;
        for (let ny = Math.max(0, y - 1); ny <= Math.min(bh - 1, y + 1); ny++) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(bw - 1, x + 1); nx++) {
            const n = ny * bw + nx;
            if (dist[n] !== ON || kept[n] || !off(n)) continue;
            kept[n] = 1;
            if (depth[n] > deepest) deepest = depth[n];
            queue[tail++] = n;
          }
        }
      }
    };
    follow(null);
    // Gone deep: maybe along a rule or a frame across the area (a title's underline, a caption's
    // box, a panel's border), straight, thin, and coming from far outside it. That one is kept as
    // it is, the letters around it painted over; what branches off it is still followed.
    if (deepest > limit) follow(rulesOf(bw, bh, off, dist, ON, band, Math.max(24, LINE * band), Math.max(3, Math.ceil(band / 2))));
    // Deeper than the edge, it runs under the letters, unless it keeps CLEAR of them and stays
    // shallower than those around where it goes deep: then it's an outline the letters come
    // close to, the selection reaching past it (the detection's mask has a margin of its own
    // around the strokes). The letters: what isn't the background without coming from outside
    // the area. None around, it may be the letters themselves that touch it; one that ends
    // against them may go on under them: the model's work.
    if (deepest > limit) {
      const near = new Uint16Array(bw * bh);
      tail = 0;
      for (let i = 0; i < bw * bh; i++) {
        if (kept[i] !== 1 || depth[i] <= limit) continue;
        near[i] = 1;
        queue[tail++] = i;
      }
      const reach = band * 2;
      let letters = Infinity;
      let apart = Infinity;
      for (let head = 0; head < tail; head++) {
        const i = queue[head];
        // The first met is the nearest. A speck within the edge isn't one of the letters, which
        // lie deeper than that, but it must be kept clear of all the same.
        if (dist[i] === ON && !kept[i] && off(i)) {
          if (apart === Infinity) apart = near[i] - 1;
          if (depth[i] > limit && depth[i] < letters) letters = depth[i];
        }
        if (near[i] > reach) continue;
        const x = i % bw;
        const y = (i - x) / bw;
        for (let ny = Math.max(0, y - 1); ny <= Math.min(bh - 1, y + 1); ny++) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(bw - 1, x + 1); nx++) {
            const n = ny * bw + nx;
            if (near[n]) continue;
            near[n] = near[i] + 1;
            queue[tail++] = n;
          }
        }
      }
      if (letters === Infinity || deepest >= letters || apart < CLEAR) return no;
    }
    // A shading meets the page exactly at the area's edge: what it misses of the background
    // there is carried in, smoothly, so no seam shows
    let misses = null;
    if (bg === shading) {
      const values = new Float32Array(bw * bh * 3);
      const known = new Uint8Array(bw * bh);
      for (let s = 0; s < count; s++) {
        if (!use[s]) continue;
        known[at[s]] = 1;
        for (let c = 0; c < 3; c++) values[at[s] * 3 + c] = colours[s * 3 + c] - shading(us[s], vs[s], c);
      }
      misses = carry(values, known, bw, bh);
    }
    // What gets painted: the area, but for what was kept
    const data = new Uint8Array(area.data.length);
    const pixels = misses ? new Uint8ClampedArray(area.width * area.height * 4) : null;
    let painted = 0;
    for (let y = 0; y < area.height; y++) {
      for (let x = 0; x < area.width; x++) {
        const j = y * area.width + x;
        if (!area.data[j] || kept[(ay + y) * bw + ax + x] === 1 || kept[(ay + y) * bw + ax + x] === 3) continue;
        data[j] = 1;
        painted++;
        if (!pixels) continue;
        const u = (area.left + x - cx) / scale;
        const v = (area.top + y - cy) / scale;
        const k = ((ay + y) * bw + ax + x) * 3;
        for (let c = 0; c < 3; c++) pixels[j * 4 + c] = Math.round(shading(u, v, c) + misses[k + c]);
        pixels[j * 4 + 3] = 255;
      }
    }
    if (!painted) return no;
    const result = { plain: true, colour: { r: median[0], g: median[1], b: median[2] }, data };
    if (pixels) result.pixels = pixels;
    return result;
  };

  // The areas of the selection `full` (see split), each told whether it lies on a plain
  // background (see plainOf). `grow`: how far the letters' areas were grown. One that doesn't is
  // looked at again in smaller parts, since two balloons side by side, or a balloon and a word
  // over the art beside it, may have come together: its parts on a plain background are still
  // painted, and only the rest, as one area, is left to the model. The parts are taken closer
  // and closer: first those a third of `link` apart, then, of those still not on a plain
  // background, those that don't touch (letters a few pixels from a word beside them).
  const areasOf = (full, rgba, w, h, link, grow = 4, least = 12) => {
    const band = Math.max(6, grow + 3);
    const judge = (area) => {
      const whole = area.data;
      Object.assign(area, plainOf(area, rgba, w, h, full, band, grow + 1));
      area.whole = whole;
      return area;
    };
    const links = [...new Set([Math.max(1, Math.round(link / 3)), 1])];
    const areas = [];
    split(full, w, h, link, least).forEach((area) => {
      judge(area);
      if (area.plain) {
        areas.push(area);
        return;
      }
      const plain = [];
      let left = [area];
      links.forEach((near) => {
        const next = [];
        left.forEach((piece) => {
          const parts = split(piece.whole, piece.width, piece.height, near, 1);
          if (parts.length < 2) {
            next.push(piece);
            return;
          }
          parts.forEach((part) => {
            part.left += piece.left;
            part.top += piece.top;
            (judge(part).plain ? plain : next).push(part);
          });
        });
        left = next;
      });
      if (!plain.length) {
        areas.push(area);
        return;
      }
      areas.push(...plain);
      // The rest, as one area
      const rest = area.data.slice();
      plain.forEach((part) => {
        for (let y = 0; y < part.height; y++) {
          for (let x = 0; x < part.width; x++) {
            if (part.whole[y * part.width + x]) rest[(part.top - area.top + y) * area.width + part.left - area.left + x] = 0;
          }
        }
      });
      let x0 = area.width;
      let y0 = area.height;
      let x1 = -1;
      let y1 = -1;
      let count = 0;
      for (let y = 0; y < area.height; y++) {
        for (let x = 0; x < area.width; x++) {
          if (!rest[y * area.width + x]) continue;
          count++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
      if (!count) return;
      const width = x1 - x0 + 1;
      const height = y1 - y0 + 1;
      const data = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) data.set(rest.subarray((y0 + y) * area.width + x0, (y0 + y) * area.width + x0 + width), y * width);
      areas.push({ left: area.left + x0, top: area.top + y0, width, height, data, whole: data, count, plain: false, colour: null });
    });
    return areas;
  };

  /* ------------------------- whether the service is up ------------------------- */

  // Asked at /health now and then. Taken as down only after several misses in a row, so one
  // slow answer doesn't hide anything; back up at the first good answer.
  const MISSES = 3;
  const HEALTH_TIMEOUT = 10e3;
  const AGAIN_UP = 5 * 60e3;
  const AGAIN_MISSED = 15e3;
  const AGAIN_DOWN = 60e3;
  let health = "unknown";
  let misses = 0;
  let healthTimer = 0;
  let healthAsking = null;
  const healthListeners = new Set();
  const setHealth = (next) => {
    if (next === health) return;
    health = next;
    healthListeners.forEach((listener) => {
      try {
        listener(health);
      } catch (error) {
        console.warn("TypeR web: text detection status listener failed", error);
      }
    });
  };
  const askHealth = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT);
    try {
      const response = await fetch(`${load().url}/health`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) return false;
      const answer = await response.json().catch(() => null);
      return Boolean(answer) && answer.status === "ok" && answer.models_loaded !== false;
    } catch (error) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  const checkHealth = () => {
    if (load().engine !== "online") return;
    if (healthAsking) return healthAsking;
    clearTimeout(healthTimer);
    healthAsking = (async () => {
      const ok = await askHealth();
      if (ok) {
        misses = 0;
        setHealth("up");
      } else {
        misses += 1;
        if (misses >= MISSES) setHealth("down");
      }
      healthTimer = setTimeout(checkHealth, ok ? AGAIN_UP : health === "down" ? AGAIN_DOWN : AGAIN_MISSED);
    })();
    return healthAsking.finally(() => {
      healthAsking = null;
    });
  };
  let watching = false;
  // Starts the checks (once); `listener` hears each change, "up" or "down"
  const watch = (listener) => {
    if (listener) healthListeners.add(listener);
    if (watching || !enabled()) return;
    watching = true;
    checkHealth();
    // Back online, or back on the page after a long while: asked again at once
    window.addEventListener("online", () => checkHealth());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && health !== "up") checkHealth();
    });
  };
  // False only once the service has missed several times in a row
  const available = () => load().engine !== "online" || health !== "down";
  const save = (change) => {
    Object.assign(session, change);
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORE)) || {};
      delete saved.local;
      window.localStorage.setItem(STORE, JSON.stringify({ ...saved, engine: load().engine, ...session }));
    } catch (error) {
      // Keep the choice for this session when storage is disabled.
    }
  };
  const setEngine = (engine) => {
    if (!engines.includes(engine)) return;
    save({ engine });
    clearTimeout(healthTimer);
    if (engine === "online" && watching) checkHealth();
  };
  const setTypes = (types) => save({ types: types.slice() });

  window.TypeRTextMask = { API, load, setEngine, setTypes, correctBlock, combineBlocks, enabled, available, watch, detect, ellipses, dilate, bridge, split, textAreas, plainOf, areasOf, TextMaskError };
})();
