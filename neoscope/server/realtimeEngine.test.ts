import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeRealtimeCrossSectionalLhs,
  RealtimeSurveillanceEngine,
  type MinuteBarEntry,
  type RealtimeDeltaPayload,
} from './realtimeEngine.ts';

function makeBar(
  barTsMs: number,
  spread: number,
  depthBid: number,
  depthAsk: number,
  obiAbs: number,
  retBps: number,
  dVal: number,
): MinuteBarEntry {
  return {
    barTsMs,
    barTs: new Date(barTsMs).toISOString(),
    spreadBpsSum: spread * 3,
    spreadBpsCount: 3,
    spreadSamples: [spread * 0.9, spread, spread * 1.1],
    depthBidSum: depthBid * 3,
    depthAskSum: depthAsk * 3,
    depthCount: 3,
    obiAbsSum: obiAbs * 3,
    obiCount: 3,
    firstMid: 30_000,
    lastMid: 30_000 * (1 + retBps / 10_000),
    dValSum: dVal,
    dVolSum: 100_000,
    retBps,
  };
}

test('computeRealtimeCrossSectionalLhs scores tighter & deeper symbols higher within [0, 100]', () => {
  const barsBySym = new Map<string, MinuteBarEntry[]>();
  const t0 = Date.parse('2026-11-16T02:20:00.000Z');
  barsBySym.set('HPG', [
    makeBar(t0, 6, 4.5e9, 4.5e9, 0.08, 4, 8e9),
    makeBar(t0 + 60_000, 6.5, 4.8e9, 4.6e9, 0.06, -3, 9e9),
    makeBar(t0 + 120_000, 6.2, 5.0e9, 4.9e9, 0.05, 2, 10e9),
  ]);
  barsBySym.set('DIG', [
    makeBar(t0, 28, 0.6e9, 0.5e9, 0.55, 22, 1.2e9),
    makeBar(t0 + 60_000, 34, 0.5e9, 0.4e9, 0.62, -25, 1.1e9),
    makeBar(t0 + 120_000, 31, 0.55e9, 0.45e9, 0.58, 19, 1.3e9),
  ]);

  const res = computeRealtimeCrossSectionalLhs(barsBySym, {}, 15, 2);
  const hpg = res.get('HPG');
  const dig = res.get('DIG');
  assert.ok(hpg && dig);
  assert.ok(hpg.lhs !== null && dig.lhs !== null);
  assert.ok(hpg.lhs >= 0 && hpg.lhs <= 100);
  assert.ok(dig.lhs >= 0 && dig.lhs <= 100);
  assert.ok(hpg.lhs > dig.lhs, `expected HPG (${hpg.lhs}) > DIG (${dig.lhs})`);
  assert.equal(hpg.r_tightness, 1);
  assert.equal(dig.r_tightness, 0.5);
  assert.ok(dig.volatilityBps !== null && hpg.volatilityBps !== null);
  assert.ok(dig.volatilityBps! > hpg.volatilityBps!);
});

test('computeRealtimeCrossSectionalLhs handles empty and single-bar symbols safely', () => {
  const barsBySym = new Map<string, MinuteBarEntry[]>();
  barsBySym.set('VCB', [makeBar(Date.parse('2026-11-16T02:20:00.000Z'), 8, 2e9, 2e9, 0.1, 1, 5e9)]);
  const res = computeRealtimeCrossSectionalLhs(barsBySym, {}, 15, 2);
  const vcb = res.get('VCB');
  assert.ok(vcb);
  assert.equal(vcb.lhs, null);
  assert.equal(vcb.r_tightness, null);
});

