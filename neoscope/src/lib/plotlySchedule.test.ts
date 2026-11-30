import test from 'node:test';
import assert from 'node:assert/strict';
import { decidePlotSchedule } from './plotlySchedule';

test('decidePlotSchedule runs immediately via rAF on first mount or after interval', () => {
  assert.deepEqual(
    decidePlotSchedule('sig-1', {
      renderedSig: null,
      hasDomRendered: false,
      hasPendingTimer: false,
      lastPlotTimeMs: 0,
      nowMs: 100,
      minIntervalMs: 450,
    }),
    { action: 'raf' },
  );

  // If DOM has not rendered yet even if renderedSig was cleared/missing, do not skip
  assert.deepEqual(
    decidePlotSchedule('sig-1', {
      renderedSig: 'sig-1',
      hasDomRendered: false,
      hasPendingTimer: false,
      lastPlotTimeMs: 0,
      nowMs: 120,
      minIntervalMs: 450,
    }),
    { action: 'raf' },
  );
});

test('decidePlotSchedule skips only when signature is already rendered in DOM', () => {
  assert.deepEqual(
    decidePlotSchedule('sig-1', {
      renderedSig: 'sig-1',
      hasDomRendered: true,
      hasPendingTimer: false,
      lastPlotTimeMs: 100,
      nowMs: 120,
      minIntervalMs: 450,
    }),
    { action: 'skip' },
  );
});

test('decidePlotSchedule coalesces rapid updates instead of cancelling pending timer', () => {
  assert.deepEqual(
    decidePlotSchedule('sig-2', {
      renderedSig: 'sig-1',
      hasDomRendered: true,
      hasPendingTimer: true,
      lastPlotTimeMs: 100,
      nowMs: 250,
      minIntervalMs: 450,
    }),
    { action: 'coalesce' },
  );

  assert.deepEqual(
    decidePlotSchedule('sig-2', {
      renderedSig: 'sig-1',
      hasDomRendered: true,
      hasPendingTimer: false,
      lastPlotTimeMs: 100,
      nowMs: 250,
      minIntervalMs: 450,
    }),
    { action: 'delay', delayMs: 300 },
  );
});
