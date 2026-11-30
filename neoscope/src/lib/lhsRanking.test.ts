import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRankCrossSection } from './lhsRanking';

test('computeRankCrossSection aligns on maxMs when all symbols share the latest bar', () => {
  const res = computeRankCrossSection(
    [
      { symbol: 'HPG', group: 'large', lhs: 87.5, bar_ts: '2026-11-30T07:44:00.000Z', bar_ts_ms: 1000 },
      { symbol: 'DIG', group: 'thin', lhs: 25.0, bar_ts: '2026-11-30T07:45:00.000Z', bar_ts_ms: 2000 },
      { symbol: 'HPG', group: 'large', lhs: 80.0, bar_ts: '2026-11-30T07:45:00.000Z', bar_ts_ms: 2000 },
      { symbol: 'SSI', group: 'large', lhs: 95.0, bar_ts: '2026-11-30T07:45:00.000Z', bar_ts_ms: 2000 },
    ],
    [{ symbol: 'DIG' }, { symbol: 'HPG' }, { symbol: 'SSI' }],
  );

  assert.equal(res.isCrossSectionAligned, true);
  assert.equal(res.latestBarMs, 2000);
  assert.equal(res.latestBarTime, '14:45');
  assert.deepEqual(
    res.rows.map((r) => [r.symbol, r.lhs]),
    [
      ['DIG', 25.0],
      ['HPG', 80.0],
      ['SSI', 95.0],
    ],
  );
});

test('computeRankCrossSection falls back to latest bar per symbol when live maxMs is partial', () => {
  const res = computeRankCrossSection(
    [
      { symbol: 'DIG', group: 'thin', lhs: 30.0, bar_ts: '2026-11-30T07:44:00.000Z', bar_ts_ms: 1000 },
      { symbol: 'HPG', group: 'large', lhs: 85.0, bar_ts: '2026-11-30T07:44:00.000Z', bar_ts_ms: 1000 },
      { symbol: 'SSI', group: 'large', lhs: 92.0, bar_ts: '2026-11-30T07:45:00.000Z', bar_ts_ms: 2000 },
    ],
    [{ symbol: 'DIG' }, { symbol: 'HPG' }, { symbol: 'SSI' }],
  );

  assert.equal(res.isCrossSectionAligned, false);
  assert.deepEqual(
    res.rows.map((r) => [r.symbol, r.lhs]),
    [
      ['DIG', 30.0],
      ['HPG', 85.0],
      ['SSI', 92.0],
    ],
  );
});

test('computeRankCrossSection parses ISO bar_ts when bar_ts_ms is omitted and ignores null lhs', () => {
  const res = computeRankCrossSection(
    [
      { symbol: 'VCB', group: 'large', lhs: null, bar_ts: '2026-11-30T07:45:00.000Z' },
      { symbol: 'FPT', group: 'large', lhs: 72.5, bar_ts: '2026-11-30T07:45:00.000Z' },
      { symbol: 'PDR', group: 'thin', lhs: 12.5, bar_ts: '2026-11-30T07:45:00.000Z' },
    ],
    [{ symbol: 'VCB' }, { symbol: 'FPT' }, { symbol: 'PDR' }],
  );

  assert.deepEqual(
    res.rows.map((r) => r.symbol),
    ['PDR', 'FPT'],
  );
  assert.equal(res.latestBarTime, '14:45');
});