test('RealtimeSurveillanceEngine warms up automatically and emits incremental SSE deltas', async () => {
  const engine = new RealtimeSurveillanceEngine('SYNTHETIC', { enableLiveProbe: false });
  await engine.start();
  try {
    const snap = engine.getSnapshot();
    assert.ok(snap.sessionDate.length > 0, 'sessionDate should be resolved');
    assert.ok(snap.watchlist.length >= 6, `expected watchlist symbols >= 6, got ${snap.watchlist.length}`);
    assert.ok(snap.barsLhs.length > 0, 'warmup should produce 1-min LHS bars');
    assert.ok(snap.kpis.lhsNow !== null && Number.isFinite(snap.kpis.lhsNow));
    assert.ok(snap.stats.rawCount >= 48, 'warmup should process raw records');

    const deltas: RealtimeDeltaPayload[] = [];
    const unsub = engine.subscribe((d) => deltas.push(d));
    const prevSeq = snap.seq;
    const prevRaw = snap.stats.rawCount;

    const delta = engine.stepBatch(6);
    assert.ok(delta);
    assert.equal(delta.seq, prevSeq + 1);
    assert.ok(delta.stats.rawCount > prevRaw);
    assert.equal(deltas.length, 1);

    engine.pause();
    assert.equal(engine.getSnapshot().running, false);
    engine.setSpeed(5);
    assert.equal(engine.getSnapshot().speed, 5);
    engine.resume();
    assert.equal(engine.getSnapshot().running, true);

    unsub();
    engine.stepBatch(4);
    // Only pause/setSpeed/resume emitted while subscribed -> delta count should stay at 4 (step + 3 controls)
    assert.equal(deltas.length, 4);
  } finally {
    engine.stop();
  }
});

async function withIsolatedLiveEngine(
  fn: (engine: RealtimeSurveillanceEngine) => Promise<void> | void,
): Promise<void> {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-rt-unit-'));
  const engine = new RealtimeSurveillanceEngine('LIVE_SSI', {
    enableLiveProbe: false,
    dataDir: tmpDataDir,
  });
  await engine.start();
  try {
    await fn(engine);
  } finally {
    engine.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

test('RealtimeSurveillanceEngine unlocks SSI foreign net flow (explicit fbv/fsv and room-delta fallback)', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    // Tick 1 for HPG with explicit foreignBuyValue / foreignSellValue
    engine.ingestExternalRecord({
      seq: 101,
      arrival_ts: '2026-11-16T02:30:00.000Z',
      channel: 'ssi:quote',
      data: {
        symbol: 'HPG',
        event_ts: '2026-11-16T02:30:00.000Z',
        refPrice: 28000,
        floorPrice: 26050,
        ceilingPrice: 29950,
        bidPrice1: 28000,
        bidVol1: 50000,
        askPrice1: 28050,
        askVol1: 45000,
        closePrice: 28000,
        totalTradingVolume: 1200000,
        totalTradingValue: 33600000000,
        foreignRemain: 42000000,
        foreignRoom: 100000000,
        foreignBuyValue: 2_000_000_000,
        foreignSellValue: 500_000_000,
      },
    });
    // Tick 1 & Tick 2 for FPT with room-only updates (SSI room-delta fallback: -(49.9M - 50.0M) * 120_000 = +12B)
    engine.ingestExternalRecord({
      seq: 102,
      arrival_ts: '2026-11-16T02:30:05.000Z',
      channel: 'ssi:room',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-16T02:30:05.000Z',
        refPrice: 120000,
        floorPrice: 111600,
        ceilingPrice: 128400,
        bidPrice1: 119900,
        bidVol1: 10000,
        askPrice1: 120100,
        askVol1: 10000,
        closePrice: 120000,
        totalTradingVolume: 500000,
        currentRoom: 50_000_000,
        totalRoom: 100_000_000,
      },
    });
    engine.ingestExternalRecord({
      seq: 103,
      arrival_ts: '2026-11-16T02:30:10.000Z',
      channel: 'ssi:room',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-16T02:30:10.000Z',
        refPrice: 120000,
        floorPrice: 111600,
        ceilingPrice: 128400,
        bidPrice1: 119900,
        bidVol1: 10000,
        askPrice1: 120100,
        askVol1: 10000,
        closePrice: 120000,
        totalTradingVolume: 502000,
        currentRoom: 49_900_000,
        totalRoom: 100_000_000,
      },
    });

    const snap = engine.getSnapshot();
    assert.equal(snap.provider, 'SSI');
    const hpg = snap.watchlist.find((r) => r.symbol === 'HPG');
    const fpt = snap.watchlist.find((r) => r.symbol === 'FPT');
    assert.ok(hpg && fpt);
    assert.equal(hpg.foreignRemainPct, 42);
    assert.ok(hpg.foreignNetVal !== null && hpg.foreignNetVal >= 1_500_000_000, `expected HPG SSI foreignNetVal >= 1.5B, got ${hpg.foreignNetVal}`);
    assert.equal(hpg.foreignFlowSource, 'CONFIRMED');
    assert.ok(fpt.foreignNetVal !== null && Math.abs(fpt.foreignNetVal - 12_000_000_000) < 1e-3, `expected FPT SSI room-delta foreignNetVal=12B, got ${fpt.foreignNetVal}`);
    assert.equal(fpt.foreignFlowSource, 'DERIVED_ROOM');
  });
});

