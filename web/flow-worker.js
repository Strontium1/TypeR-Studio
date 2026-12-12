// Flow's pictures of the pages that aren't open (flow.js): a page's size read from the first
// bytes of its file, and a small picture of it, made here so that the app never waits and
// never holds a page's worth of pixels for a page that is only looked at.
//
// A PSD gives its own picture, the one Photoshop keeps at the end of the file: only that part
// is read, and it is made smaller while it is read. A file without one (saved without Maximize
// Compatibility), or in a mode this doesn't read, answers `whole`: the app then reads the file
// as it would to open it.
//
// For the pages shown two by two, how far the drawing stands from each side of a page.

"use strict";

const PSD = 0x38425053;
const view = async (file, from, to) => new DataView(await file.slice(from, to).arrayBuffer());

// Where a PSD's parts are, read a few bytes at a time
const psdParts = async (file) => {
  const head = await view(file, 0, 30);
  if (head.byteLength < 30 || head.getUint32(0) !== PSD) return null;
  const big = head.getUint16(4) === 2;
  const parts = { big, channels: head.getUint16(12), height: head.getUint32(14), width: head.getUint32(18), depth: head.getUint16(22), mode: head.getUint16(24) };
  parts.resources = 26 + 4 + head.getUint32(26);
  parts.resourcesSize = (await view(file, parts.resources, parts.resources + 4)).getUint32(0);
  const layers = parts.resources + 4 + parts.resourcesSize;
  const size = await view(file, layers, layers + (big ? 8 : 4));
  parts.image = layers + (big ? 8 : 4) + (big ? size.getUint32(0) * 4294967296 + size.getUint32(4) : size.getUint32(0));
  return parts;
};

// Photoshop says in the file whether its picture is the page (resource 1057, its fifth byte)
const psdHasPicture = async (file, parts) => {
  const data = new Uint8Array(await file.slice(parts.resources + 4, parts.resources + 4 + parts.resourcesSize).arrayBuffer());
  const bytes = new DataView(data.buffer);
  let at = 0;
  while (at + 12 <= data.length) {
    const id = bytes.getUint16(at + 4);
    const name = data[at + 6] + 1;
    at += 6 + name + (name % 2);
    const size = bytes.getUint32(at);
    if (id === 1057) return size < 5 || data[at + 4 + 4] !== 0;
    at += 4 + size + (size % 2);
  }
  return true;
};

// The size of a picture, from the start of its file: [width, height], or null
const isTiff = (file) => {
  if (!/\.tiff?$/i.test(file.name) && file.type !== "image/tiff") return false;
  if (!self.TypeRTiff) importScripts("tiff.js");
  return true;
};
const sizeOf = async (file) => {
  if (isTiff(file)) return TypeRTiff.size(file);
  const name = file.name || "";
  if (/\.ps[db]$/i.test(name)) {
    const head = await view(file, 0, 26);
    return head.byteLength >= 26 && head.getUint32(0) === PSD ? [head.getUint32(18), head.getUint32(14)] : null;
  }
  const head = await view(file, 0, 32);
  if (head.byteLength < 32) return null;
  if (head.getUint32(0) === 0x89504e47) return [head.getUint32(16), head.getUint32(20)];
  // WebP: its three kinds each say it their own way
  if (head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x57454250) {
    const kind = head.getUint32(12);
    if (kind === 0x56503858) return [1 + head.getUint16(24, true) + (head.getUint8(26) << 16), 1 + head.getUint16(27, true) + (head.getUint8(29) << 16)];
    if (kind === 0x5650384c) {
      const bits = head.getUint32(21, true);
      return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)];
    }
    if (kind === 0x56503820) return [head.getUint16(26, true) & 0x3fff, head.getUint16(28, true) & 0x3fff];
    return null;
  }
  // JPEG: the frame's size comes after whatever the camera or the scanner wrote first
  if (head.getUint16(0) !== 0xffd8) return null;
  const data = await view(file, 0, Math.min(file.size, 1 << 20));
  let at = 2;
  while (at + 9 < data.byteLength) {
    if (data.getUint8(at) !== 0xff) return null;
    const marker = data.getUint8(at + 1);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [data.getUint16(at + 7), data.getUint16(at + 5)];
    at += 2 + data.getUint16(at + 2);
  }
  return null;
};

