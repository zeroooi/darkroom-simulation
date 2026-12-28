const assert = require('node:assert/strict');
const { test } = require('node:test');
const alignment = require('../public/alignment-core.js');

test('median RGB reduces sample noise deterministically', () => {
  assert.deepEqual(alignment.medianRgb([
    { r: 98, g: 110, b: 125 },
    { r: 100, g: 109, b: 128 },
    { r: 101, g: 113, b: 127 },
  ]), { r: 100, g: 110, b: 127 });
});

test('baseline solution uses the one-code tolerance to minimize YMC sum', () => {
  const solution = alignment.deriveFilters({ r: 200, g: 180, b: 160 });
  assert.equal(solution.target, 160);
  assert.equal(solution.filterTarget, 161);
  assert.deepEqual(solution.filters, { cyan: 19.5, magenta: 10.5, yellow: 0 });
});

test('feedback corrections move each filter toward the measured target', () => {
  assert.deepEqual(
    alignment.correctFilters({ r: 170, g: 90, b: 120 }, { cyan: 20, magenta: 30, yellow: 40 }, 100),
    { cyan: 52.9, magenta: 22.2, yellow: 50 },
  );
});

test('alignment allows each channel to vary by one from the RGB median', () => {
  assert.equal(alignment.isAligned({ r: 84, g: 84, b: 84 }), true);
  assert.equal(alignment.isAligned({ r: 83, g: 84, b: 85 }), true);
  assert.equal(alignment.isAligned({ r: 83, g: 83, b: 85 }), false);
  assert.equal(alignment.isBetterCandidate(
    { r: 84, g: 84, b: 84 }, { brightness: 100, yellow: 0, magenta: 20, cyan: 15 },
    { r: 84, g: 84, b: 84 }, { brightness: 100, yellow: 0, magenta: 21, cyan: 15 },
  ), true);
});