test('RealtimeSurveillanceEngine computes last_price analytics on REST-only frames without fabricating DOM', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    engine.ingestExternalRecord({
      seq: 1,
      arrival_ts: '2026-11-24T02:00:00.000Z',
      channel: 'ssi:rest_ohlc',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-24T02:00:00.000Z',
        refPrice: 46500,
        floorPrice: 43250,
        ceilingPrice: 49750,
        closePrice: 46500,
        totalTradingVolume: 1_000_000,
        foreignRemain: 12_000_000,
        foreignRoom: 100_000_000,
      },
    });
    engine.ingestExternalRecord({
      seq: 2,
      arrival_ts: '2026-11-24T02:01:00.000Z',
      channel: 'ssi:rest_ohlc',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-24T02:01:00.000Z',
        refPrice: 46500,
        floorPrice: 43250,
        ceilingPrice: 49750,
        closePrice: 46850,
        totalTradingVolume: 1_100_000,
        foreignRemain: 11_990_000,
        foreignRoom: 100_000_000,
      },
    });
    engine.ingestExternalRecord({
      seq: 3,
      arrival_ts: '2026-11-24T02:02:00.000Z',
      channel: 'ssi:rest_ohlc',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-24T02:02:00.000Z',
        refPrice: 46500,
        floorPrice: 43250,
        ceilingPrice: 49750,
        closePrice: 46950,
        totalTradingVolume: 1_180_000,
        foreignRemain: 11_990_000,
        foreignRoom: 100_000_000,
      },
    });

    const snap = engine.getSnapshot();
    const fpt = snap.watchlist.find((r) => r.symbol === 'FPT');
    assert.ok(fpt);
    assert.equal(fpt.midLast, 46950);
    assert.equal(fpt.spreadBps, null);
    assert.equal(fpt.depthBidB, null);
    assert.equal(fpt.obi, null);
    assert.equal(fpt.foreignRemainValueVnd, 11_990_000 * 46950);

    const fptSig = snap.symbolSignals.find((s) => s.symbol === 'FPT');
    assert.ok(fptSig);
    assert.ok(fptSig.volatilityBps !== null && fptSig.volatilityBps > 0);

    const status = engine.getLiveStatusSummary();
    if (status) {
      assert.ok(['SSI', 'NEO'].includes(status.provider));
      assert.ok(['connected', 'polling', 'offline'].includes(status.state));
      assert.equal(typeof status.messages, 'number');
    }

    assert.equal(snap.barsLhs.length, 3, 'all 3 touched minute bars should appear in barsLhs');
    const bar2 = snap.barsLhs[1];
    assert.ok(bar2.d_vol !== null && bar2.d_vol === 100_000, `expected d_vol=100000, got ${bar2.d_vol}`);
    assert.ok(bar2.d_vol !== null && bar2.d_vol === 100_000, `expected d_vol=100000, got ${bar2.d_vol}`);
    assert.ok(bar2.d_val !== null && bar2.d_val === 100_000 * 46_850, `expected d_val=4.685B, got ${bar2.d_val}`);
  });
});

