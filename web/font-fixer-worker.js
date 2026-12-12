// A worker owns the parsed font. Only edited outlines travel back for export.
"use strict";
importScripts("vendor/font-codec.js", "vendor/pako_inflate.min.js");

let font, layout;

function tables(buffer) {
  const view = new DataView(buffer);
  const result = new Map();
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(...new Uint8Array(buffer, at, 4));
    result.set(tag, new Uint8Array(buffer, view.getUint32(at + 8), view.getUint32(at + 12)));
  }
  return result;
}

// The codec combines byte offsets from Macintosh format 0 with Unicode
// code points. For example Mac Roman byte 8E is é, not the control U+008E.
// Give it only the Unicode mapping when both encodings are present.
const macRoman = new TextDecoder("macintosh").decode(Uint8Array.from({ length: 256 }, (_, i) => i));
function characterTables(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const records = [];
  for (let i = 0; i < view.getUint16(2); i++) {
    const at = 4 + 8 * i;
    const offset = view.getUint32(at + 4);
    records.push({ at, offset, platform: view.getUint16(at), encoding: view.getUint16(at + 2), format: view.getUint16(offset) });
  }
  return { view, records };
}

function prepareCmap(bytes) {
  const { view, records } = characterTables(bytes);
  const mac = records.find(r => r.platform === 1 && r.encoding === 0 && r.format === 0);
  if (!mac) return false;
  const unicode = records.filter(r => (r.platform === 0 || r.platform === 3 && [1, 10].includes(r.encoding)) && [4, 12].includes(r.format));
  if (!unicode.length) return records.length === 1;
  // Only the directory changes. Subtable offsets remain relative to cmap.
  const best = unicode.find(r => r.format === 12) || unicode[0];
  view.setUint16(2, 1);
  view.setUint16(4, 3);
  view.setUint16(6, best.format === 12 ? 10 : 1);
  view.setUint32(8, best.offset);
  return false;
}

function normalizeCodes(macOnly) {
  const codes = font.cmap;
  if (macOnly) {
    font.cmap = {};
    for (const [byte, id] of Object.entries(codes)) font.cmap[macRoman.charCodeAt(+byte)] = id;
  } else {
    // Older FixeR exports put the Mac aliases in the Unicode table itself.
    // Identify those files by their generated unique name AND shared glyphs.
    // Splitting a shared glyph appended its edited outline after the original.
    const name = font.name;
    if (name.uniqueSubFamily !== name.postScriptName + " " + name.version) return;
    const aliases = [];
    for (let byte = 128; byte < 160; byte++) {
      const c = macRoman.charCodeAt(byte);
      if (codes[byte] && codes[c]) aliases.push([byte, c]);
    }
    if (aliases.filter(([byte, c]) => codes[byte] === codes[c]).length < 3) return;
    for (const [byte, c] of aliases) {
      if (codes[byte] > codes[c]) codes[c] = codes[byte];
      delete codes[byte];
    }
  }
  for (const g of font.glyf) delete g.unicode;
  for (const [c, id] of Object.entries(font.cmap)) {
    if (id) (font.glyf[id].unicode ||= []).push(+c);
  }
}

// The writer labels its byte table as Mac Roman but fills it in Latin-1 order.
// Restore the actual byte-to-glyph map before recalculating the checksums.
function writeMacRoman(bytes, glyphs) {
  const { view, records } = characterTables(bytes);
  const mac = records.find(r => r.platform === 1 && r.encoding === 0 && r.format === 0);
  if (!mac) return;
  const ids = new Map();
  glyphs.slice(0, 256).forEach((g, id) => {
    for (const c of g.unicode || []) ids.set(c, id);
  });
  for (let i = 0; i < 256; i++) view.setUint8(mac.offset + 6 + i, ids.get(macRoman.charCodeAt(i)) || 0);
}

// The writer rebuilds the outlines and metrics. Keep substitutions, positioning
// and kerning from the source since existing glyph indices never move.
function withLayout(buffer, glyphs) {
  const parts = tables(buffer);
  writeMacRoman(parts.get("cmap"), glyphs);
  for (const [tag, data] of layout) parts.set(tag, data);
  const tags = [...parts.keys()].sort();
  const align = n => Math.ceil(n / 4) * 4;
  let offset = 12 + tags.length * 16;
  const out = new DataView(new ArrayBuffer(tags.reduce((n, k) => n + align(parts.get(k).length), offset)));
  const sum = (start, end) => {
    let value = 0;
    for (let i = start; i < end; i += 4) value = (value + out.getUint32(i)) >>> 0;
    return value;
  };
  const power = Math.floor(Math.log2(tags.length));
  out.setUint32(0, 65536);
  out.setUint16(4, tags.length);
  out.setUint16(6, 16 << power);
  out.setUint16(8, power);
  out.setUint16(10, tags.length * 16 - (16 << power));
  let head;
  tags.forEach((tag, i) => {
    const at = 12 + i * 16, bytes = parts.get(tag);
    for (let j = 0; j < 4; j++) out.setUint8(at + j, tag.charCodeAt(j));
    new Uint8Array(out.buffer, offset, bytes.length).set(bytes);
    if (tag === "head") {
      head = offset;
      out.setUint32(head + 8, 0);
    }
    out.setUint32(at + 4, sum(offset, offset + bytes.length));
    out.setUint32(at + 8, offset);
    out.setUint32(at + 12, bytes.length);
    offset += align(bytes.length);
  });
  out.setUint32(head + 8, 0xb1b0afba - sum(0, out.byteLength));
  return out.buffer;
}

