import assert from 'node:assert/strict';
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
  const engine = new RealtimeSurveillanceEngine('SYNTHETIC');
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

test('RealtimeSurveillanceEngine enforces LOCKED_SSI foreign net flow provenance', async () => {
  const engine = new RealtimeSurveillanceEngine('LIVE_SSI');
  await engine.start();
  try {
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
        foreignNetValue: 1500000000,
      },
    });
    const snap = engine.getSnapshot();
    assert.equal(snap.provider, 'SSI');
    assert.ok(snap.watchlist.length >= 1);
    for (const row of snap.watchlist) {
      assert.equal(row.foreignNetVal, null, `expected SSI foreignNetVal=null for ${row.symbol}`);
      if (row.symbol === 'HPG') {
        assert.equal(row.foreignRemainPct, 42);
      }
    }
    for (const ticks of Object.values(snap.ticksBySymbol)) {
      for (const tick of ticks) {
        assert.equal(tick.d_f_net_val, null);
      }
    }
  } finally {
    engine.stop();
  }
});
