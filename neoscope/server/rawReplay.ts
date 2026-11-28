import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';

const PRICE_SENTINELS = new Set(['ATO', 'ATC', 'MP', 'MTL', 'MOK', 'MAK', 'PLO']);

export type RawTrapFlag =
  | 'ATO_ATC'
  | 'NULL_FIELD'
  | 'PARSE_FAIL'
  | 'DUPLICATE'
  | 'OUT_OF_ORDER'
  | 'LATE_ARRIVAL'
  | 'COUNTER_RESET'
  | 'STALE_GAP'
  | 'CROSSED_BOOK'
  | 'BEYOND_BAND'
  | 'MISSING_LEVEL'
  | 'NO_BOOK';

export interface RawStreamRecord {
  seq: number;
  arrival_ts: string;
  channel?: string;
  _out_of_order?: boolean;
  data: Record<string, any>;
}

export interface StreamDomLevel {
  level: 1 | 2 | 3;
  price: number | null;
  vol: number | null;
}

export interface StreamingMadAlert {
  id: string;
  symbol: string;
  ts: string;
  ts_ms: number;
  type: 'SPREAD_WIDEN' | 'DEPTH_EVAPORATION' | 'OBI_EXTREME' | 'TRADE_BURST';
  priority: 'P1' | 'P2';
  z: number;
  observed: number;
  median: number;
  persistence: number;
  message: string;
}

export interface RawReplayFrame {
  frameIndex: number;
  seq: number;
  symbol: string;
  sessionPhase: string;
  arrivalTs: string;
  arrivalTsVn: string;
  droppedDuplicate: boolean;
  traps: RawTrapFlag[];
  rawSnippet: Record<string, any>;
  normalized: {
    mid: number | null;
    refPrice: number | null;
    spreadBps: number | null;
    depthBidVnd: number | null;
    depthAskVnd: number | null;
    obi: number | null;
    lastPrice: number | null;
    dVol: number | null;
    cumVol: number | null;
    tradeSide?: 'B' | 'S' | 'U' | null;
    totalTradingValue: number | null;
    foreignRemain: number | null;
    foreignRoom: number | null;
    foreignRemainPct: number | null;
    dForeignNetVal: number | null;
    dForeignNetSource?: 'CONFIRMED' | 'DERIVED_ROOM' | null;
  };
  dom: {
    asks: StreamDomLevel[];
    bids: StreamDomLevel[];
    maxVol: number;
  };
  madAlert: StreamingMadAlert | null;
  stats: {
    rawCount: number;
    curatedCount: number;
    duplicateCount: number;
    trapCount: number;
    alertCount: number;
  };
}

function toVnHms(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    hourCycle: 'h23',
  }).format(d);
}

function toVnDate(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function sessionPhaseOf(iso: string): string {
  const hms = toVnHms(iso);
  if (hms < '09:15:00') return 'ATO';
  if (hms <= '11:30:00') return 'LO_AM';
  if (hms < '13:00:00') return 'BREAK';
  if (hms <= '14:30:00') return 'LO_PM';
  if (hms <= '14:45:00') return 'ATC';
  return 'POST';
}

const LEGACY_SSI_PRICE_THRESHOLD = 1_000_000;

function scaleLegacySsiPrice(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  return v >= LEGACY_SSI_PRICE_THRESHOLD ? v / 1000 : v;
}

function parsePrice(v: unknown): { value: number | null; flag: RawTrapFlag | null } {
  if (v === null || v === undefined || v === '') return { value: null, flag: 'NULL_FIELD' };
  if (typeof v === 'number') {
    return Number.isFinite(v) ? { value: scaleLegacySsiPrice(v), flag: null } : { value: null, flag: 'PARSE_FAIL' };
  }
  const s = String(v).trim().toUpperCase();
  if (PRICE_SENTINELS.has(s)) return { value: null, flag: 'ATO_ATC' };
  const n = Number(s);
  return Number.isFinite(n) ? { value: scaleLegacySsiPrice(n), flag: null } : { value: null, flag: 'PARSE_FAIL' };
}

function parseNum(v: unknown): { value: number | null; flag: RawTrapFlag | null } {
  if (v === null || v === undefined || v === '') return { value: null, flag: 'NULL_FIELD' };
  const n = Number(v);
  return Number.isFinite(n) ? { value: n, flag: null } : { value: null, flag: 'PARSE_FAIL' };
}

function parseScaledNum(v: unknown): { value: number | null; flag: RawTrapFlag | null } {
  const res = parseNum(v);
  return { value: scaleLegacySsiPrice(res.value), flag: res.flag };
}

function payloadHash(payload: Record<string, any>): string {
  const sortedKeys = Object.keys(payload).sort();
  const canonical: Record<string, any> = {};
  for (const k of sortedKeys) canonical[k] = payload[k];
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24);
}

