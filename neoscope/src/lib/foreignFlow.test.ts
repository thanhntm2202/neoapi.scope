import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkForeignRoomFeasibility,
  computeRoomExhaustionAlert,
  roomRiskBand,
  summarizeForeignFlow,
} from './foreignFlow.ts';

test('room risk bands use 20/10/5 percent thresholds', () => {
  assert.equal(roomRiskBand(25), 'SUFFICIENT');
  assert.equal(roomRiskBand(15), 'WATCH');
  assert.equal(roomRiskBand(7), 'LOW');
  assert.equal(roomRiskBand(4), 'CRITICAL');
  assert.equal(roomRiskBand(null), 'NO_DATA');
});

test('foreign room summary calculates remaining percentage, burn rate, time-to-critical, and remain value VND', () => {
  const t0 = Date.parse('2026-11-23T09:00:00+07:00');
  const t1 = Date.parse('2026-11-23T11:00:00+07:00'); // +2 hours
  const summary = summarizeForeignFlow([
    {
      ts: '2026-11-23T09:00:00+07:00',
      ts_ms: t0,
      f_remain: 25_000_000,
      f_room: 100_000_000,
      mid: 30_000,
    },
    {
      ts: '2026-11-23T11:00:00+07:00',
      ts_ms: t1,
      f_remain: 15_000_000,
      f_room: 100_000_000,
      mid: 30_000,
    },
  ], 'NEO');

  assert.equal(summary.latestRemain, 15_000_000);
  assert.equal(summary.latestRoom, 100_000_000);
  assert.equal(summary.latestRemainValueVnd, 450_000_000_000);
  assert.equal(summary.remainPct, 15);
  assert.equal(summary.lowRemainPct, 15);
  assert.equal(summary.peakRemainPct, 25);
  assert.equal(summary.consumedPct, 85);
  assert.equal(summary.changePctPoints, -10);
  assert.equal(summary.roomBurnRateSharesPerHr, 5_000_000);
  assert.equal(summary.roomBurnRatePctPtsPerHr, 5);
  assert.equal(summary.estHoursToCritical5Pct, 2); // (15 - 5) / 5 = 2h
  assert.equal(summary.riskBand, 'WATCH');
  assert.equal(summary.contractAudit.roomState, 'CONFIRMED');
  assert.equal(summary.exhaustionAlert.level, 'CRITICAL');
  assert.equal(summary.exhaustionAlert.estHoursToZero, 3); // 15 / 5 = 3h
});

test('SSI supports full CONFIRMED foreign flow and DERIVED_ROOM fallback when only f_remain is present', () => {
  const ssiConfirmed = summarizeForeignFlow([
    {
      ts: '2026-11-23T09:00:00+07:00',
      f_remain: 800_000_000,
      f_room: 1_000_000_000,
      d_f_net_val: 50_000_000,
      d_val: 200_000_000,
      mid: 30_000,
    },
  ], 'SSI');
  assert.equal(ssiConfirmed.flowSeries.length, 1);
  assert.equal(ssiConfirmed.netFlowWindow, 50_000_000);
  assert.equal(ssiConfirmed.buyFlowCount, 1);
  assert.equal(ssiConfirmed.netParticipationPct, 25);
  assert.equal(ssiConfirmed.contractAudit.roomState, 'CONFIRMED');
  assert.equal(ssiConfirmed.contractAudit.flowState, 'CONFIRMED');

  const ssiRoomFallback = summarizeForeignFlow([
    {
      ts: '2026-11-23T09:00:00+07:00',
      f_remain: 10_000_000,
      f_room: 100_000_000,
      mid: 30_000,
      d_val: 100_000_000,
    },
    {
      ts: '2026-11-23T09:05:00+07:00',
      f_remain: 9_900_000,
      f_room: 100_000_000,
      mid: 30_200,
      d_val: 200_000_000,
    },
  ], 'SSI');
  assert.equal(ssiRoomFallback.contractAudit.flowState, 'DERIVED_ROOM');
  assert.equal(ssiRoomFallback.netFlowWindow, 100_000 * 30_200);
  assert.equal(ssiRoomFallback.buyFlowCount, 1);
});

