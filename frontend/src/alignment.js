const CHANNELS = [
  { setting: 'cyan', sample: 'r' },
  { setting: 'magenta', sample: 'g' },
  { setting: 'yellow', sample: 'b' },
];

const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, value));
const quantize = value => Math.round(clamp(value) * 10) / 10;
const quantizeDown = value => Math.floor(clamp(value) * 10 + 1e-9) / 10;

export function median(values) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function medianRgb(samples) {
  if (!samples.length) return null;
  return Object.fromEntries(['r', 'g', 'b'].map(channel => [channel, Math.round(median(samples.map(sample => sample[channel])))]));
}

export function deriveFilters(baseline) {
  const target = Math.min(baseline.r, baseline.g, baseline.b);
  const filterTarget = Math.min(255, target + 1);
  const filters = {};
  for (const { setting, sample } of CHANNELS) {
    const channel = baseline[sample];
    if (!Number.isFinite(channel) || channel <= 0) return null;
    filters[setting] = quantizeDown(100 * (1 - filterTarget / channel));
  }
  return { target, filterTarget, filters };
}

export function correctFilters(rgb, filters, target) {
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

export function spread(rgb) {
  const center = median([rgb.r, rgb.g, rgb.b]);
  return Math.max(Math.abs(rgb.r - center), Math.abs(rgb.g - center), Math.abs(rgb.b - center));
}

export function isAligned(rgb, tolerance = 1) {
  return spread(rgb) <= tolerance;
}

export function isBetterCandidate(rgb, config, bestRgb, bestConfig) {
  if (!bestRgb || !bestConfig) return true;
  const candidateSpread = spread(rgb);
  const bestSpread = spread(bestRgb);
  if (candidateSpread !== bestSpread) return candidateSpread < bestSpread;
  const candidateFilters = config.yellow + config.magenta + config.cyan;
  const bestFilters = bestConfig.yellow + bestConfig.magenta + bestConfig.cyan;
  if (candidateFilters !== bestFilters) return candidateFilters < bestFilters;
  return config.brightness > bestConfig.brightness;
}
