self.onmessage = event => {
  const { bitmap, region, sequence } = event.data;
  try {
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    const sx = Math.max(0, Math.min(sourceWidth - 1, Math.floor(region.x * sourceWidth)));
    const sy = Math.max(0, Math.min(sourceHeight - 1, Math.floor(region.y * sourceHeight)));
    const sw = Math.max(1, Math.min(sourceWidth - sx, Math.ceil(region.width * sourceWidth)));
    const sh = Math.max(1, Math.min(sourceHeight - sy, Math.ceil(region.height * sourceHeight)));
    const sampleSize = 64;
    const canvas = new OffscreenCanvas(sampleSize, sampleSize);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingEnabled = true;
    context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sampleSize, sampleSize);
    bitmap.close();
    const pixels = context.getImageData(0, 0, sampleSize, sampleSize).data;
    let red = 0;
    let green = 0;
    let blue = 0;
    const redTrace = [];
    const greenTrace = [];
    const blueTrace = [];
    const count = sampleSize * sampleSize;
    for (let index = 0; index < pixels.length; index += 4) {
      red += pixels[index];
      green += pixels[index + 1];
      blue += pixels[index + 2];
    }
    for (let x = 0; x < sampleSize; x++) {
      let columnRed = 0;
      let columnGreen = 0;
      let columnBlue = 0;
      for (let y = 0; y < sampleSize; y++) {
        const index = (y * sampleSize + x) * 4;
        columnRed += pixels[index];
        columnGreen += pixels[index + 1];
        columnBlue += pixels[index + 2];
      }
      redTrace.push(Math.round(columnRed / sampleSize));
      greenTrace.push(Math.round(columnGreen / sampleSize));
      blueTrace.push(Math.round(columnBlue / sampleSize));
    }
    self.postMessage({
      sequence,
      r: Math.round(red / count),
      g: Math.round(green / count),
      b: Math.round(blue / count),
      traces: { r: redTrace, g: greenTrace, b: blueTrace },
    });
  } catch (error) {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    self.postMessage({ sequence, error: String(error?.message || error) });
  }
};
