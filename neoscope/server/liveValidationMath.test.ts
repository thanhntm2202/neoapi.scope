import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCanonicalBars,
  computeLhsBars,
  computeLhsForwardIc,
  computeObiDirection,
  computeResilienceEpisodes,
  enrichDerivedForeignSnaps,
  mergeSsiRoomEventsIntoSnaps,
  reconstructMergedSsi5sSnaps,
  reconstructStockInfo5sSnaps,
  runExpandingAlerts,
  runLiveWalkForwardValidation,
  scaleLegacyPrice,
} from './liveValidationMath.ts';
import type { NeoScopeSettings, SnapRow } from '../src/server/types.ts';

function makeTestSettings(symbols = ['HPG', 'VCB', 'FPT', 'SSI', 'PDR', 'DIG', 'NLG', 'HCM']): NeoScopeSettings {
  return {
    mode: 'LIVE',
    provider: 'SSI',
    dataset_mode: 'LIVE_SSI',
    timezone: 'Asia/Ho_Chi_Minh',
    config_hash: 'test-hash',
    watchlist: {
      large: symbols.slice(0, 4),
      thin: symbols.slice(4),
    },
    allSymbols: symbols,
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

test('scaleLegacyPrice normalizes 1000x inflated SSI quote prices while preserving canonical VND', () => {
  assert.equal(scaleLegacyPrice(47_500_000), 47_500);
  assert.equal(scaleLegacyPrice(47_500), 47_500);
  assert.equal(scaleLegacyPrice(null), null);
});

test('reconstructStockInfo5sSnaps normalizes legacy 1000x quotes, conserves d_vol, and derives -Δf_remain × Mid', () => {
  const recs = [
    {
      seq: 1,
      arrival_ts: '2026-11-19T09:20:01+07:00',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-19T09:20:01+07:00',
        refPrice: 46_000_000,
        ceilingPrice: 49_200_000,
        floorPrice: 42_800_000,
        closePrice: 46_000,
        bidPrice1: 45_950_000,
        bidVol1: 1000,
        bidPrice2: 45_900_000,
        bidVol2: 1000,
        bidPrice3: 45_850_000,
        bidVol3: 1000,
        askPrice1: 46_050_000,
        askVol1: 1000,
        askPrice2: 46_100_000,
        askVol2: 1000,
        askPrice3: 46_150_000,
        askVol3: 1000,
        totalTradingVolume: 10_000,
        totalTradingValue: 460_000_000,
        foreignRemain: 1_000_000,
        foreignRoom: 2_000_000,
      },
    },
    {
      seq: 2,
      arrival_ts: '2026-11-19T09:20:02+07:00',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-19T09:20:02+07:00',
        refPrice: 46_000_000,
        ceilingPrice: 49_200_000,
        floorPrice: 42_800_000,
        closePrice: 46_000,
        bidPrice1: 45_950_000,
        bidVol1: 1000,
        bidPrice2: 45_900_000,
        bidVol2: 1000,
        bidPrice3: 45_850_000,
        bidVol3: 1000,
        askPrice1: 46_050_000,
        askVol1: 1000,
        askPrice2: 46_100_000,
        askVol2: 1000,
        askPrice3: 46_150_000,
        askVol3: 1000,
        totalTradingVolume: 12_500,
        totalTradingValue: 575_000_000,
        foreignRemain: 999_000,
        foreignRoom: 2_000_000,
      },
    },
    {
      seq: 3,
      arrival_ts: '2026-11-19T09:20:04+07:00',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-19T09:20:04+07:00',
        refPrice: 46_000_000,
        ceilingPrice: 49_200_000,
        floorPrice: 42_800_000,
        closePrice: 46_000,
        bidPrice1: 45_950_000,
        bidVol1: 1000,
        bidPrice2: 45_900_000,
        bidVol2: 1000,
        bidPrice3: 45_850_000,
        bidVol3: 1000,
        askPrice1: 46_050_000,
        askVol1: 1000,
        askPrice2: 46_100_000,
        askVol2: 1000,
        askPrice3: 46_150_000,
        askVol3: 1000,
        totalTradingVolume: 13_000,
        totalTradingValue: 598_000_000,
        foreignRemain: 999_000,
        foreignRoom: 2_000_000,
      },
    },
  ];

  const { snaps } = reconstructStockInfo5sSnaps(recs, '2026-11-19', () => 'large');
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].mid, 46_000);
  assert.equal(snaps[0].bid1, 45_950);
  assert.equal(snaps[0].d_vol, 3_000);
  assert.equal(snaps[0].d_val, 138_000_000);
  assert.equal(snaps[0].d_f_net_val, 46_000_000);
});

