import { expect, test } from 'vitest';
import { getMonitorMode, MONITOR_LABELS } from '../monitor.js';

test('an online bridge awaiting its first frame is not reported as stopped', () => {
  const mode = getMonitorMode({ connected: true, streamWanted: true, streamRetryScheduled: true, streaming: false }, false);
  expect(mode).toBe('waiting');
  expect(MONITOR_LABELS[mode].signal).toBe('NO FRAME');
});

test('a decoded current frame is required for the live indicator', () => {
  expect(getMonitorMode({ connected: true, streaming: true }, false)).toBe('waiting');
  expect(getMonitorMode({ connected: true, streaming: true }, true)).toBe('live');
  expect(getMonitorMode({ connected: true, streaming: false }, true)).toBe('stopped');
  expect(getMonitorMode({ connected: false, streaming: true }, true)).toBe('offline');
});
