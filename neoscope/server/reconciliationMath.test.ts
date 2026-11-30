import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractWsCuratedSummary,
  normalizeRestDateToIso,
  reconcileWsVsRest,
} from './reconciliationMath.ts';
import type { BarRow, SnapRow } from '../src/server/types.ts';

function makeSnap(partial: Partial<SnapRow>): SnapRow {
  return {
    ts: '2026-11-25T07:45:00.000Z',
    ts_ms: Date.parse('2026-11-25T07:45:00.000Z'),
    seq: 1,
    symbol: 'FPT',
    session_date: '2026-11-25',
    session: 'LO_PM',
    group: 'large',
    bucket: 57,
    mid: 46075,
    spread_bps: 10,
    depth_bid_vnd: 1e9,
    depth_ask_vnd: 1e9,
    obi: 0,
    microprice: 46075,
    hhi_bid: 0.4,
    hhi_ask: 0.4,
    d_vol: 1000,
    d_val: 46075000,
    d_f_net_val: 0,
    bid1: 46050,
    bid2: 46000,
    bid3: 45950,
    ask1: 46100,
    ask2: 46150,
    ask3: 46200,
    bidvol1: 10000,
    bidvol2: 10000,
    bidvol3: 10000,
    askvol1: 10000,
    askvol2: 10000,
    askvol3: 10000,
    last_price: 46050,
    cum_vol: 100000,
    cum_val: 4.6e9,
    f_remain: 1000,
    f_room: 10000,
    flags: '',
    n_flags: 0,
    ref: 46000,
    ceiling: 49200,
    floor: 42800,
    ...partial,
  };
}

function makeBar(partial: Partial<BarRow>): BarRow {
  return {
    symbol: 'FPT',
    bar_ts: '2026-11-25T07:29:00.000Z',
    bar_ts_ms: Date.parse('2026-11-25T07:29:00.000Z'),
    session_date: '2026-11-25',
    group: 'large',
    bucket: 57,
    mid_close: 46075,
    d_vol: 50000,
    ret_bps: 0,
    spread_bps: 10,
    depth_bid_vnd: 1e9,
    depth_ask_vnd: 1e9,
    obi_last: 0,
    illiq: 0,
    ...partial,
  };
}

test('normalizeRestDateToIso handles DD/MM/YYYY and YYYY-MM-DD', () => {
  assert.equal(normalizeRestDateToIso('25/11/2026'), '2026-11-25');
  assert.equal(normalizeRestDateToIso('2026-11-25T00:00:00Z'), '2026-11-25');
  assert.equal(normalizeRestDateToIso('2026/11/27'), '2026-11-27');
  assert.equal(normalizeRestDateToIso('invalid'), null);
});

test('extractWsCuratedSummary respects DUPLICATE drop and LATE_ARRIVAL monotonic cum_vol guard', () => {
  const snaps: SnapRow[] = [
    makeSnap({ symbol: 'FPT', cum_vol: 500000, last_price: 46000, flags: '' }),
    makeSnap({ symbol: 'FPT', cum_vol: 420000, last_price: 45900, flags: 'LATE_ARRIVAL' }),
    makeSnap({ symbol: 'FPT', cum_vol: 500000, last_price: 46000, flags: 'DUPLICATE' }),
    makeSnap({ symbol: 'FPT', cum_vol: 520000, last_price: 46100, flags: '' }),
  ];
  const bars: BarRow[] = [
    makeBar({ symbol: 'FPT', d_vol: 250000, mid_close: 46050 }),
    makeBar({ symbol: 'FPT', d_vol: 250000, mid_close: 46100 }),
  ];

  const { summaries } = extractWsCuratedSummary({
    watchlist: ['FPT'],
    groupOf: () => 'large',
    snaps,
    bars,
  });

  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].wsCumVol, 520000);
  assert.equal(summaries[0].wsLastPrice, 46100);
  assert.equal(summaries[0].wsBarsVol, 500000);
  assert.equal(summaries[0].duplicatesDropped, 1);
  assert.equal(summaries[0].lateArrivalCount, 1);
});

