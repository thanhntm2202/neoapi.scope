import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEffectiveSessionData } from './effectiveSession';

function makeRealtime(provider: 'SSI' | 'NEO') {
  return {
    seq: 12,
    running: true,
    paused: false,
    speed: 1,
    sourceMode: provider === 'SSI' ? 'LIVE_SSI_API' : 'LIVE_NEO_API',
    provider,
    sessionDate: '2026-11-27',
    symbol: 'HPG',
    apiConnected: true,
    apiState: 'STREAMING',
    eventsProcessed: 100,
    ticksPerSec: 12.5,
    alertsCount: 0,
    trapCount: 0,
    lastEventTs: '2026-11-27T14:46:00+07:00',
    lastError: null,
    kpis: {
      symbolCount: 2,
      spreadNow: null,
      depthNow: null,
      lhsNow: 56.3,
      alertCount: 0,
      rareCount: 0,
    },
    recentAlerts: [],
    barsLhs: [],
    indices: [],
    watchlist: [
      {
        symbol: 'HPG',
        groupLabel: 'VN30 lớn',
        group: 'large',
        lhsSeries: [62.5],
        midLast: 26800,
        spreadBps: null,
        depthBidB: null,
        obi: null,
        cumVolM: 12.4,
        foreignRemain: 500_000_000,
        foreignRoom: 1_000_000_000,
        foreignRemainPct: 50,
        foreignNetVal: 180_910_000_000,
        foreignFlowSource: 'CONFIRMED',
        alertCount: 0,
        rareAlertCount: 0,
      },
      {
        symbol: 'SSI',
        groupLabel: 'VN30 lớn',
        group: 'large',
        lhsSeries: [88.0],
        midLast: 25400,
        spreadBps: null,
        depthBidB: null,
        obi: null,
        cumVolM: 8.1,
        foreignRemain: 300_000_000,
        foreignRoom: 800_000_000,
        foreignRemainPct: 37.5,
        foreignNetVal: null,
        foreignFlowSource: 'MISSING',
        alertCount: 0,
        rareAlertCount: 0,
      },
    ],
    symbolSignals: [],
    ticksBySymbol: {},
  } as any;
}

test('buildEffectiveSessionData unblocks SSI foreignNetVal and flags raw uninferred semantics', () => {
  const out = buildEffectiveSessionData({
    sessionData: null,
    realtime: makeRealtime('SSI'),
    liveOverlayEnabled: true,
    provider: 'SYNTHETIC',
    isLiveOverride: true,
    symbols: ['HPG', 'SSI'],
    allSymsList: ['HPG', 'SSI'],
    symbolSignals: [],
  });

  assert.ok(out);
  assert.equal(out.watchlist.length, 2);
  assert.equal(out.watchlist[0].foreignNetVal, 180_910_000_000);
  assert.equal(out.watchlist[0].foreignNetRawUninferred, true);
  assert.equal(out.watchlist[0].foreignNetSemantics, 'RAW_UNINFERRED');
  assert.equal(out.watchlist[1].foreignNetVal, null);
  assert.equal(out.watchlist[1].foreignNetRawUninferred, false);
  assert.equal(out.watchlist[1].foreignNetSemantics, 'MISSING');

  assert.equal(out.foreignNetMeta.provider, 'SSI');
  assert.equal(out.foreignNetMeta.unlockedForSsi, true);
  assert.equal(out.foreignNetMeta.rawUninferred, true);
  assert.equal(out.foreignNetMeta.semanticsStatus, 'RAW_UNINFERRED');
  assert.equal(out.foreignNetMeta.validCount, 1);

  const foreignBullet = out.narrative.bullets[3];
  assert.match(foreignBullet, /chưa suy diễn semantics/i);
  assert.doesNotMatch(foreignBullet, /mua ròng|bán ròng/i);
});

test('buildEffectiveSessionData preserves SSI foreignNetVal and RAW_UNINFERRED flags without live overlay', () => {
  const out = buildEffectiveSessionData({
    sessionData: {
      session: '2026-11-27',
      watchlist: [
        {
          symbol: 'FPT',
          foreignNetVal: -25_500_000_000,
          foreignFlowSource: 'DERIVED_ROOM',
        },
      ],
    },
    realtime: null,
    liveOverlayEnabled: false,
    provider: 'SSI',
    isLiveOverride: false,
    symbols: ['FPT'],
    allSymsList: ['FPT'],
    symbolSignals: [],
  });

  assert.equal(out.watchlist[0].foreignNetVal, -25_500_000_000);
  assert.equal(out.watchlist[0].foreignNetRawUninferred, true);
  assert.equal(out.watchlist[0].foreignNetSemantics, 'RAW_UNINFERRED');
  assert.equal(out.foreignNetMeta.rawUninferred, true);
  assert.equal(out.foreignNetMeta.unlockedForSsi, true);
});

test('buildEffectiveSessionData marks non-SSI foreignNetVal as CONFIRMED_SEMANTICS', () => {
  const out = buildEffectiveSessionData({
    sessionData: null,
    realtime: makeRealtime('NEO'),
    liveOverlayEnabled: true,
    provider: 'NEO',
    isLiveOverride: true,
    symbols: ['HPG'],
    allSymsList: ['HPG'],
    symbolSignals: [],
  });

  assert.equal(out.watchlist[0].foreignNetVal, 180_910_000_000);
  assert.equal(out.watchlist[0].foreignNetRawUninferred, false);
  assert.equal(out.watchlist[0].foreignNetSemantics, 'CONFIRMED_SEMANTICS');
  assert.equal(out.foreignNetMeta.rawUninferred, false);
  assert.match(out.narrative.bullets[3], /mua ròng/);
});
