import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  dedupeSessionDirs,
  hasRawReplayFiles,
  inspectSessionHasBookSnapshots,
  normalizeLegacyVndBar,
  normalizeLegacyVndSnap,
} from './store.ts';

test('dedupeSessionDirs prioritizes _MERGED and snapshots.parquet over runtime shadow directories', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-store-dedupe-'));
  try {
    const mergedCurated = path.join(tmpRoot, 'curated', 'LIVE_SSI_2026-11-27_MERGED');
    const mergedRaw = path.join(tmpRoot, 'raw', 'LIVE_SSI_2026-11-27_MERGED');
    const shadowCurated = path.join(tmpRoot, 'curated', 'LIVE_SSI_2026-11-27');
    const shadowRaw = path.join(tmpRoot, 'raw', 'LIVE_SSI_2026-11-27');
    const rec23Curated = path.join(tmpRoot, 'curated', 'LIVE_SSI_2026-11-23_091616_RECOVERED');
    const rec23Raw = path.join(tmpRoot, 'raw', 'LIVE_SSI_2026-11-23_091616_RECOVERED');

    fs.mkdirSync(mergedCurated, { recursive: true });
    fs.mkdirSync(mergedRaw, { recursive: true });
    fs.mkdirSync(shadowCurated, { recursive: true });
    fs.mkdirSync(shadowRaw, { recursive: true });
    fs.mkdirSync(rec23Curated, { recursive: true });
    fs.mkdirSync(rec23Raw, { recursive: true });

    fs.writeFileSync(path.join(mergedCurated, 'bars.parquet'), 'x');
    fs.writeFileSync(path.join(mergedRaw, 'ssi_quote.jsonl.gz'), 'x');
    fs.writeFileSync(path.join(shadowCurated, 'snapshots.json.gz'), 'x');
    fs.writeFileSync(path.join(rec23Curated, 'snapshots.parquet'), 'x');

    const deduped = dedupeSessionDirs([
      { name: 'LIVE_SSI_2026-11-27', date: '2026-11-27', rawDir: shadowRaw, curatedDir: shadowCurated },
      { name: 'LIVE_SSI_2026-11-27_MERGED', date: '2026-11-27', rawDir: mergedRaw, curatedDir: mergedCurated },
      { name: 'LIVE_SSI_2026-11-23_091616_RECOVERED', date: '2026-11-23', rawDir: rec23Raw, curatedDir: rec23Curated },
    ]);

    assert.equal(deduped.length, 2);
    assert.deepEqual(deduped.map((d) => d.date), ['2026-11-23', '2026-11-27']);
    assert.equal(deduped[1].name, 'LIVE_SSI_2026-11-27_MERGED');
    assert.equal(hasRawReplayFiles(mergedRaw), true);
    assert.equal(hasRawReplayFiles(shadowRaw), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('normalizeLegacyVndSnap and normalizeLegacyVndBar rescale 1000x SSI prices and depths while keeping canonical VND untouched', () => {
  const legacySnap = normalizeLegacyVndSnap({
    symbol: 'DIG',
    mid: 9_915_000,
    bid1: 9_910_000,
    bidvol1: 10_000,
    bid2: 9_900_000,
    bidvol2: 2_000,
    bid3: null,
    bidvol3: null,
    ask1: 9_920_000,
    askvol1: 5_000,
    ask2: null,
    askvol2: null,
    ask3: null,
    askvol3: null,
    ref: 9_850_000,
    ceiling: 10_500_000,
    floor: 9_170_000,
    last_price: 9_910,
    depth_bid_vnd: 118_900_000_000,
    depth_ask_vnd: 49_600_000_000,
  });
  assert.equal(legacySnap.mid, 9_915);
  assert.equal(legacySnap.bid1, 9_910);
  assert.equal(legacySnap.ask1, 9_920);
  assert.equal(legacySnap.ref, 9_850);
  assert.equal(legacySnap.last_price, 9_910);
  assert.equal(legacySnap.depth_bid_vnd, 9_910 * 10_000 + 9_900 * 2_000);
  assert.equal(legacySnap.depth_ask_vnd, 9_920 * 5_000);

  const normalSnap = normalizeLegacyVndSnap({
    symbol: 'FPT',
    mid: 46_500,
    bid1: 46_450,
    ask1: 46_550,
    depth_bid_vnd: 500_000_000,
    depth_ask_vnd: 450_000_000,
  });
  assert.equal(normalSnap.mid, 46_500);
  assert.equal(normalSnap.depth_bid_vnd, 500_000_000);

  const legacyBar = normalizeLegacyVndBar({
    symbol: 'DIG',
    mid_open: 9_915_000,
    mid_close: 9_940_000,
    depth_bid_vnd: 100_000_000_000,
    depth_ask_vnd: 80_000_000_000,
    d_val: 74_414_976,
  });
  assert.equal(legacyBar.mid_open, 9_915);
  assert.equal(legacyBar.mid_close, 9_940);
  assert.equal(legacyBar.depth_bid_vnd, 100_000_000);
  assert.equal(legacyBar.d_val, 74_414_976);
});

test('inspectSessionHasBookSnapshots detects REST-only snapshots.json.gz without LO book quotes', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-store-book-'));
  try {
    const restCurated = path.join(tmpRoot, 'curated_rest');
    const restRaw = path.join(tmpRoot, 'raw_rest');
    fs.mkdirSync(restCurated, { recursive: true });
    fs.mkdirSync(restRaw, { recursive: true });
    const restPayload = JSON.stringify([
      { symbol: 'FPT', session: 'CLOSE', mid: null, bid1: null, ask1: null, last_price: 96000 },
      { symbol: 'HPG', session: 'LO_PM', mid: null, bid1: null, ask1: null, last_price: 26800 },
    ]);
    fs.writeFileSync(path.join(restCurated, 'snapshots.json.gz'), zlib.gzipSync(restPayload));
    assert.equal(inspectSessionHasBookSnapshots(restCurated, restRaw), false);

    const bookCurated = path.join(tmpRoot, 'curated_book');
    const bookRaw = path.join(tmpRoot, 'raw_book');
    fs.mkdirSync(bookCurated, { recursive: true });
    fs.mkdirSync(bookRaw, { recursive: true });
    const bookPayload = JSON.stringify([
      { symbol: 'FPT', session: 'LO_AM', mid: 96050, bid1: 96000, ask1: 96100 },
    ]);
    fs.writeFileSync(path.join(bookCurated, 'snapshots.json.gz'), zlib.gzipSync(bookPayload));
    assert.equal(inspectSessionHasBookSnapshots(bookCurated, bookRaw), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