// A PSD is read no smaller than this: made smaller, its screentones are too faint to be seen
// for what they are (toned), and still beat on screen
const READ = 2048;
// Pixels (four bytes each) made `by` times smaller, each the mean of those it stands for
const averaged = (pixels, width, height, by) => {
  const outW = Math.max(1, Math.floor(width / by));
  const outH = Math.max(1, Math.floor(height / by));
  const out = new Uint8ClampedArray(outW * outH * 4);
  const area = by * by;
  const sums = new Uint32Array(outW * 3);
  for (let y = 0; y < outH; y++) {
    sums.fill(0);
    for (let j = 0; j < by; j++) {
      let p = (y * by + j) * width * 4;
      for (let x = 0; x < outW * 3; x += 3) {
        for (let i = 0; i < by; i++, p += 4) {
          sums[x] += pixels[p];
          sums[x + 1] += pixels[p + 1];
          sums[x + 2] += pixels[p + 2];
        }
      }
    }
    for (let x = 0, p = y * outW * 4; x < outW * 3; x += 3, p += 4) {
      out[p] = sums[x] / area;
      out[p + 1] = sums[x + 1] / area;
      out[p + 2] = sums[x + 2] / area;
      out[p + 3] = 255;
    }
  }
  return new ImageData(out, outW, outH);
};

