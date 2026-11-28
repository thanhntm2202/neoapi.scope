import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildForeignMultiSessionHistory,
  computeSessionForeignFlowBySymbol,
  computeSessionForeignNetBySymbol,
  probeForeignContractSemantics,
} from './foreignHistoryMath.ts';

test('computeSessionForeignNetBySymbol computes CONFIRMED explicit flow and DERIVED_ROOM flow identically', () => {
  const snaps = [
    { symbol: 'HPG', ts_ms: 1000, mid: 28_000, d_f_net_val: 250_000_000, f_remain: 50_000_000 },
    { symbol: 'HPG', ts_ms: 2000, mid: 28_100, d_f_net_val: -50_000_000, f_remain: 50_002_000 },
    { symbol: 'DIG', ts_ms: 1000, mid: 10_000, d_f_net_val: null, f_remain: 10_000_000 },
    { symbol: 'DIG', ts_ms: 2000, mid: 10_000, d_f_net_val: null, f_remain: 9_850_000 },
    { symbol: 'FPT', ts_ms: 1000, mid: 46_000, d_f_net_val: null, f_remain: null },
  ];
  const res = computeSessionForeignNetBySymbol(snaps);
  assert.equal(res.get('HPG'), 200_000_000);
  assert.equal(res.get('DIG'), 150_000 * 10_000);
  assert.equal(res.has('FPT'), false);

  const withSrc = computeSessionForeignFlowBySymbol(snaps);
  assert.deepEqual(withSrc.get('HPG'), { netVal: 200_000_000, source: 'CONFIRMED' });
  assert.deepEqual(withSrc.get('DIG'), { netVal: 1_500_000_000, source: 'DERIVED_ROOM' });
  assert.equal(withSrc.has('FPT'), false);
});

test('buildForeignMultiSessionHistory computes 10-session room delta, streaks, and remain VND value', () => {
  const sessionsData = [
    {
      session: '2026-11-12',
      snaps: [
        { symbol: 'HPG', ts_ms: 1000, mid: 30_000, f_remain: 30_000_000, f_room: 100_000_000, d_val: 5e9, d_f_net_val: 500_000_000 },
        { symbol: 'DIG', ts_ms: 1000, mid: 20_000, f_remain: 8_000_000, f_room: 100_000_000, d_val: 2e9, d_f_net_val: -100_000_000 },
      ],
    },
    {
      session: '2026-11-13',
      snaps: [
        { symbol: 'HPG', ts_ms: 2000, mid: 30_500, f_remain: 25_000_000, f_room: 100_000_000, d_val: 6e9, d_f_net_val: 600_000_000 },
        { symbol: 'DIG', ts_ms: 2000, mid: 19_500, f_remain: 6_000_000, f_room: 100_000_000, d_val: 2e9, d_f_net_val: -200_000_000 },
      ],
    },
    {
      session: '2026-11-16',
      snaps: [
        { symbol: 'HPG', ts_ms: 3000, mid: 31_000, f_remain: 20_000_000, f_room: 100_000_000, d_val: 10e9, d_f_net_val: 900_000_000 },
        { symbol: 'DIG', ts_ms: 3000, mid: 19_000, f_remain: 4_000_000, f_room: 100_000_000, d_val: 2e9, d_f_net_val: -50_000_000 },
      ],
    },
  ];

  const out = buildForeignMultiSessionHistory({
    symbol: 'HPG',
    sessionsData,
    watchlistSymbols: ['HPG', 'DIG'],
    provider: 'NEO',
    limit: 10,
  });

  assert.equal(out.sessionsEvaluated, 3);
  assert.equal(out.series[2].remainPct, 20);
  assert.equal(out.series[2].dailyRoomDeltaPctPts, -5);
  assert.equal(out.series[2].roomDeltaMa10PctPts, -5);
  assert.equal(out.series[2].remainValueVnd, 20_000_000 * 31_000);
  assert.ok(Math.abs((out.series[2].netFlowMa10Vnd ?? 0) - 2_000_000_000 / 3) < 1e-3);
  assert.ok(Math.abs((out.series[2].absNetFlowMa10Vnd ?? 0) - 2_000_000_000 / 3) < 1e-3);
  assert.equal(out.summary.roomDelta10sPctPts, -10); // 20% - 30%
  assert.equal(out.summary.avgDailyRoomDecayPctPts, 5); // (30 - 20) / 2 = 5 pct pts / session
  assert.equal(out.summary.estSessionsToCritical5Pct, 3); // (20 - 5) / 5 = 3 sessions
  assert.equal(out.summary.estSessionsToZero, 4); // 20 / 5 = 4 sessions
  assert.equal(out.summary.latestNetVnd, 900_000_000);
  assert.ok((out.summary.latestVsAbsMa10Ratio ?? 0) > 1.3);
  assert.equal(out.summary.cumNetVnd10s, 2_000_000_000);
  assert.equal(out.summary.consecutiveBuyStreak, 3);
  assert.equal(out.summary.consecutiveSellStreak, 0);

  // Sorted tightest room first: DIG (4% CRITICAL) before HPG (20% SUFFICIENT)
  assert.equal(out.leaderboard[0].symbol, 'DIG');
  assert.equal(out.leaderboard[0].riskBand, 'CRITICAL');
  assert.equal(out.leaderboard[0].consecutiveSellStreak, 3);
});

