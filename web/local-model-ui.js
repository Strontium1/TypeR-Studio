// One view of the live engine for the status bar, Settings and selection toolbar.
// Browsing this popup is independent of the provider used by Generate.
"use strict";
window.TypeRLocalModelUI = ({ Gen, T, fill, sizeText, cantRunText, toast, resizeBar }) => {
  const status = document.getElementById("status-local");
  const list = Gen.SERVICES.local.models;
  const names = new Map(list);
  const files = new Map();
  const renders = new WeakMap();
  const watching = new WeakSet();
  let lastSaved = Gen.load().models.local;
  let lastChoice = lastSaved;
  const el = (tag, name, text) => {
    const node = document.createElement(tag);
    if (name) node.className = name;
    if (text) node.textContent = text;
    return node;
  };
  const statusText = (state) => {
    const model = names.get(state.model || state.failedModel);
    if (state.phase === "loading") return fill(T("Loading {model}…"), { model });
    if (state.phase === "unloading") return fill(T("Unloading {model}…"), { model });
    if (state.phase === "error" && model) return fill(T("{model} failed"), { model });
    return model || T("No model loaded");
  };
  const details = (state) => {
    const label = statusText(state);
    if (state.phase === "error") return [label, state.error].filter(Boolean).join(" · ");
    if (!state.model) return label;
    const device = { webgpu: "GPU (WebGPU)", wasm: "CPU (WASM)" }[state.device] || state.device || T("Device unknown");
    const activity = state.phase === "ready" ? (state.generating ? T("Generating…") : T("Loaded")) : "";
    return [label, device, activity].filter(Boolean).join(" · ");
  };
  // File checks are asynchronous. Discard older answers after a download or removal.
  const check = (model) => {
    const read = Gen.localModelStatus(model).catch(() => null);
    const entry = { info: files.get(model)?.info };
    files.set(model, entry);
    read.then((info) => {
      if (files.get(model) !== entry) return;
      entry.info = info;
      refreshControls();
    });
  };
  const refreshControls = () => {
    document.querySelectorAll(".local-model").forEach((row) => renders.get(row)?.());
  };
  const failure = (error) => {
    if (error.name !== "AbortError") toast(error.kind === "download" ? T("The download failed: check the connection and try again.") : error.message, true);
  };
  const control = (model, where) => {
    const settings = where === "settings";
    const toolbar = where === "toolbar";
    const row = el("div", "local-model local-model--" + where);
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", T("Local model") + " · " + names.get(model));
    const action = el("button", "btn btn--small local-model__action");
    const text = el("span", "local-model__detail");
    const remove = el("button", "btn btn--small", T("Remove"));
    const progress = el("progress");
    action.type = remove.type = "button";
    if (!toolbar) {
      progress.setAttribute("aria-label", T("Downloading…"));
      row.append(text, progress);
    }
    row.append(action);
    if (settings) row.append(remove);
    const render = () => {
      const state = Gen.localState();
      const same = state.model === model;
      const here = files.get(model)?.info;
      const job = Gen.localDownloading(model);
      const loading = same && state.phase === "loading";
      const unloading = same && state.phase === "unloading";
      const changing = !!state.operation || ["loading", "unloading"].includes(state.phase);
      const busy = state.busy || changing;
      const blocked = busy && !job;
      const active = state.failedModel === model && state.error;
      const previous = action.textContent;
      let hint = "";
      progress.hidden = !job;
      remove.hidden = !here?.installed || !!job;
      remove.disabled = busy || !!job;
      action.disabled = blocked;
      if (job) {
        if (!watching.has(job)) {
          watching.add(job);
          job.listeners.add(refreshControls);
          job.promise.then(() => job.listeners.delete(refreshControls), () => job.listeners.delete(refreshControls));
        }
        const part = job.total ? job.loaded / job.total : 0;
        progress.value = part;
        hint = job.total ? fill(T("Downloading… {percent} % of {size}"), { percent: Math.floor(part * 100), size: sizeText(job.total) }) : T("Downloading…");
        action.textContent = job.cancellable ? T("Cancel") : T("Downloading…");
        action.disabled = !job.cancellable;
      } else if (same) {
        hint = details(state);
        action.textContent = loading ? T("Loading…") : unloading ? T("Unloading…") : T("Unload Model");
      } else if (here?.available) {
        hint = here.installed ? fill(T("Downloaded on this device · {size}"), { size: sizeText(here.size) })
          : fill(T("Not downloaded yet · {size}"), { size: sizeText(here.download || here.size) });
        action.textContent = here.installed ? T("Load Model") : T("Download");
      } else {
        hint = here ? cantRunText(here, names.get(model)) : "";
        action.textContent = here === undefined ? "…" : T("Unavailable on this computer");
        action.disabled = true;
      }
      if (active && !job) hint = active;
      if (state.busy && !job && !loading && !unloading) hint = T("Wait for queued fills to finish.");
      text.textContent = hint;
      row.title = hint;
      row.classList.toggle("is-error", !!active);
      if (toolbar && previous !== action.textContent && row.isConnected) resizeBar();
    };
    action.addEventListener("click", async () => {
      const job = Gen.localDownloading(model);
      const state = Gen.localState();
      lastChoice = model;
      try {
        if (job) job.stop();
        else if (state.model === model) await Gen.localUnload(model);
        else if (files.get(model)?.info?.installed) await Gen.localLoad(model);
        else await Gen.localInstall(model).promise;
      } catch (error) {
        failure(error);
        check(model);
      }
    });
    remove.addEventListener("click", () => Gen.localRemove(model).catch(failure));
    row.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") event.stopPropagation();
    });
    renders.set(row, render);
    check(model);
    render();
    return row;
  };

  // Position these above the anchor outside the clipped document status strip.
  const popup = el("div", "local-popup");
  popup.id = "local-model-popup";
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", T("Local model"));
  const picker = el("select");
  picker.setAttribute("aria-label", T("Local model"));
  for (const [id, name] of list) picker.add(new Option(name, id));
  const heading = el("label", "local-popup__label", T("Local model"));
  heading.append(picker);
  const tip = el("div", "local-tip");
  tip.id = "local-model-tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = popup.hidden = true;
  document.body.append(tip, popup);
  const position = () => {
    const node = !popup.hidden ? popup : tip;
    if (node.hidden) return;
    const anchor = status.getBoundingClientRect();
    node.style.left = Math.max(6, Math.min(anchor.left, window.innerWidth - node.offsetWidth - 6)) + "px";
    node.style.bottom = Math.max(6, window.innerHeight - anchor.top + 5) + "px";
  };
  const refresh = () => {
    const state = Gen.localState();
    if (status.dataset.phase !== state.phase) {
      if (state.phase === "error" && state.failedModel) check(state.failedModel);
      if (state.phase === "ready" && !files.get(state.model)?.info?.installed) check(state.model);
    }
    status.dataset.phase = state.phase;
    status.textContent = statusText(state);
    tip.textContent = details(state);
    status.setAttribute("aria-label", T("Local model") + " · " + status.textContent);
    refreshControls();
    position();
  };
  const showTip = () => {
    if (!popup.hidden) return;
    tip.hidden = false;
    position();
  };
  const hideTip = () => { tip.hidden = true; };
  const hide = () => {
    popup.hidden = true;
    popup.replaceChildren();
    status.setAttribute("aria-expanded", "false");
  };
  const choose = () => {
    const next = control(picker.value, "popup");
    if (heading.isConnected) heading.nextElementSibling.replaceWith(next);
    else popup.append(heading, next);
    position();
  };
  picker.addEventListener("change", () => {
    lastChoice = picker.value;
    choose();
  });
  status.addEventListener("mouseenter", showTip);
  status.addEventListener("mouseleave", hideTip);
  status.addEventListener("focus", showTip);
  status.addEventListener("blur", hideTip);
  status.addEventListener("click", () => {
    hideTip();
    if (!popup.hidden) return hide();
    const state = Gen.localState();
    const saved = Gen.load().models.local;
    if (saved !== lastSaved) lastChoice = lastSaved = saved;
    picker.value = state.model || state.failedModel || (names.has(lastChoice) ? lastChoice : list[0][0]);
    popup.hidden = false;
    status.setAttribute("aria-expanded", "true");
    choose();
    picker.focus();
  });
  const outside = (event) => {
    if (!popup.hidden && !popup.contains(event.target) && !status.contains(event.target)) hide();
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside);
  const keys = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      hide();
      status.focus();
      hideTip();
    }
    event.stopPropagation();
  };
  popup.addEventListener("keydown", keys);
  status.addEventListener("keydown", (event) => {
    if (["Escape", "Enter", " "].includes(event.key)) keys(event);
  });
  window.addEventListener("resize", position);
  window.addEventListener("typer-local-model", refresh);
  window.addEventListener("typer-local-files", (event) => check(event.detail));
  status.hidden = false;
  refresh();
  return { control };
};
