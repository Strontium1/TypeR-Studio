// Exercise the renderer API with a browser worker transport and native bridge stand-in.
// No downloads, GPU or Electron process. The packaged tests exercise the real engines.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { setImmediate: tick } = require("node:timers/promises");
const script = fs.readFileSync(path.join(__dirname, "../../web/generative.js"), "utf8");
const lama = "lama-manga";
const flux = "flux2-klein-4b";

function workspace(localAI) {
  const window = new EventTarget();
  window.TypeRDesktop = { localAI };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../web/lama-files.js"), "utf8"), { self: window });
  const workers = [];
  let respond = (data, worker) => worker.reply({ id: data.id, device: "wasm", done: true, image: data.image });
  class Worker {
    constructor() { workers.push(this); this.terminated = false; this.messages = []; }
    postMessage(data) { this.messages.push(data.task || "fill"); queueMicrotask(() => respond(data, this)); }
    reply(data) { this.onmessage?.({ data }); }
    terminate() { this.terminated = true; }
  }
  const cache = { match: async () => ({ headers: { get: () => null } }) };
  const timers = new Map();
  let now = 0;
  const canvas = {
    width: 16, height: 16,
    getContext: () => ({ drawImage() {}, fillRect() {}, putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }) }),
    toBlob: (cb) => cb(new Blob(["png"])),
  };
  vm.runInNewContext(script, {
    window, Worker, CustomEvent, DOMException, AbortController, Blob, caches: { open: async () => cache },
    document: { createElement: () => ({ ...canvas }) }, createImageBitmap: async () => ({ width: 16, height: 16, close() {} }),
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  });
  const gen = window.TypeRGenerative;
  return {
    gen, workers, cache, window,
    onMessage(fn) { respond = fn; },
    advance(ms) {
      now += ms;
      for (const [fn, at] of timers) if (at <= now) { timers.delete(fn); fn(); }
    },
    fill(model = lama, signal) {
      return gen.generate({ settings: { ...gen.load(), service: "local", models: { local: model } }, signal, canvas });
    },
  };
}

test("manual LaMa load warms once, survives a break and unloads without deleting the cache", async () => {
  const { gen, workers, advance, fill } = workspace();
  assert.equal(workers.length, 0);
  await Promise.all([gen.localLoad(lama), gen.localLoad(lama)]);
  assert.equal(gen.localState().model, lama);
  assert.equal(gen.localState().device, "wasm");
  assert.equal(gen.localState().phase, "ready");
  advance(45 * 60 * 1000);
  await fill();
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].messages, ["load", "fill"]);
  await gen.localUnload(lama);
  assert.equal(gen.localState().model, null);
  assert.equal(workers[0].terminated, true);
  assert.deepEqual(workers[0].messages, ["load", "fill", "release"]);
  assert.equal((await gen.localModelStatus(lama)).installed, true);
  await fill();
  assert.deepEqual(workers[1].messages, ["fill"], "a cold Generate uses the requested fill to warm up");
});

test("keep an aborted tile busy until it finishes and protect waiting jobs from Remove", async () => {
  const { gen, onMessage, fill, workers } = workspace();
  let finish;
  onMessage(({ id, image }, worker) => {
    finish = () => worker.reply({ id, image, device: "webgpu" });
  });
  const controller = new AbortController();
  const job = fill(lama, controller.signal);
  await tick();
  controller.abort();
  assert.equal(gen.localState().busy, true);
  await assert.rejects(gen.localUnload(lama), /busy/);
  gen.localQueue(1);
  finish();
  await assert.rejects(job, { name: "AbortError" });
  assert.equal(gen.localState().busy, true);
  assert.equal(workers[0].terminated, false);
  await assert.rejects(gen.localRemove(lama), /busy/);
  gen.localQueue(0);
  assert.equal(gen.localState().busy, false);
});

test("crash, lost device, late responses and clean retry", async () => {
  const { gen, workers, fill, onMessage, advance } = workspace();
  onMessage(() => {});
  const load = gen.localLoad(lama);
  await tick();
  advance(200000);
  await assert.rejects(load, /timed out/);
  assert.equal(gen.localState().failedModel, lama);
  assert.equal(gen.localState().model, null);
  onMessage(({ id, image }, worker) => worker.reply({ id, image, device: "webgpu" }));
  await fill();
  workers[0].onerror({ message: "stale error" });
  assert.equal(gen.localState().device, "webgpu");
  workers[1].reply({ lost: "lost GPU" });
  assert.equal(gen.localState().error, "lost GPU");
  assert.equal(gen.localState().model, null);
  await gen.localLoad(lama);
  assert.equal(gen.localState().phase, "ready");
  await gen.localRemove(lama);
  assert.equal(workers[2].terminated, true);
  assert.deepEqual(workers[3].messages, ["remove"]);
});

