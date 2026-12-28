export const CONFIG_KEYS = ['brightness', 'yellow', 'magenta', 'cyan'];
export const DEFAULT_CONFIG = Object.freeze({ brightness: 70, yellow: 0, magenta: 0, cyan: 0 });

export const CHANNELS = Object.freeze([
  { key: 'brightness', name: '显示亮度', english: 'DISPLAY BRIGHTNESS', color: '#f1ead9', code: 'L' },
  { key: 'yellow', name: '黄色', english: 'YELLOW', color: '#dfbd56', code: 'Y' },
  { key: 'magenta', name: '品红', english: 'MAGENTA', color: '#e864b5', code: 'M' },
  { key: 'cyan', name: '青色', english: 'CYAN', color: '#5ccbc4', code: 'C' },
]);

export const KEY_ADJUSTMENTS = Object.freeze({
  KeyQ: ['yellow', 1], KeyA: ['yellow', -1],
  KeyW: ['magenta', 1], KeyS: ['magenta', -1],
  KeyE: ['cyan', 1], KeyD: ['cyan', -1],
  KeyR: ['brightness', 1], KeyF: ['brightness', -1],
});

export const ROTATION_DIGIT_TARGETS = Object.freeze({
  Digit1: 'yellow', Numpad1: 'yellow',
  Digit2: 'magenta', Numpad2: 'magenta',
  Digit3: 'cyan', Numpad3: 'cyan',
  Digit4: 'brightness', Numpad4: 'brightness',
});

export function clampValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.floor(Math.min(100, Math.max(0, number)) * 10 + 0.5 + 1e-9) / 10;
}

export function normalizeConfig(source = {}) {
  return Object.fromEntries(CONFIG_KEYS.map(key => [key, clampValue(source?.[key] ?? DEFAULT_CONFIG[key]) ?? DEFAULT_CONFIG[key]]));
}

// Yellow filters blue, magenta filters green, and cyan filters red.
export function composeOutputRgb(config = DEFAULT_CONFIG) {
  return {
    r: Math.round(255 * (1 - clampValue(config.cyan ?? 0) / 100)),
    g: Math.round(255 * (1 - clampValue(config.magenta ?? 0) / 100)),
    b: Math.round(255 * (1 - clampValue(config.yellow ?? 0) / 100)),
  };
}

export function rgbHex(rgb) {
  return `#${[rgb.r, rgb.g, rgb.b].map(value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

export function nextDefaultPresetName(presets) {
  const numbers = presets.map(preset => Number((preset.name.match(/^新增预设\s*(\d+)$/) || [])[1])).filter(Number.isFinite);
  return `新增预设${Math.max(0, ...numbers) + 1}`;
}

export function channelForRotation({ pointerChannel, targetChannel, heldKeys }) {
  if (pointerChannel) return pointerChannel;
  if (targetChannel) return targetChannel;
  let latest = null;
  for (const item of heldKeys.values()) if (!latest || item.sequence > latest.sequence) latest = item;
  return latest?.key ?? null;
}

export function sampleSelectionToImageRect(region, frame, image) {
  if (!region || !frame?.width || !frame?.height || !image?.width || !image?.height) return null;
  const scale = Math.min(frame.width / image.width, frame.height / image.height);
  const displayedWidth = image.width * scale;
  const displayedHeight = image.height * scale;
  const left = (frame.width - displayedWidth) / 2;
  const top = (frame.height - displayedHeight) / 2;
  const x1 = Math.max(region.x * frame.width, left);
  const y1 = Math.max(region.y * frame.height, top);
  const x2 = Math.min((region.x + region.width) * frame.width, left + displayedWidth);
  const y2 = Math.min((region.y + region.height) * frame.height, top + displayedHeight);
  if (x2 <= x1 || y2 <= y1) return null;
  return {
    x: (x1 - left) / scale,
    y: (y1 - top) / scale,
    width: (x2 - x1) / scale,
    height: (y2 - y1) / scale,
  };
}
