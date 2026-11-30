import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSessionComparisonVerdict,
  formatVnTimeOfDayLabel,
  getVnSlot15mFromMs,
  matchTimeOfDaySnapshot,
  mergeUnifiedSlots15m,
  summarizeSessionSymbolStats,
  vnTimeOfDaySec,
} from './sessionComparisonMath.ts';
import type { BarRow, SnapRow } from '../src/server/types.ts';

function makeSnap(overrides: Partial<SnapRow>): SnapRow {
  return {
    ts: '2026-11-12T02:30:00.000Z',
    ts_ms: new Date('2026-11-12T02:30:00.000Z').getTime(),
    seq: 1,
    symbol: 'FPT',
    session_date: '2026-11-12',
    session: 'LO_AM',
    group: 'large',
    bucket: 0,
    mid: 100000,
    spread_bps: 10,
    depth_bid_vnd: 2_000_000_000,
    depth_ask_vnd: 2_500_000_000,
    obi: 0.1,
    microprice: 100050,
    hhi_bid: 0.4,
    hhi_ask: 0.4,
    d_vol: 1000,
    d_val: 100_000_000,
    d_f_net_val: 0,
    bid1: 99950,
    bid2: 99900,
    bid3: 99850,
    ask1: 100050,
    ask2: 100100,
    ask3: 100150,
    bidvol1: 10000,
    bidvol2: 5000,
    bidvol3: 5000,
    askvol1: 10000,
    askvol2: 8000,
    askvol3: 7000,
    last_price: 100000,
    cum_vol: 100000,
    cum_val: 10_000_000_000,
    f_remain: 1_000_000,
    f_room: 10_000_000,
    flags: null,
    n_flags: 0,
    ref: 100000,
    ceiling: 107000,
    floor: 93000,
    ...overrides,
  };
}

function makeBar(overrides: Partial<BarRow>): BarRow {
  return {
    symbol: 'FPT',
    bar_ts: '2026-11-12T02:30:00.000Z',
    bar_ts_ms: new Date('2026-11-12T02:30:00.000Z').getTime(),
    session_date: '2026-11-12',
    group: 'large',
    bucket: 0,
    mid_open: 100000,
    mid_close: 100100,
    mid_high: 100200,
    mid_low: 99900,
    d_vol: 5000,
    d_val: 500_000_000,
    ret_bps: 10,
    spread_bps: 10,
    depth_bid_vnd: 2_000_000_000,
    depth_ask_vnd: 2_500_000_000,
    obi_last: 0.1,
    illiq: 0.01,
    lhs: 78,
    ...overrides,
  };
}

test('vnTimeOfDaySec and getVnSlot15mFromMs map UTC timestamps to UTC+7 accurately', () => {
  // 02:47:15 UTC == 09:47:15 UTC+7
  const iso = '2026-11-12T02:47:15.000Z';
  const sec = vnTimeOfDaySec(iso);
  assert.equal(formatVnTimeOfDayLabel(sec), '09:47:15');
  assert.equal(getVnSlot15mFromMs(new Date(iso).getTime()), '09:45');
});

test('matchTimeOfDaySnapshot finds closest LO snapshot by Vietnam time-of-day across sessions', () => {
  const snaps: SnapRow[] = [
    makeSnap({
      session_date: '2026-11-13',
      session: 'ATO',
      ts: '2026-11-13T02:10:00.000Z', // 09:10
      ts_ms: new Date('2026-11-13T02:10:00.000Z').getTime(),
    }),
    makeSnap({
      session_date: '2026-11-13',
      session: 'LO_AM',
      ts: '2026-11-13T02:20:00.000Z', // 09:20
      ts_ms: new Date('2026-11-13T02:20:00.000Z').getTime(),
      mid: 101000,
    }),
    makeSnap({
      session_date: '2026-11-13',
      session: 'LO_PM',
      ts: '2026-11-13T06:35:00.000Z', // 13:35
      ts_ms: new Date('2026-11-13T06:35:00.000Z').getTime(),
      mid: 102500,
    }),
  ];
  // Target 13:30:00 UTC+7 = 13*3600 + 30*60 = 48600
  const matched = matchTimeOfDaySnapshot(snaps, 13 * 3600 + 30 * 60);
  assert.ok(matched);
  assert.equal(matched.mid, 102500);
});

