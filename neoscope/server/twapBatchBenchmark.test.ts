import test from 'node:test';
import assert from 'node:assert/strict';
import {
  quantileSorted,
  runTwapBatchBenchmark,
  sampleEvenSessionTimestamps,
} from './twapBatchBenchmark.ts';
import type { BarRow, NeoScopeSettings, SnapRow } from '../src/server/types.ts';

function makeSettings(): NeoScopeSettings {
  return {
    mode: 'SYNTHETIC',
    provider: 'SYNTHETIC',
    dataset_mode: 'SYNTHETIC',
    timezone: 'Asia/Ho_Chi_Minh',
    config_hash: 'test-hash',
    watchlist: { large: ['FPT'], thin: ['DIG'] },
    allSymbols: ['FPT', 'DIG'],
    execution: {
      participation_rate: 0.15,
      horizon_s: 180,
      pi_z: 1.6449,
      fee_rate: 0.0015,
      sell_tax_rate: 0.001,
      order_sizes_vnd: [50_000_000, 5_000_000_000],
    },
    bars: { freq_s: 60 },
  };
}

function buildMockSessionSnaps(): { snaps: SnapRow[]; bars: BarRow[] } {
  const snaps: SnapRow[] = [];
  const bars: BarRow[] = [];
  const amStart = Date.parse('2026-11-16T02:16:00.000Z'); // 09:16 VN
  const pmStart = Date.parse('2026-11-16T06:01:00.000Z'); // 13:01 VN

  const makeSeries = (symbol: 'FPT' | 'DIG', group: 'large' | 'thin', basePx: number, askVol: number) => {
    let px = basePx;
    for (let i = 0; i < 60; i++) {
      const isAm = i < 30;
      const tsMs = (isAm ? amStart : pmStart) + (isAm ? i : i - 30) * 60_000;
      const iso = new Date(tsMs).toISOString();
      // Slight adverse drift for thin stock
      if (group === 'thin' && i % 4 === 0) px += 50;
      snaps.push({
        ts: iso,
        ts_ms: tsMs,
        seq: i + 1,
        symbol,
        session_date: '2026-11-16',
        session: isAm ? 'LO_AM' : 'LO_PM',
        group,
        bucket: i,
        mid: px,
        spread_bps: group === 'large' ? 8 : 28,
        depth_bid_vnd: px * askVol * 3,
        depth_ask_vnd: px * askVol * 3,
        obi: group === 'thin' ? 0.4 : 0.1,
        microprice: px,
        hhi_bid: 0.4,
        hhi_ask: 0.4,
        d_vol: group === 'large' ? 8000 : 1200,
        d_val: px * (group === 'large' ? 8000 : 1200),
        d_f_net_val: 0,
        bid1: px - 50,
        bid2: px - 100,
        bid3: px - 150,
        ask1: px + 50,
        ask2: px + 100,
        ask3: px + 150,
        bidvol1: askVol,
        bidvol2: askVol,
        bidvol3: askVol,
        askvol1: askVol,
        askvol2: askVol,
        askvol3: askVol,
        last_price: px,
        cum_vol: (i + 1) * (group === 'large' ? 8000 : 1200),
        cum_val: (i + 1) * px * 1000,
        f_remain: 10000,
        f_room: 100000,
        flags: '',
        n_flags: 0,
        ref: basePx,
        ceiling: basePx * 1.07,
        floor: basePx * 0.93,
      });

      bars.push({
        symbol,
        bar_ts: iso,
        bar_ts_ms: tsMs,
        session_date: '2026-11-16',
        group,
        bucket: i,
        mid_close: px,
        d_vol: group === 'large' ? 8000 : 1200,
        ret_bps: 2,
        spread_bps: group === 'large' ? 8 : 28,
        depth_bid_vnd: px * askVol * 3,
        depth_ask_vnd: px * askVol * 3,
        obi_last: 0.1,
        illiq: 1,
      });
    }
  };

  makeSeries('FPT', 'large', 100_000, 15_000);
  makeSeries('DIG', 'thin', 20_000, 1_500);

  return { snaps, bars };
}

test('quantileSorted computes exact p10, p50, p90 values', () => {
  const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(quantileSorted(arr, 0.5), 5.5);
  assert.ok(Math.abs(quantileSorted(arr, 0.9)! - 9.1) < 1e-9);
  assert.ok(Math.abs(quantileSorted(arr, 0.1)! - 1.9) < 1e-9);
  assert.equal(quantileSorted([], 0.5), null);
});

test('sampleEvenSessionTimestamps samples evenly across LO_AM and LO_PM within 30..50', () => {
  const { snaps } = buildMockSessionSnaps();
  const fptSnaps = snaps.filter((s) => s.symbol === 'FPT');
  const sampled = sampleEvenSessionTimestamps(fptSnaps, 36);
  assert.equal(sampled.length, 36);
  const amCount = sampled.filter((p) => p.sessionPhase === 'LO_AM').length;
  const pmCount = sampled.filter((p) => p.sessionPhase === 'LO_PM').length;
  assert.equal(amCount, 18);
  assert.equal(pmCount, 18);
});

test('runTwapBatchBenchmark produces VN30 vs thin distribution stats and quantitative conclusion', () => {
  const { snaps, bars } = buildMockSessionSnaps();
  const settings = makeSettings();
  const result = runTwapBatchBenchmark({
    sessionDate: '2026-11-16',
    settings,
    symbols: ['FPT', 'DIG'],
    groupOf: (s) => (s === 'FPT' ? 'large' : 'thin'),
    snapsAll: snaps,
    barsAll: bars,
    foldParams: [
      { fold: 1, group: 'large', kappa_bps_per_s: 0.05, y_cov: 1.0 },
      { fold: 1, group: 'thin', kappa_bps_per_s: 0.25, y_cov: 1.2 },
    ],
    side: 1,
    notionalVnd: 1_000_000_000,
    intervalS: 30,
    sampleCount: 36,
    sliceCounts: [1, 2, 4, 8, 12],
  });

  assert.equal(result.totalSamplePointsEvaluated, 72);
  assert.equal(result.overallRows.length, 5);
  assert.equal(result.largeRows.length, 5);
  assert.equal(result.thinRows.length, 5);
  assert.equal(result.bySymbol.length, 2);
  assert.ok(result.conclusion.headline.length > 20);
  assert.ok(result.conclusion.whenCounterproductive.length >= 2);

  const thin8 = result.thinRows.find((r) => r.slices === 8)!;
  const large8 = result.largeRows.find((r) => r.slices === 8)!;
  assert.equal(thin8.nSamples, 36);
  assert.equal(large8.nSamples, 36);
  assert.ok(thin8.medianGapBps !== null);
  assert.ok(thin8.p90GapBps !== null);
  assert.ok(thin8.unfilledRatePct >= large8.unfilledRatePct);
});
