import { describe, expect, it } from 'vitest';
import { samplePixels } from '../sample-pixels.js';

describe('offline RGB sampler', () => {
  it('returns channel averages and per-column waveforms from synthetic pixels', () => {
    const pixels = new Uint8ClampedArray([
      10, 20, 30, 255, 30, 40, 50, 255,
      30, 40, 50, 255, 50, 60, 70, 255,
    ]);
    expect(samplePixels(pixels, 2, 2)).toEqual({
      rgb: { r: 30, g: 40, b: 50 },
      traces: { r: [20, 40], g: [30, 50], b: [40, 60] },
    });
  });

  it('rejects pixel buffers with invalid dimensions or lengths', () => {
    expect(() => samplePixels(new Uint8ClampedArray(2), 1, 1)).toThrow('无效的采样像素');
  });
});