test('summarizeSessionSymbolStats computes volatility, liquidity, and 15m buckets', () => {
  const snaps: SnapRow[] = [
    makeSnap({
      ts: '2026-11-12T02:30:00.000Z',
      ts_ms: new Date('2026-11-12T02:30:00.000Z').getTime(),
      mid: 100000,
      spread_bps: 8,
      depth_bid_vnd: 2_000_000_000,
      depth_ask_vnd: 2_000_000_000,
      cum_val: 5_000_000_000,
    }),
    makeSnap({
      ts: '2026-11-12T02:45:00.000Z',
      ts_ms: new Date('2026-11-12T02:45:00.000Z').getTime(),
      mid: 102000,
      spread_bps: 14,
      depth_bid_vnd: 3_000_000_000,
      depth_ask_vnd: 3_000_000_000,
      cum_val: 12_000_000_000,
    }),
  ];
  const bars: BarRow[] = [
    makeBar({
      bar_ts: '2026-11-12T02:31:00.000Z',
      bar_ts_ms: new Date('2026-11-12T02:31:00.000Z').getTime(),
      ret_bps: 15,
      d_val: 600_000_000,
      spread_bps: 8,
    }),
    makeBar({
      bar_ts: '2026-11-12T02:32:00.000Z',
      bar_ts_ms: new Date('2026-11-12T02:32:00.000Z').getTime(),
      ret_bps: -25,
      d_val: 800_000_000,
      spread_bps: 10,
    }),
    makeBar({
      bar_ts: '2026-11-12T02:46:00.000Z',
      bar_ts_ms: new Date('2026-11-12T02:46:00.000Z').getTime(),
      ret_bps: 30,
      d_val: 1_000_000_000,
      spread_bps: 14,
    }),
  ];
  const barsLhs = [
    { bar_ts: '2026-11-12T02:31:00.000Z', bar_ts_ms: new Date('2026-11-12T02:31:00.000Z').getTime(), lhs: 82 },
    { bar_ts: '2026-11-12T02:46:00.000Z', bar_ts_ms: new Date('2026-11-12T02:46:00.000Z').getTime(), lhs: 68 },
  ];

  const stats = summarizeSessionSymbolStats(snaps, bars, barsLhs);
  assert.equal(stats.intradayRangePct, 2); // (102000-100000)/100000 * 100
  assert.equal(stats.maxSwingBps, 30);
  assert.ok(stats.volatility1mBps !== null && stats.volatility1mBps > 20);
  assert.equal(stats.medianSpreadBps, 11);
  assert.equal(stats.medianTotalDepthB, 5);
  assert.equal(stats.avgValuePerMinB, 0.8);
  assert.equal(stats.totalTurnoverB, 12);
  assert.equal(stats.medianLhs, 75);
  assert.equal(stats.slots15m.length, 2);
  assert.deepEqual(
    stats.slots15m.map((s) => s.slot),
    ['09:30', '09:45'],
  );
  assert.equal(stats.slots15m[0].lhs, 82);
  assert.equal(stats.slots15m[1].spreadBps, 14);
});

test('mergeUnifiedSlots15m and buildSessionComparisonVerdict align slots and describe deltas cleanly', () => {
  const unified = mergeUnifiedSlots15m(
    [{ slot: '09:30', vol1mBps: 12, spreadBps: 8, depthTotalB: 5, valuePerMinB: 0.7, lhs: 80 }],
    [{ slot: '09:45', vol1mBps: 24, spreadBps: 16, depthTotalB: 3, valuePerMinB: 0.4, lhs: 62 }],
  );
  assert.deepEqual(
    unified.map((u) => u.slot),
    ['09:30', '09:45'],
  );
  assert.equal(unified[0].vol1mBpsA, 12);
  assert.equal(unified[0].vol1mBpsB, null);
  assert.equal(unified[1].vol1mBpsB, 24);

  const verdict = buildSessionComparisonVerdict({
    symbol: 'FPT',
    sessionA: '2026-11-12',
    sessionB: '2026-11-13',
    statsA: {
      volatility1mBps: 10,
      intradayRangePct: 1.2,
      maxSwingBps: 25,
      medianSpreadBps: 8,
      p90SpreadBps: 12,
      medianBidDepthB: 3,
      medianAskDepthB: 3,
      medianTotalDepthB: 6,
      medianObi: 0.05,
      avgValuePerMinB: 0.9,
      totalTurnoverB: 80,
      medianLhs: 80,
      snapCount: 100,
      barCount: 200,
      slots15m: [],
    },
    statsB: {
      volatility1mBps: 18,
      intradayRangePct: 2.5,
      maxSwingBps: 42,
      medianSpreadBps: 15,
      p90SpreadBps: 24,
      medianBidDepthB: 2,
      medianAskDepthB: 2,
      medianTotalDepthB: 4,
      medianObi: -0.1,
      avgValuePerMinB: 0.6,
      totalTurnoverB: 55,
      medianLhs: 64,
      snapCount: 100,
      barCount: 200,
      slots15m: [],
    },
    allInBpsA: 24,
    allInBpsB: 35,
    notionalVnd: 1_000_000_000,
  });
  assert.match(verdict, /biến động mạnh hơn/i);
  assert.match(verdict, /mỏng hơn/i);
  assert.match(verdict, /đắt hơn/i);
});
