import assert from 'node:assert/strict';
import test from 'node:test';
import {
  shouldApplySseLiveSyncEvent,
  shouldReloadBootstrapAfterLiveSync,
} from './liveAutoSync';

test('does not trigger bootstrap reload when zero records flushed and auto timestamp unchanged', () => {
  assert.equal(
    shouldReloadBootstrapAfterLiveSync({
      flushedCount: 0,
      rebuilt: false,
      previousAutoRunIso: '2026-11-30T11:24:41.866Z',
      nextAutoRunIso: '2026-11-30T11:24:41.866Z',
    }),
    false,
  );
});

test('triggers bootstrap reload when flushedCount > 0, rebuilt === true, or timestamp advances', () => {
  assert.equal(
    shouldReloadBootstrapAfterLiveSync({
      flushedCount: 120,
      rebuilt: false,
      previousAutoRunIso: '2026-11-30T11:24:41.866Z',
      nextAutoRunIso: '2026-11-30T11:24:41.866Z',
    }),
    true,
  );

  assert.equal(
    shouldReloadBootstrapAfterLiveSync({
      flushedCount: 0,
      rebuilt: true,
      previousAutoRunIso: '2026-11-30T11:24:41.866Z',
      nextAutoRunIso: '2026-11-30T11:24:41.866Z',
    }),
    true,
  );

  assert.equal(
    shouldReloadBootstrapAfterLiveSync({
      flushedCount: 0,
      rebuilt: false,
      previousAutoRunIso: '2026-11-30T11:24:41.866Z',
      nextAutoRunIso: '2026-11-30T11:30:00.000Z',
    }),
    true,
  );
});

test('shouldApplySseLiveSyncEvent respects autoRefresh, LIVE mode, and monotonic tsMs', () => {
  const ev = {
    tsMs: 2000,
    trigger: 'live-auto-coordinator',
    flushedCount: 0,
    rebuilt: true,
    autoStatus: { lastRunAtIso: '2026-11-30T11:30:00.000Z' },
  };
  assert.equal(
    shouldApplySseLiveSyncEvent({
      autoRefresh: false,
      mode: 'LIVE',
      event: ev,
      lastAppliedEventTsMs: 0,
    }),
    false,
  );
  assert.equal(
    shouldApplySseLiveSyncEvent({
      autoRefresh: true,
      mode: 'SYNTHETIC',
      event: ev,
      lastAppliedEventTsMs: 0,
    }),
    false,
  );
  assert.equal(
    shouldApplySseLiveSyncEvent({
      autoRefresh: true,
      mode: 'LIVE',
      event: ev,
      lastAppliedEventTsMs: 2000,
    }),
    false,
  );
  assert.equal(
    shouldApplySseLiveSyncEvent({
      autoRefresh: true,
      mode: 'LIVE',
      event: ev,
      lastAppliedEventTsMs: 1000,
      previousAutoRunIso: '2026-11-30T11:24:41.866Z',
    }),
    true,
  );
});
