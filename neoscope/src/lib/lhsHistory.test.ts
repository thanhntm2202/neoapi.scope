import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendLhsNowSample,
  buildLhs5mChartModel,
  extractRecentBarsLhs5m,
  LHS_WINDOW_MS,
} from './lhsHistory.ts';

test('appendLhsNowSample appends valid lhsNow and prunes samples older than 5 minutes', () => {
  const t0 = Date.parse('2026-11-24T03:00:00.000Z');
  let series = appendLhsNowSample([], 55.2, t0);
  series = appendLhsNowSample(series, 56.1, t0 + 120_000);
  series = appendLhsNowSample(series, 57.4, t0 + LHS_WINDOW_MS + 10_000); // t0 is now > 5m old

  assert.equal(series.length, 2);
  assert.equal(series[0].lhs, 56.1);
  assert.equal(series[1].lhs, 57.4);

  // Ignores null/NaN while still pruning
  const afterNull = appendLhsNowSample(series, null, t0 + LHS_WINDOW_MS + 20_000);
  assert.equal(afterNull.length, 2);
});

test('extractRecentBarsLhs5m computes cross-sectional median LHS within trailing 5m bars', () => {
  const t0 = Date.parse('2026-11-16T02:20:00.000Z');
  const bars = [
    { symbol: 'HPG', bar_ts_ms: t0, lhs: 70 },
    { symbol: 'DIG', bar_ts_ms: t0, lhs: 30 },
    { symbol: 'HPG', bar_ts_ms: t0 + 360_000, lhs: 74 },
    { symbol: 'DIG', bar_ts_ms: t0 + 360_000, lhs: 34 },
    { symbol: 'HPG', bar_ts_ms: t0 + 480_000, lhs: 76 },
    { symbol: 'DIG', bar_ts_ms: t0 + 480_000, lhs: 36 },
  ];

  // Max is t0 + 480s; cutoff = t0 + 180s -> t0 should be excluded, leaving 2 buckets
  const res = extractRecentBarsLhs5m(bars, ['HPG', 'DIG']);
  assert.equal(res.length, 2);
  assert.equal(res[0].lhs, 54);
  assert.equal(res[1].lhs, 56);
});

test('buildLhs5mChartModel uses LIVE_SSE when >=2 points exist and BARS_5M baseline otherwise', () => {
  const now = Date.parse('2026-11-24T03:20:00.000Z');
  const barSeed = [
    { symbol: 'FPT', bar_ts_ms: now - 240_000, lhs: 61 },
    { symbol: 'FPT', bar_ts_ms: now - 180_000, lhs: 62 },
    { symbol: 'FPT', bar_ts_ms: now - 120_000, lhs: 63 },
  ];

  const fallbackModel = buildLhs5mChartModel({
    liveSamples: [{ tsMs: now, label: '10:20:00', lhs: 63.5 }],
    barsLhs: barSeed,
    activeSymbols: ['FPT'],
    nowMs: now,
  });
  assert.equal(fallbackModel.source, 'BARS_5M');
  assert.equal(fallbackModel.points.length, 3);
  assert.equal(fallbackModel.delta5m, 2);

  const liveModel = buildLhs5mChartModel({
    liveSamples: [
      { tsMs: now - 30_000, label: '10:19:30', lhs: 64.0 },
      { tsMs: now, label: '10:20:00', lhs: 65.5 },
    ],
    barsLhs: barSeed,
    activeSymbols: ['FPT'],
    nowMs: now,
  });
  assert.equal(liveModel.source, 'LIVE_SSE');
  assert.equal(liveModel.latest, 65.5);
  assert.equal(liveModel.delta5m, 1.5);
  assert.ok(liveModel.domain[0] < 64 && liveModel.domain[1] > 65.5);
});