function computeMedian(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function computeMadZ(series: number[], current: number): { z: number; med: number } | null {
  if (series.length < 10) return null;
  const med = computeMedian(series);
  const absDevs = series.map((v) => Math.abs(v - med));
  const mad = 1.4826 * computeMedian(absDevs);
  if (mad <= 1e-9) {
    // Fallback std when MAD is tight on flat tick segments
    const mean = series.reduce((a, b) => a + b, 0) / series.length;
    const sd = Math.sqrt(series.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, series.length - 1));
    if (sd <= 1e-9) return null;
    return { z: (current - med) / sd, med };
  }
  return { z: (current - med) / mad, med };
}

interface SymState {
  hashes: string[];
  lastVnDate: string | null;
  cumVol: number | null;
  cumForeignNetVal: number | null;
  cumFBuyVal: number | null;
  cumFSellVal: number | null;
  cumFBuyVol: number | null;
  cumFSellVol: number | null;
  prevForeignRemain: number | null;
  lastValidMid: number | null;
  lastTsMs: number | null;
  spreadHist: number[];
  depthHist: number[];
  obiHist: number[];
  dvolHist: number[];
  persistSpread: number;
  persistDepth: number;
  persistObi: number;
  persistDvol: number;
  lastAlertTsByType: Record<string, number>;
}

/**
 * Stateful streaming normalizer + trap detector + MAD persistence-3 alerter
 * matching src/neoscope/data/normalize.py semantics.
 */
export class StreamingRawNormalizer {
  private readonly staleGapS: number;
  private readonly dedupWindow: number;
  private readonly persistenceN: number;
  private readonly cooldownMs: number;
  private readonly states = new Map<string, SymState>();
  private frameIndex = 0;
  private rawCount = 0;
  private curatedCount = 0;
  private duplicateCount = 0;
  private trapCount = 0;
  private alertCount = 0;

  constructor(opts?: {
    staleGapS?: number;
    dedupWindow?: number;
    persistenceN?: number;
    cooldownMs?: number;
  }) {
    this.staleGapS = opts?.staleGapS ?? 30;
    this.dedupWindow = opts?.dedupWindow ?? 5;
    this.persistenceN = opts?.persistenceN ?? 3;
    this.cooldownMs = opts?.cooldownMs ?? 45_000;
  }

  private getState(symbol: string): SymState {
    let st = this.states.get(symbol);
    if (!st) {
      st = {
        hashes: [],
        lastVnDate: null,
        cumVol: null,
        cumForeignNetVal: null,
        cumFBuyVal: null,
        cumFSellVal: null,
        cumFBuyVol: null,
        cumFSellVol: null,
        prevForeignRemain: null,
        lastValidMid: null,
        lastTsMs: null,
        spreadHist: [],
        depthHist: [],
        obiHist: [],
        dvolHist: [],
        persistSpread: 0,
        persistDepth: 0,
        persistObi: 0,
        persistDvol: 0,
        lastAlertTsByType: {},
      };
      this.states.set(symbol, st);
    }
    return st;
  }

  /** Reset monotonic cycle cursors when looping a session stream cleanly. */
  resetCycleState(): void {
    for (const st of this.states.values()) {
      st.lastVnDate = null;
      st.cumVol = null;
      st.cumForeignNetVal = null;
      st.cumFBuyVal = null;
      st.cumFSellVal = null;
      st.cumFBuyVol = null;
      st.cumFSellVol = null;
      st.prevForeignRemain = null;
      st.lastValidMid = null;
      st.lastTsMs = null;
      st.hashes = [];
      st.persistSpread = 0;
      st.persistDepth = 0;
      st.persistObi = 0;
      st.persistDvol = 0;
      st.lastAlertTsByType = {};
    }
  }

