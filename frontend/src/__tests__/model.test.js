import { describe, expect, it } from 'vitest';
import {
  channelForRotation, clampValue, composeOutputRgb, nextDefaultPresetName,
  normalizeConfig, rgbHex, sampleSelectionToImageRect,
} from '../model.js';

describe('controller parameter model', () => {
  it('clamps values to 0–100 and rounds to tenths like the previous controller', () => {
    expect(clampValue(-2)).toBe(0);
    expect(clampValue(101)).toBe(100);
    expect(clampValue(12.34)).toBe(12.3);
    expect(clampValue(12.35)).toBe(12.4);
    expect(normalizeConfig({ yellow: 'bad' })).toEqual({ brightness: 70, yellow: 0, magenta: 0, cyan: 0 });
  });

  it('composes the Android display color with optical YMC filters', () => {
    const rgb = composeOutputRgb({ brightness: 80, yellow: 100, magenta: 50, cyan: 0 });
    expect(rgb).toEqual({ r: 255, g: 128, b: 0 });
    expect(rgbHex(rgb)).toBe('#FF8000');
    expect(composeOutputRgb({ yellow: 0, magenta: 0, cyan: 0 })).toEqual({ r: 255, g: 255, b: 255 });
  });

  it('selects the most recently held rotation key when no knob is under the pointer', () => {
    const held = new Map([['Digit1', { key: 'yellow', sequence: 1 }], ['Digit4', { key: 'brightness', sequence: 2 }]]);
    expect(channelForRotation({ heldKeys: held })).toBe('brightness');
    expect(channelForRotation({ pointerChannel: 'cyan', heldKeys: held })).toBe('cyan');
  });

  it('chooses the next available default preset number', () => {
    expect(nextDefaultPresetName([{ name: '新增预设1' }, { name: '新增预设3' }, { name: 'Copy' }])).toBe('新增预设4');
    expect(nextDefaultPresetName([])).toBe('新增预设1');
  });

  it('clips the selected frame region to an aspect-fitted video image', () => {
    expect(sampleSelectionToImageRect(
      { x: 0, y: 0, width: 0.5, height: 1 },
      { width: 400, height: 300 },
      { width: 800, height: 400 },
    )).toEqual({ x: 0, y: 0, width: 400, height: 400 });
    expect(sampleSelectionToImageRect(
      { x: 0, y: 0, width: 0.1, height: 0.1 },
      { width: 400, height: 300 },
      { width: 800, height: 400 },
    )).toBeNull();
  });
});
