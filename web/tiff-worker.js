"use strict";
importScripts("tiff.js");

self.onmessage = async ({ data: file }) => {
  try {
    const { image, resolution, hasAlpha } = await TypeRTiff.decode(file);
    const bitmap = await createImageBitmap(image);
    self.postMessage({ bitmap, resolution, hasAlpha }, [bitmap]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