  processRecord(rec: RawStreamRecord): RawReplayFrame | null {
    const payload = rec?.data;
    const symbol = payload?.symbol ? String(payload.symbol).trim().toUpperCase() : '';
    if (!symbol) return null;

    this.rawCount += 1;
    this.frameIndex += 1;
    const st = this.getState(symbol);
    const flags = new Set<RawTrapFlag>();

    const tsIso = String(payload.event_ts || rec.arrival_ts || '');
    const tsMs = Date.parse(tsIso);
    const sessionPhase = sessionPhaseOf(tsIso);

    // 1. Duplicate hash detection
    const h = payloadHash(payload);
    if (st.hashes.includes(h)) {
      flags.add('DUPLICATE');
      this.duplicateCount += 1;
      this.trapCount += 1;
      return {
        frameIndex: this.frameIndex,
        seq: Number(rec.seq ?? 0),
        symbol,
        sessionPhase,
        arrivalTs: tsIso,
        arrivalTsVn: toVnHms(tsIso),
        droppedDuplicate: true,
        traps: ['DUPLICATE'],
        rawSnippet: {
          seq: rec.seq,
          arrival_ts: rec.arrival_ts,
          symbol,
          bidPrice1: payload.bidPrice1,
          askPrice1: payload.askPrice1,
          totalTradingVolume: payload.totalTradingVolume,
        },
        normalized: {
          mid: null,
          refPrice: null,
          spreadBps: null,
          depthBidVnd: null,
          depthAskVnd: null,
          obi: null,
          lastPrice: null,
          dVol: null,
          cumVol: st.cumVol,
          tradeSide: null,
          totalTradingValue: null,
          foreignRemain: null,
          foreignRoom: null,
          foreignRemainPct: null,
          dForeignNetVal: null,
          dForeignNetSource: null,
        },
        dom: {
          asks: [
            { level: 3, price: null, vol: null },
            { level: 2, price: null, vol: null },
            { level: 1, price: null, vol: null },
          ],
          bids: [
            { level: 1, price: null, vol: null },
            { level: 2, price: null, vol: null },
            { level: 3, price: null, vol: null },
          ],
          maxVol: 1,
        },
        madAlert: null,
        stats: {
          rawCount: this.rawCount,
          curatedCount: this.curatedCount,
          duplicateCount: this.duplicateCount,
          trapCount: this.trapCount,
          alertCount: this.alertCount,
        },
      };
    }
    st.hashes.push(h);
    if (st.hashes.length > this.dedupWindow) st.hashes.shift();

    const vnDate = toVnDate(tsIso);
    let isOlderTradingDay = false;
    if (vnDate) {
      if (st.lastVnDate !== null && vnDate > st.lastVnDate) {
        st.cumVol = null;
        st.cumForeignNetVal = null;
        st.cumFBuyVal = null;
        st.cumFSellVal = null;
        st.cumFBuyVol = null;
        st.cumFSellVol = null;
        st.prevForeignRemain = null;
        st.lastValidMid = null;
        st.lastAlertTsByType = {};
        st.lastVnDate = vnDate;
      } else if (st.lastVnDate !== null && vnDate < st.lastVnDate) {
        isOlderTradingDay = true;
      } else {
        st.lastVnDate = vnDate;
      }
    }

    // 2. Out-of-order & stale gap
    if (rec._out_of_order) flags.add('OUT_OF_ORDER');
    if (Number.isFinite(tsMs)) {
      if (st.lastTsMs !== null) {
        if (tsMs < st.lastTsMs) {
          flags.add('OUT_OF_ORDER');
        } else {
          const prevPhase = sessionPhaseOf(new Date(st.lastTsMs).toISOString());
          const chLower = String(rec.channel || '').toLowerCase();
          const isMinuteRestChannel =
            chLower === 'ssi:rest:ohlc' || chLower === 'ssi:rest_ohlc' || chLower === 'ssi:rest:summary';
          const effectiveStaleGapS = isMinuteRestChannel ? Math.max(this.staleGapS, 90) : this.staleGapS;
          if (
            (sessionPhase === 'LO_AM' || sessionPhase === 'LO_PM') &&
            prevPhase === sessionPhase &&
            (tsMs - st.lastTsMs) / 1000 > effectiveStaleGapS
          ) {
            flags.add('STALE_GAP');
          }
        }
      }
      st.lastTsMs = st.lastTsMs !== null ? Math.max(st.lastTsMs, tsMs) : tsMs;
    }

    // 3. Parse ref / floor / ceiling + 3-level order book (channel-aware DOM expectations)
    const NON_BOOK_CHANNELS = new Set([
      'ssi:rest:ohlc',
      'ssi:rest_ohlc',
      'ssi:rest:summary',
      'ssi:ws:trade',
      'ssi:ws:room',
      'ssi:room',
    ]);
    const hasAnyBookKey = [1, 2, 3].some(
      (idx) => payload[`bidPrice${idx}`] !== undefined || payload[`askPrice${idx}`] !== undefined,
    );
    const isSsiChannel = Boolean(rec.channel && rec.channel.startsWith('ssi:'));
    const expectsBook = !rec.channel || !NON_BOOK_CHANNELS.has(rec.channel) || hasAnyBookKey;

    const refParsed = parseScaledNum(payload.refPrice);
    const ceilParsed = parseScaledNum(payload.ceilingPrice);
    const floorParsed = parseScaledNum(payload.floorPrice);
    if (ceilParsed.flag && (!isSsiChannel || 'ceilingPrice' in payload)) flags.add(ceilParsed.flag);
    if (floorParsed.flag && (!isSsiChannel || 'floorPrice' in payload)) flags.add(floorParsed.flag);

    const bids: StreamDomLevel[] = [];
    const asks: StreamDomLevel[] = [];
    for (const i of [1, 2, 3] as const) {
      const rawBp = payload[`bidPrice${i}`];
      const rawAp = payload[`askPrice${i}`];
      const bp = parsePrice(rawBp);
      const bv = parseNum(payload[`bidVol${i}`]);
      const ap = parsePrice(rawAp);
      const av = parseNum(payload[`askVol${i}`]);
      if (expectsBook) {
        if (bp.flag) flags.add(bp.flag);
        if (ap.flag) flags.add(ap.flag);
        if (i > 1 && (bp.value === null || bv.value === null) && bp.flag !== 'ATO_ATC') flags.add('MISSING_LEVEL');
        if (i > 1 && (ap.value === null || av.value === null) && ap.flag !== 'ATO_ATC') flags.add('MISSING_LEVEL');
      } else {
        if (bp.flag === 'PARSE_FAIL' || bp.flag === 'ATO_ATC') flags.add(bp.flag);
        if (ap.flag === 'PARSE_FAIL' || ap.flag === 'ATO_ATC') flags.add(ap.flag);
      }
      bids.push({ level: i, price: bp.value, vol: bv.value });
      asks.push({ level: i, price: ap.value, vol: av.value });
    }

    const tbq = parseNum(payload.totalBidQTTY);
    const taq = parseNum(payload.totalAskQTTY);
    if (tbq.flag && ((!isSsiChannel && expectsBook) || ('totalBidQTTY' in payload && tbq.flag === 'PARSE_FAIL') || ('totalBidQTTY' in payload && !isSsiChannel))) {
      flags.add(tbq.flag);
    }
    if (taq.flag && ((!isSsiChannel && expectsBook) || ('totalAskQTTY' in payload && taq.flag === 'PARSE_FAIL') || ('totalAskQTTY' in payload && !isSsiChannel))) {
      flags.add(taq.flag);
    }

    // 4. Monotonic cumulative volume delta -> LATE_ARRIVAL / COUNTER_RESET (+ direct WS trade quantity fallback)
    const rawSide = payload.tradeSide ?? payload.side;
    const normSide = typeof rawSide === 'string' ? rawSide.trim().toUpperCase() : '';
    const tradeSide: 'B' | 'S' | 'U' | null =
      normSide === 'B' || normSide === 'S' || normSide === 'U' ? normSide : null;
    const directLastVol = parseNum(payload.lastVol ?? payload.matchVol ?? payload.quantity).value;
    const cumVolParsed = parseNum(payload.totalTradingVolume);
    let dVol: number | null = null;
    if (isOlderTradingDay) {
      flags.add('LATE_ARRIVAL');
    } else if (cumVolParsed.value !== null && st.cumVol !== null) {
      if (cumVolParsed.value < st.cumVol) {
        if (cumVolParsed.value === 0) {
          flags.add('COUNTER_RESET');
          st.cumVol = 0;
        } else {
          flags.add('LATE_ARRIVAL');
        }
      } else {
        dVol = cumVolParsed.value - st.cumVol;
        st.cumVol = cumVolParsed.value;
      }
    } else if (cumVolParsed.value !== null) {
      st.cumVol = cumVolParsed.value;
      if (directLastVol !== null && directLastVol > 0) {
        dVol = directLastVol;
      }
    } else if (directLastVol !== null && directLastVol > 0) {
      dVol = directLastVol;
      if (st.cumVol !== null) {
        st.cumVol += directLastVol;
      }
    }

    // 5. Crossed book / beyond band / no book
    const b1 = bids[0].price;
    const a1 = asks[0].price;
    const closePxParsed = parseScaledNum(payload.closePrice);
    if (expectsBook && b1 === null && a1 === null) flags.add('NO_BOOK');
    if (b1 !== null && a1 !== null) {
      if (b1 >= a1 && (sessionPhase === 'LO_AM' || sessionPhase === 'LO_PM')) {
        flags.add('CROSSED_BOOK');
      }
      if (
        floorParsed.value !== null &&
        ceilParsed.value !== null &&
        (b1 < floorParsed.value || b1 > ceilParsed.value || a1 < floorParsed.value || a1 > ceilParsed.value)
      ) {
        flags.add('BEYOND_BAND');
      }
    } else if (
      closePxParsed.value !== null &&
      closePxParsed.value > 0 &&
      floorParsed.value !== null &&
      ceilParsed.value !== null &&
      (closePxParsed.value < floorParsed.value || closePxParsed.value > ceilParsed.value)
    ) {
      flags.add('BEYOND_BAND');
    }

    // 6. Microstructure indicators
    const validBook =
      b1 !== null &&
      a1 !== null &&
      !flags.has('CROSSED_BOOK') &&
      !flags.has('ATO_ATC') &&
      b1 < a1;
    const mid = validBook ? (b1 + a1) / 2 : null;
    const spreadBps = validBook && mid && mid > 0 ? ((a1 - b1) / mid) * 10_000 : null;
    const depthBidVnd = bids.reduce(
      (sum, l) => (l.price !== null && l.vol !== null ? sum + l.price * l.vol : sum),
      0,
    );
    const depthAskVnd = asks.reduce(
      (sum, l) => (l.price !== null && l.vol !== null ? sum + l.price * l.vol : sum),
      0,
    );
    const sumBidVol = bids.reduce((sum, l) => sum + (l.vol ?? 0), 0);
    const sumAskVol = asks.reduce((sum, l) => sum + (l.vol ?? 0), 0);
    const obi = sumBidVol + sumAskVol > 0 ? (sumBidVol - sumAskVol) / (sumBidVol + sumAskVol) : null;
    const lastPrice = closePxParsed.value;
    const totalTradingValue = parseNum(payload.totalTradingValue).value;
    const foreignRemain = parseNum(payload.foreignRemain ?? payload.currentRoom ?? payload.cr).value;
    const foreignRoom = parseNum(payload.foreignRoom ?? payload.totalRoom ?? payload.tr).value;
    const foreignRemainPct =
      foreignRemain !== null && foreignRoom !== null && foreignRoom > 0
        ? (foreignRemain / foreignRoom) * 100
        : null;

    const effMid =
      mid !== null && Number.isFinite(mid) && mid > 0
        ? mid
        : lastPrice !== null && Number.isFinite(lastPrice) && lastPrice > 0
          ? lastPrice
          : st.lastValidMid;
    if (effMid !== null && Number.isFinite(effMid) && effMid > 0) {
      st.lastValidMid = effMid;
    }

    const advanceMonotonic = (cur: number | null, prev: number | null): { delta: number | null; next: number | null } => {
      if (cur === null) return { delta: null, next: prev };
      if (prev === null) return { delta: null, next: cur };
      if (cur < prev) {
        if (cur === 0) return { delta: null, next: 0 };
        return { delta: null, next: prev };
      }
      return { delta: cur - prev, next: Math.max(prev, cur) };
    };

    const rawFBuyVal = parseNum(payload.foreignBuyValue ?? payload.fbv ?? payload.fBuyVal).value;
    const rawFSellVal = parseNum(payload.foreignSellValue ?? payload.fsv ?? payload.fSellVal).value;
    const rawCumFNet = parseNum(payload.foreignNetValue ?? payload.fnv ?? payload.fNetVal).value;
    const rawFBuyVol = parseNum(payload.foreignBuyVolume ?? payload.foreignBuyVol ?? payload.fbq ?? payload.fBuyVol).value;
    const rawFSellVol = parseNum(payload.foreignSellVolume ?? payload.foreignSellVol ?? payload.fsq ?? payload.fSellVol).value;

    let dForeignNetVal: number | null = null;
    let dForeignNetSource: 'CONFIRMED' | 'DERIVED_ROOM' | null = null;
    if (rawFBuyVal !== null && rawFSellVal !== null) {
      const bStep = advanceMonotonic(rawFBuyVal, st.cumFBuyVal);
      const sStep = advanceMonotonic(rawFSellVal, st.cumFSellVal);
      st.cumFBuyVal = bStep.next;
      st.cumFSellVal = sStep.next;
      if (bStep.delta !== null && sStep.delta !== null) {
        dForeignNetVal = bStep.delta - sStep.delta;
        dForeignNetSource = 'CONFIRMED';
      } else if (st.cumFBuyVal === rawFBuyVal && st.cumFSellVal === rawFSellVal && rawFBuyVal === bStep.next) {
        // First tick with explicit cumulative/net foreign values when starting fresh
        dForeignNetVal = rawFBuyVal - rawFSellVal;
        dForeignNetSource = 'CONFIRMED';
      }
    } else if (rawCumFNet !== null) {
      if (st.cumForeignNetVal !== null) {
        dForeignNetVal = rawCumFNet - st.cumForeignNetVal;
      } else {
        dForeignNetVal = rawCumFNet;
      }
      st.cumForeignNetVal = rawCumFNet;
      dForeignNetSource = 'CONFIRMED';
    } else if (rawFBuyVol !== null && rawFSellVol !== null && effMid !== null) {
      const bvStep = advanceMonotonic(rawFBuyVol, st.cumFBuyVol);
      const svStep = advanceMonotonic(rawFSellVol, st.cumFSellVol);
      st.cumFBuyVol = bvStep.next;
      st.cumFSellVol = svStep.next;
      if (bvStep.delta !== null && svStep.delta !== null) {
        dForeignNetVal = (bvStep.delta - svStep.delta) * effMid;
        dForeignNetSource = 'CONFIRMED';
      }
    } else if (
      foreignRemain !== null &&
      st.prevForeignRemain !== null &&
      effMid !== null &&
      !flags.has('COUNTER_RESET') &&
      !flags.has('LATE_ARRIVAL')
    ) {
      dForeignNetVal = -(foreignRemain - st.prevForeignRemain) * effMid;
      dForeignNetSource = 'DERIVED_ROOM';
    }
    if (foreignRemain !== null) {
      st.prevForeignRemain = foreignRemain;
    }

    const allVols = [...bids, ...asks]
      .map((l) => l.vol)
      .filter((v): v is number => v !== null && v > 0);
    const maxVol = allVols.length ? Math.max(...allVols) : 1;

    // 7. Rolling MAD detector (persistence_n = 3)
    let madAlert: StreamingMadAlert | null = null;
    const canFire = (type: string) => {
      const prev = st.lastAlertTsByType[type];
      return prev === undefined || (Number.isFinite(tsMs) && tsMs - prev >= this.cooldownMs);
    };

    if (validBook && spreadBps !== null) {
      const spRes = computeMadZ(st.spreadHist, spreadBps);
      if (spRes && spRes.z >= 3.0) st.persistSpread += 1;
      else st.persistSpread = 0;

      const totalDepth = depthBidVnd + depthAskVnd;
      const dpRes = computeMadZ(st.depthHist, totalDepth);
      if (dpRes && dpRes.z <= -3.0) st.persistDepth += 1;
      else st.persistDepth = 0;

      const obiRes = obi !== null ? computeMadZ(st.obiHist, obi) : null;
      if (obiRes && Math.abs(obiRes.z) >= 3.0) st.persistObi += 1;
      else st.persistObi = 0;

      const dvolRes = dVol !== null && dVol > 0 ? computeMadZ(st.dvolHist, dVol) : null;
      if (dvolRes && dvolRes.z >= 3.0) st.persistDvol += 1;
      else st.persistDvol = 0;

      if (st.persistSpread >= this.persistenceN && spRes && canFire('SPREAD_WIDEN')) {
        st.lastAlertTsByType['SPREAD_WIDEN'] = tsMs;
        madAlert = {
          id: `mad_${symbol}_SPREAD_${tsMs}`,
          symbol,
          ts: tsIso,
          ts_ms: tsMs,
          type: 'SPREAD_WIDEN',
          priority: spRes.z >= 4.5 ? 'P1' : 'P2',
          z: spRes.z,
          observed: spreadBps,
          median: spRes.med,
          persistence: st.persistSpread,
          message: `${symbol} giãn spread ${spreadBps.toFixed(1)} bps (z=${spRes.z.toFixed(1)} · bền vững ${st.persistSpread} tick)`,
        };
      } else if (st.persistDepth >= this.persistenceN && dpRes && canFire('DEPTH_EVAPORATION')) {
        st.lastAlertTsByType['DEPTH_EVAPORATION'] = tsMs;
        madAlert = {
          id: `mad_${symbol}_DEPTH_${tsMs}`,
          symbol,
          ts: tsIso,
          ts_ms: tsMs,
          type: 'DEPTH_EVAPORATION',
          priority: dpRes.z <= -4.5 ? 'P1' : 'P2',
          z: dpRes.z,
          observed: totalDepth,
          median: dpRes.med,
          persistence: st.persistDepth,
          message: `${symbol} bốc hơi độ sâu còn ${(totalDepth / 1e9).toFixed(2)} tỷ đ (z=${dpRes.z.toFixed(1)} · ${st.persistDepth} tick)`,
        };
      } else if (st.persistDvol >= this.persistenceN && dvolRes && dVol !== null && canFire('TRADE_BURST')) {
        st.lastAlertTsByType['TRADE_BURST'] = tsMs;
        madAlert = {
          id: `mad_${symbol}_TRADE_${tsMs}`,
          symbol,
          ts: tsIso,
          ts_ms: tsMs,
          type: 'TRADE_BURST',
          priority: dvolRes.z >= 5.0 ? 'P1' : 'P2',
          z: dvolRes.z,
          observed: dVol,
          median: dvolRes.med,
          persistence: st.persistDvol,
          message: `${symbol} đột biến khớp +${Math.round(dVol).toLocaleString('en-US')} cp (z=${dvolRes.z.toFixed(1)} · ${st.persistDvol} tick)`,
        };
      } else if (st.persistObi >= this.persistenceN && obiRes && obi !== null && canFire('OBI_EXTREME')) {
        st.lastAlertTsByType['OBI_EXTREME'] = tsMs;
        madAlert = {
          id: `mad_${symbol}_OBI_${tsMs}`,
          symbol,
          ts: tsIso,
          ts_ms: tsMs,
          type: 'OBI_EXTREME',
          priority: Math.abs(obiRes.z) >= 4.5 ? 'P1' : 'P2',
          z: obiRes.z,
          observed: obi,
          median: obiRes.med,
          persistence: st.persistObi,
          message: `${symbol} lệch sổ OBI = ${obi.toFixed(2)} (z=${obiRes.z.toFixed(1)} · ${st.persistObi} tick)`,
        };
      }

      st.spreadHist.push(spreadBps);
      if (st.spreadHist.length > 60) st.spreadHist.shift();
      st.depthHist.push(totalDepth);
      if (st.depthHist.length > 60) st.depthHist.shift();
      if (obi !== null) {
        st.obiHist.push(obi);
        if (st.obiHist.length > 60) st.obiHist.shift();
      }
      if (dVol !== null && dVol > 0) {
        st.dvolHist.push(dVol);
        if (st.dvolHist.length > 60) st.dvolHist.shift();
      }
    }

    this.curatedCount += 1;
    const trapList = Array.from(flags).sort();
    if (trapList.length > 0) this.trapCount += 1;
    if (madAlert) this.alertCount += 1;

    return {
      frameIndex: this.frameIndex,
      seq: Number(rec.seq ?? 0),
      symbol,
      sessionPhase,
      arrivalTs: tsIso,
      arrivalTsVn: toVnHms(tsIso),
      droppedDuplicate: false,
      traps: trapList,
      rawSnippet: {
        seq: rec.seq,
        arrival_ts: rec.arrival_ts,
        symbol,
        refPrice: refParsed.value,
        bidPrice1: payload.bidPrice1,
        bidVol1: payload.bidVol1,
        askPrice1: payload.askPrice1,
        askVol1: payload.askVol1,
        closePrice: payload.closePrice,
        totalTradingVolume: payload.totalTradingVolume,
        totalBidQTTY: payload.totalBidQTTY,
      },
      normalized: {
        mid,
        refPrice: refParsed.value,
        spreadBps,
        depthBidVnd: bids[0].price !== null ? depthBidVnd : null,
        depthAskVnd: asks[0].price !== null ? depthAskVnd : null,
        obi,
        lastPrice,
        dVol,
        cumVol: st.cumVol,
        tradeSide,
        totalTradingValue,
        foreignRemain,
        foreignRoom,
        foreignRemainPct,
        dForeignNetVal,
        dForeignNetSource,
      },
      dom: {
        asks: [...asks].reverse(),
        bids,
        maxVol,
      },
      madAlert,
      stats: {
        rawCount: this.rawCount,
        curatedCount: this.curatedCount,
        duplicateCount: this.duplicateCount,
        trapCount: this.trapCount,
        alertCount: this.alertCount,
      },
    };
  }
}

