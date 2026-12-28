export function samplePixels(pixels, width, height) {
  if (!pixels || width < 1 || height < 1 || pixels.length < width * height * 4) throw new Error('无效的采样像素');
  const sums = { r: 0, g: 0, b: 0 };
  const traces = { r: [], g: [], b: [] };
  for (let x = 0; x < width; x += 1) {
    const columns = { r: 0, g: 0, b: 0 };
    for (let y = 0; y < height; y += 1) {
      const offset = (y * width + x) * 4;
      for (const [key, channel] of [['r', 0], ['g', 1], ['b', 2]]) {
        columns[key] += pixels[offset + channel];
        sums[key] += pixels[offset + channel];
      }
    }
    for (const key of ['r', 'g', 'b']) traces[key].push(Math.round(columns[key] / height));
  }
  const count = width * height;
  return {
    rgb: { r: Math.round(sums.r / count), g: Math.round(sums.g / count), b: Math.round(sums.b / count) },
    traces,
  };
}
