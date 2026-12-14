// The Gemini web app's own protocol, as gemini.google.com speaks it: what TypeR sends to edit a
// picture with the account's Nano Banana, and how it reads the answer. Nothing here touches the
// network; gemini-web.js sends it from the signed-in page.
const { randomUUID } = require("node:crypto");

const GENERATE = "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate";
const BATCH = "https://gemini.google.com/_/BardChatUi/data/batchexecute";
const UPLOAD = "https://content-push.googleapis.com/upload";
const PUSH_ID = "feeds/mcudyrk2a4khkz";
const MODEL_HEADER = "x-goog-ext-525001261-jspb";
const RPC = { userStatus: "otAQ7b", fullSize: "c8o8Fe", usage: "jSf9Qc" };
// The error codes Gemini puts in an answer instead of a reply
const ERRORS = { 1013: "other", 1037: "quota", 1050: "other", 1052: "other", 1060: "blocked" };

class GeminiError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const at = (value, path, fallback = undefined) => {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current) && Number.isInteger(key) && key >= -current.length && key < current.length) current = current[key < 0 ? current.length + key : key];
    else if (current && typeof current === "object" && !Array.isArray(current) && typeof key === "string" && key in current) current = current[key];
    else return fallback;
  }
  return current === null || current === undefined ? fallback : current;
};
// A field of Gemini's arrays: at its place, or, past the array's end, in the object it keeps last
// (keyed by the field's number plus one)
const field = (container, index) => {
  if (!Array.isArray(container) || !container.length) return undefined;
  let value = index < container.length ? container[index] : undefined;
  const empty = (one) => one === null || one === undefined || (Array.isArray(one) && !one.length) || (typeof one === "object" && !Array.isArray(one) && !Object.keys(one).length);
  if (empty(value) || (value && typeof value === "object" && !Array.isArray(value))) {
    const last = container[container.length - 1];
    value = last && typeof last === "object" && !Array.isArray(last) ? last[String(index + 1)] : undefined;
  }
  return empty(value) ? undefined : value;
};

// Google's answers: an anti-script prefix, then frames each preceded by their length (counted
// in UTF-16 units, as JavaScript counts)
const frames = (text) => {
  let rest = String(text || "").replace(/^\)\]\}'/, "");
  const out = [];
  for (;;) {
    rest = rest.replace(/^\s+/, "");
    const marker = /^(\d+)\n/.exec(rest);
    if (!marker) break;
    const length = Number(marker[1]);
    // The length counts from the line break, included
    const start = marker[1].length;
    const chunk = rest.slice(start, start + length);
    rest = rest.slice(start + length);
    if (!chunk.trim()) continue;
    try {
      const parsed = JSON.parse(chunk);
      if (Array.isArray(parsed)) out.push(...parsed);
      else out.push(parsed);
    } catch { /* An incomplete frame: the answer was cut */ }
  }
  if (out.length) return out;
  try {
    const parsed = JSON.parse(rest.trim());
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch { return []; }
};

// The reply to a generation: its ids, its text, the pictures it drew, or the error Gemini gave
const readReply = (text) => {
  const reply = { cid: "", rid: "", rcid: "", text: "", images: [], error: 0, done: false };
  for (const part of frames(text)) {
    const code = at(part, [5, 2, 0, 1, 0]);
    if (Number.isInteger(code)) reply.error = code;
    const inner = at(part, [2]);
    if (typeof inner !== "string") continue;
    let body;
    try { body = JSON.parse(inner); } catch { continue; }
    const ids = at(body, [1]);
    if (Array.isArray(ids)) {
      if (typeof ids[0] === "string" && ids[0]) reply.cid = ids[0];
      if (typeof ids[1] === "string" && ids[1]) reply.rid = ids[1];
    }
    for (const candidate of at(body, [4], [])) {
      const rcid = at(candidate, [0]);
      if (typeof rcid !== "string" || !rcid) continue;
      reply.rcid = rcid;
      const words = at(candidate, [1, 0], "");
      if (typeof words === "string" && words) reply.text = words.replace(/https?:\/\/googleusercontent\.com\/(?:\w+\/)+\d+\n*/g, "").trim();
      if (at(candidate, [8, 0]) === 2) reply.done = true;
      const drawn = at(field(at(candidate, [12]), 7), [0], []);
      const images = [];
      (Array.isArray(drawn) ? drawn : []).forEach((one) => {
        const url = at(one, [0, 3, 3]);
        if (typeof url === "string" && url) images.push({ url, id: String(at(one, [1, 0], "")) });
      });
      // Each frame repeats the whole reply so far: the last one with pictures holds them all
      if (images.length) reply.images = images;
    }
  }
  return reply;
};

