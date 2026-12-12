"use strict";
window.TypeRUpscale = (T, keys) => {
  if (document.querySelector(".upscale")) return;
  const api = window.TypeRDesktop.upscale;
  const dlg = document.createElement("dialog");
  dlg.className = "upscale";
  document.body.append(dlg);
  const el = (parent, tag, text = "", cls = "") => {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    parent.append(node);
    return node;
  };
  const button = (parent, text, click) => {
    const b = el(parent, "button", T(text), "btn");
    b.onclick = click;
    return b;
  };
  const size = n => new Intl.NumberFormat(document.documentElement.lang || undefined,
    { style: "unit", unit: n >= 1e9 ? "gigabyte" : "megabyte", maximumFractionDigits: 1 }).format(n / (n >= 1e9 ? 1e9 : 1e6));
  const duration = ms => {
    const s = Math.max(1, Math.ceil(ms / 1000));
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, "0")).join(":");
  };
  const pages = [];
  let info, output, worker, controller, installing, subfolder;
  const header = el(dlg, "header");
  el(header, "strong", "UpscaleR");
  el(header, "kbd", keys);
  const close = button(header, "Close", () => dlg.close());
  const body = el(dlg, "section");
  const tools = el(body, "div", "", "up-row");
  const counter = el(tools, "strong");
  button(tools, "Open Folder…", () => work(async () => {
    const folder = await showDirectoryPicker({ id: "upscale-input", mode: "readwrite" });
    const files = [];
    for await (const entry of folder.values()) {
      if (entry.kind === "file" && supported(entry)) files.push(await entry.getFile());
    }
    if (!output) { output = folder; subfolder = true; }
    await add(files);
  }));
  button(tools, "Add Pages…", () => work(async () => {
    const picked = await showOpenFilePicker({ multiple: true, id: "upscale-pages", types: [{
      description: "PNG · JPEG · WebP", accept: { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] },
    }] });
    await add(await Promise.all(picked.map(h => h.getFile())));
  }));
  const clear = button(tools, "Clear", () => {
    pages.length = 0;
    list.replaceChildren();
    if (subfolder) output = null;
    message.textContent = "";
    render();
  });
  const list = el(body, "div", "", "up-list");
  const empty = el(body, "div", "PNG   ·   JPEG   ·   WebP", "up-empty");
  const dest = el(body, "div", "", "up-row");
  el(dest, "span", T("Output to"));
  const path = el(dest, "b");
  const scaleLabel = el(dest, "label", T("Scale") + " ");
  const scale = el(scaleLabel, "select");
  for (const n of [0, 1, 1.5, 2, 3, 4, 5, 6, 7, 8]) {
    scale.add(new Option(n ? "×" + n.toLocaleString(document.documentElement.lang || undefined) : T("Auto"), String(n)));
  }
  scale.value = localStorage.getItem("typer.upscale.factor") || "0";
  if (!scale.value) scale.value = "0";
  const outputFactor = () => Number(scale.value) || factor;
  scale.onchange = () => {
    localStorage.setItem("typer.upscale.factor", scale.value);
    resetPages();
    render();
  };
  function resetPages() {
    for (const page of pages) if (page.key) {
      page.saved = null;
      labelPage(page);
    }
    estimate();
  }
  async function chooseOutput() {
    output = await showDirectoryPicker({ id: "upscale-output", mode: "readwrite" });
    subfolder = false;
  }
  button(dest, "Choose a folder…", () => work(chooseOutput));
  const resizeNote = el(body, "div", "", "up-sizes");
  const models = el(body, "div", "", "up-models");
  const picker = el(models, "div", "", "up-row");
  const modelLabel = el(picker, "label", T("Model"));
  const select = el(modelLabel, "select");
  const automatic = T("Auto") + " · MangaJaNai + IllustrationJaNai";
  let selected, factor = 2, library;
  function refreshModels(id) {
    library = info.models || [];
    select.replaceChildren(new Option(automatic, ""));
    for (const item of library) select.add(new Option(item.name + " · " + size(item.size), item.id));
    selected = library.find(m => m.id === id);
    select.value = selected?.id || "";
    select.title = selected?.name || automatic;
    factor = selected ? Number(localStorage.getItem("typer.upscale.scale." + selected.id)) || 0 : 2;
    localStorage.setItem("typer.upscale.model", select.value);
    fallback = "";
    resetPages();
  }
  function labelPage(page) {
    page.state.classList.remove("up-error");
    page.state.textContent = page.state.title = page.label = selected?.name ||
      (page.key === "color" ? "IllustrationJaNai" : "MangaJaNai " + page.key + "p");
  }
  select.onchange = () => { refreshModels(select.value); render(); };
  const importModel = button(picker, "Import…", () => work(async () => {
    info = await api.addModels();
    if (info.selected) refreshModels(info.selected);
  }));
  importModel.title = ".onnx · .pth · .safetensors";
  const forget = button(picker, "Remove", () => work(async () => {
    if (!confirm(T("Remove {name}").replace("{name}", selected.name) + " ?")) return;
    info = await api.removeModel(selected.id);
    refreshModels("");
  }));
  picker.hidden = !api.addModels;
  const isTorch = () => !!selected && /\.(pth|safetensors)$/i.test(selected.name);
  const torchLabel = el(models, "label");
  torchLabel.hidden = true;
  const torchGpu = el(torchLabel, "input");
  torchGpu.type = "checkbox";
  torchGpu.onchange = () => {
    localStorage.setItem("typer.upscale.torchGpu", torchGpu.checked ? "1" : "0");
    render();
    estimate();
  };
  const torchName = el(torchLabel, "strong");
  const core = () => isTorch() ? (torchGpu.checked ? info.torchGpu : info.torch) : selected ? info.runtime : info;
  const row = el(models, "div", "", "up-row");
  const pack = el(row, "strong");
  const install = button(row, "Download", () => work(download));
  const remove = button(row, "Remove", () => work(async () => {
    if (isTorch()) {
      if (confirm(T("Remove {name}").replace("{name}", pack.textContent) + " ?")) info = await api.removeTorch(torchGpu.checked);
      return;
    }
    if (confirm(T("Remove {name}").replace("{name}", "MangaJaNai + IllustrationJaNai") + " ?")) info = await api.remove();
  }));
  const storage = el(models, "div", "", "up-row");
  el(storage, "small", T("Location"));
  const folder = el(storage, "span", "", "up-folder");
  button(storage, "Choose a Folder…", () => work(async () => { info = await api.choose(); }));
  const torchInstalls = [false, true].map(accelerated => {
    const line = el(models, "div", "", "up-row");
    line.hidden = true;
    const name = "PyTorch + Spandrel" + (accelerated ? " · CUDA" : "");
    const label = el(line, "strong");
    button(line, "Remove", () => work(async () => {
      if (confirm(T("Remove {name}").replace("{name}", name) + " ?")) info = await api.removeTorch(accelerated);
    }));
    return () => {
      const part = accelerated ? info.torchGpu : info.torch;
      line.hidden = !part?.used || part === core();
      if (!line.hidden) label.textContent = name + " · " + size(part.used);
    };
  });
  const cudaBox = el(body, "div", "", "up-models");
  cudaBox.hidden = true;
  const cudaRow = el(cudaBox, "div", "", "up-row");
  const cudaLabel = el(cudaRow, "label");
  const cuda = el(cudaLabel, "input");
  cuda.type = "checkbox";
  const cudaName = el(cudaLabel, "strong");
  const cudaRemove = button(cudaRow, "Remove", () => work(async () => {
    if (!confirm(T("Remove {name}").replace("{name}", info.cuda.trt?.present ? "CUDA + TensorRT" : "CUDA") + " ?")) return;
    info = await api.removeCuda();
    cuda.checked = false;
    forgetTrt();
    localStorage.removeItem("typer.upscale.cuda");
    estimate();
  }));
  const cudaSizes = el(cudaBox, "div", "", "up-sizes");
  const trtBox = el(cudaBox, "div", "", "up-models");
  const trtRow = el(trtBox, "div", "", "up-row");
  const trtLabel = el(trtRow, "label");
  const trt = el(trtLabel, "input");
  trt.type = "checkbox";
  el(trtLabel, "strong", T("Use TensorRT"));
  function forgetTrt() {
    trt.checked = false;
    localStorage.removeItem("typer.upscale.trt");
  }
  const trtRemove = button(trtRow, "Remove", () => work(async () => {
    if (!confirm(T("Remove {name}").replace("{name}", "TensorRT + " + T("Engine cache")) + " ?")) return;
    info = await api.removeTrt();
    forgetTrt();
    estimate();
  }));
  const trtSizes = el(trtBox, "div", "", "up-sizes");
  const trtNote = el(trtBox, "div", T("First use of each model takes about a minute to compile. The engine is saved for later."), "up-sizes");
  let useTorch = false;
  let selectedDir, useCuda = false, useTrt = false, fallback = "", loadingModel;
  cuda.onchange = trt.onchange = () => {
    fallback = "";
    localStorage.setItem("typer.upscale.cuda", cuda.checked ? "1" : "0");
    localStorage.setItem("typer.upscale.trt", trt.checked ? "1" : "0");
    render();
    estimate();
  };
  const needsCuda = () => !selected && cuda.checked && !info.cuda?.ready;
  const wantsTrt = () => !selected && cuda.checked && trt.checked;
  const needsTrt = () => wantsTrt() && !info.cuda?.trt?.ready;
  const sizes = el(body, "div", "", "up-sizes up-total");
  const footer = el(dlg, "footer");
  const progress = el(footer, "progress");
  const bottom = el(footer, "div", "", "up-row");
  const message = el(bottom, "span");
  message.setAttribute("role", "status");
  const stop = button(bottom, "Stop", () => {
    controller?.abort();
    if (installing || useCuda || useTorch) api.cancel();
    stop.disabled = true;
  });
  const start = button(bottom, "Upscale", () => work(run));
  start.classList.add("btn--main");
  start.title = T("Upscale") + " (Enter)";
  const supported = file => /\.(png|jpe?g|webp)$/i.test(file.name);
  const pending = () => pages.filter(p => p.key && !p.saved);
  const off = api.onProgress(({ loaded, total, extracting, cuda, tensor, building, torch }) => {
    if (building && useTrt) {
      progress.removeAttribute("value");
      message.textContent = "TensorRT · " + T("Compiling {model}…").replace("{model}", loadingModel);
      return;
    }
    if (!installing) return;
    if (torch && extracting) {
      progress.removeAttribute("value");
      message.textContent = "PyTorch · " + T("Installing…");
      return;
    }
    message.textContent = (torch ? "Python · " : tensor ? "TensorRT · " : cuda ? "CUDA · " : "") + T(extracting ? "Installing…" : "Downloading…") + "  " + size(loaded) + " / " + size(total);
    if (extracting) progress.removeAttribute("value");
    else progress.value = loaded / total;
  });
  function render() {
    const busy = Boolean(controller);
    body.inert = busy;
    close.disabled = busy;
    stop.hidden = progress.hidden = !busy;
    start.hidden = busy;
    counter.textContent = T("Pages") + " · " + pages.length;
    clear.disabled = !pages.length;
    empty.hidden = Boolean(pages.length);
    list.hidden = !pages.length;
    if (info && !library) refreshModels(localStorage.getItem("typer.upscale.model"));
    const target = outputFactor();
    scale.options[0].textContent = T("Auto") + (factor ? " (×" + factor + ")" : "");
    resizeNote.hidden = !Number(scale.value) || target === factor;
    resizeNote.textContent = T("Model") + " " + (factor ? "×" + factor : T("Auto")) + " → " + T("Resample") + " " + scale.selectedOptions[0].text;
    for (const p of pages) if (p.key) {
      const dims = target ? Math.round(p.width * target) + " × " + Math.round(p.height * target) : "";
      if (p.dimensions.textContent !== (dims || p.dimensions.title)) p.dimensions.textContent = dims || p.dimensions.title;
    }
    path.textContent = (output?.name ? output.name + (subfolder ? "/Upscale" : "") + " · " : "") + "PNG" + (target ? " ×" + target.toLocaleString(document.documentElement.lang || undefined) : "");
    if (!info) { start.disabled = install.disabled = true; remove.hidden = true; return; }
    if (selectedDir !== info.dir) torchGpu.checked = !!(info.cuda?.gpu && info.torchGpu?.ready && localStorage.getItem("typer.upscale.torchGpu") === "1");
    if (!info.cuda?.gpu) torchGpu.checked = false;
    torchLabel.hidden = !isTorch() || !info.cuda?.gpu;
    torchName.textContent = T("Use CUDA") + " · " + (info.cuda?.gpu || "");
    const base = core();
    for (const update of torchInstalls) update();
    forget.hidden = !selected;
    pack.textContent = isTorch() ? "PyTorch + Spandrel" + (torchGpu.checked ? " · CUDA" : "") :
      selected ? "ONNX Runtime · WebGPU / CPU" : "MangaJaNai V1  +  IllustrationJaNai V3";
    folder.textContent = folder.title = info.dir;
    const extra = info.cuda;
    const rt = extra?.trt;
    if (selectedDir !== info.dir) {
      selectedDir = info.dir;
      fallback = "";
      trt.checked = !!(rt?.ready && localStorage.getItem("typer.upscale.trt") === "1");
      cuda.checked = !!(extra?.gpu && extra.ready && localStorage.getItem("typer.upscale.cuda") === "1");
    }
    cudaBox.hidden = !!selected || (!extra?.gpu && !extra?.present);
    cudaLabel.hidden = !extra?.gpu;
    if (!extra?.gpu) cuda.checked = false;
    cudaRemove.hidden = !extra?.present;
    if (!rt?.available) trt.checked = false;
    trtBox.hidden = !rt?.present && !(cuda.checked && rt?.available);
    trtLabel.hidden = trtNote.hidden = !cuda.checked || !rt?.available;
    trtRemove.hidden = !rt?.present;
    // Each archive is removed before the next component is installed.
    const installed = info.used + (info.torch?.used || 0) + (info.torchGpu?.used || 0);
    const modelSize = installed - base.used + Math.max(base.size, base.used);
    const disk = installed + (extra?.used || 0) + (rt?.used || 0);
    const cudaSize = !selected && cuda.checked ? extra.size : extra?.used || 0;
    const finalSize = modelSize + cudaSize + (wantsTrt() ? rt.size + rt.cache : rt?.used || 0);
    const cudaPeak = modelSize + (extra?.peak || 0) + (rt?.used || 0);
    const trtPeak = modelSize + cudaSize + (rt?.peak || 0);
    const peak = Math.max(base.peak + disk - base.used, needsCuda() ? cudaPeak : 0, needsTrt() ? trtPeak : 0);
    const full = base.available === false || peak > disk + info.free;
    if (base.available === false) pack.textContent += " · " + T("Unavailable on this computer");
    function describe(node, part, name, available, required) {
      node.textContent = [
        !available && name,
        available && !part.ready && T("Download") + " " + size(part.download),
        T("On disk") + " " + size(part.used) + (part.ready || !available ? "" : " → " + size(part.size)),
        available && !part.ready && T("During installation") + " ≈ " + size(part.peak),
        part.cache != null && T("Engine cache") + " " + size(part.cache) + " (≈ " + size(40e6) + " / " + T("Model") + ")",
      ].filter(Boolean).join("   ·   ");
      node.classList.toggle("up-error", available && !part.ready && required > disk + info.free);
    }
    if (extra) {
      cudaName.textContent = T("Use CUDA") + " · " + extra.gpu;
      describe(cudaSizes, extra, "CUDA", extra.gpu, cudaPeak);
    }
    if (rt) describe(trtSizes, rt, "TensorRT", !trtLabel.hidden, trtPeak);
    sizes.textContent = [
      T("On disk") + " " + size(disk) + (disk < finalSize ? " → " + size(finalSize) : ""),
      (!base.ready || needsCuda() || needsTrt()) && T("During installation") + " ≈ " + size(peak),
      T("Available space") + " " + size(info.free),
    ].filter(Boolean).join("   ·   ");
    sizes.classList.toggle("up-error", full);
    const ready = base.ready && !needsCuda() && !needsTrt();
    install.hidden = ready || base.available === false;
    const remaining = base.download + (needsCuda() ? extra.download : 0) + (needsTrt() ? rt.download : 0);
    install.textContent = remaining ? T("Download") + (isTorch() ? " ≈ " : " · ") + size(remaining) : T("Install");
    remove.hidden = isTorch() ? !base.used : !!selected || !info.used;
    install.disabled = full;
    start.disabled = full || !pending().length;
    start.textContent = (ready ? "" : T(remaining ? "Download" : "Install") + " + ") + T("Upscale");
  }
  async function work(fn) {
    if (controller) return;
    controller = new AbortController();
    progress.removeAttribute("value");
    stop.disabled = false;
    message.textContent = "";
    render();
    try { await fn(); }
    catch (e) {
      if (!controller.signal.aborted && e.name !== "AbortError") message.textContent = e.message || String(e);
    } finally {
      if (controller.signal.aborted) {
        message.textContent = "";
        for (const p of pending()) if (!p.state.classList.contains("up-error")) p.state.textContent = p.label;
      }
      if (useCuda || useTorch) api.stopCuda();
      useTorch = useCuda = useTrt = false;
      worker?.terminate();
      if (worker && info && core().ready) info = await api.status().catch(() => info);
      worker = controller = null;
      render();
      dlg.focus();
    }
  }
  async function download() {
    installing = true;
    try {
      if (!core().ready) info = isTorch() ? await api.installTorch(torchGpu.checked) : selected ? await api.installRuntime() : await api.install();
      controller.signal.throwIfAborted();
      if (needsCuda()) info = await api.installCuda();
      controller.signal.throwIfAborted();
      if (needsTrt()) info = await api.installTrt();
    } finally {
      installing = false;
      info = await api.status();
      controller.signal.throwIfAborted();
    }
    message.textContent = T("Downloaded");
  }
  function call(data, onTile) {
    const { signal } = controller;
    signal.throwIfAborted();
    worker ||= new Worker("upscale-worker.js");
    return new Promise((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      const finish = (error, value) => {
        signal.removeEventListener("abort", cancel);
        if (error) reject(Error(error));
        else resolve(value);
      };
      worker.onerror = e => finish(e.message || "Worker");
      worker.onmessage = ({ data }) => {
        if (data.tile && (useCuda || useTorch)) {
          const target = worker;
          api.cudaTile(data.tile).then(bytes => {
            if (!signal.aborted) target.postMessage({ cudaReply: true, bytes }, [bytes.buffer]);
          }).catch(error => {
            if (!signal.aborted) target.postMessage({ cudaReply: true, error: error.message });
          });
        } else if (data.done) onTile(data);
        else finish(data.error, data.value);
      };
      worker.postMessage(data, [data.model, data.runtime, data.wasm].filter(Boolean).map(bytes => bytes.buffer));
    });
  }
  async function add(files) {
    files = files.filter(supported).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length) { message.textContent = T("No images found."); return; }
    for (const [index, file] of files.entries()) {
      controller.signal.throwIfAborted();
      const line = el(list, "div", "", "up-page");
      const name = el(line, "b", file.name);
      name.title = file.name;
      const dimensions = el(line, "span");
      const state = el(line, "span");
      const page = { file, state, dimensions };
      button(line, "×", () => {
        pages.splice(pages.indexOf(page), 1);
        line.remove();
        estimate();
        render();
      }).title = T("Remove");
      pages.push(page);
      render();
      try {
        Object.assign(page, await call({ file, scan: true }));
        dimensions.textContent = dimensions.title = page.width + " × " + page.height;
        labelPage(page);
      } catch (e) {
        if (controller.signal.aborted) { pages.pop(); line.remove(); throw e; }
        failure(page, e);
      }
      progress.value = (index + 1) / files.length;
    }
    estimate();
  }
  function estimate() {
    const queue = pending();
    if (!queue.length) { message.textContent = ""; return; }
    const ms = queue.every(rate) && queue.reduce((n, p) => n + p.work * rate(p), 0);
    message.textContent = T("Estimated time") + (ms ? " ≈ " + duration(ms) : " · " + T("After the first tile"));
  }
  function failure(page, error) {
    page.state.classList.add("up-error");
    page.state.textContent = page.state.title = "⚠ " + error.message;
  }
  function kind(page) { return page.key === "color" ? "color" : "mono"; }
  function rateKey(page) {
    if (selected) return "typer.upscale.msPerPixel." + selected.id + (isTorch() && torchGpu.checked ? ".cuda" : "");
    const backend = fallback ? (fallback === "CUDA" ? "cuda." : "") : wantsTrt() ? "trt." : cuda.checked ? "cuda." : "";
    return "typer.upscale.msPerPixel." + backend + kind(page);
  }
  function rate(page) { return Number(localStorage.getItem(rateKey(page))) || 0; }

  async function save(dir, file, blob) {
    const base = file.name.replace(/\.[^.]+$/, "") + " ×" + outputFactor();
    let name = base + ".png";
    for (let n = 2; ; n++) {
      try { await dir.getFileHandle(name); }
      catch (e) { if (e.name === "NotFoundError") break; throw e; }
      name = base + " (" + n + ").png";
    }
    controller.signal.throwIfAborted();
    const handle = await dir.getFileHandle(name, { create: true });
    try {
      const stream = await handle.createWritable();
      await blob.stream().pipeTo(stream, { signal: controller.signal });
    } catch (e) {
      await dir.removeEntry(name).catch(() => {});
      throw e;
    }
    return name;
  }
  async function run() {
    if (!output) await chooseOutput();
    const dir = subfolder ? await output.getDirectoryHandle("Upscale", { create: true }) : output;
    controller.signal.throwIfAborted();
    if (!core().ready || needsCuda() || needsTrt()) await download();
    useTorch = isTorch();
    useCuda = !selected && cuda.checked && info.cuda?.ready;
    useTrt = useCuda && wantsTrt() && info.cuda.trt?.ready;
    fallback = "";
    render();
    const queue = pending();
    // Reuse one loaded network across a mixed chapter. Preserve the order
    // of colliding output names so numbered copies remain predictable.
    const stems = queue.map(p => p.file.name.replace(/\.[^.]+$/, "").toLowerCase());
    if (!selected && new Set(stems).size === queue.length) {
      const keys = [...new Set(queue.map(p => p.key))];
      queue.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
    }
    const total = queue.reduce((n, page) => n + page.work, 0);
    const left = { mono: 0, color: 0 };
    for (const page of queue) left[kind(page)] += page.work;
    const rates = { mono: 0, color: 0 };
    for (const page of queue) rates[kind(page)] = rate(page);
    const started = performance.now();
    let current, completed = 0, failed = 0;
    progress.value = 0;
    message.textContent = T("Upscale") + " · " + queue[0].file.name;
    let initialized = false;
    async function prepare(key) {
      if (current === key) return;
      current = null;
      if (useTorch) {
        const metadata = await api.loadTorch(key, torchGpu.checked);
        await call({ native: metadata });
        factor = metadata.scale;
      } else if (useCuda) {
        if (useTrt) await api.loadTrt(key);
        else await api.loadCuda(key);
        await call({ cuda: true });
      } else {
        if (!initialized) {
          await call({ runtime: await api.read("runtime"), wasm: await api.read("wasm") });
          initialized = true;
        }
        if (selected) {
          const metadata = await call({ model: await api.readModel(selected.id), imported: true });
          factor = metadata.scale;
        } else await call({ model: await api.read(key) });
      }
      if (selected) {
        localStorage.setItem("typer.upscale.scale." + selected.id, String(factor));
        render();
      }
      current = key;
    }
    if (selected) {
      message.textContent = selected.name;
      try { await prepare(selected.id); }
      catch (error) {
        controller.signal.throwIfAborted();
        console.warn(error);
        throw Error(T("Cannot load this model. Check the file and its format.") + " · " + selected.name);
      }
    }
    for (const page of queue) {
      controller.signal.throwIfAborted();
      page.state.classList.remove("up-error");
      page.state.scrollIntoView({ block: "nearest" });
      message.textContent = page.file.name;
      try {
        let begin;
        const type = kind(page);
        const onTile = ({ done, count, device }) => {
          const perTile = page.work / count;
          const processed = done * perTile;
          progress.value = (completed + processed) / total;
          const now = performance.now();
          const elapsed = now - begin;
          // The first tile also compiles GPU shaders. Prefer steady timings from the second on.
          if (done === 1) begin = now;
          if (done > 1 || !rates[type]) rates[type] = elapsed / (perTile * Math.max(1, done - 1));
          const remaining = Object.keys(left).reduce((sum, k) =>
            sum + (left[k] - (k === type ? processed : 0)) * (rates[k] || rates[type]), 0);
          page.state.textContent = (useTrt ? "TensorRT" : device) + " · " + Math.round(100 * done / count) + "%";
          message.textContent = page.file.name + " · " + T("Time remaining") + " ≈ " + duration(remaining);
        };
        const processPage = async () => {
          loadingModel = page.label;
          await prepare(selected?.id || page.key);
          begin = performance.now();
          return call({ file: page.file, target: outputFactor(), mono: !selected && page.key !== "color" }, onTile);
        };
        let blob;
        for (;;) {
          try { blob = await processPage(); break; }
          catch (error) {
            controller.signal.throwIfAborted();
            if (!useCuda) throw error;
            console.warn(useTrt ? "TensorRT" : "CUDA", error);
            api.stopCuda();
            useCuda = useTrt;
            useTrt = false;
            fallback = useCuda ? "CUDA" : "WebGPU / CPU";
            current = null;
            rates.mono = rates.color = 0;
            message.textContent = (useCuda ? "TensorRT" : "CUDA") + " → " + fallback;
          }
        }
        try { localStorage.setItem(rateKey(page), String(rates[type])); } catch {}
        page.saved = await save(dir, page.file, blob);
        page.state.textContent = page.state.title = "✓ " + page.saved;
      } catch (e) {
        controller.signal.throwIfAborted();
        failed++;
        failure(page, e);
      }
      left[kind(page)] -= page.work;
      completed += page.work;
    }
    message.textContent = (fallback ? (wantsTrt() ? "TensorRT" : "CUDA") + " → " + fallback + " · " : "") + T("Done") + " · " + (queue.length - failed) + "/" + queue.length + " · " + duration(performance.now() - started);
  }
  dlg.oncancel = e => { if (controller) { e.preventDefault(); stop.click(); } };
  dlg.onclose = () => { off(); dlg.remove(); };
  dlg.onkeydown = e => {
    e.stopPropagation();
    if (e.key === "Enter" && !controller && e.target === dlg) { e.preventDefault(); start.click(); }
  };
  dlg.tabIndex = -1;
  dlg.showModal();
  dlg.focus();
  work(async () => { info = await api.status(); });
};
