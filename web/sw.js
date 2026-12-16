// Keeps a copy of the app so that it opens without a connection, and asks the server about
// every file first, so that a page never mixes files of two versions from the browser's
// cache (Cloudflare tells browsers to keep them for 4 hours). Nothing to build or to bump:
// a new version of a file is simply what the server answers. Your documents aren't here,
// they stay in session.js's own storage.

"use strict";

const CACHE = "typer-web-1";
// A slow connection gets the copied page after this long, and the answer goes in the copy for next time
const WAIT = 1500;
const CORE = ["./", "app.css", "shell.js", "keyclick.js", "fonts.js", "font-fixer.js", "font-fixer.css", "font-fixer-worker.js", "vendor/font-codec.js", "cjk.js", "fontfinder.js", "kit.js", "inpaint.js", "outline.js", "textwarp.js", "photoshop.js", "psd.js", "atn.js", "asl.js", "indesign.js", "psd-worker.js", "align-worker.js", "lama-worker.js", "onnx-worker.js", "textmask-worker.js", "upscale.js", "upscale.css", "upscale-worker.js", "session.js", "session-worker.js", "recent.js", "workspace.js", "generative.js", "textmask.js", "whats-new.js", "whats-new.json", "whats-new/highlights.json", "feedback.js", "stats.js", "onboarding.js", "flow.js", "flow-worker.js", "tiff.js", "tiff-worker.js", "vendor/utif.js", "across.js", "harmonize.js", "app.js", "actions.js", "styles.js", "library.js", "swatches.js", "brush-engine.js", "csp.js", "csp-worker.js", "vendor/pako_inflate.min.js", "sfx.js", "retouch.js", "patch-tool.js", "patch-blend.js", "reshape.js", "reshape-tool.js", "perspective.js", "perspective-tool.js", "pen.js", "quick-select.js", "quick-select-worker.js", "tool-guide.js", "sfx-guide.js", "perspective-guide.js", "sfx.css", "guide.js", "guide.css", "hyphenation.js", "breaks.js", "breaks-guide.js", "flow-guide.js", "script-sync.js", "bridge.js", "manifest.webmanifest", "../i18n.js", "panel/index.html"];
const PANEL_SKIP = /^(assets\/typer-basics-page\.png|modern\.modal-(studio-promo|update|uxp-migration|whats-new)\.|modern\.text-shaper-patterns\.)/;

const keyOf = (url) => {
  const { origin, pathname } = new URL(url, self.location.href);
  return origin + pathname;
};
const sameVersion = (a, b) => {
  const tag = (response) => response.headers.get("etag") || response.headers.get("last-modified");
  return Boolean(tag(a)) && tag(a) === tag(b);
};
const keep = async (cache, key, response) => {
  try {
    const held = await cache.match(key);
    if (!held || !sameVersion(held, response)) await cache.put(key, response.clone());
  } catch (error) {
    // Storage full: the app goes on, it only opens with what's already kept
  }
};
const fetchToKeep = async (cache, url) => {
  const response = await fetch(url, { cache: "no-cache", credentials: "same-origin" });
  if (response.ok) await keep(cache, keyOf(url), response);
  return response;
};
const keepAll = async (urls) => {
  const cache = await caches.open(CACHE);
  const missing = [];
  for (const url of urls) {
    if (!(await cache.match(keyOf(url)))) missing.push(url);
  }
  await Promise.all(missing.map((url) => fetchToKeep(cache, url).catch(() => null)));
};

// The panel's parts have changing names: sync-panel.sh writes their list
const panelFiles = async () => {
  try {
    const cache = await caches.open(CACHE);
    const manifest = "panel/files.json";
    const held = await cache.match(keyOf(manifest));
    const response = await fetch(manifest, { cache: "no-cache" });
    if (!response.ok) throw new Error("Panel manifest unavailable");
    const list = await response.clone().json();
    if (!Array.isArray(list) || !list.length) throw new Error("Invalid panel manifest");
    // An open tab or a cached loader can still need the preceding release.
    const previous = held ? await held.json().catch(() => []) : [];
    await keep(cache, keyOf(manifest), response);
    return {
      all: list.concat(previous).map((name) => `panel/${name}`),
      eager: list.filter((name) => !PANEL_SKIP.test(name)).map((name) => `panel/${name}`),
    };
  } catch (error) {
    return { all: [], eager: [] };
  }
};

// Remove old hashed panel chunks from the cache once a newer files.json replaces them
const prunePanel = async (all) => {
  if (!all.length) return;
  try {
    const cache = await caches.open(CACHE);
    const keepKeys = new Set(all.map(keyOf));
    const keys = await cache.keys();
    await Promise.all(keys
      .filter((req) => /\/web\/panel\/modern\..*\.[0-9a-f]{12}\.(index\.js|css)$/.test(req.url) && !keepKeys.has(keyOf(req.url)))
      .map((req) => cache.delete(req)));
  } catch (error) {}
};

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const panel = await panelFiles();
    await keepAll(CORE.concat(panel.eager));
    await prunePanel(panel.all);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("typer-web-") && name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

// Only what the app itself uses: the rest of the site goes on without this worker
const isOurs = (url) => url.origin === self.location.origin && /^\/(web\/|assets\/|images\/|i18n\.js$)/.test(url.pathname) && !url.pathname.startsWith("/web/sw.js");

self.addEventListener("message", (event) => {
  if (!event.data || !Array.isArray(event.data.keep)) return;
  const urls = event.data.keep.filter((item) => {
    try {
      return isOurs(new URL(item));
    } catch (error) {
      return false;
    }
  });
  // A new panel can ship without a new worker. Cache its lazy editors while online.
  event.waitUntil(Promise.all([keepAll(urls), panelFiles().then((panel) => keepAll(panel.eager))]));
});

// The pages whose own load came from the copy, after WAIT: their files come from it too. A page
// takes all its files from one place, never app.js new and photoshop.js old.
const fromCopy = new Set();

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || request.headers.has("range") || !isOurs(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const held = await cache.match(keyOf(url.href));
    const asked = fetchToKeep(cache, url.href);
    event.waitUntil(asked.catch(() => null));
    if (!held) return asked;
    // A file gone from the server (an old part of the panel a page still asks for) stays usable
    const answer = asked.then((response) => (response.ok ? response : held)).catch(() => held);
    if (request.mode !== "navigate") return fromCopy.has(event.clientId) ? held : answer;
    const page = await Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve(held), WAIT))]);
    if (page === held && event.resultingClientId) {
      if (fromCopy.size >= 64) fromCopy.delete(fromCopy.values().next().value);
      fromCopy.add(event.resultingClientId);
    }
    return page;
  })());
});
