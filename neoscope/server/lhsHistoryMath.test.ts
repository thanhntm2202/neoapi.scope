import test from 'node:test';
import assert from 'node:assert/strict';
import type { BarRow } from '../src/server/types.js';
import { buildSymbolLhsHistory } from './lhsHistoryMath.ts';

function makeBar(partial: Partial<BarRow> & { session_date: string; symbol: string; bar_ts_ms: number; lhs: number | null }): BarRow {
  return {
    symbol: partial.symbol,
    bar_ts: new Date(partial.bar_ts_ms).toISOString(),
    bar_ts_ms: partial.bar_ts_ms,
    session_date: partial.session_date,
    group: partial.group ?? 'large',
    bucket: partial.bucket ?? 1,
    d_vol: partial.d_vol ?? 10_000,
    ret_bps: partial.ret_bps ?? 0,
    spread_bps: partial.spread_bps ?? 10,
    depth_bid_vnd: partial.depth_bid_vnd ?? 1e9,
    depth_ask_vnd: partial.depth_ask_vnd ?? 1e9,
    obi_last: partial.obi_last ?? 0,
    illiq: partial.illiq ?? 0.1,
    lhs: partial.lhs,
    r_tightness: partial.r_tightness ?? 0.6,
    r_depth: partial.r_depth ?? 0.6,
    r_immediacy: partial.r_immediacy ?? 0.6,
    r_stability: partial.r_stability ?? 0.6,
    r_balance: partial.r_balance ?? 0.6,
  };
}

test('buildSymbolLhsHistory caps to latest 10 sessions, computes quartiles, watchlist median, and improving trend', () => {
  const sessions = Array.from({ length: 12 }, (_, idx) => `2026-11-${String(idx + 1).padStart(2, '0')}`);
  const barsLhs: BarRow[] = [];

  sessions.forEach((sess, sIdx) => {
    const baseMs = Date.parse(`${sess}T02:30:00Z`);
    const targetClose = 50 + sIdx * 2.5; // Monotonically improves
    barsLhs.push(
      makeBar({
        session_date: sess,
        symbol: 'HPG',
        bar_ts_ms: baseMs,
        lhs: targetClose - 6,
        r_depth: 0.4 + sIdx * 0.04,
      }),
      makeBar({
        session_date: sess,
        symbol: 'HPG',
        bar_ts_ms: baseMs + 60_000,
        lhs: targetClose - 2,
        r_depth: 0.4 + sIdx * 0.04,
      }),
      makeBar({
        session_date: sess,
        symbol: 'HPG',
        bar_ts_ms: baseMs + 120_000,
        lhs: targetClose,
        r_depth: 0.4 + sIdx * 0.04,
      }),
      makeBar({
        session_date: sess,
        symbol: 'VCB',
        bar_ts_ms: baseMs + 120_000,
        lhs: 70,
      }),
    );
  });

  const res = buildSymbolLhsHistory({
    symbol: 'HPG',
    sessions,
    barsLhs,
    watchlistSymbols: ['HPG', 'VCB'],
    limit: 10,
  });

  assert.equal(res.sessionsEvaluated, 10);
  assert.equal(res.validSessions, 10);
  assert.equal(res.series[0].session, '2026-11-03');
  assert.equal(res.series[9].session, '2026-11-12');

  // First included session (sIdx=2 -> 55), last (sIdx=11 -> 77.5)
  assert.equal(res.series[0].lhsClose, 55);
  assert.equal(res.series[9].lhsClose, 77.5);
  assert.equal(res.summary.deltaPts, 22.5);
  assert.equal(res.summary.trendLabel, 'Cải thiện');
  assert.ok((res.summary.slopePerSession ?? 0) > 2.4);
  assert.equal(res.summary.bestSession?.session, '2026-11-12');
  assert.equal(res.summary.weakestSession?.session, '2026-11-03');

  // Watchlist median of [55, 70] = 62.5
  assert.equal(res.series[0].watchlistMedian, 62.5);
  assert.equal(res.series[0].deltaVsWatchlist, -7.5);
  assert.equal(res.summary.driverComponent?.key, 'depth');
  assert.ok((res.summary.driverComponent?.deltaPctPts ?? 0) > 30);
});

test('buildSymbolLhsHistory detects weakening trend and safely handles empty or missing bars', () => {
  const sessions = ['2026-11-10', '2026-11-11', '2026-11-12'];
  const bars: BarRow[] = [
    makeBar({ session_date: '2026-11-10', symbol: 'DIG', group: 'thin', bar_ts_ms: 1000, lhs: 48 }),
    makeBar({ session_date: '2026-11-11', symbol: 'DIG', group: 'thin', bar_ts_ms: 2000, lhs: 42 }),
    makeBar({ session_date: '2026-11-12', symbol: 'DIG', group: 'thin', bar_ts_ms: 3000, lhs: 34 }),
  ];

  const weaken = buildSymbolLhsHistory({ symbol: 'DIG', sessions, barsLhs: bars, limit: 10 });
  assert.equal(weaken.group, 'thin');
  assert.equal(weaken.summary.trendLabel, 'Suy yếu');
  assert.equal(weaken.summary.deltaPts, -14);

  const empty = buildSymbolLhsHistory({ symbol: 'VCB', sessions, barsLhs: [], limit: 10 });
  assert.equal(empty.validSessions, 0);
  assert.equal(empty.summary.trendLabel, 'Thiếu dữ liệu');
  assert.equal(empty.summary.latestLhs, null);
});
