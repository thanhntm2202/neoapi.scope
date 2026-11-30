import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { computeNeedsLiveRebuild, isLiveSessionDirEligible } from './liveResultsBuilder.ts';

test('computeNeedsLiveRebuild detects missing summary, new dates, and stale timestamps cleanly', () => {
  assert.equal(computeNeedsLiveRebuild(null, ['2026-11-19', '2026-11-20', '2026-11-23'], 0).needed, false);
  assert.equal(
    computeNeedsLiveRebuild(null, ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-25'], 0).needed,
    true,
  );
  const upToDateSummary = {
    updated_at: '2026-11-30T05:00:00.000Z',
    dataset: { dates: ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-25'] },
    metrics: [{ model: 'full', group: 'ALL', mae_bps: 1.36 }],
  };
  assert.equal(
    computeNeedsLiveRebuild(
      upToDateSummary,
      ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-25'],
      Date.parse('2026-11-30T05:01:00.000Z'),
    ).needed,
    false,
  );
  // New session added triggers automatic rebuild
  assert.equal(
    computeNeedsLiveRebuild(
      upToDateSummary,
      ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-25', '2026-11-26'],
      Date.parse('2026-11-30T05:01:00.000Z'),
    ).needed,
    true,
  );
  // Artifact significantly newer than summary triggers rebuild
  assert.equal(
    computeNeedsLiveRebuild(
      upToDateSummary,
      ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-25'],
      Date.parse('2026-11-30T05:10:00.000Z'),
    ).needed,
    true,
  );
});

test('isLiveSessionDirEligible excludes tiny runtime stubs and accepts full runtime snapshots.json.gz', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-live-elig-'));
  try {
    const rawDir = path.join(tmp, 'raw');
    const stubCurated = path.join(tmp, 'curated_stub');
    const fullCurated = path.join(tmp, 'curated_full');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(stubCurated, { recursive: true });
    fs.mkdirSync(fullCurated, { recursive: true });

    // Stub with only 5 valid rows -> excluded
    const stubRows = Array.from({ length: 5 }, () => ({ mid: 25000, bid1: 24950, ask1: 25050 }));
    fs.writeFileSync(path.join(stubCurated, 'snapshots.json.gz'), zlib.gzipSync(JSON.stringify(stubRows)));
    assert.equal(
      isLiveSessionDirEligible({ name: 'LIVE_SSI_2026-11-30', date: '2026-11-30', rawDir, curatedDir: stubCurated }, 50)
        .eligible,
      false,
    );

    // Full session with 60 valid rows -> eligible automatically
    const fullRows = Array.from({ length: 60 }, () => ({ mid: 25000, bid1: 24950, ask1: 25050 }));
    fs.writeFileSync(path.join(fullCurated, 'snapshots.json.gz'), zlib.gzipSync(JSON.stringify(fullRows)));
    assert.equal(
      isLiveSessionDirEligible({ name: 'LIVE_SSI_2026-12-01', date: '2026-12-01', rawDir, curatedDir: fullCurated }, 50)
        .eligible,
      true,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
