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

test('StreamingRawNormalizer resets cumVol across VN trading-day rollover and supports direct lastVol + tradeSide', () => {
  const norm = new StreamingRawNormalizer();

  // Yesterday's closing snapshot
  const day1 = norm.processRecord({
    seq: 1,
    arrival_ts: '2026-11-25T07:45:00.000Z', // 14:45 VN on 2026-11-25
    data: {
      symbol: 'HCM',
      event_ts: '2026-11-25T07:45:00.000Z',
      closePrice: 22_250,
      totalTradingVolume: 18_500_000,
    },
  });
  assert.ok(day1);
  assert.equal(day1.normalized.cumVol, 18_500_000);

  // Today's first WS trade has lower daily totalVolume than yesterday AND carries direct lastVol + tradeSide
  const day2First = norm.processRecord({
    seq: 2,
    arrival_ts: '2026-11-26T02:16:00.000Z', // 09:16 VN on 2026-11-26
    data: {
      symbol: 'HCM',
      event_ts: '2026-11-26T02:16:00.000Z',
      closePrice: 22_300,
      lastVol: 12_500,
      tradeSide: 'B',
      totalTradingVolume: 85_000,
    },
  });
  assert.ok(day2First);
  assert.equal(day2First.traps.includes('LATE_ARRIVAL'), false);
  assert.equal(day2First.normalized.dVol, 12_500);
  assert.equal(day2First.normalized.cumVol, 85_000);
  assert.equal(day2First.normalized.tradeSide, 'B');

  // Interval/trade message omitting totalVolume should still accumulate via lastVol
  const day2Interval = norm.processRecord({
    seq: 3,
    arrival_ts: '2026-11-26T02:16:15.000Z',
    data: {
      symbol: 'HCM',
      event_ts: '2026-11-26T02:16:15.000Z',
      closePrice: 22_250,
      lastVol: 5_000,
      tradeSide: 'S',
    },
  });
  assert.ok(day2Interval);
  assert.equal(day2Interval.normalized.dVol, 5_000);
  assert.equal(day2Interval.normalized.cumVol, 90_000);
  assert.equal(day2Interval.normalized.tradeSide, 'S');

  // Outdated prior-day tick after today should flag LATE_ARRIVAL without clobbering today's cumVol
  const staleDay1 = norm.processRecord({
    seq: 4,
    arrival_ts: '2026-11-25T07:44:00.000Z',
    data: {
      symbol: 'HCM',
      event_ts: '2026-11-25T07:44:00.000Z',
      closePrice: 22_200,
      totalTradingVolume: 18_400_000,
    },
  });
  assert.ok(staleDay1);
  assert.equal(staleDay1.traps.includes('LATE_ARRIVAL'), true);
  assert.equal(staleDay1.normalized.cumVol, 90_000);
});

test('StreamingRawNormalizer avoids spurious DOM traps on non-book SSI channels and catches BEYOND_BAND', () => {
  const norm = new StreamingRawNormalizer();
  const tradeFrame = norm.processRecord({
    seq: 1,
    arrival_ts: '2026-11-26T02:20:00.000Z',
    channel: 'ssi:ws:trade',
    data: {
      symbol: 'FPT',
      event_ts: '2026-11-26T02:20:00.000Z',
      refPrice: 130_000,
      floorPrice: 120_900,
      ceilingPrice: 139_100,
      closePrice: 130_500,
      lastVol: 1_200,
      tradeSide: 'B',
      totalTradingVolume: 120_000,
    },
  });
  assert.ok(tradeFrame);
  assert.deepEqual(tradeFrame.traps, []);
  assert.equal(tradeFrame.stats.trapCount, 0);
  assert.equal(tradeFrame.normalized.mid, null);
  assert.equal(tradeFrame.normalized.spreadBps, null);

  const summaryFrame = norm.processRecord({
    seq: 2,
    arrival_ts: '2026-11-26T02:20:05.000Z',
    channel: 'ssi:rest:summary',
    data: {
      symbol: 'FPT',
      event_ts: '2026-11-26T02:20:05.000Z',
      closePrice: 130_500,
      foreignRemain: 1_000_000,
      foreignRoom: 10_000_000,
    },
  });
  assert.ok(summaryFrame);
  assert.deepEqual(summaryFrame.traps, []);
  assert.equal(summaryFrame.stats.trapCount, 0);

  // Real anomaly on non-book trade: beyond floor/ceiling band
  const beyondBandTrade = norm.processRecord({
    seq: 3,
    arrival_ts: '2026-11-26T02:20:10.000Z',
    channel: 'ssi:ws:trade',
    data: {
      symbol: 'FPT',
      event_ts: '2026-11-26T02:20:10.000Z',
      floorPrice: 120_900,
      ceilingPrice: 139_100,
      closePrice: 145_000,
      lastVol: 100,
      totalTradingVolume: 120_100,
    },
  });
  assert.ok(beyondBandTrade);
  assert.ok(beyondBandTrade.traps.includes('BEYOND_BAND'));

  // Valid 3-level SSI WS quote omitting totalBidQTTY should have zero traps
  const quoteFrame = norm.processRecord({
    seq: 4,
    arrival_ts: '2026-11-26T02:20:12.000Z',
    channel: 'ssi:ws:quote',
    data: {
      symbol: 'FPT',
      event_ts: '2026-11-26T02:20:12.000Z',
      refPrice: 130_000,
      floorPrice: 120_900,
      ceilingPrice: 139_100,
      bidPrice1: 130_400,
      bidVol1: 5000,
      bidPrice2: 130_300,
      bidVol2: 6000,
      bidPrice3: 130_200,
      bidVol3: 7000,
      askPrice1: 130_500,
      askVol1: 4000,
      askPrice2: 130_600,
      askVol2: 5000,
      askPrice3: 130_700,
      askVol3: 6000,
    },
  });
  assert.ok(quoteFrame);
  assert.deepEqual(quoteFrame.traps, []);
});

