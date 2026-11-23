import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkForeignRoomFeasibility,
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
});

test('SSI never infers buy/sell flow from foreign net fields while separating CONFIRMED room audit', () => {
  const summary = summarizeForeignFlow([
    {
      ts: '2026-11-23T09:00:00+07:00',
      f_remain: 800_000_000,
      f_room: 1_000_000_000,
      d_f_net_val: 50_000_000,
      d_val: 200_000_000,
    },
  ], 'SSI');
  assert.equal(summary.flowSeries.length, 0);
  assert.equal(summary.netFlowWindow, 0);
  assert.equal(summary.buyFlowCount, 0);
  assert.equal(summary.sellFlowCount, 0);
  assert.equal(summary.netParticipationPct, null);
  assert.equal(summary.contractAudit.roomState, 'CONFIRMED');
  assert.equal(summary.contractAudit.flowState, 'LOCKED_SSI');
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