// A PSD's own picture, each `step` pixels of it made one as it is read: a large page never
// exists here in full. Returns { bitmap, tones }.
const psdPicture = async (file, parts, longest) => {
  const { big, channels, width, height, depth, mode } = parts;
  // Greyscale, RGB or CMYK, 8 or 16 bits: every page of a manga. The rest is read whole.
  const used = mode === 1 ? 1 : mode === 3 ? 3 : mode === 4 ? 4 : 0;
  if (!used || channels < used || (depth !== 8 && depth !== 16) || !width || !height) return null;
  const data = new Uint8Array(await file.slice(parts.image).arrayBuffer());
  if (data.length < 2) return null;
  const packed = (data[0] << 8) | data[1];
  if (packed !== 0 && packed !== 1) return null;
  const sample = depth / 8;
  const rowBytes = width * sample;
  const long = Math.max(width, height);
  const step = Math.max(1, Math.floor(long / Math.max(longest, READ)));
  const outW = Math.max(1, Math.floor(width / step));
  const outH = Math.max(1, Math.floor(height / step));
  // Where each channel's rows start
  const counts = new DataView(data.buffer, data.byteOffset + 2);
  const countSize = big ? 4 : 2;
  const countOf = (row) => (big ? counts.getUint32(row * 4) : counts.getUint16(row * 2));
  let at = 2 + (packed ? channels * height * countSize : 0);
  const row = new Uint8Array(rowBytes);
  const size = data.length;
  const sums = [];
  // A black and white page kept in colours has the same bytes three times: read once
  const starts = [];
  const twin = (channel, from, to) => {
    const first = starts[0];
    if (!channel || to - from !== first[1] - first[0] || to > size) return false;
    if (packed) {
      const rows = height * countSize;
      const mine = 2 + channel * rows;
      for (let i = 0; i < rows; i++) if (data[2 + i] !== data[mine + i]) return false;
    }
    for (let a = first[0], b = from; b < to; a++, b++) if (data[a] !== data[b]) return false;
    return true;
  };
  for (let channel = 0; channel < used; channel++) {
    let to = at;
    if (!packed) to += rowBytes * height;
    else for (let y = 0; y < height; y++) to += countOf(channel * height + y);
    starts.push([at, to]);
    if (twin(channel, at, to)) {
      sums.push(sums[0]);
      at = to;
      continue;
    }
    const sum = new Uint32Array(outW * outH);
    let next = at;
    for (let y = 0; y < height; y++) {
      const from = next;
      next += packed ? countOf(channel * height + y) : rowBytes;
      if (y >= outH * step) continue;
      const base = Math.floor(y / step) * outW;
      if (packed && sample === 1) {
        // PackBits: a count, then that many bytes as they are, or one byte that many times.
        // A page's screentones are millions of short runs: each goes straight into the sums
        // it falls in, without the row being written out first.
        const end = base + outW;
        let read = from;
        let filled = 0;
        let cell = base;
        let room = step;
        // `length` bytes of one value; past the row's last sum, they aren't counted
        const same = (value, length) => {
          while (length > 0 && cell < end) {
            const take = length < room ? length : room;
            sum[cell] += value * take;
            length -= take;
            room -= take;
            if (!room) {
              cell++;
              room = step;
            }
          }
        };
        while (read < next && filled < rowBytes) {
          const count = data[read++];
          if (count < 128) {
            const length = Math.min(count + 1, rowBytes - filled);
            const stop = Math.min(read + length, size);
            let at = read;
            while (at < stop && cell < end) {
              const upTo = stop - at < room ? stop : at + room;
              room -= upTo - at;
              let total = 0;
              for (; at < upTo; at++) total += data[at];
              sum[cell] += total;
              if (!room) {
                cell++;
                room = step;
              }
            }
            // A file cut short: what is missing counts for nothing
            if (read + length > size) same(0, read + length - Math.max(read, size));
            read += count + 1;
            filled += length;
          } else if (count > 128) {
            const length = Math.min(257 - count, rowBytes - filled);
            same(data[read++], length);
            filled += length;
          }
        }
        if (filled < rowBytes) same(255, rowBytes - filled);
        continue;
      }
      // Not packed, or 16 bits (its first byte of two is the one read)
      let line = row;
      if (!packed) line = data.subarray(from, from + rowBytes);
      else {
        let read = from;
        let filled = 0;
        while (read < next && filled < rowBytes) {
          const count = data[read++];
          if (count < 128) {
            const length = Math.min(count + 1, rowBytes - filled);
            row.set(data.subarray(read, read + length), filled);
            read += count + 1;
            filled += length;
          } else if (count > 128) {
            const length = Math.min(257 - count, rowBytes - filled);
            row.fill(data[read++], filled, filled + length);
            filled += length;
          }
        }
        if (filled < rowBytes) row.fill(255, filled);
      }
      for (let x = 0, p = 0; x < outW; x++) {
        let total = 0;
        for (let k = 0; k < step; k++, p += sample) total += line[p];
        sum[base + x] += total;
      }
    }
    sums.push(sum);
    at = next;
  }
  const area = step * step;
  const pixels = new Uint8ClampedArray(outW * outH * 4);
  for (let i = 0, p = 0; i < outW * outH; i++, p += 4) {
    if (used === 1) pixels[p] = pixels[p + 1] = pixels[p + 2] = sums[0][i] / area;
    else if (used === 3) {
      pixels[p] = sums[0][i] / area;
      pixels[p + 1] = sums[1][i] / area;
      pixels[p + 2] = sums[2][i] / area;
    } else {
      // CMYK is kept upside down: 255 is no ink
      const black = sums[3][i] / area / 255;
      pixels[p] = (sums[0][i] / area) * black;
      pixels[p + 1] = (sums[1][i] / area) * black;
      pixels[p + 2] = (sums[2][i] / area) * black;
    }
    pixels[p + 3] = 255;
  }
  const image = new ImageData(pixels, outW, outH);
  // Then as small as asked
  const by = Math.max(1, Math.floor(long / longest / step));
  // Through a canvas, the picture is held by the graphics card, as a PNG's or a JPEG's is:
  // made from the pixels alone it stays in memory, and several large ones drawn at every
  // frame of a zoom are sent to the card again and again, which holds the zoom up
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.putImageData(image, 0, 0);
      const tones = toned(canvas);
      if (by > 1) {
        const small = averaged(pixels, outW, outH, by);
        canvas.width = small.width;
        canvas.height = small.height;
        ctx.putImageData(small, 0, 0);
      }
      return { bitmap: canvas.transferToImageBitmap(), tones };
    }
  }
  return { bitmap: await createImageBitmap(by > 1 ? averaged(pixels, outW, outH, by) : image), tones: false };
};