test('probeForeignContractSemantics confirms SSI flow when present and derives room flow cleanly when absent', () => {
  const ssiConfirmed = probeForeignContractSemantics(
    [
      {
        session: '2026-11-16',
        snaps: [
          { f_remain: 100_000, f_room: 1_000_000, d_f_net_val: 50_000_000 },
          { f_remain: 95_000, f_room: 1_000_000, d_f_net_val: 10_000_000 },
        ],
      },
    ],
    'SSI',
  );
  assert.equal(ssiConfirmed.roomContractStatus, 'CONFIRMED');
  assert.equal(ssiConfirmed.roomFieldCoveragePct, 100);
  assert.equal(ssiConfirmed.outOfBoundsRoomCount, 0);
  assert.equal(ssiConfirmed.flowContractStatus, 'CONFIRMED');

  const ssiRoomOnly = probeForeignContractSemantics(
    [
      {
        session: '2026-11-16',
        snaps: [
          { f_remain: 100_000, f_room: 1_000_000, mid: 30_000 },
          { f_remain: 90_000, f_room: 1_000_000, mid: 30_000 },
        ],
      },
    ],
    'SSI',
  );
  assert.equal(ssiRoomOnly.roomContractStatus, 'CONFIRMED');
  assert.equal(ssiRoomOnly.flowContractStatus, 'DERIVED_ROOM');

  const ssiHist = buildForeignMultiSessionHistory({
    symbol: 'SSI',
    provider: 'SSI',
    watchlistSymbols: ['SSI'],
    sessionsData: [
      { session: '2026-11-13', snaps: [{ symbol: 'SSI', ts_ms: 1000, mid: 30_000, f_remain: 10_000_000, f_room: 100_000_000 }] },
      { session: '2026-11-16', snaps: [{ symbol: 'SSI', ts_ms: 2000, mid: 31_000, f_remain: 9_000_000, f_room: 100_000_000 }] },
    ],
  });
  assert.equal(ssiHist.series[1].foreignNetVnd, 1_000_000 * 31_000);
  assert.equal(ssiHist.series[1].flowSource, 'DERIVED_ROOM');
  assert.equal(ssiHist.leaderboard[0].flowSource, 'DERIVED_ROOM');
  assert.equal(ssiHist.summary.cumNetVnd10s, 1_000_000 * 31_000);
  assert.equal(ssiHist.summary.consecutiveBuyStreak, 1);

  // Unsorted intraday snapshots should still accumulate roomDeltaNetVnd chronologically
  const unsortedHist = buildForeignMultiSessionHistory({
    symbol: 'SSI',
    provider: 'SSI',
    watchlistSymbols: ['SSI'],
    sessionsData: [
      {
        session: '2026-11-16',
        snaps: [
          { symbol: 'SSI', ts_ms: 3000, mid: 30_000, f_remain: 9_000_000, f_room: 100_000_000 },
          { symbol: 'SSI', ts_ms: 1000, mid: 30_000, f_remain: 10_000_000, f_room: 100_000_000 },
        ],
      },
    ],
  });
  assert.equal(unsortedHist.series[0].foreignNetVnd, 1_000_000 * 30_000);
});