test('extractWsCuratedSummary dedups raw trades and guards LATE_ARRIVAL when snapshots are absent', () => {
  const rawTrades = [
    {
      seq: 1,
      arrival_ts: '2026-11-27T14:29:00+07:00',
      data: { symbol: 'PDR', price: 11000, total_volume: 3000000 },
    },
    {
      seq: 2,
      arrival_ts: '2026-11-27T14:29:01+07:00',
      data: { symbol: 'PDR', price: 11000, total_volume: 3000000 },
    },
    {
      seq: 3,
      arrival_ts: '2026-11-27T14:29:05+07:00',
      data: { symbol: 'PDR', price: 10950, total_volume: 2800000 },
    },
    {
      seq: 4,
      arrival_ts: '2026-11-27T14:45:00+07:00',
      data: { symbol: 'PDR', price: 11050, total_volume: 3388800 },
    },
  ];
  const bars = [makeBar({ symbol: 'PDR', d_vol: 3100000, mid_close: 11025 })];

  const { summaries, rawTradesScanned } = extractWsCuratedSummary({
    watchlist: ['PDR'],
    groupOf: () => 'thin',
    snaps: [],
    bars,
    rawTrades,
  });

  assert.equal(rawTradesScanned, 4);
  assert.equal(summaries[0].wsSourceKind, 'RAW_TRADE_GUARDED');
  assert.equal(summaries[0].wsCumVol, 3388800);
  assert.equal(summaries[0].wsLastPrice, 11050);
  assert.equal(summaries[0].duplicatesDropped, 1);
  assert.equal(summaries[0].lateArrivalCount, 1);
});

test('reconcileWsVsRest computes deltaPriceBps, volumeCoveragePct, and status classifications', () => {
  const { summaries } = extractWsCuratedSummary({
    watchlist: ['FPT', 'DIG', 'HCM'],
    groupOf: (s) => (s === 'FPT' ? 'large' : 'thin'),
    snaps: [
      makeSnap({ symbol: 'FPT', last_price: 46050, mid: 46050, cum_vol: 9300000 }),
      makeSnap({ symbol: 'DIG', last_price: 20000, mid: 20000, cum_vol: 1500000 }),
      makeSnap({ symbol: 'HCM', last_price: 25500, mid: 25500, cum_vol: 2000000 }),
    ],
    bars: [
      makeBar({ symbol: 'FPT', d_vol: 9000000, mid_close: 46050 }),
      makeBar({ symbol: 'DIG', d_vol: 1400000, mid_close: 20000 }),
      makeBar({ symbol: 'HCM', d_vol: 1950000, mid_close: 25500 }),
    ],
  });

  const report = reconcileWsVsRest({
    sessionDate: '2026-11-25',
    dataset: 'LIVE_SSI',
    provider: 'SSI',
    market: 'HOSE',
    checkedAtVn: '2026-11-28 10:00:00 (UTC+7)',
    restSource: 'LIVE_SSI_REST',
    restMessage: 'OK',
    wsSummaries: summaries,
    restOhlcBySymbol: {
      FPT: [{ tradingDate: '25/11/2026', open: 46.0, high: 46.5, low: 45.8, close: 46.05, volume: 9350000 }],
      DIG: [{ tradingDate: '25/11/2026', open: 20.0, high: 20.2, low: 19.8, close: 20.0, volume: 2000000 }],
      HCM: [{ tradingDate: '25/11/2026', open: 25.0, high: 25.6, low: 24.9, close: 25.0, volume: 2000000 }],
    },
  });

  assert.equal(report.summary.matchedCount, 1);
  assert.equal(report.summary.partialCoverageCount, 1);
  assert.equal(report.summary.priceDriftCount, 1);

  const fpt = report.rows.find((r) => r.symbol === 'FPT')!;
  assert.equal(fpt.status, 'MATCHED');
  assert.ok(fpt.absDeltaPriceBps !== null && fpt.absDeltaPriceBps < 1);
  assert.ok(fpt.volumeCoveragePct !== null && fpt.volumeCoveragePct > 99);

  const dig = report.rows.find((r) => r.symbol === 'DIG')!;
  assert.equal(dig.status, 'PARTIAL_COVERAGE');
  assert.equal(Math.round(dig.volumeCoveragePct!), 75);

  const hcm = report.rows.find((r) => r.symbol === 'HCM')!;
  assert.equal(hcm.status, 'PRICE_DRIFT');
  assert.ok(hcm.deltaPriceBps! > 190);
});