function parseTradingTimeIso(tradingTime: unknown, arrivalTs: string): string {
  if (typeof tradingTime === 'string' && tradingTime.trim()) {
    const m = tradingTime.trim().match(/^(\d{4})[\/-](\d{2})[\/-](\d{2})\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}+07:00`;
    const parsed = Date.parse(tradingTime);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return arrivalTs;
}

async function readJsonlGzRecords(
  gzPath: string,
  targetSym: string | null,
): Promise<{ seq: number; arrivalTs: string; arrivalMs: number; channel: string; data: Record<string, any> }[]> {
  if (!fs.existsSync(gzPath)) return [];
  const out: { seq: number; arrivalTs: string; arrivalMs: number; channel: string; data: Record<string, any> }[] = [];
  const gunzip = zlib.createGunzip();
  const stream = fs.createReadStream(gzPath).pipe(gunzip);
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed._meta || !parsed.data) continue;
    const sym = String(parsed.data.symbol || '').trim().toUpperCase();
    if (!sym || (targetSym && sym !== targetSym)) continue;
    const arrivalTs = String(parsed.arrival_ts || '');
    const arrivalMs = Date.parse(arrivalTs) || 0;
    out.push({
      seq: Number(parsed.seq ?? 0),
      arrivalTs,
      arrivalMs,
      channel: String(parsed.channel || ''),
      data: parsed.data,
    });
  }
  return out;
}

export async function readRawStockRecords(params: {
  rawSessionDir: string;
  symbol?: string;
  startPhase?: 'ALL' | 'LO_AM' | 'LO_PM';
  maxRecords?: number;
}): Promise<RawStreamRecord[]> {
  const { rawSessionDir, symbol, startPhase = 'ALL', maxRecords = 600 } = params;
  const targetSym = symbol && symbol !== 'ALL' ? symbol.trim().toUpperCase() : null;
  const gzPath = path.join(rawSessionDir, 'stockInfo.jsonl.gz');

  if (fs.existsSync(gzPath)) {
    const records: RawStreamRecord[] = [];
    const gunzip = zlib.createGunzip();
    const stream = fs.createReadStream(gzPath).pipe(gunzip);
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    for await (const line of rl) {
      if (!line.trim()) continue;
      let parsed: any;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (parsed._meta || !parsed.data) continue;
      const sym = String(parsed.data.symbol || '').trim().toUpperCase();
      if (targetSym && sym !== targetSym) continue;
      if (startPhase !== 'ALL') {
        const tsIso = String(parsed.data.event_ts || parsed.arrival_ts || '');
        const phase = sessionPhaseOf(tsIso);
        if (startPhase === 'LO_AM' && phase !== 'LO_AM' && phase !== 'LO_PM') continue;
        if (startPhase === 'LO_PM' && phase !== 'LO_PM') continue;
      }
      records.push(parsed as RawStreamRecord);
      if (records.length >= maxRecords) {
        rl.close();
        stream.destroy();
        break;
      }
    }
    return records;
  }

  // Fallback for split SSI SDK raw archives (e.g. LIVE_SSI_2026-11-27_MERGED)
  const quotePath = path.join(rawSessionDir, 'ssi_quote.jsonl.gz');
  if (!fs.existsSync(quotePath)) return [];

  const [quotes, trades, rooms] = await Promise.all([
    readJsonlGzRecords(quotePath, targetSym),
    readJsonlGzRecords(path.join(rawSessionDir, 'ssi_trade.jsonl.gz'), targetSym),
    readJsonlGzRecords(path.join(rawSessionDir, 'ssi_room.jsonl.gz'), targetSym),
  ]);

  const combined = [...quotes, ...trades, ...rooms].sort(
    (a, b) => a.arrivalMs - b.arrivalMs || a.seq - b.seq,
  );

  const symState = new Map<string, Record<string, any>>();
  const records: RawStreamRecord[] = [];

  for (const ev of combined) {
    const d = ev.data;
    const sym = String(d.symbol || '').trim().toUpperCase();
    const cur = symState.get(sym) || { symbol: sym };
    const eventTs = parseTradingTimeIso(d.trading_time ?? d.event_ts, ev.arrivalTs);
    cur.event_ts = eventTs;

    if (ev.channel === 'ssi_quote' || d.type === 'quote' || Array.isArray(d.bid_prices)) {
      const bps: unknown[] = Array.isArray(d.bid_prices) ? d.bid_prices : [];
      const bvs: unknown[] = Array.isArray(d.bid_volumes) ? d.bid_volumes : [];
      const aps: unknown[] = Array.isArray(d.ask_prices) ? d.ask_prices : [];
      const avs: unknown[] = Array.isArray(d.ask_volumes) ? d.ask_volumes : [];
      const normPx = (v: unknown) => {
        if (typeof v === 'string' && PRICE_SENTINELS.has(v.trim().toUpperCase())) return v.trim().toUpperCase();
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return null;
        return scaleLegacySsiPrice(n);
      };
      const normVol = (v: unknown) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      cur.bidPrice1 = normPx(bps[0]);
      cur.bidVol1 = normVol(bvs[0]);
      cur.bidPrice2 = normPx(bps[1]);
      cur.bidVol2 = normVol(bvs[1]);
      cur.bidPrice3 = normPx(bps[2]);
      cur.bidVol3 = normVol(bvs[2]);
      cur.askPrice1 = normPx(aps[0]);
      cur.askVol1 = normVol(avs[0]);
      cur.askPrice2 = normPx(aps[1]);
      cur.askVol2 = normVol(avs[1]);
      cur.askPrice3 = normPx(aps[2]);
      cur.askVol3 = normVol(avs[2]);
    } else if (ev.channel === 'ssi_trade' || d.type === 'trade') {
      if (d.price != null) cur.closePrice = scaleLegacySsiPrice(Number(d.price));
      if (d.quantity != null) cur.lastVol = Number(d.quantity);
      if (d.side != null) cur.tradeSide = d.side;
      if (d.total_volume != null) cur.totalTradingVolume = Number(d.total_volume);
      if (d.total_value != null) cur.totalTradingValue = Number(d.total_value);
    } else if (ev.channel === 'ssi_room' || d.type === 'room') {
      if (d.current_room != null) cur.foreignRemain = Number(d.current_room);
      if (d.total_room != null) cur.foreignRoom = Number(d.total_room);
      if (d.buy_value != null) cur.foreignBuyValue = Number(d.buy_value);
      if (d.sell_value != null) cur.foreignSellValue = Number(d.sell_value);
    }

    symState.set(sym, cur);

    if (startPhase !== 'ALL') {
      const phase = sessionPhaseOf(eventTs);
      if (startPhase === 'LO_AM' && phase !== 'LO_AM' && phase !== 'LO_PM') continue;
      if (startPhase === 'LO_PM' && phase !== 'LO_PM') continue;
    }

    records.push({
      seq: ev.seq,
      arrival_ts: ev.arrivalTs || eventTs,
      channel: 'stockInfo',
      data: { ...cur },
    });
    if (records.length >= maxRecords) break;
  }

  return records;
}
