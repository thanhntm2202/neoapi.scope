import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  readRawStockRecords,
  StreamingRawNormalizer,
  type RawStreamRecord,
} from './rawReplay.ts';

test('StreamingRawNormalizer catches DUPLICATE, ATO_ATC, LATE_ARRIVAL, CROSSED_BOOK, STALE_GAP and triggers MAD persistence=3', () => {
  const norm = new StreamingRawNormalizer({ staleGapS: 30, persistenceN: 3, cooldownMs: 45_000 });
  const baseTs = Date.parse('2026-11-16T09:20:00+07:00');

  const mkRec = (seq: number, offsetSec: number, overrides: Record<string, any> = {}): RawStreamRecord => ({
    seq,
    arrival_ts: new Date(baseTs + offsetSec * 1000).toISOString(),
    data: {
      symbol: 'HPG',
      event_ts: new Date(baseTs + offsetSec * 1000).toISOString(),
      refPrice: 30_000,
      ceilingPrice: 32_100,
      floorPrice: 27_900,
      bidPrice1: 29_950,
      bidVol1: 10_000,
      bidPrice2: 29_900,
      bidVol2: 12_000,
      bidPrice3: 29_850,
      bidVol3: 15_000,
      askPrice1: 30_050,
      askVol1: 10_000,
      askPrice2: 30_100,
      askVol2: 12_000,
      askPrice3: 30_150,
      askVol3: 15_000,
      closePrice: 30_000,
      totalTradingVolume: 100_000 + seq * 500,
      totalBidQTTY: 37_000,
      totalAskQTTY: 37_000,
      ...overrides,
    },
  });

  // 14 baseline records with slightly varying spreads (around 16-34 bps) so MAD is non-zero
  for (let i = 1; i <= 14; i++) {
    const bid1 = i % 2 === 0 ? 29_950 : 29_960;
    const ask1 = i % 2 === 0 ? 30_050 : 30_040;
    const f = norm.processRecord(mkRec(i, i * 5, { bidPrice1: bid1, askPrice1: ask1 }));
    assert.ok(f);
    assert.equal(f.madAlert, null);
  }

  // Exact duplicate payload hash
  const dup = norm.processRecord(mkRec(14, 14 * 5, { bidPrice1: 29_950, askPrice1: 30_050 }));
  assert.ok(dup);
  assert.equal(dup.droppedDuplicate, true);
  assert.ok(dup.traps.includes('DUPLICATE'));

  // 3 consecutive wide spreads to trigger persistence=3 MAD alert
  let firedAlert = null;
  for (let j = 0; j < 3; j++) {
    const f = norm.processRecord(
      mkRec(20 + j, 75 + j * 5, {
        bidPrice1: 29_500,
        askPrice1: 30_500,
      }),
    );
    assert.ok(f);
    if (f.madAlert) firedAlert = f.madAlert;
  }
  assert.ok(firedAlert);
  assert.equal(firedAlert.type, 'SPREAD_WIDEN');
  assert.equal(firedAlert.persistence, 3);

  // ATO_ATC + LATE_ARRIVAL + STALE_GAP (+40s jump)
  const lateAto = norm.processRecord(
    mkRec(25, 130, {
      bidPrice1: 'ATO',
      totalTradingVolume: 50_000, // less than previous cumulative volume
    }),
  );
  assert.ok(lateAto);
  assert.ok(lateAto.traps.includes('ATO_ATC'));
  assert.ok(lateAto.traps.includes('LATE_ARRIVAL'));
  assert.ok(lateAto.traps.includes('STALE_GAP'));

  // CROSSED_BOOK in LO_AM
  const crossed = norm.processRecord(
    mkRec(26, 135, {
      bidPrice1: 30_200,
      askPrice1: 30_100,
    }),
  );
  assert.ok(crossed);
  assert.ok(crossed.traps.includes('CROSSED_BOOK'));
});

test('readRawStockRecords reads and decodes real synthetic stockInfo.jsonl.gz session data', async () => {
  const rawDir = path.resolve(process.cwd(), 'data/raw/SYNTH_2026-11-16');
  const recs = await readRawStockRecords({
    rawSessionDir: rawDir,
    symbol: 'HPG',
    startPhase: 'LO_AM',
    maxRecords: 40,
  });
  assert.ok(recs.length > 0);
  const norm = new StreamingRawNormalizer();
  const frames = recs.map((r) => norm.processRecord(r)).filter(Boolean);
  assert.equal(frames.length, recs.length);
  assert.equal(frames[0]!.symbol, 'HPG');
});
