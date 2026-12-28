(function exposeAlignmentCore(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DarkroomAlignment = api;
})(globalThis, function createAlignmentCore() {
  const CHANNELS = [
    { setting: 'cyan', sample: 'r' },
    { setting: 'magenta', sample: 'g' },
    { setting: 'yellow', sample: 'b' },
  ];

  function clamp(value, min = 0, max = 100) {
    return Math.min(max, Math.max(min, value));
  }

  function quantize(value) {
    return Math.round(clamp(value) * 10) / 10;
  }

  function quantizeDown(value) {
    return Math.floor(clamp(value) * 10 + 1e-9) / 10;
  }

  function median(values) {
    const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function medianRgb(samples) {
    if (!samples.length) return null;
    const rgb = {};
    for (const channel of ['r', 'g', 'b']) {
      rgb[channel] = Math.round(median(samples.map(sample => sample[channel])));
    }
    return rgb;
  }

  function targetForBaseline(rgb) {
    return Math.min(rgb.r, rgb.g, rgb.b);
  }

  // The zero-filter baseline is the maximum available output of each channel.
  // The minimum baseline channel bounds a neutral result. With a ±1 code
  // tolerance, setting the other channels to at most minimum + 1 yields the
  // brightest acceptable result and minimizes the sum of Y/M/C filters.
  function deriveFilters(baseline) {
    const target = targetForBaseline(baseline);
    const filterTarget = Math.min(255, target + 1);
    const filters = {};
    for (const { setting, sample } of CHANNELS) {
      const channel = baseline[sample];
      if (!Number.isFinite(channel) || channel <= 0) return null;
      filters[setting] = quantizeDown(100 * (1 - filterTarget / channel));
    }
    return { target, filterTarget, filters };
  }

  function correctFilters(rgb, filters, target) {
    const next = { ...filters };
    for (const { setting, sample } of CHANNELS) {
      const measured = rgb[sample];
      if (!Number.isFinite(measured) || measured <= 0 || measured === target) continue;
      const current = filters[setting];
      let candidate = quantize(100 - (100 - current) * target / measured);
      if (candidate === current) candidate = quantize(current + (measured > target ? 0.1 : -0.1));
      next[setting] = candidate;
    }
    return next;
  }

  function spread(rgb) {
    const center = median([rgb.r, rgb.g, rgb.b]);
    return Math.max(Math.abs(rgb.r - center), Math.abs(rgb.g - center), Math.abs(rgb.b - center));
  }

  function isAligned(rgb, tolerance = 1) {
    return spread(rgb) <= tolerance;
  }

  function isBetterCandidate(rgb, config, bestRgb, bestConfig) {
    if (!bestRgb || !bestConfig) return true;
    const candidateSpread = spread(rgb);
    const bestSpread = spread(bestRgb);
    if (candidateSpread !== bestSpread) return candidateSpread < bestSpread;
    const candidateFilters = config.yellow + config.magenta + config.cyan;
    const bestFilters = bestConfig.yellow + bestConfig.magenta + bestConfig.cyan;
    if (candidateFilters !== bestFilters) return candidateFilters < bestFilters;
    return config.brightness > bestConfig.brightness;
  }

  return { CHANNELS, median, medianRgb, deriveFilters, correctFilters, spread, isAligned, isBetterCandidate };
});