test('confirmed NEO flow computes cumulative series, turnover participation, and impulse stats', () => {
  const summary = summarizeForeignFlow([
    { ts: '2026-11-23T09:00:00+07:00', d_f_net_val: 20_000_000, d_val: 100_000_000, mid: 30_000, spread_bps: 15 },
    { ts: '2026-11-23T09:01:00+07:00', d_f_net_val: 30_000_000, d_val: 100_000_000, mid: 30_150, spread_bps: 12 },
    { ts: '2026-11-23T09:02:00+07:00', d_f_net_val: -10_000_000, d_val: 200_000_000, mid: 30_100, spread_bps: 18 },
  ], 'NEO');

  assert.equal(summary.netFlowWindow, 40_000_000);
  assert.equal(summary.grossFlowWindow, 60_000_000);
  assert.equal(summary.totalTurnoverWindowVnd, 400_000_000);
  assert.equal(summary.netParticipationPct, 10); // 40M / 400M = 10%
  assert.equal(summary.grossForeignSharePct, 15); // 60M / 400M = 15%
  assert.equal(summary.flowSeries[2].cumulativeNet, 40_000_000);
  assert.equal(summary.buyFlowCount, 2);
  assert.equal(summary.sellFlowCount, 1);
  assert.equal(summary.impulseStats.regimeVerdict, 'Dẫn dắt đẩy giá');
  assert.ok((summary.impulseStats.posReturnBpsMean ?? 0) > 40);
});

test('checkForeignRoomFeasibility flags EXCEEDS_ROOM, TIGHT, OK, and sell-side NOT_APPLICABLE', () => {
  const exceed = checkForeignRoomFeasibility({
    side: 1,
    orderQtyShares: 200_000,
    fRemainShares: 120_000,
    fRoomShares: 5_000_000,
  });
  assert.equal(exceed.status, 'EXCEEDS_ROOM');
  assert.equal(exceed.shortfallShares, 80_000);

  const tight = checkForeignRoomFeasibility({
    side: 1,
    orderQtyShares: 80_000,
    fRemainShares: 120_000,
    fRoomShares: 5_000_000,
  });
  assert.equal(tight.status, 'TIGHT');

  const ok = checkForeignRoomFeasibility({
    side: 1,
    orderQtyShares: 10_000,
    fRemainShares: 2_000_000,
    fRoomShares: 5_000_000,
  });
  assert.equal(ok.status, 'OK');

  const sell = checkForeignRoomFeasibility({
    side: -1,
    orderQtyShares: 500_000,
    fRemainShares: 10_000,
    fRoomShares: 5_000_000,
  });
  assert.equal(sell.status, 'NOT_APPLICABLE');
});

test('summarizeForeignFlow carries forward last valid mid when closing ATC snapshot has null mid', () => {
  const summary = summarizeForeignFlow([
    { ts: '2026-11-23T14:29:00+07:00', f_remain: 10_000_000, f_room: 50_000_000, mid: 60_000 },
    { ts: '2026-11-23T14:44:00+07:00', f_remain: 10_000_000, f_room: 50_000_000, mid: null },
  ], 'NEO');
  assert.equal(summary.latestRemainValueVnd, 600_000_000_000);
});

test('computeRoomExhaustionAlert detects EXHAUSTED, WARNING, REFILLING, and acceleration', () => {
  const t0 = Date.parse('2026-11-23T09:00:00+07:00');
  const exhausted = computeRoomExhaustionAlert({
    roomSeries: [{ tsMs: t0, remain: 0, total: 100_000_000, remainPct: 0 }],
  });
  assert.equal(exhausted.level, 'EXHAUSTED');

  const warningWithAccel = computeRoomExhaustionAlert({
    roomSeries: [
      { tsMs: t0, remain: 15_000_000, total: 100_000_000, remainPct: 15.0 },
      { tsMs: t0 + 1_800_000, remain: 14_800_000, total: 100_000_000, remainPct: 14.8 },
      { tsMs: t0 + 3_600_000, remain: 14_500_000, total: 100_000_000, remainPct: 14.5 },
      { tsMs: t0 + 5_400_000, remain: 12_500_000, total: 100_000_000, remainPct: 12.5 },
      { tsMs: t0 + 7_200_000, remain: 10_500_000, total: 100_000_000, remainPct: 10.5 },
      { tsMs: t0 + 9_000_000, remain: 8_500_000, total: 100_000_000, remainPct: 8.5 },
    ],
  });
  assert.equal(warningWithAccel.level, 'CRITICAL');
  assert.equal(warningWithAccel.trendDirection, 'ACCELERATING');

  const refilling = computeRoomExhaustionAlert({
    roomSeries: [
      { tsMs: t0, remain: 22_000_000, total: 100_000_000, remainPct: 22.0 },
      { tsMs: t0 + 3_600_000, remain: 25_000_000, total: 100_000_000, remainPct: 25.0 },
    ],
  });
  assert.equal(refilling.level, 'REFILLING');
  assert.equal(refilling.trendDirection, 'REFILLING');
});