test("a second click and a fill during model initialization share one session", async () => {
  const { gen, workers, fill, onMessage } = workspace();
  let ready;
  onMessage(({ id, image, task }, worker) => {
    const done = () => worker.reply({ id, image, device: "webgpu" });
    if (task === "load") ready = done;
    else done();
  });
  const load = gen.localLoad(lama);
  const job = fill();
  await tick();
  assert.equal(gen.localState().phase, "loading");
  assert.equal(gen.localLoad(lama), load);
  ready();
  await Promise.all([job, load]);
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].messages, ["load", "fill"]);
});

function native() {
  let listener;
  let current = { phase: "idle", model: null, revision: 0 };
  const calls = [];
  const models = { [flux]: { installed: true }, "flux3-klein": { installed: true } };
  const emit = (state) => {
    current = { revision: current.revision + 1, ...state };
    listener(current);
    return { ok: true, value: current };
  };
  const ready = (model) => emit({ phase: "ready", model, device: "Vulkan0" });
  const bridge = {
    onProgress() {}, onState(fn) { listener = fn; },
    status: async () => ({ available: true, memory: true, models, runtime: current }),
    load: async (id, model) => { calls.push("load " + model); return ready(model); },
    unload: async (id, model) => { calls.push("unload " + model); return emit({ phase: "idle", model: null }); },
    generate: async (id, req) => { calls.push("fill " + req.model); ready(req.model); return { ok: true, value: new Uint8Array() }; },
  };
  return { bridge, calls, emit, models, late: (state) => listener(state) };
}

test("LaMa, FLUX, LaMa keep FIFO order and never overlap even for three simultaneous fills", async () => {
  const { bridge, calls, late } = native();
  const { gen, onMessage, fill, workers } = workspace(bridge);
  onMessage(({ id, task, image }, worker) => {
    calls.push((task || "fill") + " " + lama);
    worker.reply({ id, image, device: "webgpu" });
  });
  await Promise.all([fill(lama), fill(flux), fill(lama)]);
  assert.deepEqual(calls, ["fill " + lama, "release " + lama, "fill " + flux, "unload " + flux, "fill " + lama]);
  assert.equal(workers.length, 2);
  assert.equal(workers[0].terminated, true);
  assert.equal(workers[1].terminated, false);
  late({ revision: 1, model: flux, phase: "ready" });
  assert.equal(gen.localState().model, lama);
});

test("check files before switching, retain the loaded model on failed download and block on failed shutdown", async () => {
  const { bridge, models, calls } = native();
  const { gen, workers, fill } = workspace(bridge);
  await gen.localLoad(lama);
  models[flux].installed = false;
  bridge.install = async () => ({ ok: false, kind: "download", message: "offline" });
  await assert.rejects(fill(flux), /offline/);
  assert.equal(gen.localState().model, lama);
  assert.equal(workers[0].terminated, false);
  models[flux].installed = true;
  await gen.localLoad(flux);
  assert.equal(workers[0].terminated, true);
  assert.equal(gen.localState().device, "Vulkan0");
  await gen.localLoad(flux);
  assert.deepEqual(calls, ["load " + flux]);
  bridge.unload = async () => ({ ok: false, message: "did not stop" });
  await assert.rejects(gen.localLoad(lama), /did not stop/);
  assert.equal(workers.length, 1);
  assert.equal(gen.localState().model, flux);
  assert.equal(gen.localState().phase, "error");
});

test("a reconnected renderer sees the surviving engine and its unexpected exit", async () => {
  const { bridge, emit } = native();
  const original = bridge.status;
  bridge.status = async () => ({ ...await original(), runtime: { model: flux, phase: "ready", device: "CPU", revision: 2 } });
  const { gen } = workspace(bridge);
  await tick();
  assert.equal(gen.localState().model, flux);
  assert.equal(gen.localState().device, "CPU");
  emit({ phase: "error", failedModel: flux, model: null, error: "server gone", revision: 3 });
  assert.equal(gen.localState().model, null);
  assert.equal(gen.localState().error, "server gone");
});

