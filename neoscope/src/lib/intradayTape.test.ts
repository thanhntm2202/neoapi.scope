import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIntradayTapeViewModel } from './intradayTape.ts';

test('buildIntradayTapeViewModel builds mirrored Bid(+)/Ask(-) depth, lunch break shape, and summary stats', () => {
  const vm = buildIntradayTapeViewModel({
    rows: [
      {
        ts: '2026-11-16T11:29:00+07:00',
        ts_ms: Date.parse('2026-11-16T11:29:00+07:00'),
        mid: 26_000,
        last_price: 26_050,
        ref: 25_800,
        spread_bps: 18,
        depth_bid_vnd: 2_500_000_000,
        depth_ask_vnd: 1_500_000_000,
      },
      {
        ts: '2026-11-16T13:01:00+07:00',
        ts_ms: Date.parse('2026-11-16T13:01:00+07:00'),
        mid: 26_300,
        last_price: 26_300,
        ref: 25_800,
        spread_bps: 14,
        depth_bid_vnd: 3_000_000_000,
        depth_ask_vnd: 4_000_000_000,
      },
    ],
    alertMarkers: [],
    showTrades: true,
    showAlertMarkers: true,
    showSpreadPane: true,
    showRefLine: true,
  });

  assert.equal(vm.summary.tickCount, 2);
  assert.equal(vm.summary.sessionHighMid, 26_300);
  assert.equal(vm.summary.sessionLowMid, 26_000);
  assert.equal(vm.summary.refPrice, 25_800);
  assert.equal(vm.summary.avgSpreadBps, 16);
  assert.ok(Math.abs((vm.summary.changePct ?? 0) - ((26_300 - 25_800) / 25_800) * 100) < 1e-6);
  assert.equal(vm.lunchBreakShapes.length, 1);

  const askTraces = vm.traces.filter((t) => t.name === 'Depth Ask (−tỷ đ)');
  assert.equal(askTraces.length, 2);
  // First segment ask should be negative -1.5, customdata positive +1.5
  assert.equal(askTraces[0].y[0], -1.5);
  assert.equal(askTraces[0].customdata[0], 1.5);

  const spreadTraces = vm.traces.filter((t) => t.name === 'Spread (bps)');
  assert.equal(spreadTraces.length, 2);
  assert.equal(spreadTraces[0].yaxis, 'y2');
});

test('buildIntradayTapeViewModel falls back cleanly to last_price on REST-only frames without bid/ask book', () => {
  const vm = buildIntradayTapeViewModel({
    rows: [
      {
        ts: '2026-11-24T02:00:00.000Z',
        ts_ms: Date.parse('2026-11-24T02:00:00.000Z'),
        mid: null,
        last_price: 46_500,
        ref: 46_000,
        spread_bps: null,
        depth_bid_vnd: null,
        depth_ask_vnd: null,
      },
      {
        ts: '2026-11-24T02:01:00.000Z',
        ts_ms: Date.parse('2026-11-24T02:01:00.000Z'),
        mid: null,
        last_price: 46_850,
        ref: 46_000,
        spread_bps: null,
        depth_bid_vnd: null,
        depth_ask_vnd: null,
      },
    ],
    alertMarkers: [],
    showTrades: false,
    showAlertMarkers: true,
    showSpreadPane: false,
    showRefLine: true,
  });

  assert.equal(vm.summary.sessionOpenMid, 46_500);
  assert.equal(vm.summary.sessionCloseMid, 46_850);
  assert.equal(vm.summary.sessionHighMid, 46_850);
  assert.equal(vm.summary.sessionLowMid, 46_500);
  assert.ok(Math.abs((vm.summary.changePct ?? 0) - ((46_850 - 46_000) / 46_000) * 100) < 1e-6);
  const lineTrace = vm.traces.find((t) => t.name === 'Giá khớp / OHLC (REST)');
  assert.ok(lineTrace);
  assert.deepEqual(lineTrace.y, [46_500, 46_850]);
});
