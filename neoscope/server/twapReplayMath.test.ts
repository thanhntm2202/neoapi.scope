import test from 'node:test';
import assert from 'node:assert/strict';
import { runTwapSequentialReplay } from './twapReplayMath.ts';
import type { SnapRow } from '../src/server/types.ts';

function makeSnap(tsIso: string, overrides: Partial<SnapRow> = {}): SnapRow {
  const ts_ms = Date.parse(tsIso);
  return {
    ts: tsIso,
    ts_ms,
    seq: 1,
    symbol: 'HPG',
    session_date: '2026-11-16',
    session: 'LO_AM',
    group: 'large',
    bucket: 1,
    ref: 30_000,
    ceiling: 32_100,
    floor: 27_900,
    bid1: 29_950,
    bidvol1: 10_000,
    bid2: 29_900,
    bidvol2: 15_000,
    bid3: 29_850,
    bidvol3: 20_000,
    ask1: 30_050,
    askvol1: 10_000,
    ask2: 30_100,
    askvol2: 15_000,
    ask3: 30_150,
    askvol3: 20_000,
    last_price: 30_000,
    cum_vol: 100_000,
    cum_val: 3_000_000_000,
    d_vol: 8_000,
    d_val: 240_000_000,
    mid: 30_000,
    spread_bps: 33.33,
    depth_bid_vnd: 1_345_000_000,
    depth_ask_vnd: 1_354_500_000,
    obi: 0,
    microprice: 30_000,
    hhi_bid: 0.35,
    hhi_ask: 0.35,
    d_f_net_val: 0,
    f_remain: 100_000_000,
    f_room: 200_000_000,
    flags: null,
    n_flags: 0,
    ...overrides,
  };
}

test('runTwapSequentialReplay executes slices sequentially across snapshots and computes replenishment gap', () => {
  const snaps: SnapRow[] = [
    makeSnap('2026-11-16T09:30:00+07:00', { mid: 30_000, bid1: 29_950, bidvol1: 8_000, bid2: 29_900, bidvol2: 8_000 }),
    makeSnap('2026-11-16T09:30:30+07:00', { mid: 29_900, bid1: 29_850, bidvol1: 8_000, bid2: 29_800, bidvol2: 8_000 }),
    makeSnap('2026-11-16T09:31:00+07:00', { mid: 29_800, bid1: 29_750, bidvol1: 8_000, bid2: 29_700, bidvol2: 8_000 }),
    makeSnap('2026-11-16T09:31:30+07:00', { mid: 29_750, bid1: 29_700, bidvol1: 12_000, bid2: 29_650, bidvol2: 12_000 }),
  ];

  const out = runTwapSequentialReplay({
    symbol: 'HPG',
    snapsSym: snaps,
    ts0Ms: Date.parse('2026-11-16T09:30:00+07:00'),
    side: -1, // SELL sweeping bids as market drifts down
    qty: 40_000,
    rho: 0.15,
    horizonS: 600,
    feeRate: 0.0015,
    sellTaxRate: 0.001,
    intervalS: 30,
    idealizedRows: [
      { slices: 1, estIsBps: 45, totalBps: 70 },
      { slices: 2, estIsBps: 30, totalBps: 55 },
      { slices: 4, estIsBps: 20, totalBps: 45 },
    ],
    sliceCounts: [1, 2, 4],
  });

  assert.ok(out);
  assert.equal(out.rows.length, 3);
  const r4 = out.rows.find((r) => r.slices === 4)!;
  assert.equal(r4.sliceTrace.length, 4);
  assert.equal(r4.filledFrac, 1);
  assert.ok(r4.sequentialIsBps !== null && r4.sequentialIsBps > 40);
  // Realized sequential IS suffers downward price drift vs idealized 20 bps -> positive replenishment gap
  assert.ok(r4.replenishmentGapBps !== null && r4.replenishmentGapBps > 20);
  assert.equal(r4.sliceTrace[0].matchedTs, '2026-11-16T09:30:00+07:00');
  assert.equal(r4.sliceTrace[3].matchedTs, '2026-11-16T09:31:30+07:00');
});

test('runTwapSequentialReplay prevents double-counting visible depth when two slices map to the same sparse snapshot', () => {
  const snaps: SnapRow[] = [
    makeSnap('2026-11-16T09:30:00+07:00', {
      bid1: 29_950,
      bidvol1: 5_000,
      bid2: 29_900,
      bidvol2: 0,
      bid3: 29_850,
      bidvol3: 0,
      d_vol: 0,
    }),
  ];

  const out = runTwapSequentialReplay({
    symbol: 'HPG',
    snapsSym: snaps,
    ts0Ms: Date.parse('2026-11-16T09:30:00+07:00'),
    side: -1,
    qty: 8_000, // 4000 per slice across 2 slices hitting the same 5000-share snapshot
    rho: 0.15,
    horizonS: 300,
    feeRate: 0.0015,
    sellTaxRate: 0.001,
    intervalS: 15,
    sliceCounts: [2],
  });

  assert.ok(out);
  const r2 = out.rows[0];
  assert.equal(r2.sliceTrace[0].filledVisible, 4_000);
  assert.equal(r2.sliceTrace[1].filledVisible, 1_000); // only remaining 1,000 left on that same snapshot
  assert.equal(r2.sliceTrace[1].carryOutQty, 3_000);
  assert.equal(r2.unfilledShares, 3_000);
  // Only 5,000 / 8,000 (62.5%) executed; fee+tax (25 bps full rate) should scale down accordingly (~15.6 bps)
  assert.ok(r2.feeTaxBps > 14 && r2.feeTaxBps < 17, `expected scaled feeTaxBps ~15.6, got ${r2.feeTaxBps}`);
});