test('StreamingRawNormalizer rescales 1000x legacy SSI quote/ref prices and readRawStockRecords merges ssi_quote/ssi_trade/ssi_room', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const zlib = await import('node:zlib');

  const norm = new StreamingRawNormalizer();
  const frame = norm.processRecord({
    seq: 10,
    arrival_ts: '2026-11-19T09:20:00+07:00',
    channel: 'stockInfo',
    data: {
      symbol: 'FPT',
      event_ts: '2026/11/19 09:20:00',
      refPrice: 47_500_000,
      ceilingPrice: 50_800_000,
      floorPrice: 44_200_000,
      bidPrice1: 47_500_000,
      bidVol1: 15_000,
      bidPrice2: 47_450_000,
      bidVol2: 3_000,
      bidPrice3: 47_400_000,
      bidVol3: 2_000,
      askPrice1: 47_550_000,
      askVol1: 10_000,
      askPrice2: 47_600_000,
      askVol2: 5_000,
      askPrice3: 47_650_000,
      askVol3: 4_000,
      closePrice: 47_550,
      totalTradingVolume: 500_000,
    },
  });
  assert.ok(frame);
  assert.equal(frame.normalized.mid, 47_525);
  assert.equal(frame.normalized.refPrice, 47_500);
  assert.equal(frame.normalized.lastPrice, 47_550);
  assert.equal(frame.dom.bids[0].price, 47_500);
  assert.equal(frame.dom.asks[2].price, 47_550);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-ssi-raw-'));
  try {
    const writeGz = (name: string, lines: any[]) => {
      const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
      fs.writeFileSync(path.join(tmpDir, name), zlib.gzipSync(Buffer.from(text, 'utf-8')));
    };
    writeGz('ssi_quote.jsonl.gz', [
      { _meta: true, mode: 'LIVE' },
      {
        seq: 1,
        arrival_ts: '2026-11-27T09:15:01+07:00',
        channel: 'ssi_quote',
        data: {
          type: 'quote',
          trading_time: '2026/11/27 09:15:01',
          symbol: 'DIG',
          bid_prices: [9_440, 9_430, 9_420],
          bid_volumes: [10_000, 15_000, 20_000],
          ask_prices: [9_460, 9_470, 9_480],
          ask_volumes: [12_000, 14_000, 16_000],
        },
      },
    ]);
    writeGz('ssi_trade.jsonl.gz', [
      {
        seq: 2,
        arrival_ts: '2026-11-27T09:15:03+07:00',
        channel: 'ssi_trade',
        data: {
          type: 'trade',
          trading_time: '2026/11/27 09:15:03',
          symbol: 'DIG',
          price: 9_460,
          quantity: 1_500,
          side: 'B',
          total_volume: 1_500,
        },
      },
    ]);
    writeGz('ssi_room.jsonl.gz', [
      {
        seq: 3,
        arrival_ts: '2026-11-27T09:15:05+07:00',
        channel: 'ssi_room',
        data: {
          type: 'room',
          trading_time: '2026/11/27 09:15:05',
          symbol: 'DIG',
          total_room: 400_000_000,
          current_room: 380_000_000,
        },
      },
    ]);

    const recs = await readRawStockRecords({
      rawSessionDir: tmpDir,
      symbol: 'DIG',
      startPhase: 'LO_AM',
      maxRecords: 10,
    });
    assert.equal(recs.length, 3);
    const normMerged = new StreamingRawNormalizer();
    const f3 = recs.map((r) => normMerged.processRecord(r)).filter(Boolean).pop()!;
    assert.equal(f3.normalized.mid, 9_450);
    assert.equal(f3.normalized.lastPrice, 9_460);
    assert.equal(f3.normalized.foreignRemain, 380_000_000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('StreamingRawNormalizer tags dForeignNetSource CONFIRMED for fbv/fsv and DERIVED_ROOM for room-only ticks', () => {
  const norm = new StreamingRawNormalizer();
  const r1 = norm.processRecord({
    seq: 1,
    arrival_ts: '2026-11-27T09:20:00+07:00',
    channel: 'ssi_room',
    data: {
      symbol: 'FPT',
      trading_time: '2026/11/27 09:20:00',
      currentRoom: 460_000_000,
      totalRoom: 924_000_000,
      foreignBuyValue: 5_000_000_000,
      foreignSellValue: 2_000_000_000,
      bidPrice1: 45_000,
      askPrice1: 45_100,
    },
  });
  assert.ok(r1);
  assert.equal(r1.normalized.dForeignNetVal, 3_000_000_000);
  assert.equal(r1.normalized.dForeignNetSource, 'CONFIRMED');

  const r2 = norm.processRecord({
    seq: 2,
    arrival_ts: '2026-11-27T09:20:05+07:00',
    channel: 'ssi_room',
    data: {
      symbol: 'VCB',
      trading_time: '2026/11/27 09:20:05',
      currentRoom: 100_000_000,
      totalRoom: 200_000_000,
      closePrice: 90_000,
    },
  });
  const r3 = norm.processRecord({
    seq: 3,
    arrival_ts: '2026-11-27T09:20:10+07:00',
    channel: 'ssi_room',
    data: {
      symbol: 'VCB',
      trading_time: '2026/11/27 09:20:10',
      currentRoom: 99_990_000,
      totalRoom: 200_000_000,
      closePrice: 90_000,
    },
  });
  assert.ok(r2 && r3);
  assert.equal(r3.normalized.dForeignNetVal, 10_000 * 90_000);
  assert.equal(r3.normalized.dForeignNetSource, 'DERIVED_ROOM');
});