// What a batched call answered, for one call's id; null when Google refused it
const readRpc = (text, rpcid) => {
  for (const part of frames(text)) {
    if (at(part, [1]) !== rpcid) continue;
    if (at(part, [5, 0]) === 7) return null;
    const body = at(part, [2]);
    if (typeof body !== "string") continue;
    try { return JSON.parse(body); } catch { /* next */ }
  }
  return null;
};

// The account's models, as the app lists them, and the header that picks each one
const readModels = (status) => {
  const list = at(status, [15]);
  if (!Array.isArray(list)) return [];
  const tiers = Array.isArray(at(status, [16])) ? at(status, [16]) : [];
  const abilities = Array.isArray(at(status, [17])) ? at(status, [17]) : [];
  let capacity = 1;
  let capacityField = 12;
  if (tiers.includes(21)) [capacity, capacityField] = [1, 13];
  else if (tiers.includes(22)) [capacity, capacityField] = [2, 13];
  else if (abilities.includes(115)) capacity = 4;
  else if (tiers.includes(16) || abilities.includes(106)) capacity = 3;
  else if (tiers.includes(8) || abilities.includes(19)) capacity = 2;
  return list.filter(Array.isArray).map((one) => {
    const id = at(one, [0]);
    if (typeof id !== "string" || !id) return null;
    const name = String(at(one, [1], "") || at(one, [10], "") || "");
    const label = String(at(one, [11], "") || at(one, [19], "") || name);
    const number = Number.isInteger(at(one, [17])) ? at(one, [17]) : Number.isInteger(at(one, [9])) ? at(one, [9]) : 1;
    return { id, name, label, number, capacity, capacityField };
  }).filter(Boolean);
};
// Nano Banana Pro draws for the app's Thinking mode; its default mode draws with Nano Banana. The
// account lists its modes by codename ("Neon") and a description in its own language: a mode
// named Pro or Thinking first, then Neon, the Thinking mode's codename in December 2026.
const pickModel = (models, wanted) => {
  if (wanted !== "nano-banana-pro") return null;
  const named = (pattern) => models.find((one) => pattern.test(`${one.name} ${one.label}`));
  return named(/\b(?:pro|thinking)\b/i) || named(/\bneon\b/i) || null;
};

const modelHeaders = (model, session) => {
  if (!model) return {};
  const header = [1, null, null, null, model.id, null, null, 0, [4, 5, 6, 8], null, null];
  if (model.capacityField === 13) header.push(null, model.capacity);
  else header.push(model.capacity);
  header.push(null, null, model.number, 1, session);
  return { [MODEL_HEADER]: JSON.stringify(header), "x-goog-ext-73010989-jspb": "[0]", "x-goog-ext-73010990-jspb": "[0,0,0]" };
};