// `from` drawn at half its size on `to` (half its size, rounded up), as PS.halve does in
// photoshop.js: Chrome makes a picture smaller by reading the four pixels nearest each point,
// and a screentone shown small beats into a moiré. Each pixel here is the weighted mean of the
// sixteen around the four it stands for (1 3 3 1 each way, from four reads between pixels);
// on the outer ring, where those would fall off the picture, the mean of the four.
const halve = (from, to) => {
  const W = to.width;
  const H = to.height;
  const ctx = to.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "low";
  if (W > 2 && H > 2) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(1, 1, W - 2, H - 2);
    ctx.clip();
    let n = 0;
    for (const dy of [-0.75, 0.75]) {
      for (const dx of [-0.75, 0.75]) {
        ctx.globalAlpha = 1 / ++n;
        ctx.drawImage(from, -dx / 2, -dy / 2, from.width / 2, from.height / 2);
      }
    }
    ctx.restore();
  }
  const pairsX = Math.floor(from.width / 2);
  const pairsY = Math.floor(from.height / 2);
  const part = (x0, x1, y0, y1) => {
    if (x1 <= x0 || y1 <= y0) return;
    ctx.drawImage(from, x0 * 2, y0 * 2, Math.min(from.width, x1 * 2) - x0 * 2, Math.min(from.height, y1 * 2) - y0 * 2, x0, y0, x1 - x0, y1 - y0);
  };
  // Two by two, and the last pixel of an odd side alone
  const box = (x0, x1, y0, y1) => {
    const midX = Math.max(x0, Math.min(x1, pairsX));
    const midY = Math.max(y0, Math.min(y1, pairsY));
    part(x0, midX, y0, midY);
    part(midX, x1, y0, midY);
    part(x0, midX, midY, y1);
    part(midX, x1, midY, y1);
  };
  box(0, 1, 0, H);
  if (W > 1) box(W - 1, W, 0, H);
  box(1, W - 1, 0, 1);
  if (H > 1) box(1, W - 1, H - 1, H);
};

