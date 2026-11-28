import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { flushLiveSessionArchive, readJsonGz } from './liveArchive.ts';
import { readRawStockRecords } from './rawReplay.ts';

test('flushLiveSessionArchive persists daily RAW/curated/results and accumulates across midnight rollover', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-archive-'));
  try {
    await flushLiveSessionArchive(tmpRoot, {
      provider: 'SSI',
      sessionDate: '2026-11-26',
      configHash: 'cfg123',
      rawStockRecords: [
        {
          seq: 1,
          arrival_ts: '2026-11-26T02:20:00.000Z',
          channel: 'ssi:ws:quote',
          data: { symbol: 'HPG', event_ts: '2026-11-26T02:20:00.000Z', bidPrice1: 28000, askPrice1: 28050 },
        },
      ],
      rawIndexRecords: [
        {
          seq: 2,
          arrival_ts: '2026-11-26T02:20:00.000Z',
          channel: 'marketInfo',
          data: { indexCode: 'VNINDEX', indexValue: 1250.5, advances: 210, declines: 120 },
        },
      ],
      snapshots: [{ symbol: 'HPG', ts: '2026-11-26T02:20:00.000Z', session_date: '2026-11-26', mid: 28025 }],
      bars: [{ symbol: 'HPG', bar_ts: '2026-11-26T02:20:00.000Z', session_date: '2026-11-26', d_vol: 1000 }],
      barsLhs: [{ symbol: 'HPG', bar_ts: '2026-11-26T02:20:00.000Z', session_date: '2026-11-26', lhs: 75.5 }],
      indices: [
        {
          ts: '2026-11-26T02:20:00.000Z',
          ts_ms: Date.parse('2026-11-26T02:20:00.000Z'),
          session_date: '2026-11-26',
          index_code: 'VNINDEX',
          index_value: 1250.5,
          change: 5.2,
          change_pct: 0.42,
          advances: 210,
          declines: 120,
          no_change: 40,
          ceilings: 5,
          floors: 1,
          total_vol: 500_000_000,
          total_val: 12_000_000_000_000,
        },
      ],
      alerts: [{ session_date: '2026-11-26', symbol: 'HPG', ts: '2026-11-26T02:20:00.000Z', type: 'SPREAD_WIDEN' }],
      quality: [{ session_date: '2026-11-26', symbol: 'HPG', flag: 'CLEAN', count: 1 }],
      qualityMeta: [{ session_date: '2026-11-26', n_raw: 1, n_curated: 1, n_duplicates_dropped: 0 }],
    });

    // Simulate midnight rollover to 2026-11-27
    await flushLiveSessionArchive(tmpRoot, {
      provider: 'SSI',
      sessionDate: '2026-11-27',
      configHash: 'cfg123',
      rawStockRecords: [
        {
          seq: 1,
          arrival_ts: '2026-11-27T02:15:00.000Z',
          channel: 'ssi:ws:quote',
          data: { symbol: 'FPT', event_ts: '2026-11-27T02:15:00.000Z', bidPrice1: 132000, askPrice1: 132200 },
        },
      ],
      snapshots: [{ symbol: 'FPT', ts: '2026-11-27T02:15:00.000Z', session_date: '2026-11-27', mid: 132100 }],
      bars: [{ symbol: 'FPT', bar_ts: '2026-11-27T02:15:00.000Z', session_date: '2026-11-27', d_vol: 500 }],
      barsLhs: [{ symbol: 'FPT', bar_ts: '2026-11-27T02:15:00.000Z', session_date: '2026-11-27', lhs: 82.0 }],
      indices: [],
      alerts: [],
      quality: [],
      qualityMeta: [{ session_date: '2026-11-27', n_raw: 1, n_curated: 1, n_duplicates_dropped: 0 }],
    });

    const day1Recs = await readRawStockRecords({
      rawSessionDir: path.join(tmpRoot, 'raw', 'LIVE_SSI_2026-11-26'),
      symbol: 'ALL',
    });
    const day2Recs = await readRawStockRecords({
      rawSessionDir: path.join(tmpRoot, 'raw', 'LIVE_SSI_2026-11-27'),
      symbol: 'ALL',
    });
    assert.equal(day1Recs.length, 1);
    assert.equal(day2Recs.length, 1);
    assert.equal(day1Recs[0].data.symbol, 'HPG');
    assert.equal(day2Recs[0].data.symbol, 'FPT');

    const barsLhs = readJsonGz<any[]>(path.join(tmpRoot, 'results', 'SSI', 'bars_lhs.json.gz'));
    assert.ok(barsLhs && barsLhs.length === 2);
    assert.deepEqual(
      barsLhs.map((b) => b.session_date).sort(),
      ['2026-11-26', '2026-11-27'],
    );

    const summary = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'results', 'SSI', 'summary.json'), 'utf-8'));
    assert.deepEqual(summary.dataset.sessions, ['2026-11-26', '2026-11-27']);
    assert.equal(summary.dataset.n_sessions, 2);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
