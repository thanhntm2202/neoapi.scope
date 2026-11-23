import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAlertEventStudy } from './alertEventStudyMath.ts';
import type { AlertRow, SnapRow } from '../src/server/types.js';

function makeSnap(tsMs: number, spreadBps: number, depthTotalVnd: number, mid: number): SnapRow {
  return {
    ts: new Date(tsMs).toISOString(),
    ts_ms: tsMs,
    seq: 1,
    symbol: 'DIG',
    session_date: '2026-11-16',
    session: 'LO_AM',
    group: 'thin',
    bucket: 2,
    mid,
    spread_bps: spreadBps,
    depth_bid_vnd: depthTotalVnd * 0.5,
    depth_ask_vnd: depthTotalVnd * 0.5,
    obi: 0.1,
    microprice: mid,
    hhi_bid: 0.4,
    hhi_ask: 0.4,
    d_vol: 1000,
    d_val: 20_000_000,
    d_f_net_val: 0,
    bid1: mid - 50,
    bid2: mid - 100,
    bid3: mid - 150,
    ask1: mid + 50,
    ask2: mid + 100,
    ask3: mid + 150,
    bidvol1: 1000,
    bidvol2: 1000,
    bidvol3: 1000,
    askvol1: 1000,
    askvol2: 1000,
    askvol3: 1000,
    last_price: mid,
    cum_vol: 50000,
    cum_val: 1e9,
    f_remain: 100000,
    f_room: 1000000,
    flags: null,
    n_flags: 0,
    ref: 20000,
    ceiling: 21400,
    floor: 18600,
  };
}

test('computeAlertEventStudy detects spread widening, depth drop at t0, and 5m recovery', () => {
  const t0 = 1_794_800_000_000;
  const snaps: SnapRow[] = [
    makeSnap(t0 - 300_000, 20, 1_000_000_000, 20_000),
    makeSnap(t0 - 180_000, 20, 1_000_000_000, 20_000),
    makeSnap(t0 - 60_000, 20, 1_000_000_000, 20_000),
    makeSnap(t0 - 30_000, 25, 800_000_000, 20_020),
    makeSnap(t0, 65, 350_000_000, 20_100),
    makeSnap(t0 + 30_000, 50, 500_000_000, 20_150),
    makeSnap(t0 + 60_000, 40, 650_000_000, 20_120),
    makeSnap(t0 + 180_000, 28, 820_000_000, 20_080),
    makeSnap(t0 + 300_000, 22, 920_000_000, 20_050),
    makeSnap(t0 + 600_000, 20, 980_000_000, 20_030),
  ];

  const alerts: AlertRow[] = [
    {
      ts: new Date(t0).toISOString(),
      ts_ms: t0,
      symbol: 'DIG',
      group: 'thin',
      session_date: '2026-11-16',
      bucket: 2,
      type: 'DEPTH_EVAPORATION',
      direction: 'LOW',
      scale: 'TAIL',
      priority: 'P1',
      value: 350_000_000,
      signed_value: -350_000_000,
      mu: 1_000_000_000,
      sigma: 150_000_000,
      z: -4.2,
      pct: 0.999,
      n_train: 120,
    },
  ];

  const snapsBySession = new Map<string, SnapRow[]>([['2026-11-16', snaps]]);
  const res = computeAlertEventStudy({ alerts, snapsBySession, alertType: 'DEPTH_EVAPORATION' });

  assert.equal(res.nAlertsMatched, 1);
  assert.equal(res.summary.peakSpreadDeltaBps, 45); // 65 - 20
  assert.equal(res.summary.troughDepthPct, 35); // 350M / 1000M = 35%
  assert.equal(res.summary.post5mDepthPct, 92); // 920M / 1000M = 92%
  assert.ok((res.summary.post5mAbsMoveBps ?? 0) > 0);
  assert.ok(res.summary.verdict.includes('1 cảnh báo'));
});

test('computeAlertEventStudy filters by alertType and handles empty alerts safely', () => {
  const snapsBySession = new Map<string, SnapRow[]>();
  const res = computeAlertEventStudy({ alerts: [], snapsBySession, alertType: 'SPREAD_WIDEN' });
  assert.equal(res.nAlertsTotal, 0);
  assert.equal(res.nAlertsMatched, 0);
  assert.equal(res.summary.peakSpreadDeltaBps, null);
});
