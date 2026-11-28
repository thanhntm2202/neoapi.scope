import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOfflineReconnectDelayMs,
  isLiveStatusOffline,
  mergeLiveStatusWithRealtime,
  shouldAttemptSsiReconnect,
} from './liveReconnect';

test('computeOfflineReconnectDelayMs applies bounded exponential backoff', () => {
  assert.equal(computeOfflineReconnectDelayMs(0, 15_000, 120_000), 15_000);
  assert.equal(computeOfflineReconnectDelayMs(1, 15_000, 120_000), 30_000);
  assert.equal(computeOfflineReconnectDelayMs(2, 15_000, 120_000), 60_000);
  assert.equal(computeOfflineReconnectDelayMs(3, 15_000, 120_000), 120_000);
  assert.equal(computeOfflineReconnectDelayMs(10, 15_000, 120_000), 120_000);
});

test('isLiveStatusOffline detects explicit offline state and disconnected SSI realtime engine', () => {
  assert.equal(
    isLiveStatusOffline({
      liveStatus: { provider: 'SSI', state: 'offline' },
      realtime: null,
      providerStatus: { readyForLiveRest: true },
    }),
    true,
  );

  assert.equal(
    isLiveStatusOffline({
      liveStatus: { provider: 'SSI', state: 'polling' },
      realtime: { apiConnected: false, sourceMode: 'AUTO_RAW_STREAM' },
      providerStatus: { readyForLiveRest: true },
    }),
    true,
  );

  assert.equal(
    isLiveStatusOffline({
      liveStatus: { provider: 'SSI', state: 'connected' },
      realtime: { apiConnected: true, sourceMode: 'LIVE_SSI_API' },
      providerStatus: { readyForLiveRest: true },
    }),
    false,
  );

  // Without SSI keys and without explicit offline status, do not treat SYNTHETIC as offline
  assert.equal(
    isLiveStatusOffline({
      liveStatus: null,
      realtime: { apiConnected: false, sourceMode: 'AUTO_RAW_STREAM' },
      providerStatus: { readyForLiveRest: false },
    }),
    false,
  );
});

test('shouldAttemptSsiReconnect enforces cooldown, inFlight, and credential guards', () => {
  assert.equal(
    shouldAttemptSsiReconnect({
      isOffline: true,
      providerStatus: { readyForLiveRest: true },
      liveStatus: { provider: 'SSI', state: 'offline' },
      nowMs: 25_000,
      lastAttemptMs: 5_000,
      cooldownMs: 10_000,
      inFlight: false,
    }),
    true,
  );

  // Cooldown active
  assert.equal(
    shouldAttemptSsiReconnect({
      isOffline: true,
      providerStatus: { readyForLiveRest: true },
      liveStatus: { provider: 'SSI', state: 'offline' },
      nowMs: 10_000,
      lastAttemptMs: 5_000,
      cooldownMs: 10_000,
      inFlight: false,
    }),
    false,
  );

  // Already in flight
  assert.equal(
    shouldAttemptSsiReconnect({
      isOffline: true,
      providerStatus: { readyForLiveRest: true },
      liveStatus: { provider: 'SSI', state: 'offline' },
      nowMs: 25_000,
      lastAttemptMs: 0,
      cooldownMs: 10_000,
      inFlight: true,
    }),
    false,
  );

  // Missing SSI credentials and no explicit SSI offline status
  assert.equal(
    shouldAttemptSsiReconnect({
      isOffline: true,
      providerStatus: { readyForLiveRest: false },
      liveStatus: { provider: 'SYNTHETIC', state: 'offline' },
      nowMs: 25_000,
      lastAttemptMs: 0,
      cooldownMs: 10_000,
      inFlight: false,
    }),
    false,
  );
});

test('mergeLiveStatusWithRealtime derives offline and online states cleanly', () => {
  const offline = mergeLiveStatusWithRealtime(
    { provider: 'SSI', state: 'polling', source_mode: 'LIVE_SSI_API' },
    { provider: 'SSI', sourceMode: 'AUTO_RAW_STREAM', apiConnected: false, stats: { rawCount: 120 } },
    { readyForLiveRest: true },
  );
  assert.equal(offline?.state, 'offline');
  assert.equal(offline?.messages, 120);

  const online = mergeLiveStatusWithRealtime(
    offline,
    { provider: 'SSI', sourceMode: 'LIVE_SSI_API', apiConnected: true, stats: { rawCount: 250 } },
    { readyForLiveRest: true },
  );
  assert.equal(online?.state, 'polling');
  assert.equal(online?.api_connected, true);
  assert.equal(online?.messages, 250);
});