test('RealtimeSurveillanceEngine ingests SSI WS trade quantity/side + quote and ignores empty POST room heartbeats', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    const mapper = (engine as any).mapSsiStreamMessageToRaw.bind(engine);

    // Non-watchlist index symbol should be filtered out
    assert.equal(
      mapper({ type: 'trade', symbol: 'VN30', tradingTime: '2026-11-26 09:20:00', price: 1320, quantity: 100 }),
      null,
    );

    const q1 = mapper({
      type: 'quote',
      symbol: 'HCM',
      tradingTime: '2026-11-26 09:20:02',
      bidPrices: [22.2, 22.15, 22.1],
      bidVolumes: [15_000, 20_000, 30_000],
      askPrices: [22.25, 22.3, 22.35],
      askVolumes: [12_000, 18_000, 25_000],
    });
    const t1 = mapper({
      type: 'trade',
      symbol: 'HCM',
      tradingTime: '2026-11-26 09:20:05',
      price: 22_250,
      quantity: 40_000,
      side: 'B',
      totalVolume: 240_000,
    });
    const t2 = mapper({
      type: 'trade',
      symbol: 'HCM',
      tradingTime: '2026-11-26 09:20:10',
      close: 22_200,
      volume: 10_000,
      side: 'S',
    });
    assert.ok(q1 && t1 && t2);
    engine.ingestExternalRecord(q1);
    engine.ingestExternalRecord(t1);
    engine.ingestExternalRecord(t2);

    // Post-close room heartbeat with zero trade/book must not create empty POST bars
    for (let m = 46; m <= 50; m++) {
      const roomMsg = mapper({
        type: 'room',
        symbol: 'HCM',
        tradingTime: `2026-11-26 14:${m}:00`,
        currentRoom: 45_000_000,
        totalRoom: 100_000_000,
      });
      assert.ok(roomMsg);
      engine.ingestExternalRecord(roomMsg);
    }

    const snap = engine.getSnapshot();
    const hcmBars = snap.barsLhs.filter((b) => b.symbol === 'HCM');
    assert.equal(hcmBars.length, 1, 'empty POST room heartbeats must not create extra empty minute bars');
    const bar = hcmBars[0];
    assert.equal(bar.d_vol, 50_000);
    // Buy 40,000 * 22,250 = +890M; Sell 10,000 * 22,200 = -222M -> total = 1.112B, signed = +668M
    assert.equal(bar.d_val, 40_000 * 22_250 + 10_000 * 22_200);
    assert.equal(bar.d_val_signed, 40_000 * 22_250 - 10_000 * 22_200);
  });
});

test('RealtimeSurveillanceEngine uses current wall clock when live WS omits tradingTime and resets state on rollover', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    const mapper = (engine as any).mapSsiStreamMessageToRaw.bind(engine);
    const beforeMs = Date.now();
    const rec = mapper({
      type: 'trade',
      symbol: 'FPT',
      price: 130_000,
      quantity: 500,
      side: 'B',
    });
    const afterMs = Date.now();
    assert.ok(rec);
    const parsedMs = Date.parse(rec.arrival_ts);
    assert.ok(
      parsedMs >= beforeMs - 1000 && parsedMs <= afterMs + 1000,
      `expected wall-clock arrival_ts near now, got ${rec.arrival_ts}`,
    );

    // Simulate day rollover cleanup
    (engine as any).sourceMode = 'LIVE_SSI_API';
    (engine as any).sessionDate = '2026-11-25';
    (engine as any).recentAlerts.push({
      seq: 1,
      symbol: 'FPT',
      ts: '2026-11-25T02:30:00.000Z',
      tsVn: '09:30:00',
      type: 'SPREAD_WIDEN',
      priority: 'P2',
      value: 20,
      median: 5,
      z: 3.5,
      streak: 3,
      message: 'old day alert',
    });
    engine.ingestExternalRecord({
      seq: 2,
      arrival_ts: '2026-11-26T02:30:00.000Z',
      channel: 'ssi:ws:trade',
      data: {
        symbol: 'FPT',
        event_ts: '2026-11-26T02:30:00.000Z',
        closePrice: 131_000,
        lastVol: 1_000,
        tradeSide: 'B',
      },
    });
    const snap = engine.getSnapshot();
    assert.equal(snap.sessionDate, '2026-11-26');
    assert.equal(snap.recentAlerts.length, 0);
  });
});

