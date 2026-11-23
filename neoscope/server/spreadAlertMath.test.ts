import test from 'node:test';
import assert from 'node:assert/strict';
import type { SnapRow } from '../src/server/types.js';
import { computeSpread2SigmaAlerts } from './spreadAlertMath.ts';

function makeSpreadSnap(
  symbol: string,
  sessionDate: string,
  tsMs: number,
  spreadBps: number,
  session: 'LO_AM' | 'LO_PM' | 'ATO' = 'LO_AM',
): SnapRow {
  const mid = 30_000;
  const half = (spreadBps / 10_000) * mid * 0.5;
  return {
    ts: new Date(tsMs).toISOString(),
    ts_ms: tsMs,
    seq: 1,
    symbol,
    session_date: sessionDate,
    session,
    group: 'large',
    bucket: 1,
    mid,
    spread_bps: spreadBps,
    depth_bid_vnd: 1e9,
    depth_ask_vnd: 1e9,
    obi: 0,
    microprice: mid,
    hhi_bid: 0.4,
    hhi_ask: 0.4,
    d_vol: 1000,
    d_val: 3e7,
    d_f_net_val: 0,
    bid1: mid - half,
    bid2: mid - half - 50,
    bid3: mid - half - 100,
    ask1: mid + half,
    ask2: mid + half + 50,
    ask3: mid + half + 100,
    bidvol1: 10_000,
    bidvol2: 10_000,
    bidvol3: 10_000,
    askvol1: 10_000,
    askvol2: 10_000,
    askvol3: 10_000,
    last_price: mid,
    cum_vol: 100_000,
    cum_val: 3e9,
    f_remain: null,
    f_room: null,
    flags: null,
    n_flags: 0,
    ref: mid,
    ceiling: 32_100,
    floor: 27_900,
  };
}

test('computeSpread2SigmaAlerts triggers alerts strictly when spread_bps exceeds 10-session mean + 2*std', () => {
  const sessions: { session: string; snaps: SnapRow[] }[] = [];
  const baseMs = Date.parse('2026-11-03T02:30:00Z');

  // Build 10 sessions where normal spread oscillates between 10 and 12 bps for FPT,
  // and on the 10th session FPT has a 2-tick spike at 35 bps and 42 bps (well above mean + 2*std)
  for (let i = 0; i < 10; i++) {
    const sDate = `2026-11-${String(3 + i).padStart(2, '0')}`;
    const dayMs = baseMs + i * 86_400_000;
    const snaps: SnapRow[] = [
      makeSpreadSnap('FPT', sDate, dayMs, 10.0),
      makeSpreadSnap('FPT', sDate, dayMs + 5_000, 12.0),
      makeSpreadSnap('FPT', sDate, dayMs + 10_000, 11.0),
      makeSpreadSnap('VCB', sDate, dayMs, 8.0),
      makeSpreadSnap('VCB', sDate, dayMs + 5_000, 9.0),
      makeSpreadSnap('VCB', sDate, dayMs + 10_000, 8.5),
    ];

    if (i === 9) {
      // Consecutive ticks within 10s -> should group into 1 episode with peak = 42.0 bps
      snaps.push(makeSpreadSnap('FPT', sDate, dayMs + 20_000, 35.0));
      snaps.push(makeSpreadSnap('FPT', sDate, dayMs + 25_000, 42.0));
      // ATO spike should be ignored from continuous LO spread checks
      snaps.push(makeSpreadSnap('VCB', sDate, dayMs + 30_000, 99.0, 'ATO'));
    }

    sessions.push({ session: sDate, snaps });
  }

  const res = computeSpread2SigmaAlerts({
    sessionsData: sessions,
    targetSession: '2026-11-12',
    symbols: ['FPT', 'VCB'],
    groupMap: { FPT: 'large', VCB: 'large' },
  });

  assert.equal(res.windowSessions.length, 10);
  assert.equal(res.targetSession, '2026-11-12');
  assert.equal(res.totalAlerts, 1);
  assert.equal(res.alertedSymbolsCount, 1);

  const fptAlert = res.alerts[0];
  assert.equal(fptAlert.symbol, 'FPT');
  assert.equal(fptAlert.spreadBps, 42.0);
  assert.equal(fptAlert.tickCount, 2);
  assert.ok(fptAlert.zScore > 2.0);
  assert.equal(fptAlert.severity, 'CRITICAL');

  const vcbBaseline = res.baselines.find((b) => b.symbol === 'VCB');
  assert.ok(vcbBaseline);
  assert.equal(vcbBaseline.status, 'NORMAL');
  assert.equal(vcbBaseline.rawBreachTicks, 0);
});

test('computeSpread2SigmaAlerts limits window to the 10 most recent sessions', () => {
  const sessions: { session: string; snaps: SnapRow[] }[] = [];
  const baseMs = Date.parse('2026-11-01T02:30:00Z');
  for (let i = 0; i < 12; i++) {
    const sDate = `2026-11-${String(1 + i).padStart(2, '0')}`;
    const dayMs = baseMs + i * 86_400_000;
    // Session 0 has an extreme outlier 500 bps that should fall outside the 10-session window
    const sp = i === 0 ? 500 : 10 + (i % 2);
    sessions.push({
      session: sDate,
      snaps: [makeSpreadSnap('HPG', sDate, dayMs, sp)],
    });
  }

  const res = computeSpread2SigmaAlerts({
    sessionsData: sessions,
    targetSession: '2026-11-12',
    symbols: ['HPG'],
    groupMap: { HPG: 'large' },
  });

  assert.equal(res.windowSessions.length, 10);
  assert.equal(res.windowSessions[0], '2026-11-03');
  assert.equal(res.windowSessions[9], '2026-11-12');
  const b = res.baselines[0];
  assert.ok(b.meanSpreadBps !== null && b.meanSpreadBps < 20);
});