test("all LaMa files must be present before replacing the working model", async () => {
  const { bridge, calls } = native();
  const { cache, gen, fill, onMessage } = workspace(bridge);
  await gen.localLoad(flux);
  cache.match = async url => url.endsWith(".wasm") ? undefined : { headers: { get: () => null } };
  assert.equal((await gen.localModelStatus(lama)).installed, false);
  await assert.rejects(gen.localLoad(lama), /Download/);
  onMessage(({ id }, worker) => worker.reply({ id, error: { kind: "download", message: "offline" } }));
  await assert.rejects(fill(lama), /offline/);
  assert.deepEqual(calls, ["load " + flux]);
  assert.equal(gen.localState().model, flux);
  cache.match = async () => ({ headers: { get: () => "100" } });
  assert.equal((await gen.localModelStatus(lama)).installed, false);
});

test("a native rejection before startup does not leave a phantom model", async () => {
  const { bridge } = native();
  const { gen } = workspace(bridge);
  bridge.load = async () => ({ ok: false, message: "Files disappeared" });
  await assert.rejects(gen.localLoad(flux), /disappeared/);
  assert.equal(gen.localState().model, null);
  assert.equal(gen.localState().failedModel, flux);
  assert.equal(gen.localState().phase, "error");
  await gen.localLoad(lama);
  assert.equal(gen.localState().phase, "ready");
});

test("reopening during a native job blocks switching until the original request settles", async () => {
  const { bridge, emit, calls } = native();
  const { gen, fill, workers } = workspace(bridge);
  await tick();
  emit({ phase: "ready", model: flux, device: "Vulkan0", busy: true });
  assert.equal(gen.localState().busy, true);
  await assert.rejects(gen.localUnload(flux), /busy/);
  await assert.rejects(gen.localRemove(flux), /busy/);
  const queued = fill(lama);
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(workers.length, 0);
  emit({ phase: "ready", model: flux, busy: false });
  await queued;
  assert.equal(gen.localState().model, lama);
  assert.equal(gen.localState().busy, false);
});

test("cancelling a waiting job and closing the editor clear outstanding LaMa work", async () => {
  const { window, gen, fill, onMessage, workers } = workspace();
  onMessage(() => {});
  const controller = new AbortController();
  const active = fill();
  const next = fill(lama, controller.signal);
  await tick();
  controller.abort();
  assert.equal(workers.length, 1);
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(workers[0].terminated, true);
  await assert.rejects(active);
  await assert.rejects(next, { name: "AbortError" });
  await assert.rejects(gen.localLoad(lama), { name: "AbortError" });
  assert.equal(gen.localState().busy, false);
  assert.equal(workers.length, 1);
});

test("a server busy notification cannot reverse a pending unload", async () => {
  const { bridge, emit } = native();
  const { gen, window } = workspace(bridge);
  await gen.localLoad(flux);
  const trace = [];
  window.addEventListener("typer-local-model", ({ detail }) => {
    if (trace.at(-1) !== detail.phase) trace.push(detail.phase);
  });
  bridge.unload = async () => {
    emit({ phase: "ready", model: flux, busy: true });
    emit({ phase: "unloading", model: flux, busy: true });
    return emit({ phase: "idle", model: null, busy: false });
  };
  await gen.localUnload(flux);
  assert.deepEqual(trace, ["ready", "unloading", "idle"]);
});

test("the completed native call settles busy state even when IPC events are late", async () => {
  const { bridge, emit, late } = native();
  const { gen, fill } = workspace(bridge);
  await gen.localLoad(flux);
  const stale = { model: flux, phase: "ready", revision: 3, busy: true, device: "Vulkan0" };
  bridge.generate = async () => {
    emit(stale);
    return { ok: true, value: new Uint8Array(), runtime: { ...stale, revision: 4, busy: false } };
  };
  await fill(flux);
  late(stale);
  assert.equal(gen.localState().busy, false);
  bridge.unload = async () => {
    const during = { model: null, phase: "idle", revision: 6, busy: true };
    emit(during);
    return { ok: true, value: during, runtime: { ...during, revision: 7, busy: false } };
  };
  await gen.localUnload(flux);
  assert.equal(gen.localState().model, null);
  assert.equal(gen.localState().busy, false);
  late({ model: null, phase: "idle", revision: 6, busy: true });
  await gen.localLoad(lama);
  assert.equal(gen.localState().model, lama);
});