// One turn of a temporary chat (kept out of the account's history), with one picture attached
const generateRequest = ({ prompt, file, fileName, language = "en", model = null, session }) => {
  const turn = randomUUID().toUpperCase();
  const inner = new Array(81).fill(null);
  inner[0] = [prompt, 0, null, file ? [[[file], fileName || "page.png"]] : null, null, null, 0];
  inner[1] = [language];
  inner[2] = ["", "", "", null, null, null, null, null, null, ""];
  inner[6] = [1];
  inner[7] = 1;
  inner[10] = 1;
  inner[11] = 0;
  inner[17] = [[0]];
  inner[18] = 0;
  inner[27] = 1;
  inner[30] = [4];
  inner[41] = [1];
  inner[45] = 1;
  inner[53] = 0;
  inner[59] = turn;
  inner[61] = [];
  inner[68] = 1;
  inner[79] = model ? model.number : 1;
  inner[80] = 1;
  return {
    url: GENERATE,
    headers: { ...modelHeaders(model, session), "x-goog-ext-525005358-jspb": JSON.stringify([turn, 1]) },
    form: { "f.req": JSON.stringify([null, JSON.stringify(inner)]) },
  };
};

const batchRequest = (rpcid, payload, session) => ({
  url: BATCH,
  params: { rpcids: rpcid, "source-path": "/app" },
  headers: { [MODEL_HEADER]: JSON.stringify([1, null, null, null, null, null, null, null, [4, 5, 6, 8], null, null, null, null, null, null, null, session]), "x-goog-ext-73010989-jspb": "[0]" },
  form: { "f.req": JSON.stringify([[[rpcid, payload, null, "generic"]]]) },
});

// The address of the picture at its full size, asked from the reply it belongs to
const fullSizeRequest = ({ cid, rid, rcid, id }, session) => batchRequest(RPC.fullSize, JSON.stringify([
  [[null, null, null, [null, null, null, null, null, ""]], [id, 0], null, [19, ""], null, null, null, null, null, ""],
  [rid, rcid, cid, null, ""], 1, 0, 1,
]), session);
const readFullSize = (text) => {
  const body = readRpc(text, RPC.fullSize);
  const url = at(body, [0]);
  return typeof url === "string" && /^https:\/\//.test(url) ? url : null;
};

// The account's usage, as the app's usage page shows it: credits for the current 5-hour window
// and for the week, each with when it renews. A picture took 27 credits with Nano Banana and 58
// with Nano Banana Pro (measured on a Google AI Pro account, 2026-12-10).
const usageRequest = (session) => {
  const request = batchRequest(RPC.usage, "[]", session);
  request.params["source-path"] = "/usage";
  return request;
};
// A drawn picture's address at the size Gemini drew it (about four megapixels), its size options
// taken off: Google's own address shows it smaller
const nativeUrl = (url, png = false) => {
  const address = new URL(url);
  address.pathname = address.pathname.replace(/=[\w-]*$/, "") + (png ? "=s0-rp" : "=s0");
  return address.href;
};

const readUsage = (text) => {
  const body = readRpc(text, RPC.usage);
  if (!Array.isArray(body) || !Array.isArray(body[1])) return null;
  const window = (type) => {
    const item = body[1].find((one) => Array.isArray(one) && one[2] === type);
    if (!item) return null;
    const remaining = item[0];
    const total = item[6];
    const seconds = at(item, [3, 0, 0]);
    if (!Number.isFinite(remaining) || !Number.isFinite(total) || remaining < 0 || total <= 0) return null;
    return { remaining, total, resetAt: Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null };
  };
  const hours = window(1);
  const week = window(2);
  return hours || week ? { hours, week } : null;
};

const errorOf = (code) => new GeminiError(ERRORS[code] || "other", code === 1037
  ? "The Gemini app's image limit for this account is reached for now."
  : code === 1060 ? "Google paused requests from this connection for a while."
  : `Gemini refused the request (${code}).`);

module.exports = { GENERATE, BATCH, UPLOAD, PUSH_ID, RPC, GeminiError, frames, readReply, readRpc, readModels, pickModel, generateRequest, batchRequest, fullSizeRequest, readFullSize, usageRequest, readUsage, nativeUrl, errorOf };
