import test from 'node:test';
import assert from 'node:assert/strict';
import { roomRiskBand, summarizeForeignFlow } from './foreignFlow.ts';

test('room risk bands use 20/10/5 percent thresholds', () => {
  assert.equal(roomRiskBand(25), 'SUFFICIENT');
  assert.equal(roomRiskBand(15), 'WATCH');
  assert.equal(roomRiskBand(7), 'LOW');
  assert.equal(roomRiskBand(4), 'CRITICAL');
  assert.equal(roomRiskBand(null), 'NO_DATA');
});

test('foreign room summary calculates remaining percentage and consumption', () => {
  const summary = summarizeForeignFlow([
    { ts: '2026-11-23T09:00:00+07:00', f_remain: 800_000_000, f_room: 1_000_000_000 },
    { ts: '2026-11-23T09:15:00+07:00', f_remain: 120_000_000, f_room: 1_000_000_000 },
  ], 'NEO');
  assert.equal(summary.latestRemain, 120_000_000);
  assert.equal(summary.latestRoom, 1_000_000_000);
  assert.equal(summary.remainPct, 12);
  assert.equal(summary.lowRemainPct, 12);
  assert.equal(summary.peakRemainPct, 80);
  assert.equal(summary.consumedPct, 88);
  assert.equal(summary.changePctPoints, -68);
  assert.equal(summary.riskBand, 'WATCH');
});

test('SSI never infers buy/sell flow from foreign net fields', () => {
  const summary = summarizeForeignFlow([
    { ts: '2026-11-23T09:00:00+07:00', f_remain: 800_000_000, f_room: 1_000_000_000, d_f_net_val: 50_000_000 },
  ], 'SSI');
  assert.equal(summary.flowSeries.length, 0);
  assert.equal(summary.netFlowWindow, 0);
  assert.equal(summary.buyFlowCount, 0);
  assert.equal(summary.sellFlowCount, 0);
});

test('confirmed NEO flow separates positive and negative net periods', () => {
  const summary = summarizeForeignFlow([
    { ts: '2026-11-23T09:00:00+07:00', d_f_net_val: 20_000_000 },
    { ts: '2026-11-23T09:01:00+07:00', d_f_net_val: -5_000_000 },
  ], 'NEO');
  assert.equal(summary.netFlowWindow, 15_000_000);
  assert.equal(summary.buyFlowCount, 1);
  assert.equal(summary.sellFlowCount, 1);
});
