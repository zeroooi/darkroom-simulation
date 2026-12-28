import { samplePixels } from './sample-pixels.js';

self.onmessage = event => {
  const { bitmap, sequence } = event.data;
  try {
    const sampleSize = 64;
    const canvas = new OffscreenCanvas(sampleSize, sampleSize);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingEnabled = true;
    context.drawImage(bitmap, 0, 0, sampleSize, sampleSize);
    bitmap.close();
    const result = samplePixels(context.getImageData(0, 0, sampleSize, sampleSize).data, sampleSize, sampleSize);
    self.postMessage({ sequence, ...result });
  } catch (error) {
    bitmap?.close?.();
    self.postMessage({ sequence, error: String(error?.message || error) });
  }
};