test('reconstructMergedSsi5sSnaps joins quote/trade/room channels chronologically', () => {
  const events = [
    {
      seq: 1,
      arrival_ts: '2026-11-27T09:20:01+07:00',
      channel: 'ssi_quote',
      data: {
        type: 'quote',
        trading_time: '2026/11/27 09:20:01',
        symbol: 'DIG',
        bid_prices: [9450, 9440, 9430],
        bid_volumes: [5000, 4000, 3000],
        ask_prices: [9460, 9470, 9480],
        ask_volumes: [4000, 3000, 2000],
      },
    },
    {
      seq: 2,
      arrival_ts: '2026-11-27T09:20:02+07:00',
      channel: 'ssi_trade',
      data: {
        type: 'trade',
        trading_time: '2026/11/27 09:20:02',
        symbol: 'DIG',
        price: 9460,
        quantity: 1000,
        total_volume: 1000,
      },
    },
    {
      seq: 3,
      arrival_ts: '2026-11-27T09:20:03+07:00',
      channel: 'ssi_trade',
      data: {
        type: 'trade',
        trading_time: '2026/11/27 09:20:03',
        symbol: 'DIG',
        price: 9460,
        quantity: 2000,
        total_volume: 3000,
      },
    },
    {
      seq: 4,
      arrival_ts: '2026-11-27T09:20:04+07:00',
      channel: 'ssi_room',
      data: {
        type: 'room',
        trading_time: '2026/11/27 09:20:04',
        symbol: 'DIG',
        total_room: 300_000_000,
        current_room: 250_000_000,
        buy_value: 50_000_000,
        sell_value: 10_000_000,
      },
    },
  ];
  const { snaps } = reconstructMergedSsi5sSnaps(events, '2026-11-27', () => 'thin');
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].mid, 9455);
  assert.equal(snaps[0].d_vol, 3000);
  assert.equal(snaps[0].d_val, 3000 * 9460);
  assert.equal(snaps[0].d_f_net_val, 40_000_000);
});

function buildSyntheticTestDataset(dates: string[], symbols: string[]): SnapRow[] {
  const snaps: SnapRow[] = [];
  for (let di = 0; di < dates.length; di++) {
    const ds = dates[di];
    const startMs = Date.parse(`${ds}T09:15:00+07:00`);
    for (const sym of symbols) {
      const grp = symbols.indexOf(sym) < 4 ? 'large' : 'thin';
      const basePx = grp === 'large' ? 40_000 : 20_000;
      const baseVol = grp === 'large' ? 8_000 : 1_200;
      for (let step = 0; step < 300; step++) {
        const tsMs = startMs + step * 5000;
        const drift = Math.sin(step / 12 + di) * 150;
        const mid = basePx + drift;
        const halfSpread = grp === 'large' ? 25 : 40;
        const bid1 = mid - halfSpread;
        const ask1 = mid + halfSpread;
        const obi = 0.25 * Math.cos(step / 8);
        const bv1 = Math.round(baseVol * (1 + obi));
        const av1 = Math.round(baseVol * (1 - obi));
        const hourVn = new Date(tsMs + 7 * 3600 * 1000).getUTCHours();
        const minVn = new Date(tsMs + 7 * 3600 * 1000).getUTCMinutes();
        const bucket = Math.floor((hourVn * 60 + minVn) / 15);
        snaps.push({
          ts: new Date(tsMs).toISOString(),
          ts_ms: tsMs,
          seq: step + 1,
          symbol: sym,
          session_date: ds,
          session: 'LO_AM',
          group: grp,
          bucket,
          mid,
          spread_bps: ((ask1 - bid1) / mid) * 10_000,
          depth_bid_vnd: bid1 * bv1 * 2,
          depth_ask_vnd: ask1 * av1 * 2,
          obi,
          microprice: mid,
          hhi_bid: 0.5,
          hhi_ask: 0.5,
          d_vol: step === 100 ? 15_000 : 600,
          d_val: (step === 100 ? 15_000 : 600) * mid,
          d_f_net_val: step % 10 === 0 ? 5_000_000 : 0,
          bid1,
          bid2: bid1 - 50,
          bid3: bid1 - 100,
          ask1,
          ask2: ask1 + 50,
          ask3: ask1 + 100,
          bidvol1: bv1,
          bidvol2: bv1,
          bidvol3: bv1,
          askvol1: av1,
          askvol2: av1,
          askvol3: av1,
          last_price: mid,
          cum_vol: (step + 1) * 600,
          cum_val: (step + 1) * 600 * mid,
          f_remain: 1_000_000 - step * 10,
          f_room: 2_000_000,
          flags: null,
          n_flags: 0,
          ref: basePx,
          ceiling: basePx * 1.07,
          floor: basePx * 0.93,
        });
      }
    }
  }
  return snaps;
}