import {
  buildForeignNetFlowChartPoints,
  evaluateRoomExhaustionVsHistory,
} from './foreignFlow.ts';

test('evaluateRoomExhaustionVsHistory triggers WARNING/CRITICAL when decay exceeds 10-session historical speed', () => {
  const t0 = Date.parse('2026-11-23T09:00:00+07:00');
  const fastDecay = computeRoomExhaustionAlert({
    roomSeries: [
      { tsMs: t0, remain: 25_000_000, total: 100_000_000, remainPct: 25.0 },
      { tsMs: t0 + 3_600_000, remain: 23_200_000, total: 100_000_000, remainPct: 23.2 }, // 1.80 đpt/h
    ],
  });
  const cmp = evaluateRoomExhaustionVsHistory({
    exhaustion: fastDecay,
    histRemainPcts: [28, 27, 26, 25],
    avgDailyRoomDecayPctPts: 1.8, // 1.8 / 4.5 = 0.40 đpt/h -> 1.80 / 0.40 = 4.5x!
  });
  assert.equal(cmp.exceedsHistoricalSpeed, true);
  assert.equal(cmp.severity, 'WARNING');
  assert.ok((cmp.speedRatio ?? 0) > 4);

  const slowDecay = computeRoomExhaustionAlert({
    roomSeries: [
      { tsMs: t0, remain: 35_000_000, total: 100_000_000, remainPct: 35.0 },
      { tsMs: t0 + 3_600_000, remain: 34_900_000, total: 100_000_000, remainPct: 34.9 }, // 0.10 đpt/h
    ],
  });
  const calmCmp = evaluateRoomExhaustionVsHistory({
    exhaustion: slowDecay,
    histRemainPcts: [35, 36],
    avgDailyRoomDecayPctPts: 0.9, // 0.20 đpt/h
  });
  assert.equal(calmCmp.exceedsHistoricalSpeed, false);
  assert.equal(calmCmp.severity, 'NORMAL');
});

test('buildForeignNetFlowChartPoints merges intraday flow, room %, and 10-session MA10 cleanly', () => {
  const summary = summarizeForeignFlow([
    { ts: '2026-11-23T09:00:00+07:00', f_remain: 30_000_000, f_room: 100_000_000, d_f_net_val: 1_500_000_000 },
    { ts: '2026-11-23T09:05:00+07:00', f_remain: 29_500_000, f_room: 100_000_000, d_f_net_val: 2_500_000_000 },
  ], 'NEO');
  const pts = buildForeignNetFlowChartPoints({
    summary,
    ma10DailyNetVnd: 12_000_000_000,
    histSeries: [
      { session: 'SYNTH_2026-11-12', remainPct: 31, foreignNetVnd: 10e9, netFlowMa10Vnd: 9e9, dailyRoomDeltaPctPts: -0.5, roomDeltaMa10PctPts: -0.4 },
      { session: 'SYNTH_2026-11-13', remainPct: 29.5, foreignNetVnd: 14e9, netFlowMa10Vnd: 12e9, dailyRoomDeltaPctPts: -1.5, roomDeltaMa10PctPts: -0.6 },
    ],
  });
  assert.equal(pts.intradayPoints.length, 2);
  assert.equal(pts.intradayPoints[1].cumNetBillions, 4);
  assert.equal(pts.intradayPoints[1].ma10Billions, 12);
  assert.equal(pts.intradayPoints[1].remainPct, 29.5);
  assert.equal(pts.historyPoints.length, 2);
  assert.equal(pts.histAvgRemainPct, 30.25);
});