// Whether a picture has screentones that beat when shown small, as beats in photoshop.js
// tells: `small` made smaller in halves, `plain` drawn at once, both the same size
const beats = (small, plain) => {
  const w = small.width;
  const h = small.height;
  if (w < 12 || h < 12) return false;
  const grey = (picture) => {
    const data = picture.getContext("2d").getImageData(0, 0, w, h).data;
    const out = new Float32Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
    return out;
  };
  const a = grey(small);
  const b = grey(plain);
  const T = 8;
  let tiles = 0;
  let toned = 0;
  for (let ty = 2; ty + T <= h - 2; ty += T) {
    for (let tx = 2; tx + T <= w - 2; tx += T) {
      tiles++;
      let count = 0;
      for (let y = ty; y < ty + T; y++) {
        for (let x = tx; x < tx + T; x++) {
          let lo = 255;
          let hi = 0;
          for (let j = -2; j <= 2; j++) {
            for (let i = -2; i <= 2; i++) {
              const v = a[(y + j) * w + x + i];
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
          }
          if (hi - lo > 12) continue;
          let sa = 0;
          let sb = 0;
          let blo = 255;
          let bhi = 0;
          for (let j = -1; j <= 1; j++) {
            for (let i = -1; i <= 1; i++) {
              const q = (y + j) * w + x + i;
              sa += a[q];
              sb += b[q];
              if (b[q] < blo) blo = b[q];
              if (b[q] > bhi) bhi = b[q];
            }
          }
          if (Math.abs(sa - sb) > 12 * 9 || bhi - blo > 32) count++;
        }
      }
      if (count >= (T * T) / 2) toned++;
    }
  }
  return toned >= Math.max(3, tiles / 1000);
};

// Whether a picture has screentones, as toned in photoshop.js tells
const toned = (source) => {
  if (typeof OffscreenCanvas !== "function") return false;
  let first = 2;
  while ((source.width * source.height) / 4 ** first > 1.5e6) first++;
  let from = source;
  let found = false;
  for (let k = 1; k <= first + 1 && !found && from.width >= 24 && from.height >= 24; k++) {
    const half = new OffscreenCanvas(Math.ceil(from.width / 2), Math.ceil(from.height / 2));
    halve(from, half);
    if (from !== source) from.width = from.height = 0;
    from = half;
    if (k < first) continue;
    const plain = new OffscreenCanvas(half.width, half.height);
    const ctx = plain.getContext("2d");
    ctx.imageSmoothingQuality = "low";
    ctx.drawImage(source, 0, 0, half.width, half.height);
    found = beats(half, plain);
    plain.width = plain.height = 0;
  }
  if (from !== source) from.width = from.height = 0;
  return found;
};

// A PNG, a JPEG or a WebP, made smaller: halved first, then drawn, if it has screentones;
// otherwise drawn at once, a little sharper
const imagePicture = async (file, longest) => {
  const full = await createImageBitmap(isTiff(file) ? (await TypeRTiff.decode(file)).image : file);
  const { width, height } = full;
  const scale = Math.min(1, longest / Math.max(width, height));
  // Looked at on a canvas: a picture straight from its file is drawn small by other means here
  // than on the app's screen, and its screentones don't beat
  let tones = false;
  if (typeof OffscreenCanvas === "function") {
    const page = new OffscreenCanvas(width, height);
    page.getContext("2d").drawImage(full, 0, 0);
    tones = toned(page);
    page.width = page.height = 0;
  }
  if (scale === 1) return { width, height, bitmap: full, tones };
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  let bitmap;
  if (typeof OffscreenCanvas === "function") {
    let from = full;
    while (tones && from.width >= outW * 2 && from.height >= outH * 2) {
      const half = new OffscreenCanvas(Math.ceil(from.width / 2), Math.ceil(from.height / 2));
      halve(from, half);
      if (from !== full) from.width = from.height = 0;
      from = half;
    }
    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    // Then read four times a little apart and averaged, as PS.drawReduced does
    const r = outW / from.width;
    const d = tones && r < 1 ? 0.75 * (1 - Math.max(0.5, r)) : 0;
    if (!d) ctx.drawImage(from, 0, 0, outW, outH);
    else {
      let n = 0;
      for (const dy of [-d, d]) {
        for (const dx of [-d, d]) {
          ctx.globalAlpha = 1 / ++n;
          ctx.drawImage(from, dx, dy, outW, outH);
        }
      }
    }
    if (from !== full) from.width = from.height = 0;
    bitmap = canvas.transferToImageBitmap();
  } else bitmap = await createImageBitmap(full, { resizeWidth: outW, resizeHeight: outH, resizeQuality: "high" });
  full.close();
  return { width, height, bitmap, tones };
};

const picture = async (file, longest) => {
  if (!/\.ps[db]$/i.test(file.name || "")) return imagePicture(file, longest);
  const parts = await psdParts(file);
  if (!parts) throw new Error("Not a PSD");
  const { width, height } = parts;
  if (!(await psdHasPicture(file, parts))) return { width, height, whole: true };
  const made = await psdPicture(file, parts, longest);
  return made ? { width, height, bitmap: made.bitmap, tones: made.tones } : { width, height, whole: true };
};

// How far the drawing stands from each side of a page, left and right, in parts of its width:
// a printed manga's page has a white margin on the side of the binding, where the drawing of
// the outer side runs to the edge, so the pages that face each other can be told (flow.js).
// Null when the page's picture can't be read here.
const INK = 160;
const marginsOf = async (file) => {
  const made = await picture(file, 512);
  const { bitmap } = made;
  if (!bitmap || typeof OffscreenCanvas !== "function") {
    if (bitmap) bitmap.close();
    return null;
  }
  const w = bitmap.width;
  const h = bitmap.height;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return null;
  }
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, w, h);
  // The top and the bottom left out: a page number or a line of the magazine there says nothing
  const top = Math.floor(h * 0.04);
  const bottom = Math.ceil(h * 0.96);
  const ink = new Uint32Array(w);
  for (let y = top; y < bottom; y++) {
    for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
      if (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114 < INK) ink[x]++;
    }
  }
  // A column is drawn on when ink covers a little of it, more than a speck or a page number
  const drawn = (bottom - top) * 0.02;
  let left = 0;
  while (left < w && ink[left] <= drawn) left++;
  let right = 0;
  while (right < w && ink[w - 1 - right] <= drawn) right++;
  return left >= w ? null : [left / w, right / w];
};

self.onmessage = async ({ data }) => {
  const { id, ask, file, longest } = data;
  try {
    if (ask === "size") self.postMessage({ id, size: await sizeOf(file) });
    else if (ask === "margins") self.postMessage({ id, margins: await marginsOf(file) });
    else {
      const made = await picture(file, longest);
      self.postMessage(Object.assign({ id }, made), made.bitmap ? [made.bitmap] : []);
    }
  } catch (error) {
    self.postMessage({ id, error: String((error && error.message) || error) });
  }
};
self.postMessage({ ready: true });