test('walk-forward OOS validation enforces strict chronological fold split and runs LHS/OBI/resilience/alerts', () => {
  const settings = makeTestSettings();
  const dates = ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-25'];
  const snaps = enrichDerivedForeignSnaps(buildSyntheticTestDataset(dates, settings.allSymbols));
  const bars = buildCanonicalBars(snaps, 60);
  const barsLhs = computeLhsBars(bars, 15);
  assert.ok(barsLhs.some((b) => b.lhs !== null && b.lhs >= 0 && b.lhs <= 100));

  const wf = runLiveWalkForwardValidation({
    settings,
    snapsAll: snaps,
    barsAll: bars,
    minTrainSessions: 2,
    ordersPerSymbolSession: 5,
    bootstrapReps: 100,
    bootstrapSeed: 7,
  });

  assert.deepEqual(wf.testDates, ['2026-11-23', '2026-11-25']);
  assert.equal(wf.foldParams.filter((f) => f.fold === 2 && f.test_date === '2026-11-23').length, 2);
  assert.equal(wf.foldParams.filter((f) => f.fold === 3 && f.test_date === '2026-11-25').length, 2);
  assert.ok(wf.predictions.every((p) => wf.testDates.includes(p.session_date)));
  assert.equal(wf.metrics.length, 9);

  const ic = computeLhsForwardIc(barsLhs, wf.testDates);
  assert.ok(ic.length >= 1);

  const obi = computeObiDirection(bars, wf.testDates);
  assert.equal(obi.table.length, 5);

  const res = computeResilienceEpisodes(snaps);
  assert.ok(res.rows.length > 0);
  assert.ok(res.summary.large.n_episodes > 0);

  const alerts = runExpandingAlerts(snaps, (sym) => (settings.watchlist.large.includes(sym) ? 'large' : 'thin'), {
    warmupSessions: 1,
  });
  assert.ok(alerts.every((a) => a.session_date !== '2026-11-19'));
});

test('mergeSsiRoomEventsIntoSnaps merges monotonic ssi_room buy/sell deltas and avoids double-counting', () => {
  const baseSnaps = buildSyntheticTestDataset(['2026-11-25'], ['FPT']).map((s) => ({
    ...s,
    d_f_net_val: null,
    f_remain: s.f_remain,
    f_room: s.f_room,
  }));
  // Reset f_remain on first snap to test backfill
  baseSnaps[0].f_remain = null;
  baseSnaps[0].f_room = null;

  const t0 = Date.parse('2026-11-25T09:15:00+07:00');
  const rooms = [
    {
      seq: 1,
      arrival_ts: new Date(t0 + 2_000).toISOString(),
      channel: 'ssi_room',
      data: {
        type: 'room',
        trading_time: '2026/11/25 09:15:00',
        symbol: 'FPT',
        total_room: 924_000_000,
        current_room: 458_000_000,
        buy_value: 5_000_000_000,
        sell_value: 2_000_000_000,
      },
    },
    {
      seq: 2,
      arrival_ts: new Date(t0 + 62_000).toISOString(),
      channel: 'ssi_room',
      data: {
        type: 'room',
        trading_time: '2026/11/25 09:16:00',
        symbol: 'FPT',
        total_room: 924_000_000,
        current_room: 457_500_000,
        buy_value: 9_000_000_000,
        sell_value: 3_000_000_000,
      },
    },
  ];

  const merged = mergeSsiRoomEventsIntoSnaps(baseSnaps, rooms, '2026-11-25');
  assert.equal(merged[0].f_remain, 458_000_000);
  assert.equal(merged[0].f_room, 924_000_000);
  const sumConfirmed = merged.reduce((acc, s) => acc + (s.d_f_net_val ?? 0), 0);
  // Cumulative buy_value - sell_value at end = 9B - 3B = 6B (+3B + +3B)
  assert.equal(sumConfirmed, 6_000_000_000);

  // enrichDerivedForeignSnaps must NOT add synthetic room-delta flows on top of already-confirmed d_f_net_val
  const postEnrich = enrichDerivedForeignSnaps(merged);
  const sumAfterEnrich = postEnrich.reduce((acc, s) => acc + (s.d_f_net_val ?? 0), 0);
  assert.equal(sumAfterEnrich, 6_000_000_000);
});
