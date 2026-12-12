// Shared by Flow and the one-shot TIFF worker. Read only the directory for Flow's size
// requests. Skip reduced images, masks and private data (including Photoshop's layer
// records): the first full page's composite is the picture other TIFF readers see.
"use strict";
self.TypeRTiff = (() => {
  const check = (ok) => {
    if (!ok) throw new Error("TIFF");
  };
  const tags = new Set([254, 255, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 282, 283, 284, 296, 317, 320, 322, 323, 324, 325, 332, 338, 339, 347]);
  const directory = (file, sizeOnly) => {
    const reader = new FileReaderSync();
    const read = (at, length) => {
      check(at + length <= file.size);
      return new DataView(reader.readAsArrayBuffer(file.slice(at, at + length)));
    };
    const header = read(0, 8);
    const little = header.getUint16(0) === 0x4949;
    check((little || header.getUint16(0) === 0x4d4d) && header.getUint16(2, little) === 42);
    let at = header.getUint32(4, little);
    const seen = new Set();
    while (at && !seen.has(at) && seen.size < 256) {
      seen.add(at);
      const n = read(at, 2).getUint16(0, little);
      const entries = read(at + 2, n * 12 + 4);
      const fields = new Map();
      for (let i = 0; i < n * 12; i += 12) {
        const tag = entries.getUint16(i, little);
        if (tags.has(tag)) fields.set(tag, i);
      }
      const values = (tag) => {
        if (!fields.has(tag)) return [];
        const i = fields.get(tag);
        const type = entries.getUint16(i + 2, little);
        const count = entries.getUint32(i + 4, little);
        const stride = { 1: 1, 3: 2, 4: 4, 5: 8, 7: 1 }[type];
        check(stride && count && count <= ([273, 279, 320, 324, 325, 347].includes(tag) ? 1048576 : 16));
        const length = stride * count;
        const data = length <= 4 ? new DataView(entries.buffer, i + 8, length) : read(entries.getUint32(i + 8, little), length);
        if (stride === 1) return new Uint8Array(data.buffer, data.byteOffset, length);
        return Array.from({ length: count }, (_, j) => {
          const pos = j * stride;
          if (stride === 2) return data.getUint16(pos, little);
          const x = data.getUint32(pos, little);
          return stride === 4 ? x : x / data.getUint32(pos + 4, little);
        });
      };
      const get = (tag, fallback) => values(tag)[0] ?? fallback;
      if (!(get(254, 0) & 5) && get(255) !== 2 && get(262) !== 4) {
        const w = get(256), h = get(257), orientation = get(274, 1);
        check(w > 0 && h > 0 && orientation >= 1 && orientation <= 8);
        const width = orientation >= 5 ? h : w;
        const height = orientation >= 5 ? w : h;
        if (sizeOnly) return [width, height];
        const unit = get(296, 2);
        const resolution = unit === 1 ? 0 : (get(orientation >= 5 ? 283 : 282) || get(282) || get(283)) * (unit === 3 ? 2.54 : 1);
        return { w, h, width, height, orientation, resolution, get, values, little };
      }
      at = entries.getUint32(n * 12, little);
    }
    throw new Error("TIFF");
  };

  // Each JPEG strip/tile has its own frame but the quantization and Huffman tables
  // can be shared. Let the browser handle chroma upsampling and RGB JPEGs.
  const jpeg = async (bytes, tables, width, height) => {
    check(bytes[0] === 255 && bytes[1] === 216 && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217);
    const parts = tables.length ? [tables.subarray(0, -2), bytes.subarray(2)] : [bytes];
    const image = await createImageBitmap(new Blob(parts, { type: "image/jpeg" }), { colorSpaceConversion: "none" });
    try {
      check(image.width === width && image.height === height);
      const ctx = new OffscreenCanvas(width, height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, width, height).data;
    } finally {
      image.close();
    }
  };

  const unpack = (bytes, length, compression, width, fill) => {
    if (compression === 1) {
      check(bytes.length === length);
      return bytes;
    }
    const out = new Uint8Array(length);
    if (compression === 8 || compression === 32946) {
      if (!self.pako) importScripts("vendor/pako_inflate.min.js");
      const stream = new pako.Inflate();
      let written = 0;
      stream.onData = (chunk) => {
        out.set(chunk, written);
        written += chunk.length;
      };
      check(stream.push(bytes, true) && stream.ended && !stream.err && written === length);
    } else {
      if (!self.UTIF) importScripts("vendor/utif.js");
      const codec = UTIF.decode;
      if (compression === 4) check(codec._decodeG4(bytes, 0, bytes.length, out, 0, width, fill) === length);
      else if (compression === 5) check(codec._decodeLZW(bytes, 0, out, 0) === length);
      else if (compression === 32773) check(codec._decodePackBits(bytes, 0, bytes.length, out, 0) === length);
      else throw new Error("TIFF");
    }
    return out;
  };

  const decode = async (file) => {
    const { w, h, width, height, orientation, resolution, get, values, little } = directory(file);
    const photo = get(262), depth = get(258, 1), samples = get(277, 1);
    const colors = [1, 1, 3, 1, 0, 4, 3][photo];
    const palette = photo === 3 ? values(320) : null;
    // Transparency is the first extra channel, when the file says so. The others (a selection
    // saved as a channel in Photoshop, a spot colour) aren't part of the picture.
    const alpha = [1, 2].includes(get(338)) ? get(338) : 0;
    const compression = get(259, 1), predictor = get(317, 1), fill = get(266, 1);
    const isJpeg = compression === 7;
    // Each channel apart, Photoshop's Per Channel, instead of pixel after pixel
    const planar = samples > 1 && get(284, 1) === 2;
    check(!palette || (depth === 8 && palette.length === 768 && !alpha));
    check(w <= 65535 && h <= 65535 && w * h <= 268435456 && colors && [1, 2].includes(get(284, 1)) && values(339).every((v) => v === 1));
    check([1, 8, 16].includes(depth) && values(258).every((v) => v === depth));
    check(samples >= colors + (alpha ? 1 : 0));
    check((depth !== 1 || samples === 1) && (compression !== 4 || depth === 1));
    check(fill === 1 || (compression === 4 && fill === 2));
    check(predictor === 1 || (predictor === 2 && depth !== 1 && !isJpeg));
    check((photo !== 5 || (get(332, 1) === 1 && !alpha)) && (photo !== 6 || isJpeg));
    check(!isJpeg || (depth === 8 && samples === colors && !planar && [1, 2, 6].includes(photo)));
    const tiled = get(322) !== undefined;
    const tw = tiled ? get(322) : w, th = tiled ? get(323) : Math.min(h, get(278, h));
    const offsets = values(tiled ? 324 : 273), lengths = values(tiled ? 325 : 279);
    check(tw > 0 && th > 0 && tw <= 65535 && th <= 65535 && tw * th <= 268435456);
    const blocks = Math.ceil(w / tw) * Math.ceil(h / th);
    check(offsets.length === blocks * (planar ? samples : 1) && offsets.length === lengths.length);
    check([1, 4, 5, 7, 8, 32946, 32773].includes(compression));
    for (let i = 0; i < offsets.length; i++) check(offsets[i] && lengths[i] && offsets[i] + lengths[i] <= file.size);
    const tables = isJpeg ? values(347) : null;
    const data = new Uint8Array(await file.arrayBuffer());
    const pixels = new Uint8ClampedArray(width * height * 4);
    // The destination index of (0,0), then the steps for one column and one row.
    const last = width * height - 1;
    const [origin, dx, dy] = [
      null, [0, 1, width], [width - 1, -1, width], [last, -1, -width], [last - width + 1, 1, -width],
      [0, width, 1], [width - 1, width, -1], [last, -width, -1], [last - width + 1, -width, 1],
    ][orientation];
    // A strip's or a tile's samples, `per` of them a pixel
    const samplesOf = (at, rows, per) => {
      const stride = Math.ceil(tw * per * depth / 8);
      const raw = unpack(data.subarray(offsets[at], offsets[at] + lengths[at]), rows * stride, compression, tw, fill);
      if (predictor !== 2) return raw;
      const words = depth === 16 && new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let row = 0; row < rows * stride; row += stride) {
        for (let j = per; j < tw * per; j++) {
          if (words) {
            const pos = row + j * 2;
            words.setUint16(pos, words.getUint16(pos, little) + words.getUint16(pos - per * 2, little), little);
          } else raw[row + j] += raw[row + j - per];
        }
      }
      return raw;
    };
    const interleaved = (at, rows) => {
      const bytes = depth / 8;
      const out = new Uint8Array(rows * tw * samples * bytes);
      // Only the channels that are shown
      for (let c = 0; c < colors + (alpha ? 1 : 0); c++) {
        const plane = samplesOf(at + c * blocks, rows, 1);
        for (let i = 0, p = c * bytes; i < rows * tw * bytes; i += bytes, p += samples * bytes) {
          out[p] = plane[i];
          if (bytes === 2) out[p + 1] = plane[i + 1];
        }
      }
      return out;
    };
    let index = 0;
    for (let top = 0; top < h; top += th) {
      for (let left = 0; left < w; left += tw) {
        const at = index++;
        const rows = tiled ? th : Math.min(th, h - top);
        const stride = Math.ceil(tw * samples * depth / 8);
        const raw = isJpeg ? await jpeg(data.subarray(offsets[at], offsets[at] + lengths[at]), tables, tw, rows) : planar ? interleaved(at, rows) : samplesOf(at, rows, samples);
        const words = depth === 16 && new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        for (let y = 0; y < Math.min(rows, h - top); y++) {
          const row = y * stride;
          let p = (origin + (top + y) * dy + left * dx) * 4;
          for (let x = 0; x < Math.min(tw, w - left); x++, p += dx * 4) {
            if (isJpeg) {
              const i = (y * tw + x) * 4;
              pixels[p] = raw[i];
              pixels[p + 1] = raw[i + 1];
              pixels[p + 2] = raw[i + 2];
              pixels[p + 3] = 255;
              continue;
            }
            const i = row + x * samples * (words ? 2 : 1);
            const max = words ? 65535 : 255;
            const a = !alpha ? max : words ? words.getUint16(i + colors * 2, little) : raw[i + colors];
            const scale = alpha === 1 && a ? 255 / a : 255 / max;
            pixels[p + 3] = a * (255 / max);
            if (palette) {
              for (let c = 0; c < 3; c++) pixels[p + c] = palette[raw[i] + c * 256] >> 8;
            } else if (colors === 1) {
              const gray = depth === 1 ? ((raw[row + (x >> 3)] >> (7 - (x & 7))) & 1) * 255 : words ? words.getUint16(i, little) : raw[i];
              pixels[p] = pixels[p + 1] = pixels[p + 2] = photo ? gray * scale : 255 - gray * scale;
            } else {
              const black = colors === 4 ? (words ? words.getUint16(i + 6, little) : raw[i + 3]) / max : 0;
              for (let c = 0; c < 3; c++) {
                const v = words ? words.getUint16(i + 2 * c, little) : raw[i + c];
                pixels[p + c] = colors === 4 ? (max - v) * (1 - black) * scale : v * scale;
              }
            }
          }
        }
      }
    }
    return { image: new ImageData(pixels, width, height), resolution, hasAlpha: Boolean(alpha) };
  };
  return { size: (file) => directory(file, true), decode };
})();