test('RealtimeSurveillanceEngine preserves L1-L3 DOM across quote -> trade -> room and exposes 3-level spreads', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    const mapper = (engine as any).mapSsiStreamMessageToRaw.bind(engine);
    const q = mapper({
      type: 'quote',
      symbol: 'HPG',
      tradingTime: '2026-11-26 09:30:01',
      bidPrices: [28.0, 27.95, 27.9],
      bidVolumes: [50_000, 60_000, 80_000],
      askPrices: [28.05, 28.1, 28.15],
      askVolumes: [40_000, 55_000, 75_000],
    });
    const t = mapper({
      type: 'trade',
      symbol: 'HPG',
      tradingTime: '2026-11-26 09:30:04',
      price: 28_050,
      quantity: 12_000,
      side: 'B',
      totalVolume: 500_000,
    });
    const r = mapper({
      type: 'room',
      symbol: 'HPG',
      tradingTime: '2026-11-26 09:30:06',
      currentRoom: 420_000_000,
      totalRoom: 1_000_000_000,
    });
    assert.ok(q && t && r);
    engine.ingestExternalRecord(q);
    engine.ingestExternalRecord(t);
    engine.ingestExternalRecord(r);

    const snap = engine.getSnapshot();
    const tick = snap.latestTickBySymbol['HPG'];
    assert.ok(tick, 'HPG latest tick should exist');
    assert.equal(tick.bid1, 28_000);
    assert.equal(tick.bid2, 27_950);
    assert.equal(tick.bid3, 27_900);
    assert.equal(tick.ask1, 28_050);
    assert.equal(tick.ask2, 28_100);
    assert.equal(tick.ask3, 28_150);
    assert.equal(tick.last_price, 28_050);
    assert.equal(tick.f_remain, 420_000_000);

    const wl = snap.watchlist.find((w) => w.symbol === 'HPG');
    assert.ok(wl);
    assert.ok(wl.spreadL1Bps !== null && Math.abs(wl.spreadL1Bps - (50 / 28_025) * 10_000) < 0.05);
    assert.ok(wl.spreadL2Bps !== null && Math.abs(wl.spreadL2Bps - (150 / 28_025) * 10_000) < 0.05);
    assert.ok(wl.spreadL3Bps !== null && Math.abs(wl.spreadL3Bps - (250 / 28_025) * 10_000) < 0.05);
    assert.ok(wl.spreadStepBps !== null && Math.abs(wl.spreadStepBps - (200 / 28_025) * 10_000) < 0.05);
  });
});

test('mapSsiStreamMessageToRaw preserves ATO/ATC/MP sentinels while scaling numeric levels to VND', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    const mapper = (engine as any).mapSsiStreamMessageToRaw.bind(engine);
    const rec = mapper({
      type: 'quote',
      symbol: 'FPT',
      tradingTime: '2026-11-26 09:05:00',
      bidPrices: ['ATO', 129.8, 129.7],
      bidVolumes: [15_000, 8_000, 10_000],
      askPrices: ['ATO', 130.1, 130.2],
      askVolumes: [12_000, 9_000, 11_000],
    });
    assert.ok(rec);
    assert.equal(rec.data.bidPrice1, 'ATO');
    assert.equal(rec.data.askPrice1, 'ATO');
    assert.equal(rec.data.bidPrice2, 129_800);
    assert.equal(rec.data.askPrice3, 130_200);
  });
});

test('RealtimeSurveillanceEngine ingests SSI index messages into snapshot indices for market breadth', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    (engine as any).sourceMode = 'LIVE_SSI_API';
    (engine as any).sessionDate = '2026-11-26';
    (engine as any).ingestSsiIndexMessage({
      indexCode: 'VNINDEX',
      indexValue: 1245.5,
      indexChange: 8.2,
      indexChangePercent: 0.66,
      totalAdvanceStock: 240,
      totalDeclineStock: 110,
      totalSteadyStock: 45,
      totalCeilingStock: 12,
      totalFloorStock: 2,
      totalMatch: 650_000_000,
      totalMatchValue: 15_200_000_000_000,
      tradingDate: '26/11/2026',
    });
    const snap = engine.getSnapshot();
    const vnIdx = snap.indices.find((r) => r.index_code === 'VNINDEX');
    assert.ok(vnIdx);
    assert.equal(vnIdx.index_value, 1245.5);
    assert.equal(vnIdx.advances, 240);
    assert.equal(vnIdx.declines, 110);
  });
});

