// Generative Fill: the selection, with what surrounds it, goes to an image model and comes back
// drawn again, by default without its text. Google's own API serves Gemini's image models (Nano
// Banana); fal.ai serves the same and others. Each person uses their own key: it stays in this
// browser (or the app) and goes only to the service it belongs to.
(function () {
  "use strict";

  const STORE = "typer.web.generative";
  const adobe = window.TypeRDesktop && window.TypeRDesktop.firefly;
  let adobeState = { connected: false, connecting: false };
  let adobeBalance = { status: "signedout" };
  let balanceRequest = 0;
  let balancePending = null;
  const showAdobeBalance = value => {
    adobeBalance = value;
    window.dispatchEvent(new CustomEvent("typer-firefly-credits", { detail: value }));
    return value;
  };
  const adobeCredits = (force = false) => {
    if (!adobeState.connected || !adobe?.credits) return Promise.resolve(adobeBalance);
    if (!force && balancePending) return balancePending;
    if (!force && adobeBalance.status === "ready" && Date.now() - adobeBalance.updatedAt < 60000) return Promise.resolve(adobeBalance);
    const request = ++balanceRequest;
    showAdobeBalance({ status: "loading" });
    const pending = Promise.resolve().then(() => adobe.credits()).catch(() => ({ status: "unavailable" })).then(value => {
      if (request !== balanceRequest || !adobeState.connected) return adobeBalance;
      return showAdobeBalance(value || { status: "unavailable" });
    }).finally(() => { if (balancePending === pending) balancePending = null; });
    balancePending = pending;
    return pending;
  };
  const setAdobeState = (state) => {
    const wasConnected = adobeState.connected;
    adobeState = state || { connected: false, connecting: false };
    if (!adobeState.connected) {
      balanceRequest++;
      balancePending = null;
      showAdobeBalance({ status: "signedout" });
    }
    window.dispatchEvent(new CustomEvent("typer-firefly-state", { detail: adobeState }));
    if (!wasConnected && adobeState.connected) void adobeCredits();
    return adobeState;
  };
  const adobeStatus = async () => setAdobeState(adobe ? await adobe.status() : null);
  const adobeConnect = async () => {
    const result = adobe && await adobe.connect();
    await adobeStatus();
    return result;
  };
  const adobeDisconnect = async () => setAdobeState(adobe ? await adobe.disconnect() : null);
  if (adobe) {
    adobe.onState(setAdobeState);
    adobeStatus().catch(() => {});
  }

  // The Gemini app with the person's Google account (desktop app): the images come out of the
  // Google AI Pro or Ultra plan they already pay for, without an API key
  const geminiApp = window.TypeRDesktop && window.TypeRDesktop.gemini;
  let geminiState = { connected: false, connecting: false };
  const setGeminiState = (state) => {
    geminiState = state || { connected: false, connecting: false };
    window.dispatchEvent(new CustomEvent("typer-gemini-state", { detail: geminiState }));
    return geminiState;
  };
  const geminiStatus = async () => setGeminiState(geminiApp ? await geminiApp.status() : null);
  const geminiConnect = async () => {
    const result = geminiApp && await geminiApp.connect();
    await geminiStatus();
    return result;
  };
  const geminiDisconnect = async () => setGeminiState(geminiApp ? await geminiApp.disconnect() : null);
  // What is left of the plan's limits: credits for the current 5 hours and for the week. Asked
  // again when a minute old, or after a picture.
  let geminiBalance = { status: "signedout" };
  let geminiPending = null;
  const geminiUsage = (force = false) => {
    if (!geminiState.connected || !geminiApp?.usage) return Promise.resolve(geminiBalance);
    if (geminiPending) return geminiPending;
    if (!force && geminiBalance.status === "ready" && Date.now() - geminiBalance.updatedAt < 60000) return Promise.resolve(geminiBalance);
    const pending = Promise.resolve().then(() => geminiApp.usage()).catch(() => ({ status: "unavailable" })).then((value) => {
      geminiBalance = value || { status: "unavailable" };
      window.dispatchEvent(new CustomEvent("typer-gemini-usage", { detail: geminiBalance }));
      return geminiBalance;
    }).finally(() => { geminiPending = null; });
    geminiPending = pending;
    return pending;
  };
  // What a picture costs of those credits, per model: learnt from each picture made (the credits
  // before and after it), from what one cost on a Google AI Pro account on 2026-12-10 until then
  const STORE_GEMINI_COSTS = "typer.web.gemini-costs";
  const GEMINI_COSTS = { "nano-banana": 27, "nano-banana-pro": 58 };
  const geminiCost = (model) => {
    try {
      const learnt = JSON.parse(window.localStorage.getItem(STORE_GEMINI_COSTS) || "{}")[model];
      if (Number.isFinite(learnt) && learnt > 0) return learnt;
    } catch (error) {
      // Nothing learnt yet
    }
    return GEMINI_COSTS[model] || 0;
  };
  const learnGeminiCost = (model, before, after) => {
    const spent = (one, two) => one && two && one.resetAt === two.resetAt ? one.remaining - two.remaining : NaN;
    const cost = Number.isFinite(spent(before.hours, after.hours)) ? spent(before.hours, after.hours) : spent(before.week, after.week);
    // Other use of Gemini at the same time shows as a cost out of proportion: not kept
    if (!Number.isFinite(cost) || cost < 3 || cost > 20 * (GEMINI_COSTS[model] || 50)) return;
    try {
      const costs = JSON.parse(window.localStorage.getItem(STORE_GEMINI_COSTS) || "{}");
      costs[model] = Math.round(Number.isFinite(costs[model]) ? (costs[model] * 3 + cost) / 4 : cost);
      window.localStorage.setItem(STORE_GEMINI_COSTS, JSON.stringify(costs));
    } catch (error) {
      // Kept for this time only
    }
  };
  if (geminiApp) {
    geminiApp.onState(setGeminiState);
    geminiStatus().catch(() => {});
  }
  // Which account service a choice is, if one: they connect instead of taking a key
  const accountState = (service) => service === "adobe" ? adobeState : service === "gemini" ? geminiState : null;
  window.addEventListener("typer-gemini-state", () => {
    if (geminiState.connected) void geminiUsage();
    else {
      geminiBalance = { status: "signedout" };
      window.dispatchEvent(new CustomEvent("typer-gemini-usage", { detail: geminiBalance }));
    }
  });

  // What an empty prompt asks: a page cleaned for lettering, the art behind the letters redrawn.
  // It names the sound effects drawn by hand, however large, with their white outline: without
  // it, Nano Banana 2 and Pro kept a big letter over a crowd as if it were a sign, and Nano
  // Banana 2.1 left the ghost of the letters in a balloon
  const DEFAULT_PROMPT = "Remove all lettering from this comic image: the text in speech balloons and captions, and every hand-drawn sound effect, however large, including Japanese, Korean or Chinese characters drawn with a white outline over the art. Keep every speech balloon, its outline and tail, and every panel border where they are, just empty. Where a letter covered artwork, screentone or a background, redraw what was behind it so it continues what is around it, with the same screentone dots, line art, colours and paper white. Change nothing else: same framing, scale and tones.";
  // The models that redraw only a mask (Ideogram, GPT Image) hear what to paint there, not what to
  // erase: told to keep the balloons empty, GPT Image drew an empty balloon over a sound effect
  const MASK_PROMPT = "Fill the selected area so it continues seamlessly what surrounds it: the comic's artwork, its screentone dots, lines, colours and paper white, or the empty inside of a speech balloon. No text, no letters, no sound effect, and nothing new: no balloon, box, panel or object that isn't already around it.";
  // FLUX on this computer redraws only the selection: it has to hear that the characters drawn
  // over the art are text too, or it keeps a big katakana sound effect as part of the drawing
  const FLUX_PROMPT = "Remove all the text from this manga image: every word, letter and sound effect, including Japanese, Korean and Chinese characters and the large hand-drawn katakana sound effects. Redraw the artwork that was behind them so the line art, screentone and background continue naturally. Keep everything else exactly the same.";
  const KEEP_FRAMING = "Keep the framing, the scale and everything not mentioned exactly as it is.";
  const GEMINI_EDIT = "Edit the attached image and send back the edited image, at the same size and framing. ";
  const GEMINI_DEFAULT_PROMPT = "Remove all text and sound effects (SFX) from this manga page, including outlined lettering.\n\nReconstruct the underlying artwork seamlessly, preserving the original linework, screentones, textures and colors.\n\nKeep all speech bubbles, panel borders, dimensions and framing unchanged. Do not alter anything else.";

  const SERVICES = {
    // Nano Banana 2.1 first, the model asked when none was chosen: on screentone it was the only
    // one to remove every sound effect tried and keep the dots sharp (Nano Banana 2 and Pro left a
    // big letter in place and banded a starry sky)
    google: {
      name: "Google Gemini",
      keyUrl: "https://aistudio.google.com/apikey",
      models: [
        ["gemini-nano-banana-2.1", "Nano Banana 2.1"],
        ["gemini-3.1-flash-image", "Nano Banana 2"],
        ["gemini-3-pro-image", "Nano Banana Pro"],
        ["gemini-3.1-flash-lite-image", "Nano Banana 2 Lite"],
        ["gemini-2.5-flash-image", "Nano Banana"],
      ],
    },
    fal: {
      name: "fal.ai",
      keyUrl: "https://fal.ai/dashboard/keys",
      models: [
        ["google/nano-banana-2.1/edit", "Nano Banana 2.1"],
        ["fal-ai/nano-banana-2/edit", "Nano Banana 2"],
        ["fal-ai/nano-banana-pro/edit", "Nano Banana Pro"],
        ["fal-ai/flux-pro/kontext", "FLUX.1 Kontext [pro]"],
        ["ideogram/v4.5/edit", "Ideogram 4.5 Edit"],
      ],
    },
    // No key and no bill: the model runs in this browser (lama-worker.js)
    // In the desktop app, FLUX too: the app runs it outside the browser (desktop/src/local-ai.js)
    local: {
      name: "On this device",
      local: true,
      models: [["lama-manga", "LaMa Manga"]].concat(window.TypeRDesktop && window.TypeRDesktop.localAI ? [["flux2-klein-4b", "FLUX.2 Klein 4B"], ["flux3-klein", "FLUX 3 Klein"]] : []),
    },
  };
  // What the local models draw: a square of this many pixels, nothing else
  if (adobe) SERVICES.adobe = { name: "Adobe Firefly", account: true, models: [
    ["firefly-image-5", "Firefly Image 5"],
    ["firefly-fill", "Firefly Fill & Expand"],
    ["gpt-image-2", "GPT Image 2"],
    ["gpt-image-2.5-flare", "GPT Image 2.5 Flare"],
    ["gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst"],
    ["gpt-image-2.6-flare", "GPT Image 2.6 Flare"],
    ["gpt-image-2.6-sunburst", "GPT Image 2.6 Sunburst"],
    ["gemini-nano-banana-2.1", "Gemini Nano Banana 2.1"],
    ["gemini-3.1-flash-image", "Gemini 3.1 (Nano Banana 2)"],
    ["gemini-3-pro-image", "Gemini 3.0 (Nano Banana Pro)"],
  ] };
  // The Gemini app draws with the model behind the chat's mode: Fast with Nano Banana, Pro with
  // Nano Banana Pro (the plan's limits of each apply)
  if (geminiApp) SERVICES.gemini = { name: "Gemini app", account: true, models: [
    ["nano-banana", "Nano Banana"],
    ["nano-banana-pro", "Nano Banana Pro"],
  ] };
  const LOCAL_SIZE = 512;
  // LaMa Manga's download, in bytes: its three files, as lama-worker.js fetches them
  const LAMA_SIZE = 234e6;
  const isLocal = (service) => Boolean(SERVICES[service] && SERVICES[service].local);
  const desktopAI = (window.TypeRDesktop && window.TypeRDesktop.localAI) || null;
  const isFlux = (model) => /^flux/.test(model);

  // What a picture costs, in US dollars, as the services listed it on 2026-11-05. Google bills
  // tokens: its rates per million (in, text and thinking out, image out) give the cost of each
  // answer from the tokens it counts; `sizes` is the picture's usual cost. fal.ai bills a flat
  // price per picture, read live from its pricing API when the key allows (`scale` multiplies it
  // by resolution); Nano Banana 2.1 is billed there by tokens too, so `sizes` stays an estimate.
  const PRICES = {
    "google:gemini-3.1-flash-image": { tokens: [0.5, 3, 60], sizes: { "0.5K": 0.045, "1K": 0.067, "2K": 0.101, "4K": 0.151 } },
    "google:gemini-nano-banana-2.1": { tokens: [1.5, 7.5, 30], sizes: { "1K": 0.0336, "2K": 0.0504, "4K": 0.113 } },
    "google:gemini-3-pro-image": { tokens: [2, 12, 120], sizes: { "1K": 0.134, "2K": 0.134, "4K": 0.24 } },
    "google:gemini-3.1-flash-lite-image": { tokens: [0.25, 1.5, 30], image: 0.0336 },
    "google:gemini-2.5-flash-image": { tokens: [0.3, 2.5, 30], image: 0.039 },
    "fal:fal-ai/nano-banana-2/edit": { image: 0.08, scale: { "0.5K": 0.75, "2K": 1.5, "4K": 2 } },
    "fal:google/nano-banana-2.1/edit": { sizes: { "1K": 0.044, "2K": 0.063, "4K": 0.138 } },
    "fal:fal-ai/nano-banana-pro/edit": { image: 0.15, scale: { "4K": 2 } },
    "fal:fal-ai/flux-pro/kontext": { image: 0.04 },
    // Ideogram's price follows the quality asked, not the size
    "fal:ideogram/v4.5/edit": { qualities: [["very_low", 0.008], ["low", 0.03], ["medium", 0.06], ["high", 0.22]], quality: "medium" },
  };
  const STORE_PRICES = "typer.web.generative.prices";
  const STORE_SPENT = "typer.web.generative.spent";
  // fal.ai's live prices: { [endpoint]: { price, unit, at } }
  const livePrices = (() => {
    try {
      return JSON.parse(window.localStorage.getItem(STORE_PRICES)) || {};
    } catch (error) {
      return {};
    }
  })();

  const load = () => {
    const out = { service: "google", keys: {}, models: {}, custom: {}, quality: {}, matchTones: true, alignResult: true, oneGeneration: true, oneGenerationPrompt: "" };
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORE)) || {};
      if (SERVICES[saved.service]) out.service = saved.service;
      // The inside brought to the page's brightness: on unless turned off
      if (saved.matchTones === false) out.matchTones = false;
      if (saved.alignResult === false) out.alignResult = false;
      if (saved.oneGeneration === false) out.oneGeneration = false;
      if (typeof saved.oneGenerationPrompt === "string") out.oneGenerationPrompt = saved.oneGenerationPrompt.trim();
      Object.keys(SERVICES).forEach((name) => {
        if (saved.keys && typeof saved.keys[name] === "string") out.keys[name] = saved.keys[name];
        if (saved.models && typeof saved.models[name] === "string" && saved.models[name]) out.models[name] = saved.models[name];
        if (saved.quality && typeof saved.quality === "object") Object.keys(saved.quality).forEach((model) => { if (typeof saved.quality[model] === "string") out.quality[model] = saved.quality[model]; });
        out.custom[name] = saved.custom && Array.isArray(saved.custom[name]) ? saved.custom[name].filter((slug) => typeof slug === "string" && slugOf(name, slug) === slug) : [];
      });
    } catch (error) {
      console.warn("TypeR web: could not read the Generative Fill settings", error);
    }
    return out;
  };
  const save = (value) => {
    try {
      window.localStorage.setItem(STORE, JSON.stringify(value));
      return true;
    } catch (error) {
      console.warn("TypeR web: could not keep the Generative Fill settings", error);
      return false;
    }
  };
  // The service's models, then those added by their slug
  const modelsOf = (settings, service = settings.service) => SERVICES[service].models.concat(((settings.custom && settings.custom[service]) || []).map((slug) => [slug, slug]));
  const modelOf = (settings, service = settings.service) => {
    const wanted = settings.models?.[service];
    return wanted && modelsOf(settings, service).some(([id]) => id === wanted) ? wanted : SERVICES[service].models[0][0];
  };
  // A model as people find it: fal.ai's page address or its slug ("fal-ai/flux-pro/kontext"),
  // Google's id ("gemini-3-pro-image", or "models/…"). Null when it can't be one.
  const slugOf = (service, text) => {
    if (isLocal(service) || SERVICES[service]?.account) return null;
    let slug = String(text || "").trim();
    if (service === "fal") {
      slug = slug.replace(/^https?:\/\/(www\.)?fal\.ai\/models\//, "").replace(/^https?:\/\/(queue\.)?fal\.run\//, "").replace(/[?#].*$/, "").replace(/\/(api|playground|llms\.txt)\/?$/, "").replace(/^\/+|\/+$/g, "");
      return /^[\w.-]+(\/[\w.-]+)+$/.test(slug) ? slug : null;
    }
    slug = slug.replace(/^models\//, "").replace(/:generateContent$/, "");
    return /^[a-z0-9][\w.-]*$/i.test(slug) ? slug : null;
  };
  // The qualities a model offers, each with its price, or null
  const qualitiesOf = (service, model) => {
    const price = PRICES[`${service}:${model}`];
    return price && price.qualities ? price.qualities.slice() : null;
  };
  const qualityOf = (settings, service, model) => {
    const list = qualitiesOf(service, model);
    if (!list) return null;
    const wanted = settings.quality && settings.quality[model];
    return list.some(([value]) => value === wanted) ? wanted : PRICES[`${service}:${model}`].quality;
  };
  // What one picture costs, as the settings show it: { usd, large, unit, live } where `usd` is at
  // the size Generative Fill asks (2K for the models that take one, see photoshop.js) and `large`
  // the same, kept for the callers that set the two apart. Null when no price is known.
  const priceOf = (settings, service, model) => {
    if (isLocal(service)) return { usd: 0, large: 0, unit: "image", free: true };
    const price = PRICES[`${service}:${model}`];
    const live = service === "fal" ? livePrices[model] : null;
    if (price && price.qualities) {
      const quality = qualityOf(settings, service, model);
      const usd = price.qualities.find(([value]) => value === quality)[1];
      return { usd, large: usd, unit: "image" };
    }
    const sized = knowsSizes(model);
    if (price && price.sizes) {
      const usd = (sized && price.sizes["2K"]) || price.sizes["1K"];
      return { usd, large: usd, unit: "image" };
    }
    if (price && price.image) {
      const base = live && live.unit === "image" ? live.price : price.image;
      const usd = base * ((sized && price.scale && price.scale["2K"]) || 1);
      return { usd, large: usd, unit: "image", live: Boolean(live && live.unit === "image") };
    }
    if (live) return { usd: live.price, large: live.price, unit: live.unit, live: true };
    return null;
  };
  // What a picture just made cost: Google's from the tokens it counted, fal.ai's from its price.
  // `megapixels`: the picture's size, for the models billed by it.
  const costOf = (settings, service, model, { size, usage, megapixels } = {}) => {
    if (isLocal(service)) return null;
    const price = PRICES[`${service}:${model}`];
    if (service === "google" && price && usage && price.tokens) {
      const [input, text, image] = price.tokens;
      const pictures = (usage.candidatesTokensDetails || []).filter((one) => one.modality === "IMAGE").reduce((sum, one) => sum + (one.tokenCount || 0), 0);
      const words = Math.max(0, (usage.candidatesTokenCount || 0) - pictures) + (usage.thoughtsTokenCount || 0);
      if (pictures) return { usd: ((usage.promptTokenCount || 0) * input + words * text + pictures * image) / 1e6, counted: true };
    }
    const shown = priceOf(settings, service, model);
    if (!shown) return null;
    if (shown.unit === "image") {
      if (price && price.sizes) return { usd: price.sizes[size] || price.sizes["1K"], estimate: true };
      if (price && price.scale) {
        // The shown price is already at 2K for a model that takes a size: from its base again
        const base = shown.usd / ((knowsSizes(model) && price.scale["2K"]) || 1);
        return { usd: base * (price.scale[size] || 1) };
      }
      return { usd: shown.usd };
    }
    if (/megapixel/.test(shown.unit) && megapixels) return { usd: shown.usd * megapixels };
    return null;
  };
  // fal.ai's prices change: they're asked again once a day, for the models in the list, and only
  // once while the app is open (a key that may not read them isn't asked again and again)
  const asked = new Set();
  const refreshPrices = async (settings) => {
    const key = (settings.keys.fal || "").trim();
    if (!key) return false;
    const wanted = modelsOf(settings, "fal").map(([id]) => id).filter((id) => !asked.has(id) && (!livePrices[id] || Date.now() - livePrices[id].at > 864e5));
    if (!wanted.length) return false;
    wanted.forEach((id) => asked.add(id));
    try {
      const response = await fetch(`https://api.fal.ai/v1/models/pricing?endpoint_id=${wanted.map(encodeURIComponent).join(",")}`, { headers: { Authorization: `Key ${key}` } });
      if (!response.ok) return false;
      const answer = await response.json();
      (answer.prices || []).forEach((one) => {
        if (one && typeof one.endpoint_id === "string" && Number.isFinite(one.unit_price) && (!one.currency || one.currency === "USD")) {
          livePrices[one.endpoint_id] = { price: one.unit_price, unit: String(one.unit || "").toLowerCase().replace(/s$/, ""), at: Date.now() };
        }
      });
      window.localStorage.setItem(STORE_PRICES, JSON.stringify(livePrices));
      return true;
    } catch (error) {
      console.warn("TypeR web: fal.ai's prices could not be read", error);
      return false;
    }
  };
  // What Generative Fill has cost on this device, by the costs above
  const spent = () => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORE_SPENT));
      if (saved && Number.isFinite(saved.usd)) return { usd: saved.usd, count: saved.count || 0, since: saved.since || Date.now() };
    } catch (error) {
      // Counted again from nothing
    }
    return { usd: 0, count: 0, since: Date.now() };
  };
  const addSpent = (usd) => {
    const total = spent();
    total.usd += usd;
    total.count += 1;
    try {
      window.localStorage.setItem(STORE_SPENT, JSON.stringify(total));
    } catch (error) {
      // Only a tally
    }
    return total;
  };
  const resetSpent = () => {
    try {
      window.localStorage.removeItem(STORE_SPENT);
    } catch (error) {
      // Nothing kept anyway
    }
  };
  const ready = (settings) => accountState(settings.service) ? accountState(settings.service).connected : isLocal(settings.service) || Boolean((settings.keys[settings.service] || "").trim());
  // A local model takes no prompt: it redraws the selection from what surrounds it
  const takesPrompt = (settings) => !isLocal(settings.service) || isFlux(modelOf(settings));
  // The size a model draws at, when it's a fixed square: the area sent is chosen for it
  const fixedSize = (settings) => (isLocal(settings.service) && !isFlux(modelOf(settings)) ? LOCAL_SIZE : 0);
  // The local models draw in place, pixel for pixel: their picture needs no aligning. So do
  // Firefly Fill and GPT Image, which redraw only the mask: aligned anyway, GPT Image's picture
  // was moved off its place (seven areas: the join to the page 23 grey levels apart, 21 left as is)
  const drawsInPlace = (settings) => {
    if (isLocal(settings.service)) return true;
    const model = modelOf(settings);
    return settings.service === "adobe" && (model === "firefly-fill" || model.startsWith("gpt-image-"));
  };
  // FLUX on this computer: its time grows faster than the area, so the area goes no bigger than
  // this (a 600 × 900 area took 166 s on an M4, 560 × 560 about 55 s)
  const longestFor = (settings) => (isLocal(settings.service) && isFlux(modelOf(settings)) ? 768 : 0);
  // How much of the page around the selection a model sees, in percent of the selection's larger
  // side. FLUX less than the others: with 40, a sound effect's area (800 to 1,400 pixels) went to
  // it shrunk to 768 and its screentone came back grey; with 15 it fits nearly whole, and three
  // sound effects came back sharper and joined the page better, a fifth faster
  const contextFor = (settings) => (isLocal(settings.service) && isFlux(modelOf(settings)) ? 15 : 40);
  // The Gemini app draws about four megapixels at the very shape it is sent, and keeps the detail
  // of what it is sent: a page sent at 1,024 pixels came back 2.3 times further from it than the
  // same page sent at 2,048. So it gets the area as is, up to that many pixels, never grown to a
  // preset shape (which only adds page around the selection)
  const GEMINI_PIXELS = 2048 * 2048;
  // Keep the source grid for whole pages, including scans a little larger than the output.
  // Leave room for PNG overhead within the desktop bridge's 32 MiB upload limit.
  const GEMINI_PAGE_PIXELS = 7.5 * 1024 * 1024;
  const pixelsFor = (settings, wholePage = false) => (settings.service === "gemini" ? (wholePage ? GEMINI_PAGE_PIXELS : GEMINI_PIXELS) : 0);
  const shapesFor = (settings) => (settings.service === "gemini" ? null : ratiosFor(modelOf(settings)));

  // The shapes the models draw: the area sent grows to the nearest one, so nothing is squeezed
  const RATIOS = ["1:1", "4:5", "5:4", "3:4", "4:3", "2:3", "3:2", "9:16", "16:9", "21:9"];
  const LONG_RATIOS = ["1:4", "4:1", "1:8", "8:1"];
  const knowsLongRatios = (model) => /3\.1-flash|nano-banana-2/.test(model);
  // Models that draw at 1K, 2K or 4K; the others at about one megapixel
  const knowsSizes = (model) => /gemini-3|nano-banana-2|nano-banana-pro/.test(model) && !/lite/.test(model);
  // Local FLUX takes any multiple of 16: keeping its own shape avoids growing the crop to a preset
  // ratio and forcing extra downscaling against longestFor
  const ratiosFor = (model) => (isFlux(model) ? null : (model === "lama-manga" ? ["1:1"] : /kontext/.test(model) ? RATIOS.filter((r) => r !== "4:5" && r !== "5:4") : knowsLongRatios(model) ? RATIOS.concat(LONG_RATIOS) : RATIOS)
    .map((label) => {
      const [w, h] = label.split(":").map(Number);
      return { label, value: w / h };
    }));

  // `rate`: only too many requests at once, which passes on its own (`retry`: the seconds the
  // service asked to wait, 0 when it didn't say), not a quota or a balance used up
  class GenerativeError extends Error {
    constructor(kind, detail, rate, retry) {
      super(detail || kind);
      this.kind = kind;
      this.detail = detail || "";
      this.rate = Boolean(rate);
      this.retry = retry || 0;
    }
  }

  const base64Of = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  // PNG keeps line art and tone intact; a very big area goes as JPEG, which the services take faster
  const encode = async (canvas) => {
    let blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob || blob.size > 7e6) blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));
    if (!blob) throw new GenerativeError("other", "The picture could not be encoded.");
    return { mime: blob.type, data: await base64Of(blob) };
  };

  const kindOfStatus = (status) => (status === 401 || status === 403 ? "key" : status === 429 ? "quota" : status === 402 ? "quota" : "other");
  const readError = async (response) => {
    let detail = "";
    let raw = "";
    try {
      const text = await response.text();
      raw = text;
      try {
        const json = JSON.parse(text);
        const error = json.error || json;
        detail = (typeof error === "string" ? error : error.message || json.detail || "") || text;
        if (Array.isArray(detail)) detail = detail.map((one) => one.msg || JSON.stringify(one)).join("; ");
      } catch (error) {
        detail = text;
      }
    } catch (error) {
      detail = "";
    }
    detail = String(detail || response.statusText || response.status).slice(0, 300);
    let kind = kindOfStatus(response.status);
    if (/api key|API_KEY|unauthori[sz]ed|invalid key|credentials/i.test(detail)) kind = "key";
    else if (/quota|exhausted|balance|billing|rate limit|locked/i.test(detail)) kind = "quota";
    // Google says how long in its answer ("retryDelay": "34s"), others in Retry-After
    const said = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(raw);
    const retry = Math.ceil(Number(response.headers.get("retry-after")) || (said ? Number(said[1]) : 0));
    const rate = response.status === 429 && !/balance|billing|locked|per day|daily/i.test(detail);
    throw new GenerativeError(kind, detail, rate, retry);
  };
  const post = async (url, headers, body, signal) => {
    let response;
    try {
      response = await fetch(url, { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, headers), body: JSON.stringify(body), signal });
    } catch (error) {
      if (error && error.name === "AbortError") throw error;
      throw new GenerativeError("network", String((error && error.message) || error));
    }
    if (!response.ok) await readError(response);
    return response.json();
  };

  // The last picture of an answer, whatever its shape: Gemini's parts (inlineData or inline_data),
  // the Interactions API's blocks ({ type: "image", data }), skipping the model's thought pictures
  const pictureIn = (answer) => {
    let found = null;
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      const inline = node.inlineData || node.inline_data;
      if (inline && typeof inline.data === "string" && !node.thought) found = { mime: inline.mimeType || inline.mime_type || "image/png", data: inline.data };
      else if (node.type === "image" && typeof node.data === "string" && !node.thought) found = { mime: node.mime_type || node.mimeType || "image/png", data: node.data };
      Object.keys(node).forEach((key) => {
        if (key !== "inlineData" && key !== "inline_data" && key !== "data") walk(node[key]);
      });
    };
    walk(answer);
    return found;
  };
  // Why no picture came back: what the model said instead, or why it stopped
  const refusalOf = (answer) => {
    const feedback = answer && answer.promptFeedback;
    if (feedback && feedback.blockReason) return new GenerativeError("blocked", feedback.blockReason);
    const candidate = answer && answer.candidates && answer.candidates[0];
    const words = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (typeof node.text === "string" && !node.thought) words.push(node.text);
      Object.keys(node).forEach((key) => key !== "text" && walk(node[key]));
    };
    walk(candidate ? candidate.content : answer && (answer.steps || answer.outputs));
    const reason = candidate && candidate.finishReason;
    if (reason && /SAFETY|PROHIBITED|BLOCK|RECITATION/i.test(reason)) return new GenerativeError("blocked", words.join(" ").trim() || reason);
    return new GenerativeError("noimage", words.join(" ").trim().slice(0, 300) || reason || "");
  };

  const toBitmap = async (blob) => {
    try {
      return await createImageBitmap(blob);
    } catch (error) {
      throw new GenerativeError("other", "The picture that came back could not be read.");
    }
  };
  const bytesOf = (data) => {
    const raw = atob(data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  };

  const viaGoogle = async ({ key, model, prompt, image, ratio, size, signal }) => {
    const headers = { "x-goog-api-key": key };
    const root = "https://generativelanguage.googleapis.com/v1beta";
    const imageConfig = { aspectRatio: ratio };
    if (size && knowsSizes(model)) imageConfig.imageSize = size;
    const classic = () => post(`${root}/models/${encodeURIComponent(model)}:generateContent`, headers, {
      contents: [{ role: "user", parts: [{ text: prompt }, { inline_data: { mime_type: image.mime, data: image.data } }] }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig },
    }, signal);
    // The newest models may only answer Google's Interactions API
    const interactions = () => {
      const format = { type: "image", mime_type: "image/png", aspect_ratio: ratio };
      if (size && knowsSizes(model)) format.image_size = size;
      return post(`${root}/interactions`, headers, {
        model,
        input: [{ type: "text", text: prompt }, { type: "image", mime_type: image.mime, data: image.data }],
        response_format: format,
      }, signal);
    };
    let answer;
    try {
      answer = await classic();
    } catch (error) {
      if (!(error instanceof GenerativeError) || error.kind !== "other" || !/not found|not supported|unsupported|interactions/i.test(error.detail)) throw error;
      answer = await interactions();
    }
    const picture = pictureIn(answer);
    if (!picture) throw refusalOf(answer);
    return { picture: await toBitmap(new Blob([bytesOf(picture.data)], { type: picture.mime })), usage: answer.usageMetadata || null };
  };

  const viaFal = async ({ key, model, prompt, image, mask, quality, ratio, size, signal }) => {
    const url = `data:${image.mime};base64,${image.data}`;
    const body = { prompt, num_images: 1, output_format: "png", sync_mode: true };
    if (/^ideogram\//.test(model)) {
      // Ideogram edits only where its mask is black, and keeps the rest pixel for pixel
      body.image_url = url;
      if (mask) body.mask_url = `data:${mask.mime};base64,${mask.data}`;
      if (quality) body.quality = quality;
      delete body.output_format;
    } else if (/kontext/.test(model)) body.image_url = url;
    else if (/nano-banana|gemini/.test(model)) body.image_urls = [url];
    else {
      body.image_url = url;
      body.image_urls = [url];
    }
    if (/nano-banana|gemini|kontext/.test(model)) body.aspect_ratio = ratio;
    if (size && knowsSizes(model)) body.resolution = size;
    const endpoint = String(model).replace(/^https?:\/\/(queue\.)?fal\.run\//, "").replace(/^\/+/, "");
    const answer = await post(`https://fal.run/${endpoint}`, { Authorization: `Key ${key}` }, body, signal);
    const first = (answer.images && answer.images[0]) || answer.image;
    if (!first || !first.url) throw new GenerativeError(answer.has_nsfw_concepts && answer.has_nsfw_concepts[0] ? "blocked" : "noimage", answer.description || "");
    let blob;
    try {
      const response = await fetch(first.url, { signal });
      if (!response.ok) throw new Error(response.status);
      blob = await response.blob();
    } catch (error) {
      if (error && error.name === "AbortError") throw error;
      throw new GenerativeError("network", String((error && error.message) || error));
    }
    return { picture: await toBitmap(blob) };
  };

  // Models that take the selection as a mask, black where they draw
  const takesMask = (service, model) => service === "fal" && /^ideogram\//.test(model);

  // `canvas`: what is sent; resolves with the model's picture, as an ImageBitmap
  // `canvas`: what is sent; `mask`: the selection on it, black on white (for the models that take
  // one). Resolves with the model's picture, as an ImageBitmap; `onCost` hears what it cost.
  // The debug mode's run a picture is sent for, if any (see generative-debug.js): it hears the
  // model and the prompt sent, and how a failed generation ended
  const generate = async (request) => {
    const run = window.TypeRGenDebug ? window.TypeRGenDebug.runOf(request.canvas) : null;
    if (!run) return produce(request, null);
    run.facts({ service: SERVICES[request.settings.service].name, model: modelOf(request.settings) });
    try {
      return await produce(request, run);
    } catch (error) {
      run.end({ outcome: error && error.name === "AbortError" ? "cancelled" : "failed", message: (error && (error.detail || error.kind || error.message)) || "" });
      throw error;
    }
  };
  // What a model is asked: the words typed, then to keep the rest as it is; without words, the
  // usual request (`fallback`), or the debug mode's own
  const askedFor = (prompt, fallback, run, prefix = "") => {
    const words = String(prompt || "").trim();
    const own = run && !words ? run.options.prompt.trim() : "";
    const asked = own || words ? prefix + (own || `${words}\n\n${KEEP_FRAMING}`) : fallback;
    if (run) run.facts({ prompt: asked });
    return asked;
  };
  const produce = async ({ settings, prompt, wholePage, canvas, mask, ratio, size, signal, onCost, onProgress }, run) => {
    const service = settings.service;
    if (service === "adobe") {
      const model = modelOf(settings);
      const words = String(prompt || "").trim();
      if (model === "firefly-fill" && run) run.facts({ prompt: words });
      const asked = model !== "firefly-fill" ? askedFor(prompt, model.startsWith("gpt-image-") ? MASK_PROMPT : DEFAULT_PROMPT, run) : words;
      return viaAdobe({ model, canvas, mask, prompt: asked, size, signal });
    }
    if (service === "gemini") {
      // Only replace the automatic instruction. A prompt typed for one edit still wins.
      const fallback = wholePage ? settings.oneGenerationPrompt || GEMINI_DEFAULT_PROMPT : GEMINI_EDIT + DEFAULT_PROMPT;
      return viaGeminiApp({ model: modelOf(settings), canvas, prompt: askedFor(prompt, fallback, run, GEMINI_EDIT), signal });
    }
    if (isLocal(service)) {
      const model = modelOf(settings);
      const draw = () => isFlux(model)
        ? viaFlux({ model, canvas, mask, prompt: askedFor(prompt, FLUX_PROMPT, run), signal, onProgress })
        : viaLocal({ canvas, mask, signal, onProgress });
      return localFill(model, draw, signal, onProgress);
    }
    const key = (settings.keys[service] || "").trim();
    if (!key) throw new GenerativeError("nokey");
    const model = modelOf(settings);
    const asked = askedFor(prompt, takesMask(service, model) ? MASK_PROMPT : DEFAULT_PROMPT, run);
    const image = await encode(canvas);
    const masked = mask && takesMask(service, model) ? await encodeMask(mask) : null;
    const via = service === "fal" ? viaFal : viaGoogle;
    const quality = qualityOf(settings, service, model);
    const { picture, usage } = await via({ key, model, prompt: asked, image, mask: masked, quality, ratio, size, signal });
    const cost = costOf(settings, service, model, { size, usage, megapixels: (picture.width * picture.height) / 1e6 });
    if (cost) {
      addSpent(cost.usd);
      if (onCost) onCost(cost);
    }
    return picture;
  };
  // A mask needs both a part to draw and a part to keep, or Ideogram refuses it: without one
  // (a selection over the whole area), the model gets no mask and redraws everything
  const encodeMask = async (mask) => {
    const data = mask.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, mask.width, mask.height).data;
    let black = false;
    let white = false;
    for (let i = 0; i < data.length && !(black && white); i += 4) {
      if (data[i] < 128) black = true;
      else white = true;
    }
    if (!black || !white) return null;
    const blob = await new Promise((resolve) => mask.toBlob(resolve, "image/png"));
    return blob ? { mime: "image/png", data: await base64Of(blob) } : null;
  };

  /* ------------------------- on this device: LaMa Manga ------------------------- */

  const LAMA = "lama-manga";
  let worker = null;
  const fileWorkers = new Set();
  let nextId = 0;
  // The worker only processes one message at a time. A cancelled tile still owns the
  // session until its reply arrives. A release never deletes cached files.
  const createLamaWorker = (lost) => {
    const thread = new Worker("lama-worker.js");
    let request = null;
    let stopped = false;
    const finish = (error, answer) => {
      const job = request;
      request = null;
      if (!job) return;
      clearTimeout(job.timer);
      if (error) job.reject(error);
      else job.resolve(answer);
    };
    const terminate = () => {
      stopped = true;
      thread.terminate();
      finish(new GenerativeError("local", "Worker stopped."));
    };
    const fail = (message) => {
      if (stopped) return;
      const error = new GenerativeError("local", message);
      finish(error);
      terminate();
      lost?.(error);
    };
    thread.onmessage = ({ data }) => {
      if (stopped) return;
      if (data.lost) return fail(data.lost);
      if (!request || request.id !== data.id) return;
      if (data.progress) {
        // Leave slow downloads enough time. Bound session creation separately.
        if (data.progress.phase === "start") {
          clearTimeout(request.timer);
          request.timer = setTimeout(() => fail("LaMa Manga timed out."), 180000);
        }
        return request.onProgress?.(data.progress);
      }
      if (data.error) finish(new GenerativeError(data.error.kind === "download" ? "download" : "local", data.error.message));
      else finish(null, data);
    };
    thread.onerror = (event) => fail(event.message || "LaMa Manga stopped.");
    thread.onmessageerror = () => fail("LaMa Manga returned an unreadable response.");
    const ask = (message, onProgress) => new Promise((resolve, reject) => {
      if (stopped || request) throw new GenerativeError("local", "Worker unavailable.");
      const id = ++nextId;
      const downloading = message.task === "download" || (message.image && runtime.phase === "loading");
      const limit = message.task === "release" ? 5000 : downloading ? 15 * 60 * 1000 : 180000;
      const timer = setTimeout(() => fail("LaMa Manga timed out."), limit);
      request = { id, resolve, reject, onProgress, timer };
      try {
        thread.postMessage({ id, ...message }, message.image ? [message.image, message.mask] : []);
      } catch (error) {
        finish(error);
      }
    });
    return { ask, terminate };
  };
  // Only the inference worker lives across calls. File operations require no model.
  const askWorker = async (message, onProgress) => {
    const files = createLamaWorker();
    fileWorkers.add(files);
    try {
      return await files.ask(message, onProgress);
    } finally {
      fileWorkers.delete(files);
      files.terminate();
    }
  };
  // The area at the page's own size, drawn in squares of the model's size where the mask is.
  // Shrunk to one square, a screentone's dots became a grey blur and the area a grid of blotches
  // (an area of 800 to 1,400 pixels was drawn at 512). Each square keeps only what lies at least
  // LOCAL_MARGIN inside it, unless it reaches the area's edge; the rest is left to a next square,
  // which then sees what this one drew around it.
  const LOCAL_MARGIN = 64;
  const viaLocal = async ({ canvas, mask, signal, onProgress }) => {
    const N = LOCAL_SIZE;
    const W = canvas.width;
    const H = canvas.height;
    const page = document.createElement("canvas");
    page.width = W;
    page.height = H;
    const pctx = page.getContext("2d", { willReadFrequently: true });
    pctx.drawImage(canvas, 0, 0);
    const pixels = pctx.getImageData(0, 0, W, H);
    // What is under the black of the mask gets drawn. Any grey at its edge counts, so no stroke
    // of a letter stays half there.
    const todo = new Uint8Array(W * H);
    if (mask) {
      pctx.drawImage(mask, 0, 0, W, H);
      const m = pctx.getImageData(0, 0, W, H).data;
      for (let i = 0; i < todo.length; i++) todo[i] = m[i * 4] < 250 ? 1 : 0;
    } else todo.fill(1);
    let left = W;
    let top = H;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!todo[y * W + x]) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    // Where the squares start along one side: one if the side fits, else every N - 2 margins
    const starts = (from, to, size) => {
      if (size <= N) return [0];
      const out = [];
      for (let at = from - LOCAL_MARGIN; ; at += N - 2 * LOCAL_MARGIN) {
        const start = Math.max(0, Math.min(size - N, at));
        if (!out.includes(start)) out.push(start);
        if (at + N - LOCAL_MARGIN > to) break;
      }
      return out;
    };
    const tw = Math.min(N, W);
    const th = Math.min(N, H);
    for (const sy of right < 0 ? [] : starts(top, bottom, H)) {
      for (const sx of starts(left, right, W)) {
        // The square: the page there, white beyond a side shorter than the model's
        const image = new Uint8ClampedArray(N * N * 4).fill(255);
        const hole = new Uint8Array(N * N);
        let any = false;
        for (let j = 0; j < th; j++) {
          for (let i = 0; i < tw; i++) {
            const p = (sy + j) * W + sx + i;
            const q = j * N + i;
            image[q * 4] = pixels.data[p * 4];
            image[q * 4 + 1] = pixels.data[p * 4 + 1];
            image[q * 4 + 2] = pixels.data[p * 4 + 2];
            if (todo[p]) {
              hole[q] = 1;
              any = true;
            }
          }
        }
        if (!any) continue;
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        const answer = await worker.ask({ image: image.buffer, mask: hole.buffer }, onProgress);
        if (runtime.phase === "loading") publish("ready", LAMA, answer.device);
        signal?.throwIfAborted();
        console.info(`TypeR web: LaMa Manga drew in ${answer.ms} ms on ${answer.device === "webgpu" ? "the graphics card" : "the processor"}`);
        const drawn = new Uint8ClampedArray(answer.image);
        for (let j = 0; j < th; j++) {
          const inY = (j >= LOCAL_MARGIN || sy === 0) && (j < th - LOCAL_MARGIN || sy + th >= H);
          if (!inY) continue;
          for (let i = 0; i < tw; i++) {
            const p = (sy + j) * W + sx + i;
            if (!todo[p] || !((i >= LOCAL_MARGIN || sx === 0) && (i < tw - LOCAL_MARGIN || sx + tw >= W))) continue;
            const q = (j * N + i) * 4;
            pixels.data[p * 4] = drawn[q];
            pixels.data[p * 4 + 1] = drawn[q + 1];
            pixels.data[p * 4 + 2] = drawn[q + 2];
            todo[p] = 0;
          }
        }
      }
    }
    pctx.putImageData(pixels, 0, 0);
    return createImageBitmap(page);
  };
  // Whether the model is already on this device (its download done)
  const localReady = async () => {
    try {
      const manifest = window.TypeRLamaFiles;
      const cache = await caches.open(manifest.cache);
      const present = await Promise.all(Object.values(manifest.files).map(async (file) => {
        const hit = await cache.match(file.url);
        const length = hit?.headers.get("Content-Length");
        return !!hit && (!length || Number(length) === file.size);
      }));
      return present.every(Boolean);
    } catch (error) {
      return false;
    }
  };

  /* -------------------- on this computer: FLUX, in the desktop app -------------------- */

  const fluxJobs = new Map();
  const instance = Math.random().toString(36).slice(2);
  let fluxCount = 0;
  if (desktopAI) desktopAI.onProgress((progress) => {
    const listener = fluxJobs.get(progress.id);
    if (listener) listener(progress);
  });
  const pngOf = async (canvas) => {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new GenerativeError("other", "The picture could not be encoded.");
    return new Uint8Array(await blob.arrayBuffer());
  };
  // A call to the app, stopped by `signal`: what it answers, or the error it says
  const askApp = async (call, signal, onProgress) => {
    const id = `flux-${instance}-${++fluxCount}`;
    fluxJobs.set(id, onProgress || (() => {}));
    const stop = () => desktopAI.cancel(id);
    if (signal) signal.addEventListener("abort", stop, { once: true });
    try {
      const answer = await call(id);
      syncNative(answer?.runtime);
      if (answer && answer.ok) return answer.value;
      const kind = answer && answer.kind;
      if (kind === "cancelled" || (signal && signal.aborted)) throw new DOMException("Aborted", "AbortError");
      throw new GenerativeError(kind === "download" ? "download" : "local", (answer && answer.message) || "");
    } finally {
      fluxJobs.delete(id);
      if (signal) signal.removeEventListener("abort", stop);
    }
  };
  // What is still to download for the model in use, in bytes: 0 when it is here, or not a FLUX
  const localDownload = async (settings) => {
    const model = modelOf(settings);
    if (!desktopAI || !isLocal(settings.service) || !isFlux(model)) return 0;
    const now = await desktopAI.status();
    return now && now.models[model] && !now.models[model].installed ? now.models[model].download : 0;
  };
  const localStatus = () => (desktopAI ? desktopAI.status() : Promise.resolve(null));

  /* ---------------------- one local model for the workspace ---------------------- */

  let runtime = { phase: "idle", model: null, device: "", error: "" };
  let operations = Promise.resolve();
  let manual = null;
  let fills = 0;
  let queued = 0;
  let nativeBusy = false;
  let closing = false;
  const localState = () => ({
    ...runtime, busy: !!(fills || queued || nativeBusy), generating: !!(fills || (nativeBusy && !manual)),
    operation: manual?.action || "",
  });
  const notify = () => window.dispatchEvent(new CustomEvent("typer-local-model", { detail: localState() }));
  const publish = (phase, model = null, device = "", error = "", failedModel = null) => {
    runtime = { phase, model, device, error, failedModel };
    notify();
  };
  const localQueue = (count) => {
    if (queued === count) return;
    queued = count;
    notify();
  };
  const enqueue = (work) => {
    const run = operations.then(async () => {
      // A previous renderer can still own an in-flight native call after reload.
      while (nativeBusy && !closing) {
        await new Promise((done) => window.addEventListener("typer-local-model", done, { once: true }));
      }
      if (closing) throw new DOMException("Aborted", "AbortError");
      return work();
    });
    operations = run.catch(() => {});
    return run;
  };
  // Native updates carry an increasing revision. A delayed IPC reply cannot resurrect a
  // server that has already exited, or replace the next model after a switch.
  let nativeRevision = -1;
  const syncNative = (state) => {
    if (!state || state.revision <= nativeRevision) return;
    nativeRevision = state.revision;
    nativeBusy = !!state.busy;
    // The server first acknowledges a queued command with its previous phase.
    // Keep a local transition visible while we wait for the matching update.
    const starting = runtime.phase === "loading" && !state.model;
    const stopping = runtime.phase === "unloading" && state.model === runtime.model && state.phase === "ready";
    if (worker || (nativeBusy && (starting || stopping))) return notify();
    publish(state.phase, state.model, state.device, state.error, state.failedModel);
  };
  const connectNative = async () => {
    const status = await desktopAI.status();
    syncNative(status?.runtime);
    return status?.runtime;
  };
  if (desktopAI?.onState) {
    desktopAI.onState(syncNative);
    operations = connectNative().catch((error) => {
      publish("error", null, "", error.message);
      nativeRevision = -1;
    });
  }
  const releaseLocal = async () => {
    const { model, device } = runtime;
    if (!model) return;
    publish("unloading", model, device);
    if (worker) {
      const old = worker;
      worker = null;
      try {
        await old.ask({ task: "release" });
      } catch (error) {
        // The worker owns the session, so termination also releases a stuck session.
        console.warn("LaMa Manga release:", error.message);
      } finally {
        old.terminate();
      }
    } else if (isFlux(model)) {
      try {
        syncNative(await askApp((id) => desktopAI.unload(id, model)));
      } catch (error) {
        publish("error", model, device, error.message, model);
        throw error;
      }
    }
    publish("idle");
  };
  // A failed download must leave the previous model usable. Generate has already
  // obtained consent where required. Load Model only opens an installed model.
  const prepareFiles = async (model, automatic, signal, onProgress) => {
    const here = await localModelStatus(model);
    if (!here?.available) throw new GenerativeError("local", "Unavailable on this computer.");
    if (here.installed) return;
    const pending = localDownloading(model);
    if (!automatic && !pending) throw new GenerativeError("download", "Download the model first.");
    // A private browser can run LaMa without persistent cache storage. Fetch
    // directly in the inference worker when there's no previous model at risk.
    if (model === LAMA && !pending && !runtime.model) return;
    const job = pending || localInstall(model);
    if (onProgress) job.listeners.add(onProgress);
    const stop = () => { if (!pending && job.cancellable) job.stop(); };
    signal?.addEventListener("abort", stop, { once: true });
    try {
      if (signal?.aborted) stop();
      await job.promise;
      if (model === LAMA && runtime.model && !(await localReady())) throw new GenerativeError("download", "Could not cache LaMa Manga.");
    } finally {
      signal?.removeEventListener("abort", stop);
      job.listeners.delete(onProgress);
    }
  };
  const runLocal = async (model, fill, signal, onProgress) => {
    signal?.throwIfAborted();
    if (desktopAI?.onState && nativeRevision < 0) await connectNative();
    if (runtime.model !== model || runtime.phase !== "ready") {
      try {
        await prepareFiles(model, !!fill, signal, onProgress);
      } catch (error) {
        if (!runtime.model && error.name !== "AbortError") publish("error", null, "", error.message, model);
        throw error;
      }
      signal?.throwIfAborted();
      if (closing) throw new DOMException("Aborted", "AbortError");
      await releaseLocal();
      signal?.throwIfAborted();
      if (closing) throw new DOMException("Aborted", "AbortError");
      publish("loading", model);
    }
    try {
      if (isFlux(model)) {
        if (fill) {
          const result = await fill();
          if (runtime.phase === "loading") await connectNative();
          return result;
        }
        if (runtime.phase !== "ready") syncNative(await askApp((id) => desktopAI.load(id, model)));
      } else {
        if (!worker) {
          const current = createLamaWorker((error) => {
            if (worker !== current) return;
            worker = null;
            publish("error", null, "", error.message, model);
          });
          worker = current;
          if (!fill) {
            const answer = await current.ask({ task: "load" }, onProgress);
            publish("ready", model, answer.device);
          }
        }
        if (fill) {
          const result = await fill();
          // An empty mask didn't submit a tile.
          if (runtime.phase === "loading") await releaseLocal();
          return result;
        }
      }
      return localState();
    } catch (error) {
      if (isFlux(model)) {
        // Native cleanup may have failed. Keep ownership until the server is gone.
        const actual = await connectNative().catch(() => null);
        if (runtime.phase === "loading" || runtime.phase === "idle") {
          if (actual && !actual.model && error.name === "AbortError") publish("idle");
          else publish("error", actual ? actual.model : model, actual?.device, error.message, model);
        }
      } else if (error.name !== "AbortError" || runtime.phase === "loading") {
        worker?.terminate();
        worker = null;
        if (error.name === "AbortError") publish("idle");
        else publish("error", null, "", error.message, model);
      }
      throw error;
    }
  };
  const localFill = async (model, fill, signal, onProgress) => {
    fills++;
    notify();
    try {
      return await enqueue(() => runLocal(model, fill, signal, onProgress));
    } finally {
      fills--;
      notify();
    }
  };
  const manage = (model, action, work) => {
    if (manual?.model === model && manual.action === action) return manual.run;
    if (!SERVICES.local.models.some(([id]) => model === id)) return Promise.reject(new GenerativeError("local", "Unknown local model."));
    if (closing) return Promise.reject(new DOMException("Aborted", "AbortError"));
    if (nativeBusy || manual || fills || queued || (action === "remove" && downloads.has(model))) return Promise.reject(new GenerativeError("local", "Local model busy."));
    const run = enqueue(work).finally(() => {
      manual = null;
      notify();
    });
    manual = { model, action, run };
    notify();
    return run;
  };
  const localLoad = (model) => manage(model, "load", () => runLocal(model));
  const localUnload = (model) => manage(model, "unload", () => runtime.model === model && releaseLocal());
  // A model on this device as the settings show it: whether it runs here (`memory` false when the
  // computer has too little), whether it's downloaded, the room it takes and what is left to fetch
  const localModelStatus = async (model) => {
    if (!isFlux(model)) {
      const installed = await localReady();
      return { available: true, memory: true, installed, size: LAMA_SIZE, download: installed ? 0 : LAMA_SIZE };
    }
    const now = await localStatus();
    const here = now && now.models && now.models[model];
    return here ? { available: now.available, memory: now.memory, installed: here.installed, size: here.size, download: here.download } : null;
  };
  // The downloads under way, one per model, kept while the settings are closed and opened again:
  // { loaded, total, cancellable, stop(), promise, listeners }
  const downloads = new Map();
  const localDownloading = (model) => downloads.get(model) || null;
  const localInstall = (model) => {
    const under = downloads.get(model);
    if (under) return under;
    const stop = new AbortController();
    const job = { loaded: 0, total: 0, cancellable: isFlux(model), stop: () => stop.abort(), listeners: new Set() };
    const tell = (step) => {
      if (!step || step.phase !== "download") return;
      job.loaded = step.loaded;
      job.total = step.total;
      job.listeners.forEach((listener) => listener(step));
    };
    // LaMa Manga's download can't be stopped halfway: it's short, and its worker keeps it whole
    const run = isFlux(model)
      ? (desktopAI ? askApp((id) => desktopAI.install(id, model), stop.signal, tell) : Promise.reject(new GenerativeError("local", "FLUX runs only in the desktop app.")))
      : askWorker({ task: "download" }, tell);
    job.promise = run.finally(() => {
      downloads.delete(model);
      window.dispatchEvent(new CustomEvent("typer-local-files", { detail: model }));
      notify();
    });
    // Nobody may be left to hear how it ended (the settings closed): that's no error to report
    job.promise.catch(() => {});
    downloads.set(model, job);
    notify();
    return job;
  };
  const localRemove = (model) => manage(model, "remove", async () => {
    if (runtime.model === model) await releaseLocal();
    if (isFlux(model)) syncNative((await desktopAI.remove(model))?.runtime);
    else await askWorker({ task: "remove" });
    if (runtime.failedModel === model) publish("idle");
    window.dispatchEvent(new CustomEvent("typer-local-files", { detail: model }));
  });
  // pagehide happens only after the unsaved-work prompt has been accepted.
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    closing = true;
    downloads.forEach((job) => job.stop());
    fileWorkers.forEach((files) => files.terminate());
    worker?.terminate();
    worker = null;
    notify();
  });
  const viaFlux = async ({ model, canvas, mask, prompt, signal, onProgress }) => {
    if (!desktopAI) throw new GenerativeError("local", "FLUX runs only in the desktop app.");
    // At the model's sizes, in steps of 16 pixels: pad with edge pixels instead of stretching so
    // fine screentones aren't resampled twice, and crop the extra strip back off after generation
    const srcW = canvas.width;
    const srcH = canvas.height;
    const width = Math.max(64, Math.ceil(srcW / 16) * 16);
    const height = Math.max(64, Math.ceil(srcH / 16) * 16);
    const picture = document.createElement("canvas");
    picture.width = width;
    picture.height = height;
    const pctx = picture.getContext("2d");
    pctx.drawImage(canvas, 0, 0);
    if (width > srcW) pctx.drawImage(canvas, srcW - 1, 0, 1, srcH, srcW, 0, width - srcW, srcH);
    if (height > srcH) pctx.drawImage(picture, 0, srcH - 1, width, 1, 0, srcH, width, height - srcH);
    const holes = document.createElement("canvas");
    holes.width = width;
    holes.height = height;
    const hctx = holes.getContext("2d", { willReadFrequently: true });
    // Padded strip stays white here -> turned to 0 (black = keep) below
    hctx.fillStyle = "#fff";
    hctx.fillRect(0, 0, width, height);
    if (mask) hctx.drawImage(mask, 0, 0, srcW, srcH);
    else {
      hctx.fillStyle = "#000";
      hctx.fillRect(0, 0, srcW, srcH);
    }
    const shades = hctx.getImageData(0, 0, width, height);
    for (let i = 0; i < shades.data.length; i += 4) {
      const v = shades.data[i] < 250 ? 255 : 0;
      shades.data[i] = v;
      shades.data[i + 1] = v;
      shades.data[i + 2] = v;
      shades.data[i + 3] = 255;
    }
    hctx.putImageData(shades, 0, 0);
    const [image, holeBytes] = await Promise.all([pngOf(picture), pngOf(holes)]);
    const tell = onProgress || (() => {});
    signal?.throwIfAborted();
    const bytes = await askApp((id) => desktopAI.generate(id, { model, image, mask: holeBytes, prompt, width, height }), signal, tell);
    signal?.throwIfAborted();
    const full = await toBitmap(new Blob([bytes], { type: "image/png" }));
    if (full.width === srcW && full.height === srcH) return full;
    const cropped = document.createElement("canvas");
    cropped.width = srcW;
    cropped.height = srcH;
    cropped.getContext("2d").drawImage(full, 0, 0, srcW, srcH, 0, 0, srcW, srcH);
    if (full.close) full.close();
    return createImageBitmap(cropped);
  };

  let adobeJob = 0;
  const viaAdobe = async ({ model, canvas, mask, prompt, size, signal }) => {
    if (!adobe) throw new GenerativeError("adobeauth");
    if (signal) signal.throwIfAborted();
    // Image 5 edits a reference image by instruction and may move its contents. Fill &
    // Expand instead takes an aligned mask and returns pixels in the original positions.
    const scale = Math.min(1, 1984 / Math.max(canvas.width, canvas.height));
    const instructionEdit = model !== "firefly-fill";
    const alphaMask = model.startsWith("gpt-image-");
    const width = instructionEdit ? Math.max(1, Math.round(canvas.width * scale)) : Math.max(64, Math.ceil(canvas.width * scale / 16) * 16);
    const height = instructionEdit ? Math.max(1, Math.round(canvas.height * scale)) : Math.max(64, Math.ceil(canvas.height * scale / 16) * 16);
    const picture = document.createElement("canvas");
    picture.width = width;
    picture.height = height;
    const ctx = picture.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(canvas, 0, 0, width, height);
    const image = await pngOf(picture);
    let hole;
    if (!instructionEdit || (alphaMask && mask)) {
      const holes = document.createElement("canvas");
      holes.width = width;
      holes.height = height;
      const hctx = holes.getContext("2d", { willReadFrequently: true });
      hctx.fillStyle = mask ? "#fff" : "#000";
      hctx.fillRect(0, 0, width, height);
      hctx.imageSmoothingEnabled = false;
      if (mask) hctx.drawImage(mask, 0, 0, width, height);
      const shades = hctx.getImageData(0, 0, width, height);
      for (let i = 0; i < shades.data.length; i += 4) {
        // GPT regenerates transparent areas; Fill & Expand uses opaque white there.
        const alpha = alphaMask ? shades.data[i] : 255;
        const value = alphaMask ? 255 : 255 - shades.data[i];
        shades.data[i] = shades.data[i + 1] = shades.data[i + 2] = value;
        shades.data[i + 3] = alpha;
      }
      hctx.putImageData(shades, 0, 0);
      hole = await pngOf(holes);
    }
    if (signal) signal.throwIfAborted();
    const id = `firefly-${++adobeJob}`;
    const stop = () => adobe.cancel(id);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const answer = await adobe.generate(id, { model, image, ...(instructionEdit ? { size: size === "2K" ? "2K" : "1K" } : {}), ...(hole ? { mask: hole } : {}), prompt });
      if (signal?.aborted || answer?.kind === "cancelled") throw new DOMException("Aborted", "AbortError");
      if (!answer?.ok) {
        if (answer?.kind === "adobeauth") setAdobeState(null);
        throw new GenerativeError(answer?.kind || "other", answer?.message || "");
      }
      const result = await toBitmap(new Blob([answer.value]));
      if (instructionEdit) return result;
      if (result.width === canvas.width && result.height === canvas.height) return result;
      picture.width = canvas.width;
      picture.height = canvas.height;
      ctx.drawImage(result, 0, 0, picture.width, picture.height);
      result.close();
      return createImageBitmap(picture);
    } finally {
      signal?.removeEventListener("abort", stop);
      // Read Adobe's balance even after a failure: refunds can be delayed.
      void adobeCredits(true);
    }
  };

  // The Gemini app edits the picture as a chat would: asked plainly for a picture back, or it may
  // answer in words. Like Firefly Image 5, the editor then aligns it and keeps it to the selection.
  // One picture at a time, as a person asks them: the others wait their turn here
  let geminiJob = 0;
  let geminiLast = 0;
  let geminiTurn = Promise.resolve();
  const viaGeminiApp = (request) => {
    const turn = geminiTurn.then(() => askGeminiApp(request));
    geminiTurn = turn.catch(() => {});
    return turn;
  };
  const askGeminiApp = async ({ model, canvas, prompt, signal }) => {
    if (!geminiApp) throw new GenerativeError("googleauth");
    if (signal) signal.throwIfAborted();
    const scale = Math.min(1, Math.sqrt(GEMINI_PAGE_PIXELS / (canvas.width * canvas.height)), 4096 / Math.max(canvas.width, canvas.height));
    const picture = document.createElement("canvas");
    picture.width = Math.max(1, Math.round(canvas.width * scale));
    picture.height = Math.max(1, Math.round(canvas.height * scale));
    const ctx = picture.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, picture.width, picture.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, 0, 0, picture.width, picture.height);
    const image = await pngOf(picture);
    if (signal) signal.throwIfAborted();
    const id = `gemini-${++geminiJob}`;
    const stop = () => geminiApp.cancel(id);
    signal?.addEventListener("abort", stop, { once: true });
    // A picture's cost is learnt only on its own: Google counts one a few seconds after it, so
    // one just before or just after would be counted with it
    const alone = Date.now() - geminiLast > 10000;
    const before = alone ? await geminiUsage(true) : null;
    try {
      const answer = await geminiApp.generate(id, { model, image, prompt });
      if (signal?.aborted || answer?.kind === "cancelled") throw new DOMException("Aborted", "AbortError");
      if (!answer?.ok) {
        if (answer?.kind === "googleauth") setGeminiState(null);
        throw new GenerativeError(answer?.kind || "other", answer?.message || "");
      }
      geminiLast = Date.now();
      const job = geminiJob;
      setTimeout(() => geminiUsage(true).then((after) => {
        if (before?.status === "ready" && after.status === "ready" && job === geminiJob && Date.now() - geminiLast >= 4000) learnGeminiCost(model, before, after);
      }), 5000);
      return await toBitmap(new Blob([answer.value]));
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  };

  window.TypeRGenerative = { SERVICES, DEFAULT_PROMPT, GEMINI_DEFAULT_PROMPT, LOCAL_SIZE, LAMA_SIZE, load, save, modelOf, modelsOf, slugOf, ready, isLocal, isFlux, takesPrompt, fixedSize, drawsInPlace, longestFor, contextFor, pixelsFor, shapesFor, localReady, localDownload, localStatus, localState, localQueue, localLoad, localUnload, localRemove, localModelStatus, localInstall, localDownloading, ratiosFor, generate, GenerativeError, qualitiesOf, qualityOf, priceOf, costOf, refreshPrices, spent, resetSpent, adobeStatus, adobeConnect, adobeDisconnect, adobeCredits, geminiStatus, geminiConnect, geminiDisconnect, geminiUsage, geminiCost };
})();