// Local Font Access can rebuild the SFNT directory. Identify the face by
// its outlines and metrics, independent of table order and padding.
async function faceId(parts) {
  if (!self.crypto?.subtle) return null;
  const ids = [];
  for (const tag of ["glyf", "CFF ", "loca", "hmtx"]) {
    if (!parts.has(tag)) continue;
    const hash = await crypto.subtle.digest("SHA-256", parts.get(tag));
    ids.push(tag + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join(""));
  }
  return ids.join("");
}

async function read(buffer) {
  const signature = () => new DataView(buffer).getUint32(0);
  if (signature() === 0x774f4632) buffer = (await FontCodec.decompress(new Uint8Array(buffer))).slice().buffer;
  if (signature() === 0x774f4646) buffer = FontCodec.woff(buffer, { inflate: data => pako.inflate(new Uint8Array(data)) });
  // Older TrueType files on macOS use the 'true' scaler tag.
  if (signature() === 0x74727565) new DataView(buffer).setUint32(0, 0x10000);
  const parts = tables(buffer);
  if (["CFF2", "COLR", "CBDT", "sbix", "SVG "].some(tag => parts.has(tag))) throw Error("Unsupported outlines");
  const macOnly = prepareCmap(parts.get("cmap"));
  font = parts.has("CFF ") ? FontCodec.otf(buffer) : new FontCodec.Reader({ compound2simple: true }).read(buffer);
  normalizeCodes(macOnly);
  layout = [...parts].filter(([tag]) => ["GSUB", "GPOS", "GDEF", "kern", "BASE", "vhea", "vmtx"].includes(tag));
  const glyphs = new Map();
  for (const g of font.glyf.slice(1)) {
    if (g.compound) throw Error("Unresolved component");
    for (const code of g.unicode || []) {
      if (code >= 32 && code !== 65535 && code <= 0x10ffff) glyphs.set(code, { contours: g.contours || [], width: g.advanceWidth });
    }
  }
  if (!glyphs.size || !font.head.unitsPerEm) throw Error("No characters");
  return { glyphs, sourceId: await faceId(parts), em: font.head.unitsPerEm, name: font.name };
}

function write({ edits, name }) {
  // The writer mutates its input. Repeated exports always start from the original.
  const copy = structuredClone(font);
  Object.assign(copy.name, name, {
    preferredFamily: name.fontFamily, preferredSubFamily: name.fontSubFamily,
    fullName: name.fontFamily + " " + name.fontSubFamily,
    uniqueSubFamily: name.postScriptName + " " + name.version,
  });
  delete copy.name.compatibleFull;
  copy.head.modified = Date.now();
  for (const [code, { contours, width }] of edits) {
    const index = copy.cmap[code];
    const g = copy.glyf[index];
    const points = contours.flat();
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const xMin = points.length ? Math.min(...xs) : 0;
    const next = { contours, unicode: [code], advanceWidth: width, leftSideBearing: xMin, xMin,
      xMax: points.length ? Math.max(...xs) : 0, yMin: points.length ? Math.min(...ys) : 0, yMax: points.length ? Math.max(...ys) : 0 };
    if (index && g.unicode.length === 1) copy.glyf[index] = { ...g, ...next };
    else {
      // A shared outline (e.g. space and no-break space) can be edited independently.
      if (g?.unicode) g.unicode = g.unicode.filter(u => u !== code);
      copy.glyf.push(next);
    }
  }
  if (copy.glyf.length > 65535) throw Error("Too many glyphs");
  return withLayout(new FontCodec.Writer().write(copy), copy.glyf);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.buffer) self.postMessage(await read(data.buffer));
    else {
      const buffer = write(data);
      self.postMessage({ buffer, sourceId: await faceId(tables(buffer)) }, [buffer]);
    }
  } catch (error) {
    console.warn("Font FixeR", error);
    self.postMessage({ error: true });
  }
};