test('RealtimeSurveillanceEngine archives live sessions and rolls across midnight 2026-11-26 -> 2026-11-27', async () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-rt-archive-'));
  const engine = new RealtimeSurveillanceEngine('LIVE_SSI', {
    enableLiveProbe: false,
    persistArchive: true,
    dataDir: tmpDataDir,
  });
  await engine.start();
  try {
    (engine as any).sourceMode = 'LIVE_SSI_API';
    (engine as any).liveProvider = 'SSI';
    (engine as any).sessionDate = '2026-11-26';

    engine.ingestExternalRecord({
      seq: 1,
      arrival_ts: '2026-11-26T07:45:00.000Z',
      channel: 'ssi:ws:quote',
      data: {
        symbol: 'SSI',
        event_ts: '2026-11-26T07:45:00.000Z',
        refPrice: 26_000,
        floorPrice: 24_200,
        ceilingPrice: 27_800,
        bidPrice1: 26_100,
        bidVol1: 20_000,
        askPrice1: 26_150,
        askVol1: 18_000,
        closePrice: 26_100,
        totalTradingVolume: 2_500_000,
      },
    });
    const day1 = await engine.flushLiveSessionToDisk('2026-11-26');
    assert.ok(day1 && day1.sessionName === 'LIVE_SSI_2026-11-26');
    assert.ok(fs.existsSync(path.join(tmpDataDir, 'raw', 'LIVE_SSI_2026-11-26', 'manifest.json')));
    assert.ok(fs.existsSync(path.join(tmpDataDir, 'curated', 'LIVE_SSI_2026-11-26', 'snapshots.json.gz')));

    // Rollover to 2026-11-27
    engine.ingestExternalRecord({
      seq: 2,
      arrival_ts: '2026-11-27T02:15:00.000Z',
      channel: 'ssi:ws:quote',
      data: {
        symbol: 'SSI',
        event_ts: '2026-11-27T02:15:00.000Z',
        refPrice: 26_100,
        floorPrice: 24_300,
        ceilingPrice: 27_900,
        bidPrice1: 26_200,
        bidVol1: 25_000,
        askPrice1: 26_250,
        askVol1: 22_000,
        closePrice: 26_200,
        totalTradingVolume: 400_000,
      },
    });
    const day2 = await engine.flushLiveSessionToDisk('2026-11-27');
    assert.ok(day2 && day2.sessionName === 'LIVE_SSI_2026-11-27');
    assert.ok(fs.existsSync(path.join(tmpDataDir, 'curated', 'LIVE_SSI_2026-11-27', 'snapshots.json.gz')));
    assert.ok(fs.existsSync(path.join(tmpDataDir, 'results', 'SSI', 'bars_lhs.json.gz')));
    assert.ok(fs.existsSync(path.join(tmpDataDir, 'results', 'SSI', 'summary.json')));
    assert.ok(fs.existsSync(path.join(tmpDataDir, 'live_status_ssi.json')));
  } finally {
    engine.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('RealtimeSurveillanceEngine reports 0 msg/s when LIVE_SSI_API is idle and switches to AUTO_RAW_STREAM on demand', async () => {
  await withIsolatedLiveEngine(async (engine) => {
    (engine as any).sourceMode = 'LIVE_SSI_API';
    (engine as any).apiConnected = true;
    (engine as any).recentDispatchTimestampsMs = [];
    const idleSnap = engine.getSnapshot();
    assert.equal(idleSnap.tickRateMsgPerSec, 0);

    await engine.switchToRawStream();
    const rawSnap = engine.getSnapshot();
    assert.equal(rawSnap.sourceMode, 'AUTO_RAW_STREAM');
    assert.equal(rawSnap.running, true);
    assert.ok(rawSnap.tickRateMsgPerSec > 0);
  });
});


