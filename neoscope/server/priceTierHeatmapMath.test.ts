import test from 'node:test';
import assert from 'node:assert/strict';
import type { SnapRow } from '../src/server/types.js';
import { buildPriceTierLiquidityHeatmap } from './priceTierHeatmapMath.ts';

function makeSnap(partial: Partial<SnapRow> & { ts: string; ts_ms: number }): SnapRow {
  return {
    ts: partial.ts,
    ts_ms: partial.ts_ms,
    seq: partial.seq ?? 1,
    symbol: partial.symbol ?? 'HPG',
    session_date: partial.session_date ?? '2026-11-16',
    session: partial.session ?? 'LO_AM',
    group: partial.group ?? 'large',
    bucket: partial.bucket ?? 1,
    mid: partial.mid ?? 29850,
    spread_bps: partial.spread_bps ?? 16.7,
    depth_bid_vnd: partial.depth_bid_vnd ?? 1e9,
    depth_ask_vnd: partial.depth_ask_vnd ?? 1e9,
    obi: partial.obi ?? 0,
    microprice: partial.microprice ?? 29850,
    hhi_bid: partial.hhi_bid ?? 0.4,
    hhi_ask: partial.hhi_ask ?? 0.4,
    d_vol: partial.d_vol ?? 0,
    d_val: partial.d_val ?? 0,
    d_f_net_val: partial.d_f_net_val ?? 0,
    bid1: partial.bid1 ?? 29800,
    bid2: partial.bid2 ?? 29750,
    bid3: partial.bid3 ?? 29700,
    ask1: partial.ask1 ?? 29900,
    ask2: partial.ask2 ?? 29950,
    ask3: partial.ask3 ?? 30000,
    bidvol1: partial.bidvol1 ?? 10_000,
    bidvol2: partial.bidvol2 ?? 10_000,
    bidvol3: partial.bidvol3 ?? 10_000,
    askvol1: partial.askvol1 ?? 10_000,
    askvol2: partial.askvol2 ?? 10_000,
    askvol3: partial.askvol3 ?? 10_000,
    last_price: partial.last_price ?? 29850,
    cum_vol: partial.cum_vol ?? 100_000,
    cum_val: partial.cum_val ?? 3e9,
    f_remain: null,
    f_room: null,
    flags: null,
    n_flags: 0,
    ref: 29850,
    ceiling: 31900,
    floor: 27800,
  };
}

test('buildPriceTierLiquidityHeatmap identifies support, resistance, and POC across price tiers', () => {
  // 09:20 VN = 02:20 UTC; 10:05 VN = 03:05 UTC
  const snaps: SnapRow[] = [
    makeSnap({
      ts: '2026-11-16T02:20:00Z',
      ts_ms: Date.parse('2026-11-16T02:20:00Z'),
      mid: 29850,
      bid1: 29800,
      bid2: 29500,
      bid3: 29200,
      bidvol1: 15_000,
      bidvol2: 120_000, // Heavy microstructure support near 29,500
      bidvol3: 10_000,
      ask1: 29900,
      ask2: 30200,
      ask3: 30500,
      askvol1: 12_000,
      askvol2: 95_000, // Heavy microstructure resistance near 30,200
      askvol3: 10_000,
      last_price: 29850,
      d_vol: 25_000,
    }),
    makeSnap({
      ts: '2026-11-16T03:05:00Z',
      ts_ms: Date.parse('2026-11-16T03:05:00Z'),
      mid: 29850,
      bid1: 29800,
      bid2: 29500,
      bid3: 29200,
      bidvol1: 15_000,
      bidvol2: 140_000,
      bidvol3: 10_000,
      ask1: 29900,
      ask2: 30200,
      ask3: 30500,
      askvol1: 12_000,
      askvol2: 105_000,
      askvol3: 10_000,
      last_price: 29900,
      d_vol: 35_000,
    }),
  ];

  const res = buildPriceTierLiquidityHeatmap({
    symbol: 'HPG',
    session: '2026-11-16',
    snaps,
    bins: 10,
  });

  assert.equal(res.symbol, 'HPG');
  assert.equal(res.snapCount, 2);
  assert.deepEqual(res.xSlots, ['09:15', '10:00']);
  assert.equal(res.tiers.length, 10);
  assert.ok(res.supportZone !== null);
  assert.ok(res.resistanceZone !== null);
  assert.ok(res.pocTier !== null);

  // Support should center around 29,500 and resistance around 30,200
  assert.ok(res.supportZone!.low <= 29500 && res.supportZone!.high >= 29500);
  assert.ok(res.resistanceZone!.low <= 30200 && res.resistanceZone!.high >= 30200);
  assert.ok(res.supportZone!.avgBidQty > res.supportZone!.avgAskQty);
  assert.ok(res.resistanceZone!.avgAskQty > res.resistanceZone!.avgBidQty);

  // 2D matrix dimensions match bins x xSlots
  assert.equal(res.zTotalQty.length, 10);
  assert.equal(res.zTotalQty[0].length, 2);
  assert.equal(res.zNetBidAskQty.length, 10);
  assert.equal(res.zTradeQty.length, 10);
});

test('buildPriceTierLiquidityHeatmap handles empty snapshots safely without throwing', () => {
  const res = buildPriceTierLiquidityHeatmap({
    symbol: 'VCB',
    session: '2026-11-16',
    snaps: [],
    bins: 12,
  });

  assert.equal(res.snapCount, 0);
  assert.equal(res.tiers.length, 0);
  assert.equal(res.supportZone, null);
  assert.equal(res.resistanceZone, null);
  assert.equal(res.pocTier, null);
});
