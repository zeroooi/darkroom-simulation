import { describe, expect, it } from 'vitest';
import { correctFilters, deriveFilters, isAligned, isBetterCandidate, medianRgb } from '../alignment.js';

describe('automatic optical-light alignment math', () => {
  it('uses median samples and accepts a one-code spread around the median', () => {
    expect(medianRgb([{ r: 100, g: 80, b: 90 }, { r: 102, g: 82, b: 92 }, { r: 99, g: 81, b: 91 }]))
      .toEqual({ r: 100, g: 81, b: 91 });
    expect(isAligned({ r: 100, g: 101, b: 102 })).toBe(true);
    expect(isAligned({ r: 100, g: 102, b: 103 })).toBe(false);
  });

  it('derives tenths-of-a-percent YMC filters from the brightest neutral target', () => {
    const result = deriveFilters({ r: 200, g: 180, b: 160 });
    expect(result.target).toBe(160);
    expect(result.filterTarget).toBe(161);
    expect(result.filters).toEqual({ cyan: 19.5, magenta: 10.5, yellow: 0 });
  });

  it('corrects measured channels and prefers lower total filter values at equal accuracy', () => {
    expect(correctFilters({ r: 100, g: 110, b: 120 }, { cyan: 0, magenta: 0, yellow: 0 }, 100))
      .toEqual({ cyan: 0, magenta: 9.1, yellow: 16.7 });
    expect(isBetterCandidate({ r: 100, g: 101, b: 100 }, { yellow: 1, magenta: 0, cyan: 0, brightness: 50 },
      { r: 100, g: 101, b: 100 }, { yellow: 2, magenta: 0, cyan: 0, brightness: 70 })).toBe(true);
  });
});
