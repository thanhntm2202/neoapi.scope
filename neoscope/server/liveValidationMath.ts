import crypto from 'node:crypto';
import type { BarRow, NeoScopeSettings, SnapRow } from '../src/server/types.js';
import {
  buildSigmaFallback,
  buildVolumeProfile,
  computeStaticFeatures,
  predictAllModels,
  simulateOrder,
} from '../src/server/analytics.js';

const BPS = 10_000.0;
const LEGACY_SSI_PRICE_THRESHOLD = 1_000_000;
const PRICE_SENTINELS = new Set(['ATO', 'ATC', 'MP', 'MTL', 'MOK', 'MAK', 'PLO']);

export function scaleLegacyPrice(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  return v >= LEGACY_SSI_PRICE_THRESHOLD ? v / 1000 : v;
}

export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function vnDateAndPhaseOfMs(tsMs: number): {
  vnDate: string;
  session: 'ATO' | 'LO_AM' | 'LUNCH' | 'LO_PM' | 'ATC' | 'POST';
  bucket: number;
} {
  const vnMs = tsMs + 7 * 3600 * 1000;
  const d = new Date(vnMs);
  const vnDate = d.toISOString().slice(0, 10);
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  const ss = d.getUTCSeconds();
  const secOfDay = hh * 3600 + mm * 60 + ss;
  const bucket = Math.floor((hh * 60 + mm) / 15);
  let session: 'ATO' | 'LO_AM' | 'LUNCH' | 'LO_PM' | 'ATC' | 'POST' = 'POST';
  if (secOfDay >= 9 * 3600 && secOfDay < 9 * 3600 + 15 * 60) session = 'ATO';
  else if (secOfDay >= 9 * 3600 + 15 * 60 && secOfDay <= 11 * 3600 + 30 * 60) session = 'LO_AM';
  else if (secOfDay > 11 * 3600 + 30 * 60 && secOfDay < 13 * 3600) session = 'LUNCH';
  else if (secOfDay >= 13 * 3600 && secOfDay <= 14 * 3600 + 30 * 60) session = 'LO_PM';
  else if (secOfDay > 14 * 3600 + 30 * 60 && secOfDay <= 14 * 3600 + 45 * 60) session = 'ATC';
  return { vnDate, session, bucket };
}

export function parseEventIsoToMs(rawTs: string): number {
  const s = String(rawTs || '').trim();
  if (!s) return NaN;
  const normalized = s.replace(/\//g, '-').replace(' ', 'T');
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(normalized);
  const iso = hasTz ? normalized : `${normalized}+07:00`;
  return Date.parse(iso);
}

function parsePriceRaw(v: unknown): { value: number | null; flag: string | null } {
  if (v === null || v === undefined || v === '') return { value: null, flag: 'NULL_FIELD' };
  if (typeof v === 'number') {
    return Number.isFinite(v) && v > 0 ? { value: scaleLegacyPrice(v), flag: null } : { value: null, flag: 'PARSE_FAIL' };
  }
  const s = String(v).trim().toUpperCase();
  if (PRICE_SENTINELS.has(s)) return { value: null, flag: 'ATO_ATC' };
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? { value: scaleLegacyPrice(n), flag: null } : { value: null, flag: 'PARSE_FAIL' };
}

function parseNumRaw(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function payloadHash(payload: Record<string, any>): string {
  const keys = Object.keys(payload).sort();
  const obj: Record<string, any> = {};
  for (const k of keys) obj[k] = payload[k];
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 24);
}

export interface RawTickEvent {
  seq: number;
  arrival_ts: string;
  channel?: string;
  data: Record<string, any>;
}

function computeHhi(vols: (number | null)[]): number | null {
  const vals = vols.map((v) => (v !== null && Number.isFinite(v) && v > 0 ? v : 0));
  const tot = vals.reduce((a, b) => a + b, 0);
  if (tot <= 0) return null;
  return vals.reduce((acc, v) => acc + (v / tot) ** 2, 0);
}

interface BinAccum {
  binMs: number;
  lastTickMs: number;
  seq: number;
  symbol: string;
  session_date: string;
  session: string;
  group: 'large' | 'thin';
  bucket: number;
  mid: number | null;
  spread_bps: number | null;
  depth_bid_vnd: number | null;
  depth_ask_vnd: number | null;
  obi: number | null;
  microprice: number | null;
  hhi_bid: number | null;
  hhi_ask: number | null;
  d_vol_sum: number;
  has_d_vol: boolean;
  d_val_sum: number;
  has_d_val: boolean;
  d_f_net_sum: number;
  has_d_f_net: boolean;
  bid1: number | null;
  bid2: number | null;
  bid3: number | null;
  ask1: number | null;
  ask2: number | null;
  ask3: number | null;
  bidvol1: number | null;
  bidvol2: number | null;
  bidvol3: number | null;
  askvol1: number | null;
  askvol2: number | null;
  askvol3: number | null;
  last_price: number | null;
  cum_vol: number | null;
  cum_val: number | null;
  f_remain: number | null;
  f_room: number | null;
  flags: string[];
  n_flags: number;
  ref: number | null;
  ceiling: number | null;
  floor: number | null;
}

function finalizeBinsToSnaps(bins: Map<string, BinAccum>): SnapRow[] {
  const out: SnapRow[] = [];
  for (const b of bins.values()) {
    const tsIso = new Date(b.binMs).toISOString();
    out.push({
      ts: tsIso,
      ts_ms: b.binMs,
      seq: b.seq,
      symbol: b.symbol,
      session_date: b.session_date,
      session: b.session,
      group: b.group,
      bucket: b.bucket,
      mid: b.mid,
      spread_bps: b.spread_bps,
      depth_bid_vnd: b.depth_bid_vnd,
      depth_ask_vnd: b.depth_ask_vnd,
      obi: b.obi,
      microprice: b.microprice,
      hhi_bid: b.hhi_bid,
      hhi_ask: b.hhi_ask,
      d_vol: b.has_d_vol ? b.d_vol_sum : null,
      d_val: b.has_d_val ? b.d_val_sum : null,
      d_f_net_val: b.has_d_f_net ? b.d_f_net_sum : null,
      bid1: b.bid1,
      bid2: b.bid2,
      bid3: b.bid3,
      ask1: b.ask1,
      ask2: b.ask2,
      ask3: b.ask3,
      bidvol1: b.bidvol1,
      bidvol2: b.bidvol2,
      bidvol3: b.bidvol3,
      askvol1: b.askvol1,
      askvol2: b.askvol2,
      askvol3: b.askvol3,
      last_price: b.last_price,
      cum_vol: b.cum_vol,
      cum_val: b.cum_val,
      f_remain: b.f_remain,
      f_room: b.f_room,
      flags: b.flags.length ? b.flags.join(',') : null,
      n_flags: b.n_flags,
      ref: b.ref,
      ceiling: b.ceiling,
      floor: b.floor,
    });
  }
  out.sort((a, b) => a.symbol.localeCompare(b.symbol) || a.ts_ms - b.ts_ms);
  return out;
}

export function reconstructStockInfo5sSnaps(
  records: RawTickEvent[],
  sessionDate: string,
  groupOfSym: (sym: string) => 'large' | 'thin',
): { snaps: SnapRow[]; nRaw: number; nDuplicatesDropped: number } {
  const nRaw = records.length;
  const lastArrBySym = new Map<string, number>();
  const tagged = records.map((rec) => {
    const arrMs = Date.parse(rec.arrival_ts || '');
    const sym = String(rec.data?.symbol || '').trim().toUpperCase();
    let ooo = false;
    if (sym && Number.isFinite(arrMs)) {
      const prev = lastArrBySym.get(sym);
      if (prev !== undefined && arrMs < prev) ooo = true;
      lastArrBySym.set(sym, prev !== undefined ? Math.max(prev, arrMs) : arrMs);
    }
    return { rec, arrMs: Number.isFinite(arrMs) ? arrMs : 0, ooo };
  });

  tagged.sort((a, b) => a.arrMs - b.arrMs || (a.rec.seq ?? 0) - (b.rec.seq ?? 0));

  const stateBySym = new Map<
    string,
    {
      hashes: string[];
      cumVol: number | null;
      cumVal: number | null;
      cumFBuyVal: number | null;
      cumFSellVal: number | null;
      prevFRemain: number | null;
      lastValidMid: number | null;
      lastTsMs: number | null;
    }
  >();

  let nDuplicatesDropped = 0;
  const bins = new Map<string, BinAccum>();

  for (const { rec, arrMs, ooo } of tagged) {
    const p = rec.data;
    if (!p) continue;
    const sym = String(p.symbol || '').trim().toUpperCase();
    if (!sym) continue;

    let st = stateBySym.get(sym);
    if (!st) {
      st = {
        hashes: [],
        cumVol: null,
        cumVal: null,
        cumFBuyVal: null,
        cumFSellVal: null,
        prevFRemain: null,
        lastValidMid: null,
        lastTsMs: null,
      };
      stateBySym.set(sym, st);
    }

    const h = payloadHash(p);
    if (st.hashes.includes(h)) {
      nDuplicatesDropped += 1;
      continue;
    }
    st.hashes.push(h);
    if (st.hashes.length > 5) st.hashes.shift();

    const evMs = p.event_ts ? parseEventIsoToMs(String(p.event_ts)) : NaN;
    const tsMs = Number.isFinite(evMs) ? evMs : arrMs;
    if (!Number.isFinite(tsMs) || tsMs <= 0) continue;

    const { vnDate, session, bucket } = vnDateAndPhaseOfMs(tsMs);
    if (vnDate !== sessionDate) continue;

    const flags = new Set<string>();
    if (ooo) flags.add('OUT_OF_ORDER');
    if (st.lastTsMs !== null) {
      if (tsMs < st.lastTsMs) flags.add('OUT_OF_ORDER');
      else {
        const prevPhase = vnDateAndPhaseOfMs(st.lastTsMs).session;
        if ((session === 'LO_AM' || session === 'LO_PM') && prevPhase === session && (tsMs - st.lastTsMs) / 1000 > 30) {
          flags.add('STALE_GAP');
        }
      }
    }
    st.lastTsMs = st.lastTsMs !== null ? Math.max(st.lastTsMs, tsMs) : tsMs;

    const ref = scaleLegacyPrice(parseNumRaw(p.refPrice));
    const ceiling = scaleLegacyPrice(parseNumRaw(p.ceilingPrice));
    const floor = scaleLegacyPrice(parseNumRaw(p.floorPrice));

    const b1p = parsePriceRaw(p.bidPrice1);
    const b2p = parsePriceRaw(p.bidPrice2);
    const b3p = parsePriceRaw(p.bidPrice3);
    const a1p = parsePriceRaw(p.askPrice1);
    const a2p = parsePriceRaw(p.askPrice2);
    const a3p = parsePriceRaw(p.askPrice3);

    const bv1 = parseNumRaw(p.bidVol1);
    const bv2 = parseNumRaw(p.bidVol2);
    const bv3 = parseNumRaw(p.bidVol3);
    const av1 = parseNumRaw(p.askVol1);
    const av2 = parseNumRaw(p.askVol2);
    const av3 = parseNumRaw(p.askVol3);

    for (const pf of [b1p.flag, b2p.flag, b3p.flag, a1p.flag, a2p.flag, a3p.flag]) {
      if (pf) flags.add(pf);
    }
    if ((b2p.value === null || bv2 === null) && b2p.flag !== 'ATO_ATC') flags.add('MISSING_LEVEL');
    if ((b3p.value === null || bv3 === null) && b3p.flag !== 'ATO_ATC') flags.add('MISSING_LEVEL');
    if ((a2p.value === null || av2 === null) && a2p.flag !== 'ATO_ATC') flags.add('MISSING_LEVEL');
    if ((a3p.value === null || av3 === null) && a3p.flag !== 'ATO_ATC') flags.add('MISSING_LEVEL');
    if (p.totalBidQTTY === null || p.totalAskQTTY === null) flags.add('NULL_FIELD');

    const b1 = b1p.value;
    const a1 = a1p.value;
    if (b1 === null && a1 === null) flags.add('NO_BOOK');
    if (b1 !== null && a1 !== null) {
      if (b1 >= a1 && (session === 'LO_AM' || session === 'LO_PM')) flags.add('CROSSED_BOOK');
      if (floor !== null && ceiling !== null && (b1 < floor || b1 > ceiling || a1 < floor || a1 > ceiling)) {
        flags.add('BEYOND_BAND');
      }
    }

    const cumVol = parseNumRaw(p.totalTradingVolume);
    const cumVal = parseNumRaw(p.totalTradingValue);
    let dVol: number | null = null;
    let dVal: number | null = null;

    if (cumVol !== null) {
      if (st.cumVol === null) {
        st.cumVol = cumVol;
      } else if (cumVol < st.cumVol) {
        if (cumVol === 0) {
          flags.add('COUNTER_RESET');
          st.cumVol = 0;
        } else {
          flags.add('LATE_ARRIVAL');
        }
      } else {
        dVol = cumVol - st.cumVol;
        st.cumVol = cumVol;
      }
    }

    if (cumVal !== null) {
      if (st.cumVal === null) {
        st.cumVal = cumVal;
      } else if (cumVal < st.cumVal) {
        if (cumVal === 0) {
          flags.add('COUNTER_RESET');
          st.cumVal = 0;
        } else {
          flags.add('LATE_ARRIVAL');
        }
      } else {
        dVal = cumVal - st.cumVal;
        st.cumVal = cumVal;
      }
    }

    const badBook = flags.has('CROSSED_BOOK') || flags.has('NO_BOOK') || flags.has('ATO_ATC') || flags.has('BEYOND_BAND');
    const validBook = !badBook && b1 !== null && a1 !== null && b1 < a1;
    const mid = validBook ? (b1 + a1) / 2.0 : null;
    const spreadBps = validBook && mid && mid > 0 ? ((a1 - b1) / mid) * BPS : null;

    const bidPairs: [number | null, number | null][] = [[b1, bv1], [b2p.value, bv2], [b3p.value, bv3]];
    const askPairs: [number | null, number | null][] = [[a1, av1], [a2p.value, av2], [a3p.value, av3]];
    const depthBidVnd = !badBook
      ? bidPairs.reduce((acc, [pr, vl]) => (pr !== null && vl !== null ? acc + pr * vl : acc), 0)
      : null;
    const depthAskVnd = !badBook
      ? askPairs.reduce((acc, [pr, vl]) => (pr !== null && vl !== null ? acc + pr * vl : acc), 0)
      : null;

    const sumBidVol = !badBook ? (bv1 ?? 0) + (bv2 ?? 0) + (bv3 ?? 0) : 0;
    const sumAskVol = !badBook ? (av1 ?? 0) + (av2 ?? 0) + (av3 ?? 0) : 0;
    const obi = !badBook && sumBidVol + sumAskVol > 0 ? (sumBidVol - sumAskVol) / (sumBidVol + sumAskVol) : null;
    const microprice = validBook && bv1 !== null && av1 !== null && bv1 + av1 > 0
      ? (b1 * av1 + a1 * bv1) / (bv1 + av1)
      : null;

    const lastPrice = scaleLegacyPrice(parseNumRaw(p.closePrice));
    const effMid = mid ?? (lastPrice !== null && lastPrice > 0 ? lastPrice : st.lastValidMid);
    if (effMid !== null && effMid > 0) st.lastValidMid = effMid;

    const fRemain = parseNumRaw(p.foreignRemain);
    const fRoom = parseNumRaw(p.foreignRoom);
    const rawFBuyVal = parseNumRaw(p.foreignBuyValue);
    const rawFSellVal = parseNumRaw(p.foreignSellValue);
    let dFNet: number | null = null;
    if (rawFBuyVal !== null && rawFSellVal !== null) {
      if (st.cumFBuyVal !== null && st.cumFSellVal !== null && rawFBuyVal >= st.cumFBuyVal && rawFSellVal >= st.cumFSellVal) {
        dFNet = (rawFBuyVal - st.cumFBuyVal) - (rawFSellVal - st.cumFSellVal);
      } else if (st.cumFBuyVal === null && st.cumFSellVal === null) {
        dFNet = rawFBuyVal - rawFSellVal;
      }
      st.cumFBuyVal = st.cumFBuyVal === null ? rawFBuyVal : Math.max(st.cumFBuyVal, rawFBuyVal);
      st.cumFSellVal = st.cumFSellVal === null ? rawFSellVal : Math.max(st.cumFSellVal, rawFSellVal);
    } else if (fRemain !== null && st.prevFRemain !== null && effMid !== null && !flags.has('COUNTER_RESET') && !flags.has('LATE_ARRIVAL')) {
      dFNet = -(fRemain - st.prevFRemain) * effMid;
    }
    if (fRemain !== null) st.prevFRemain = fRemain;

    const binMs = Math.floor(tsMs / 5000) * 5000;
    const key = `${sym}|${binMs}`;
    let bin = bins.get(key);
    const flagArr = Array.from(flags).sort();
    if (!bin) {
      bin = {
        binMs,
        lastTickMs: tsMs,
        seq: Number(rec.seq ?? 0),
        symbol: sym,
        session_date: sessionDate,
        session,
        group: groupOfSym(sym),
        bucket,
        mid,
        spread_bps: spreadBps,
        depth_bid_vnd: depthBidVnd,
        depth_ask_vnd: depthAskVnd,
        obi,
        microprice,
        hhi_bid: computeHhi([bv1, bv2, bv3]),
        hhi_ask: computeHhi([av1, av2, av3]),
        d_vol_sum: dVol ?? 0,
        has_d_vol: dVol !== null,
        d_val_sum: dVal ?? 0,
        has_d_val: dVal !== null,
        d_f_net_sum: dFNet ?? 0,
        has_d_f_net: dFNet !== null,
        bid1: badBook ? null : b1,
        bid2: badBook ? null : b2p.value,
        bid3: badBook ? null : b3p.value,
        ask1: badBook ? null : a1,
        ask2: badBook ? null : a2p.value,
        ask3: badBook ? null : a3p.value,
        bidvol1: bv1,
        bidvol2: bv2,
        bidvol3: bv3,
        askvol1: av1,
        askvol2: av2,
        askvol3: av3,
        last_price: lastPrice,
        cum_vol: st.cumVol,
        cum_val: st.cumVal,
        f_remain: fRemain,
        f_room: fRoom,
        flags: flagArr,
        n_flags: flagArr.length,
        ref,
        ceiling,
        floor,
      };
      bins.set(key, bin);
    } else {
      if (dVol !== null) {
        bin.d_vol_sum += dVol;
        bin.has_d_vol = true;
      }
      if (dVal !== null) {
        bin.d_val_sum += dVal;
        bin.has_d_val = true;
      }
      if (dFNet !== null) {
        bin.d_f_net_sum += dFNet;
        bin.has_d_f_net = true;
      }
      if (tsMs >= bin.lastTickMs) {
        bin.lastTickMs = tsMs;
        bin.seq = Number(rec.seq ?? bin.seq);
        bin.session = session;
        bin.bucket = bucket;
        bin.mid = mid;
        bin.spread_bps = spreadBps;
        bin.depth_bid_vnd = depthBidVnd;
        bin.depth_ask_vnd = depthAskVnd;
        bin.obi = obi;
        bin.microprice = microprice;
        bin.hhi_bid = computeHhi([bv1, bv2, bv3]);
        bin.hhi_ask = computeHhi([av1, av2, av3]);
        bin.bid1 = badBook ? null : b1;
        bin.bid2 = badBook ? null : b2p.value;
        bin.bid3 = badBook ? null : b3p.value;
        bin.ask1 = badBook ? null : a1;
        bin.ask2 = badBook ? null : a2p.value;
        bin.ask3 = badBook ? null : a3p.value;
        bin.bidvol1 = bv1;
        bin.bidvol2 = bv2;
        bin.bidvol3 = bv3;
        bin.askvol1 = av1;
        bin.askvol2 = av2;
        bin.askvol3 = av3;
        if (lastPrice !== null) bin.last_price = lastPrice;
        if (st.cumVol !== null) bin.cum_vol = st.cumVol;
        if (st.cumVal !== null) bin.cum_val = st.cumVal;
        if (fRemain !== null) bin.f_remain = fRemain;
        if (fRoom !== null) bin.f_room = fRoom;
        if (ref !== null) bin.ref = ref;
        if (ceiling !== null) bin.ceiling = ceiling;
        if (floor !== null) bin.floor = floor;
        bin.flags = flagArr;
        bin.n_flags = flagArr.length;
      }
    }
  }

  return { snaps: finalizeBinsToSnaps(bins), nRaw, nDuplicatesDropped };
}

export function reconstructMergedSsi5sSnaps(
  events: RawTickEvent[],
  sessionDate: string,
  groupOfSym: (sym: string) => 'large' | 'thin',
): { snaps: SnapRow[]; nRaw: number; nDuplicatesDropped: number } {
  const nRaw = events.length;
  const sorted = [...events].sort((a, b) => {
    const am = Date.parse(a.arrival_ts || '') || 0;
    const bm = Date.parse(b.arrival_ts || '') || 0;
    return am - bm || (a.seq ?? 0) - (b.seq ?? 0);
  });

  const stateBySym = new Map<
    string,
    {
      b1: number | null;
      b2: number | null;
      b3: number | null;
      bv1: number | null;
      bv2: number | null;
      bv3: number | null;
      a1: number | null;
      a2: number | null;
      a3: number | null;
      av1: number | null;
      av2: number | null;
      av3: number | null;
      quoteFlags: string[];
      lastPrice: number | null;
      cumVol: number | null;
      cumVal: number;
      hasCumVal: boolean;
      fRemain: number | null;
      fRoom: number | null;
      cumFBuyVal: number | null;
      cumFSellVal: number | null;
      lastValidMid: number | null;
      hashes: string[];
    }
  >();

  let nDuplicatesDropped = 0;
  const bins = new Map<string, BinAccum>();

  for (const ev of sorted) {
    const d = ev.data;
    if (!d) continue;
    const sym = String(d.symbol || '').trim().toUpperCase();
    if (!sym) continue;

    let st = stateBySym.get(sym);
    if (!st) {
      st = {
        b1: null, b2: null, b3: null, bv1: null, bv2: null, bv3: null,
        a1: null, a2: null, a3: null, av1: null, av2: null, av3: null,
        quoteFlags: [],
        lastPrice: null,
        cumVol: null,
        cumVal: 0,
        hasCumVal: false,
        fRemain: null,
        fRoom: null,
        cumFBuyVal: null,
        cumFSellVal: null,
        lastValidMid: null,
        hashes: [],
      };
      stateBySym.set(sym, st);
    }

    const h = payloadHash({ ch: ev.channel, ...d });
    if (st.hashes.includes(h)) {
      nDuplicatesDropped += 1;
      continue;
    }
    st.hashes.push(h);
    if (st.hashes.length > 5) st.hashes.shift();

    const evMs = d.trading_time ? parseEventIsoToMs(String(d.trading_time)) : NaN;
    const arrMs = Date.parse(ev.arrival_ts || '');
    const tsMs = Number.isFinite(evMs) ? evMs : arrMs;
    if (!Number.isFinite(tsMs) || tsMs <= 0) continue;

    const { vnDate, session, bucket } = vnDateAndPhaseOfMs(tsMs);
    if (vnDate !== sessionDate) continue;

    let dVol: number | null = null;
    let dVal: number | null = null;
    let dFNet: number | null = null;

    if (ev.channel === 'ssi_quote' || d.type === 'quote' || Array.isArray(d.bid_prices)) {
      const bps: unknown[] = Array.isArray(d.bid_prices) ? d.bid_prices : [];
      const bvs: unknown[] = Array.isArray(d.bid_volumes) ? d.bid_volumes : [];
      const aps: unknown[] = Array.isArray(d.ask_prices) ? d.ask_prices : [];
      const avs: unknown[] = Array.isArray(d.ask_volumes) ? d.ask_volumes : [];

      const qf = new Set<string>();
      const pB1 = parsePriceRaw(bps[0]);
      const pB2 = parsePriceRaw(bps[1]);
      const pB3 = parsePriceRaw(bps[2]);
      const pA1 = parsePriceRaw(aps[0]);
      const pA2 = parsePriceRaw(aps[1]);
      const pA3 = parsePriceRaw(aps[2]);
      const vB1 = parseNumRaw(bvs[0]);
      const vB2 = parseNumRaw(bvs[1]);
      const vB3 = parseNumRaw(bvs[2]);
      const vA1 = parseNumRaw(avs[0]);
      const vA2 = parseNumRaw(avs[1]);
      const vA3 = parseNumRaw(avs[2]);

      for (const pf of [pB1.flag, pB2.flag, pB3.flag, pA1.flag, pA2.flag, pA3.flag]) {
        if (pf === 'ATO_ATC' || pf === 'PARSE_FAIL') qf.add(pf);
      }
      if (pB1.value === null && pA1.value === null) qf.add('NO_BOOK');
      if (pB1.value !== null && pA1.value !== null && pB1.value >= pA1.value && (session === 'LO_AM' || session === 'LO_PM')) {
        qf.add('CROSSED_BOOK');
      }

      const bad = qf.has('CROSSED_BOOK') || qf.has('ATO_ATC') || qf.has('NO_BOOK');
      st.b1 = bad ? null : pB1.value;
      st.b2 = bad ? null : pB2.value;
      st.b3 = bad ? null : pB3.value;
      st.bv1 = vB1 && vB1 > 0 ? vB1 : null;
      st.bv2 = vB2 && vB2 > 0 ? vB2 : null;
      st.bv3 = vB3 && vB3 > 0 ? vB3 : null;
      st.a1 = bad ? null : pA1.value;
      st.a2 = bad ? null : pA2.value;
      st.a3 = bad ? null : pA3.value;
      st.av1 = vA1 && vA1 > 0 ? vA1 : null;
      st.av2 = vA2 && vA2 > 0 ? vA2 : null;
      st.av3 = vA3 && vA3 > 0 ? vA3 : null;
      st.quoteFlags = Array.from(qf).sort();
    } else if (ev.channel === 'ssi_trade' || d.type === 'trade') {
      const px = scaleLegacyPrice(parseNumRaw(d.price));
      const qty = parseNumRaw(d.quantity);
      const totVol = parseNumRaw(d.total_volume);
      if (px !== null && px > 0) st.lastPrice = px;
      if (totVol !== null) {
        if (st.cumVol === null) {
          st.cumVol = totVol;
          dVol = qty !== null && qty > 0 ? qty : 0;
        } else if (totVol >= st.cumVol) {
          dVol = totVol - st.cumVol;
          st.cumVol = totVol;
        }
      } else if (qty !== null && qty > 0) {
        dVol = qty;
        st.cumVol = (st.cumVol ?? 0) + qty;
      }
      if (dVol !== null && px !== null && px > 0) {
        dVal = dVol * px;
        st.cumVal += dVal;
        st.hasCumVal = true;
      }
    } else if (ev.channel === 'ssi_room' || d.type === 'room') {
      const curRem = parseNumRaw(d.current_room);
      const totRm = parseNumRaw(d.total_room);
      const buyVal = parseNumRaw(d.buy_value);
      const sellVal = parseNumRaw(d.sell_value);
      const effMid =
        st.b1 !== null && st.a1 !== null && st.b1 < st.a1
          ? (st.b1 + st.a1) / 2.0
          : st.lastPrice ?? st.lastValidMid;

      if (buyVal !== null && sellVal !== null) {
        if (
          st.cumFBuyVal !== null &&
          st.cumFSellVal !== null &&
          buyVal >= st.cumFBuyVal &&
          sellVal >= st.cumFSellVal
        ) {
          dFNet = (buyVal - st.cumFBuyVal) - (sellVal - st.cumFSellVal);
        } else if (st.cumFBuyVal === null && st.cumFSellVal === null) {
          dFNet = buyVal - sellVal;
        }
        st.cumFBuyVal = st.cumFBuyVal === null ? buyVal : Math.max(st.cumFBuyVal, buyVal);
        st.cumFSellVal = st.cumFSellVal === null ? sellVal : Math.max(st.cumFSellVal, sellVal);
      } else if (curRem !== null && st.fRemain !== null && effMid !== null) {
        dFNet = -(curRem - st.fRemain) * effMid;
      }
      if (curRem !== null) st.fRemain = curRem;
      if (totRm !== null) st.fRoom = totRm;
    }

    const validBook = st.b1 !== null && st.a1 !== null && st.b1 < st.a1;
    const mid = validBook ? ((st.b1 as number) + (st.a1 as number)) / 2.0 : null;
    if (mid !== null && mid > 0) st.lastValidMid = mid;
    else if (st.lastPrice !== null && st.lastPrice > 0) st.lastValidMid = st.lastPrice;

    const spreadBps = validBook && mid && mid > 0 ? (((st.a1 as number) - (st.b1 as number)) / mid) * BPS : null;
    const depthBidVnd = validBook
      ? [
          [st.b1, st.bv1],
          [st.b2, st.bv2],
          [st.b3, st.bv3],
        ].reduce((acc, [pr, vl]) => (pr !== null && vl !== null ? acc + pr * vl : acc), 0)
      : null;
    const depthAskVnd = validBook
      ? [
          [st.a1, st.av1],
          [st.a2, st.av2],
          [st.a3, st.av3],
        ].reduce((acc, [pr, vl]) => (pr !== null && vl !== null ? acc + pr * vl : acc), 0)
      : null;
    const sbv = (st.bv1 ?? 0) + (st.bv2 ?? 0) + (st.bv3 ?? 0);
    const sav = (st.av1 ?? 0) + (st.av2 ?? 0) + (st.av3 ?? 0);
    const obi = validBook && sbv + sav > 0 ? (sbv - sav) / (sbv + sav) : null;
    const microprice =
      validBook && st.bv1 !== null && st.av1 !== null && st.bv1 + st.av1 > 0
        ? ((st.b1 as number) * st.av1 + (st.a1 as number) * st.bv1) / (st.bv1 + st.av1)
        : null;

    const binMs = Math.floor(tsMs / 5000) * 5000;
    const key = `${sym}|${binMs}`;
    let bin = bins.get(key);
    if (!bin) {
      bin = {
        binMs,
        lastTickMs: tsMs,
        seq: Number(ev.seq ?? 0),
        symbol: sym,
        session_date: sessionDate,
        session,
        group: groupOfSym(sym),
        bucket,
        mid,
        spread_bps: spreadBps,
        depth_bid_vnd: depthBidVnd,
        depth_ask_vnd: depthAskVnd,
        obi,
        microprice,
        hhi_bid: computeHhi([st.bv1, st.bv2, st.bv3]),
        hhi_ask: computeHhi([st.av1, st.av2, st.av3]),
        d_vol_sum: dVol ?? 0,
        has_d_vol: dVol !== null,
        d_val_sum: dVal ?? 0,
        has_d_val: dVal !== null,
        d_f_net_sum: dFNet ?? 0,
        has_d_f_net: dFNet !== null,
        bid1: st.b1,
        bid2: st.b2,
        bid3: st.b3,
        ask1: st.a1,
        ask2: st.a2,
        ask3: st.a3,
        bidvol1: st.bv1,
        bidvol2: st.bv2,
        bidvol3: st.bv3,
        askvol1: st.av1,
        askvol2: st.av2,
        askvol3: st.av3,
        last_price: st.lastPrice,
        cum_vol: st.cumVol,
        cum_val: st.hasCumVal ? st.cumVal : null,
        f_remain: st.fRemain,
        f_room: st.fRoom,
        flags: [...st.quoteFlags],
        n_flags: st.quoteFlags.length,
        ref: null,
        ceiling: null,
        floor: null,
      };
      bins.set(key, bin);
    } else {
      if (dVol !== null) {
        bin.d_vol_sum += dVol;
        bin.has_d_vol = true;
      }
      if (dVal !== null) {
        bin.d_val_sum += dVal;
        bin.has_d_val = true;
      }
      if (dFNet !== null) {
        bin.d_f_net_sum += dFNet;
        bin.has_d_f_net = true;
      }
      if (tsMs >= bin.lastTickMs) {
        bin.lastTickMs = tsMs;
        bin.seq = Number(ev.seq ?? bin.seq);
        bin.session = session;
        bin.bucket = bucket;
        bin.mid = mid;
        bin.spread_bps = spreadBps;
        bin.depth_bid_vnd = depthBidVnd;
        bin.depth_ask_vnd = depthAskVnd;
        bin.obi = obi;
        bin.microprice = microprice;
        bin.hhi_bid = computeHhi([st.bv1, st.bv2, st.bv3]);
        bin.hhi_ask = computeHhi([st.av1, st.av2, st.av3]);
        bin.bid1 = st.b1;
        bin.bid2 = st.b2;
        bin.bid3 = st.b3;
        bin.ask1 = st.a1;
        bin.ask2 = st.a2;
        bin.ask3 = st.a3;
        bin.bidvol1 = st.bv1;
        bin.bidvol2 = st.bv2;
        bin.bidvol3 = st.bv3;
        bin.askvol1 = st.av1;
        bin.askvol2 = st.av2;
        bin.askvol3 = st.av3;
        bin.last_price = st.lastPrice;
        bin.cum_vol = st.cumVol;
        bin.cum_val = st.hasCumVal ? st.cumVal : null;
        bin.f_remain = st.fRemain;
        bin.f_room = st.fRoom;
        bin.flags = [...st.quoteFlags];
        bin.n_flags = st.quoteFlags.length;
      }
    }
  }

  return { snaps: finalizeBinsToSnaps(bins), nRaw, nDuplicatesDropped };
}

export function mergeSsiRoomEventsIntoSnaps(
  snaps: SnapRow[],
  roomEvents: RawTickEvent[],
  sessionDate: string,
): SnapRow[] {
  if (!snaps.length || !roomEvents.length) return snaps;

  const cloned: SnapRow[] = snaps.map((s) => ({ ...s }));
  const snapsBySym = new Map<string, SnapRow[]>();
  const snapMapBySymBin = new Map<string, SnapRow>();

  for (const s of cloned) {
    const sym = String(s.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const arr = snapsBySym.get(sym) || [];
    arr.push(s);
    snapsBySym.set(sym, arr);
    snapMapBySymBin.set(`${sym}|${Math.floor(s.ts_ms / 5000) * 5000}`, s);
  }
  for (const arr of snapsBySym.values()) {
    arr.sort((a, b) => a.ts_ms - b.ts_ms);
  }

  const sortedRooms = [...roomEvents].sort((a, b) => {
    const ta = a.data?.trading_time ? parseEventIsoToMs(String(a.data.trading_time)) : Date.parse(a.arrival_ts || '');
    const tb = b.data?.trading_time ? parseEventIsoToMs(String(b.data.trading_time)) : Date.parse(b.arrival_ts || '');
    return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0) || (a.seq ?? 0) - (b.seq ?? 0);
  });

  const findTargetSnap = (sym: string, tsMs: number): SnapRow | null => {
    const binMs = Math.floor(tsMs / 5000) * 5000;
    const exact = snapMapBySymBin.get(`${sym}|${binMs}`);
    if (exact) return exact;
    const list = snapsBySym.get(sym);
    if (!list || !list.length) return null;
    // Binary search nearest snapshot within symbol's timeline
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].ts_ms < tsMs) lo = mid + 1;
      else hi = mid;
    }
    const candA = list[lo];
    const candB = lo > 0 ? list[lo - 1] : null;
    if (!candB) return candA;
    return Math.abs(candB.ts_ms - tsMs) <= Math.abs(candA.ts_ms - tsMs) ? candB : candA;
  };

  const stateBySym = new Map<
    string,
    {
      cumFBuyVal: number | null;
      cumFSellVal: number | null;
      cumFBuyQty: number | null;
      cumFSellQty: number | null;
      prevRemain: number | null;
      hashes: string[];
    }
  >();

  for (const ev of sortedRooms) {
    const d = ev.data;
    if (!d) continue;
    const sym = String(d.symbol || '').trim().toUpperCase();
    if (!sym || !snapsBySym.has(sym)) continue;

    const evMs = d.trading_time ? parseEventIsoToMs(String(d.trading_time)) : NaN;
    const arrMs = Date.parse(ev.arrival_ts || '');
    const tsMs = Number.isFinite(evMs) ? evMs : arrMs;
    if (!Number.isFinite(tsMs) || tsMs <= 0) continue;

    const { vnDate } = vnDateAndPhaseOfMs(tsMs);
    if (vnDate !== sessionDate) continue;

    let st = stateBySym.get(sym);
    if (!st) {
      st = { cumFBuyVal: null, cumFSellVal: null, cumFBuyQty: null, cumFSellQty: null, prevRemain: null, hashes: [] };
      stateBySym.set(sym, st);
    }

    const h = payloadHash({ ch: 'ssi_room', ...d });
    if (st.hashes.includes(h)) continue;
    st.hashes.push(h);
    if (st.hashes.length > 5) st.hashes.shift();

    const buyVal = parseNumRaw(d.buy_value ?? d.foreignBuyValue ?? d.fbv);
    const sellVal = parseNumRaw(d.sell_value ?? d.foreignSellValue ?? d.fsv);
    const buyQty = parseNumRaw(d.buy_quantity ?? d.foreignBuyVolume ?? d.fbq);
    const sellQty = parseNumRaw(d.sell_quantity ?? d.foreignSellVolume ?? d.fsq);
    const curRem = parseNumRaw(d.current_room ?? d.foreignRemain ?? d.cr);
    const totRm = parseNumRaw(d.total_room ?? d.foreignRoom ?? d.tr);

    const target = findTargetSnap(sym, tsMs);
    if (!target) continue;

    let dFNet: number | null = null;
    if (buyVal !== null && sellVal !== null) {
      if (st.cumFBuyVal !== null && st.cumFSellVal !== null) {
        if (buyVal >= st.cumFBuyVal && sellVal >= st.cumFSellVal) {
          dFNet = (buyVal - st.cumFBuyVal) - (sellVal - st.cumFSellVal);
          st.cumFBuyVal = Math.max(st.cumFBuyVal, buyVal);
          st.cumFSellVal = Math.max(st.cumFSellVal, sellVal);
        } else if (buyVal === 0 && sellVal === 0) {
          st.cumFBuyVal = 0;
          st.cumFSellVal = 0;
        }
      } else {
        dFNet = buyVal - sellVal;
        st.cumFBuyVal = buyVal;
        st.cumFSellVal = sellVal;
      }
    } else if (buyQty !== null && sellQty !== null) {
      const effMid =
        target.mid !== null && Number.isFinite(target.mid) && target.mid > 0
          ? target.mid
          : target.last_price !== null && Number.isFinite(target.last_price) && target.last_price > 0
            ? target.last_price
            : null;
      if (st.cumFBuyQty !== null && st.cumFSellQty !== null) {
        if (buyQty >= st.cumFBuyQty && sellQty >= st.cumFSellQty && effMid !== null) {
          dFNet = ((buyQty - st.cumFBuyQty) - (sellQty - st.cumFSellQty)) * effMid;
          st.cumFBuyQty = Math.max(st.cumFBuyQty, buyQty);
          st.cumFSellQty = Math.max(st.cumFSellQty, sellQty);
        }
      } else {
        if (effMid !== null) dFNet = (buyQty - sellQty) * effMid;
        st.cumFBuyQty = buyQty;
        st.cumFSellQty = sellQty;
      }
    } else if (curRem !== null && st.prevRemain !== null) {
      const effMid =
        target.mid !== null && Number.isFinite(target.mid) && target.mid > 0
          ? target.mid
          : target.last_price !== null && Number.isFinite(target.last_price) && target.last_price > 0
            ? target.last_price
            : null;
      if (effMid !== null) dFNet = -(curRem - st.prevRemain) * effMid;
    }

    if (curRem !== null) st.prevRemain = curRem;

    if (dFNet !== null && Number.isFinite(dFNet)) {
      target.d_f_net_val = (target.d_f_net_val ?? 0) + dFNet;
    }
    if (curRem !== null && (target.f_remain === null || !Number.isFinite(target.f_remain))) {
      target.f_remain = curRem;
    }
    if (totRm !== null && (target.f_room === null || !Number.isFinite(target.f_room))) {
      target.f_room = totRm;
    }
  }

  return cloned;
}

export function enrichDerivedForeignSnaps(snaps: SnapRow[]): SnapRow[] {
  const bySymDate = new Map<string, SnapRow[]>();
  for (const s of snaps) {
    const k = `${s.session_date}|${s.symbol}`;
    const arr = bySymDate.get(k) || [];
    arr.push(s);
    bySymDate.set(k, arr);
  }
  const out: SnapRow[] = [];
  for (const list of bySymDate.values()) {
    list.sort((a, b) => a.ts_ms - b.ts_ms);
    const hasConfirmedFlow = list.some(
      (s) => s.d_f_net_val !== null && Number.isFinite(s.d_f_net_val),
    );
    let prevRemain: number | null = null;
    let lastValidMid: number | null = null;
    for (const s of list) {
      if (s.mid !== null && Number.isFinite(s.mid) && s.mid > 0) lastValidMid = s.mid;
      const effMid =
        s.mid !== null && Number.isFinite(s.mid) && s.mid > 0
          ? s.mid
          : s.last_price !== null && Number.isFinite(s.last_price) && s.last_price > 0
            ? s.last_price
            : lastValidMid;
      let dF = s.d_f_net_val;
      if (
        !hasConfirmedFlow &&
        (dF === null || !Number.isFinite(dF)) &&
        s.f_remain !== null &&
        Number.isFinite(s.f_remain)
      ) {
        if (prevRemain !== null && effMid !== null) {
          dF = -(s.f_remain - prevRemain) * effMid;
        }
      }
      if (s.f_remain !== null && Number.isFinite(s.f_remain)) prevRemain = s.f_remain;
      out.push({ ...s, d_f_net_val: dF });
    }
  }
  out.sort((a, b) => a.session_date.localeCompare(b.session_date) || a.symbol.localeCompare(b.symbol) || a.ts_ms - b.ts_ms);
  return out;
}

export function buildCanonicalBars(snaps: SnapRow[], freqS = 60): BarRow[] {
  const lo = snaps.filter((s) => s.session === 'LO_AM' || s.session === 'LO_PM');
  const bins = new Map<
    string,
    {
      symbol: string;
      session_date: string;
      group: 'large' | 'thin';
      barMs: number;
      firstTs: number;
      lastTs: number;
      mid_open: number | null;
      mid_close: number | null;
      mid_high: number | null;
      mid_low: number | null;
      spreadSum: number;
      spreadCnt: number;
      dbSum: number;
      dbCnt: number;
      daSum: number;
      daCnt: number;
      obiSum: number;
      obiCnt: number;
      obi_last: number | null;
      dVolSum: number;
      dValSum: number;
      dFNetSum: number;
      dFNetCnt: number;
      n_snap: number;
      n_flags: number;
    }
  >();

  const freqMs = freqS * 1000;
  for (const s of lo) {
    const barMs = Math.floor(s.ts_ms / freqMs) * freqMs;
    const key = `${s.session_date}|${s.symbol}|${barMs}`;
    let b = bins.get(key);
    if (!b) {
      b = {
        symbol: s.symbol,
        session_date: s.session_date,
        group: s.group as 'large' | 'thin',
        barMs,
        firstTs: Infinity,
        lastTs: -Infinity,
        mid_open: null,
        mid_close: null,
        mid_high: null,
        mid_low: null,
        spreadSum: 0,
        spreadCnt: 0,
        dbSum: 0,
        dbCnt: 0,
        daSum: 0,
        daCnt: 0,
        obiSum: 0,
        obiCnt: 0,
        obi_last: null,
        dVolSum: 0,
        dValSum: 0,
        dFNetSum: 0,
        dFNetCnt: 0,
        n_snap: 0,
        n_flags: 0,
      };
      bins.set(key, b);
    }

    b.n_snap += 1;
    b.n_flags += Number(s.n_flags || 0);
    if (s.mid !== null && Number.isFinite(s.mid) && s.mid > 0) {
      if (s.ts_ms < b.firstTs || b.mid_open === null) {
        b.firstTs = s.ts_ms;
        b.mid_open = s.mid;
      }
      if (s.ts_ms >= b.lastTs || b.mid_close === null) {
        b.lastTs = s.ts_ms;
        b.mid_close = s.mid;
      }
      b.mid_high = b.mid_high === null ? s.mid : Math.max(b.mid_high, s.mid);
      b.mid_low = b.mid_low === null ? s.mid : Math.min(b.mid_low, s.mid);
    }
    if (s.spread_bps !== null && Number.isFinite(s.spread_bps)) {
      b.spreadSum += s.spread_bps;
      b.spreadCnt += 1;
    }
    if (s.depth_bid_vnd !== null && Number.isFinite(s.depth_bid_vnd)) {
      b.dbSum += s.depth_bid_vnd;
      b.dbCnt += 1;
    }
    if (s.depth_ask_vnd !== null && Number.isFinite(s.depth_ask_vnd)) {
      b.daSum += s.depth_ask_vnd;
      b.daCnt += 1;
    }
    if (s.obi !== null && Number.isFinite(s.obi)) {
      b.obiSum += s.obi;
      b.obiCnt += 1;
      b.obi_last = s.obi;
    }
    if (s.d_vol !== null && Number.isFinite(s.d_vol)) b.dVolSum += s.d_vol;
    if (s.d_val !== null && Number.isFinite(s.d_val)) b.dValSum += s.d_val;
    if (s.d_f_net_val !== null && Number.isFinite(s.d_f_net_val)) {
      b.dFNetSum += s.d_f_net_val;
      b.dFNetCnt += 1;
    }
  }

  const rawBars = Array.from(bins.values()).sort(
    (a, b) => a.session_date.localeCompare(b.session_date) || a.symbol.localeCompare(b.symbol) || a.barMs - b.barMs,
  );

  const out: BarRow[] = [];
  let prevKey = '';
  let prevBarMs = 0;
  let prevClose: number | null = null;

  for (const b of rawBars) {
    const sk = `${b.session_date}|${b.symbol}`;
    let retBps: number | null = null;
    if (
      sk === prevKey &&
      (b.barMs - prevBarMs) / 1000 <= freqS * 1.5 &&
      prevClose !== null &&
      prevClose > 0 &&
      b.mid_close !== null &&
      Number.isFinite(b.mid_close)
    ) {
      retBps = ((b.mid_close - prevClose) / prevClose) * BPS;
    }
    prevKey = sk;
    prevBarMs = b.barMs;
    prevClose = b.mid_close;

    const illiq =
      retBps !== null && Number.isFinite(retBps) && b.dValSum > 0
        ? Math.abs(retBps) / (b.dValSum / 1e9)
        : null;
    const { bucket } = vnDateAndPhaseOfMs(b.barMs);
    out.push({
      symbol: b.symbol,
      bar_ts: new Date(b.barMs).toISOString(),
      bar_ts_ms: b.barMs,
      mid_open: b.mid_open,
      mid_close: b.mid_close,
      mid_high: b.mid_high,
      mid_low: b.mid_low,
      spread_bps: b.spreadCnt > 0 ? b.spreadSum / b.spreadCnt : null,
      depth_bid_vnd: b.dbCnt > 0 ? b.dbSum / b.dbCnt : null,
      depth_ask_vnd: b.daCnt > 0 ? b.daSum / b.daCnt : null,
      obi_mean: b.obiCnt > 0 ? b.obiSum / b.obiCnt : null,
      obi_last: b.obi_last,
      d_vol: b.dVolSum,
      d_val: b.dValSum,
      d_f_buy_val: null,
      d_f_sell_val: null,
      d_f_net_val: b.dFNetCnt > 0 ? b.dFNetSum : null,
      n_snap: b.n_snap,
      n_flags: b.n_flags,
      session_date: b.session_date,
      group: b.group,
      ret_bps: retBps,
      illiq,
      bucket,
    });
  }
  return out;
}

export function sampleStd(vals: number[]): number | null {
  if (vals.length < 2) return null;
  const mu = vals.reduce((a, b) => a + b, 0) / vals.length;
  let ss = 0;
  for (const v of vals) ss += (v - mu) ** 2;
  return Math.sqrt(ss / (vals.length - 1));
}

export function quantileSorted(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  if (sorted.length === 1) return sorted[0];
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function averageRanks(values: number[]): number[] {
  const n = values.length;
  const indexed = values.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) ranks[indexed[k].idx] = avgRank;
    i = j + 1;
  }
  return ranks;
}

export function spearmanCorr(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 2) return null;
  const rx = averageRanks(xs);
  const ry = averageRanks(ys);
  const n = rx.length;
  const mx = rx.reduce((a, b) => a + b, 0) / n;
  const my = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const ax = rx[i] - mx;
    const ay = ry[i] - my;
    num += ax * ay;
    dx += ax * ax;
    dy += ay * ay;
  }
  if (dx <= 1e-12 || dy <= 1e-12) return null;
  return num / Math.sqrt(dx * dy);
}

export interface LhsBarRow extends BarRow {
  c_tightness: number | null;
  c_depth: number | null;
  c_immediacy: number | null;
  c_stability: number | null;
  c_balance: number | null;
  lhs: number | null;
  r_tightness: number | null;
  r_depth: number | null;
  r_immediacy: number | null;
  r_stability: number | null;
  r_balance: number | null;
}

export function computeLhsBars(bars: BarRow[], trailingMin = 15): LhsBarRow[] {
  const sorted = [...bars].sort(
    (a, b) => a.symbol.localeCompare(b.symbol) || a.session_date.localeCompare(b.session_date) || a.bar_ts_ms - b.bar_ts_ms,
  );
  const out: LhsBarRow[] = sorted.map((b) => ({
    ...b,
    c_tightness: null,
    c_depth: null,
    c_immediacy: null,
    c_stability: null,
    c_balance: null,
    lhs: null,
    r_tightness: null,
    r_depth: null,
    r_immediacy: null,
    r_stability: null,
    r_balance: null,
  }));

  const bySymDate = new Map<string, number[]>();
  out.forEach((r, idx) => {
    const k = `${r.symbol}|${r.session_date}`;
    const arr = bySymDate.get(k) || [];
    arr.push(idx);
    bySymDate.set(k, arr);
  });

  for (const idxs of bySymDate.values()) {
    for (let pos = 0; pos < idxs.length; pos++) {
      const start = Math.max(0, pos - trailingMin + 1);
      const winIdxs = idxs.slice(start, pos + 1);

      const spreads = winIdxs
        .map((j) => out[j].spread_bps)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const depths = winIdxs
        .map((j) => {
          const db = out[j].depth_bid_vnd;
          const da = out[j].depth_ask_vnd;
          return db !== null && da !== null && Number.isFinite(db) && Number.isFinite(da)
            ? (db + da) / 2.0
            : null;
        })
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const absRets = winIdxs
        .map((j) => out[j].ret_bps)
        .filter((v): v is number => v !== null && Number.isFinite(v))
        .map((v) => Math.abs(v));
      const vals = winIdxs
        .map((j) => out[j].d_val ?? null)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const absObis = winIdxs
        .map((j) => out[j].obi_last)
        .filter((v): v is number => v !== null && Number.isFinite(v))
        .map((v) => Math.abs(v));

      const row = out[idxs[pos]];
      if (spreads.length >= 5) {
        row.c_tightness = -(spreads.reduce((a, b) => a + b, 0) / spreads.length);
        const sd = sampleStd(spreads);
        row.c_stability = sd !== null ? -sd : null;
      }
      if (depths.length >= 5) {
        const dm = Math.max(0, depths.reduce((a, b) => a + b, 0) / depths.length);
        row.c_depth = Math.log1p(dm);
      }
      if (absRets.length >= 5 && vals.length >= 5) {
        const valSum = vals.reduce((a, b) => a + b, 0);
        const absRetSum = absRets.reduce((a, b) => a + b, 0);
        row.c_immediacy = valSum > 0 ? -(absRetSum / (valSum / 1e9)) : null;
      }
      if (absObis.length >= 5) {
        row.c_balance = -(absObis.reduce((a, b) => a + b, 0) / absObis.length);
      }
    }
  }

  const byBarTs = new Map<number, number[]>();
  out.forEach((r, idx) => {
    if (
      r.c_tightness !== null &&
      r.c_depth !== null &&
      r.c_immediacy !== null &&
      r.c_stability !== null &&
      r.c_balance !== null
    ) {
      const arr = byBarTs.get(r.bar_ts_ms) || [];
      arr.push(idx);
      byBarTs.set(r.bar_ts_ms, arr);
    }
  });

  const components = ['tightness', 'depth', 'immediacy', 'stability', 'balance'] as const;
  for (const idxs of byBarTs.values()) {
    if (idxs.length < 2) continue;
    for (const c of components) {
      const vals = idxs.map((i) => out[i][`c_${c}`] as number);
      const ranks = averageRanks(vals);
      for (let k = 0; k < idxs.length; k++) {
        out[idxs[k]][`r_${c}`] = ranks[k] / idxs.length;
      }
    }
    for (const i of idxs) {
      const r = out[i];
      r.lhs =
        100 *
        0.2 *
        ((r.r_tightness as number) +
          (r.r_depth as number) +
          (r.r_immediacy as number) +
          (r.r_stability as number) +
          (r.r_balance as number));
    }
  }
  return out;
}

export function computeLhsForwardIc(barsLhs: LhsBarRow[], testDates: string[]) {
  const rows: { session_date: string; mean_ic: number; std_ic: number; n_obs: number }[] = [];
  for (const ds of testDates) {
    const day = barsLhs
      .filter((b) => b.session_date === ds)
      .sort((a, b) => a.symbol.localeCompare(b.symbol) || a.bar_ts_ms - b.bar_ts_ms);
    const fwdByKey = new Map<string, number>();
    const bySym = new Map<string, LhsBarRow[]>();
    for (const b of day) {
      const arr = bySym.get(b.symbol) || [];
      arr.push(b);
      bySym.set(b.symbol, arr);
    }
    for (const symBars of bySym.values()) {
      for (let i = 0; i < symBars.length; i++) {
        const win = symBars.slice(i + 1, i + 16);
        if (win.length < 10) continue;
        const absRets = win.map((w) => w.ret_bps).filter((v): v is number => v !== null && Number.isFinite(v));
        const vals = win.map((w) => w.d_val ?? null).filter((v): v is number => v !== null && Number.isFinite(v));
        if (absRets.length < 10 || vals.length < 10) continue;
        const valSum = vals.reduce((a, b) => a + b, 0);
        if (valSum <= 0) continue;
        const absRetSum = absRets.reduce((a, b) => a + Math.abs(b), 0);
        fwdByKey.set(`${symBars[i].symbol}|${symBars[i].bar_ts_ms}`, absRetSum / (valSum / 1e9));
      }
    }

    const byTs = new Map<number, { lhs: number; fwd: number }[]>();
    for (const b of day) {
      if (b.lhs === null || !Number.isFinite(b.lhs)) continue;
      const fwd = fwdByKey.get(`${b.symbol}|${b.bar_ts_ms}`);
      if (fwd === undefined || !Number.isFinite(fwd)) continue;
      const arr = byTs.get(b.bar_ts_ms) || [];
      arr.push({ lhs: b.lhs, fwd });
      byTs.set(b.bar_ts_ms, arr);
    }
    const ics: number[] = [];
    for (const pairs of byTs.values()) {
      if (pairs.length < 6) continue;
      const rho = spearmanCorr(
        pairs.map((p) => p.lhs),
        pairs.map((p) => p.fwd),
      );
      if (rho !== null && Number.isFinite(rho)) ics.push(rho);
    }
    if (ics.length > 0) {
      const meanIc = ics.reduce((a, b) => a + b, 0) / ics.length;
      const varIc = ics.reduce((a, b) => a + (b - meanIc) ** 2, 0) / ics.length;
      rows.push({ session_date: ds, mean_ic: meanIc, std_ic: Math.sqrt(varIc), n_obs: ics.length });
    }
  }
  return rows;
}

export function computeLhsSensitivity(barsLhs: LhsBarRow[]) {
  const valid = barsLhs.filter((b) => b.lhs !== null && Number.isFinite(b.lhs));
  const components = ['tightness', 'depth', 'immediacy', 'stability', 'balance'] as const;
  const byTs = new Map<number, LhsBarRow[]>();
  for (const r of valid) {
    const arr = byTs.get(r.bar_ts_ms) || [];
    arr.push(r);
    byTs.set(r.bar_ts_ms, arr);
  }
  return components.map((perturbed) => {
    const weights: Record<string, number> = {
      tightness: 1,
      depth: 1,
      immediacy: 1,
      stability: 1,
      balance: 1,
    };
    weights[perturbed] = 2;
    const wSum = 6.0;
    const cors: number[] = [];
    for (const group of byTs.values()) {
      if (group.length < 4) continue;
      const base = group.map((g) => g.lhs as number);
      const alt = group.map((g) => {
        const s =
          weights.tightness * (g.r_tightness as number) +
          weights.depth * (g.r_depth as number) +
          weights.immediacy * (g.r_immediacy as number) +
          weights.stability * (g.r_stability as number) +
          weights.balance * (g.r_balance as number);
        return (100 * s) / wSum;
      });
      const r = spearmanCorr(base, alt);
      if (r !== null && Number.isFinite(r)) cors.push(r);
    }
    return {
      perturbed_weight: perturbed,
      mean_spearman: cors.length ? cors.reduce((a, b) => a + b, 0) / cors.length : NaN,
      min_spearman: cors.length ? Math.min(...cors) : NaN,
    };
  });
}

export function computeObiDirection(bars: BarRow[], testDates: string[]) {
  const set = new Set(testDates);
  const b = bars
    .filter((x) => set.has(x.session_date))
    .sort((x, y) => x.symbol.localeCompare(y.symbol) || x.session_date.localeCompare(y.session_date) || x.bar_ts_ms - y.bar_ts_ms);

  const pairs: { obi: number; retNext: number }[] = [];
  for (let i = 0; i + 1 < b.length; i++) {
    const cur = b[i];
    const nxt = b[i + 1];
    if (cur.symbol !== nxt.symbol || cur.session_date !== nxt.session_date) continue;
    if ((nxt.bar_ts_ms - cur.bar_ts_ms) / 1000 > 90) continue;
    if (cur.obi_last === null || !Number.isFinite(cur.obi_last)) continue;
    if (nxt.ret_bps === null || !Number.isFinite(nxt.ret_bps)) continue;
    pairs.push({ obi: cur.obi_last, retNext: nxt.ret_bps });
  }
  if (!pairs.length) return { table: [], q5MinusQ1Bps: null as number | null };
  pairs.sort((a, c) => a.obi - c.obi);
  const n = pairs.length;
  const table: { quintile: number; n: number; obi_mean: number; p_up: number; mean_ret_bps: number }[] = [];
  for (let q = 1; q <= 5; q++) {
    const start = Math.floor(((q - 1) * n) / 5);
    const end = Math.floor((q * n) / 5);
    const slice = pairs.slice(start, end);
    if (!slice.length) continue;
    table.push({
      quintile: q,
      n: slice.length,
      obi_mean: slice.reduce((a, x) => a + x.obi, 0) / slice.length,
      p_up: slice.filter((x) => x.retNext > 0).length / slice.length,
      mean_ret_bps: slice.reduce((a, x) => a + x.retNext, 0) / slice.length,
    });
  }
  const q1 = table.find((r) => r.quintile === 1);
  const q5 = table.find((r) => r.quintile === 5);
  const q5MinusQ1Bps = q1 && q5 ? q5.mean_ret_bps - q1.mean_ret_bps : null;
  return { table, q5MinusQ1Bps };
}

export function computeResilienceEpisodes(
  snaps: SnapRow[],
  opts?: { burstQuantile?: number; recoveryFrac?: number; preWindowMs?: number; maxHorizonMs?: number },
) {
  const burstQuantile = opts?.burstQuantile ?? 0.95;
  const recoveryFrac = opts?.recoveryFrac ?? 0.8;
  const preWindowMs = opts?.preWindowMs ?? 60_000;
  const maxHorizonMs = opts?.maxHorizonMs ?? 300_000;

  const bySymDate = new Map<string, SnapRow[]>();
  for (const s of snaps) {
    if (s.d_vol === null || !Number.isFinite(s.d_vol) || s.depth_bid_vnd === null || !Number.isFinite(s.depth_bid_vnd)) {
      continue;
    }
    const k = `${s.session_date}|${s.symbol}`;
    const arr = bySymDate.get(k) || [];
    arr.push(s);
    bySymDate.set(k, arr);
  }

  const rows: {
    ts: string;
    pre_depth: number;
    recover_s: number | null;
    unrecovered: boolean;
    session_date: string;
    symbol: string;
    group: string;
  }[] = [];

  for (const list of bySymDate.values()) {
    list.sort((a, b) => a.ts_ms - b.ts_ms);
    if (list.length < 50) continue;
    const dvolsSorted = list.map((x) => x.d_vol as number).sort((a, b) => a - b);
    const thr = quantileSorted(dvolsSorted, burstQuantile);
    for (let i = 0; i < list.length; i++) {
      if ((list[i].d_vol as number) <= thr) continue;
      const t0 = list[i].ts_ms;
      let lo = i;
      while (lo > 0 && list[lo - 1].ts_ms >= t0 - preWindowMs) lo--;
      if (i - lo < 3) continue;
      const preVals = list
        .slice(lo, i)
        .map((x) => x.depth_bid_vnd as number)
        .sort((a, b) => a - b);
      const base = quantileSorted(preVals, 0.5);
      if (!Number.isFinite(base) || base <= 0) continue;

      let recS: number | null = null;
      for (let j = i + 1; j < list.length; j++) {
        if (list[j].ts_ms > t0 + maxHorizonMs) break;
        if ((list[j].depth_bid_vnd as number) >= recoveryFrac * base) {
          recS = (list[j].ts_ms - t0) / 1000.0;
          break;
        }
      }
      rows.push({
        ts: list[i].ts,
        pre_depth: base,
        recover_s: recS,
        unrecovered: recS === null,
        session_date: list[i].session_date,
        symbol: list[i].symbol,
        group: list[i].group,
      });
    }
  }

  const summary: Record<string, any> = {};
  for (const grp of ['large', 'thin']) {
    const sub = rows.filter((r) => r.group === grp);
    const rec = sub.map((r) => r.recover_s).filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
    summary[grp] = {
      n_episodes: sub.length,
      median_recover_s: rec.length ? quantileSorted(rec, 0.5) : null,
      p90_recover_s: rec.length ? quantileSorted(rec, 0.9) : null,
      unrecovered_frac: sub.length ? sub.filter((r) => r.unrecovered).length / sub.length : null,
    };
  }
  return { rows, summary };
}

type AlertSpec = {
  col: 'spread_bps' | 'depth_bid_vnd' | 'obi' | 'd_vol' | 'd_f_net_val';
  dir: 'high' | 'low';
  tf: 'raw' | 'log' | 'abs';
  gate: 'z+pct' | 'pct' | 'tail';
  persist: number | null;
  pool: 'bucket' | 'symbol';
};

const ALERT_SPECS: Record<string, AlertSpec> = {
  SPREAD_WIDEN: { col: 'spread_bps', dir: 'high', tf: 'raw', gate: 'z+pct', persist: null, pool: 'bucket' },
  DEPTH_EVAPORATION: { col: 'depth_bid_vnd', dir: 'low', tf: 'log', gate: 'z+pct', persist: null, pool: 'bucket' },
  OBI_EXTREME: { col: 'obi', dir: 'high', tf: 'abs', gate: 'pct', persist: null, pool: 'bucket' },
  TRADE_BURST: { col: 'd_vol', dir: 'high', tf: 'raw', gate: 'z+pct', persist: null, pool: 'bucket' },
  FOREIGN_BURST: { col: 'd_f_net_val', dir: 'high', tf: 'abs', gate: 'tail', persist: 1, pool: 'symbol' },
};

function transformVal(v: number, tf: AlertSpec['tf']): number {
  if (tf === 'abs') return Math.abs(v);
  if (tf === 'log') return Math.log1p(Math.max(0, v));
  return v;
}

function upperBoundCount(sorted: number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function runExpandingAlerts(
  snapsAll: SnapRow[],
  groupOfSym: (sym: string) => 'large' | 'thin',
  opts?: {
    zThreshold?: number;
    pctThreshold?: number;
    foreignTailMult?: number;
    persistenceN?: number;
    cooldownS?: number;
    warmupSessions?: number;
    types?: string[];
  },
) {
  const zThr = opts?.zThreshold ?? 3.0;
  const pctThr = opts?.pctThreshold ?? 0.99;
  const tailMult = opts?.foreignTailMult ?? 2.0;
  const persistDefault = opts?.persistenceN ?? 3;
  const cooldownMs = (opts?.cooldownS ?? 60) * 1000;
  const warmup = opts?.warmupSessions ?? 1;
  const types = opts?.types ?? Object.keys(ALERT_SPECS);

  const sorted = [...snapsAll].sort(
    (a, b) => a.session_date.localeCompare(b.session_date) || a.symbol.localeCompare(b.symbol) || a.ts_ms - b.ts_ms,
  );
  const dates = Array.from(new Set(sorted.map((s) => s.session_date))).sort();
  const hist = new Map<string, Map<string, number[]>>();
  for (const t of types) hist.set(t, new Map());

  const alerts: Record<string, any>[] = [];

  for (let di = 0; di < dates.length; di++) {
    const ds = dates[di];
    const daySnaps = sorted.filter((s) => s.session_date === ds);
    const daySyms = Array.from(new Set(daySnaps.map((s) => s.symbol)));

    if (di >= warmup) {
      for (const atype of types) {
        const spec = ALERT_SPECS[atype];
        if (!spec) continue;
        const persistN = spec.persist ?? persistDefault;
        const baseline = new Map<string, { sorted: number[]; mu: number; sigma: number; p99: number; n: number }>();

        for (const [key, arr] of hist.get(atype)!.entries()) {
          if (arr.length < 30) continue;
          const sVals = [...arr].sort((a, b) => a - b);
          const mu = sVals.reduce((a, b) => a + b, 0) / sVals.length;
          let ss = 0;
          for (const v of sVals) ss += (v - mu) ** 2;
          const sd = Math.sqrt(ss / Math.max(1, sVals.length - 1));
          const spreadIqr = quantileSorted(sVals, 0.95) - quantileSorted(sVals, 0.05);
          const sigma = Math.max(sd, 0.05 * spreadIqr, 1e-9);
          const nz = sVals.filter((x) => x > 0);
          const p99 = nz.length >= 30 ? quantileSorted(nz, 0.99) : quantileSorted(sVals, 0.99);
          baseline.set(key, { sorted: sVals, mu, sigma, p99, n: sVals.length });
        }
        if (baseline.size === 0) continue;

        for (const sym of daySyms) {
          const symSnaps = daySnaps.filter((s) => s.symbol === sym);
          let streak = 0;
          let lastFireMs = -Infinity;
          for (const s of symSnaps) {
            const rawVal = s[spec.col];
            if (rawVal === null || !Number.isFinite(rawVal)) {
              streak = 0;
              continue;
            }
            const bKey = spec.pool === 'symbol' ? `${sym}|ALL` : `${sym}|${s.bucket}`;
            const b = baseline.get(bKey);
            if (!b) {
              streak = 0;
              continue;
            }
            const v = transformVal(rawVal, spec.tf);
            const z = (v - b.mu) / b.sigma;
            const pct = upperBoundCount(b.sorted, v) / b.n;
            let ok = false;
            if (spec.gate === 'pct') ok = spec.dir === 'high' ? pct >= pctThr : pct <= 1 - pctThr;
            else if (spec.gate === 'tail') ok = b.p99 > 0 && v >= tailMult * b.p99;
            else ok = spec.dir === 'high' ? z >= zThr && pct >= pctThr : z <= -zThr && pct <= 1 - pctThr;

            if (!ok) {
              streak = 0;
              continue;
            }
            streak += 1;
            if (streak < persistN) continue;
            if (s.ts_ms - lastFireMs < cooldownMs) continue;
            lastFireMs = s.ts_ms;
            streak = 0;

            const tailPct = spec.dir === 'high' ? pct : 1 - pct;
            const priority = tailPct >= 0.999 ? 'P1' : tailPct >= 0.995 ? 'P2' : 'P3';
            alerts.push({
              session_date: ds,
              symbol: sym,
              group: groupOfSym(sym),
              ts: s.ts,
              type: atype,
              direction: spec.dir,
              priority,
              scale: spec.tf,
              value: v,
              signed_value: rawVal,
              mu: b.mu,
              sigma: b.sigma,
              z,
              pct,
              bucket: Number(s.bucket),
              n_train: b.n,
            });
          }
        }
      }
    }

    for (const atype of types) {
      const spec = ALERT_SPECS[atype];
      if (!spec) continue;
      const map = hist.get(atype)!;
      for (const s of daySnaps) {
        const rawVal = s[spec.col];
        if (rawVal === null || !Number.isFinite(rawVal)) continue;
        const bKey = spec.pool === 'symbol' ? `${s.symbol}|ALL` : `${s.symbol}|${s.bucket}`;
        const arr = map.get(bKey) || [];
        arr.push(transformVal(rawVal, spec.tf));
        map.set(bKey, arr);
      }
    }
  }

  return alerts;
}

export function fitKappa(barsTrain: BarRow[]) {
  const sorted = [...barsTrain].sort(
    (a, b) => a.symbol.localeCompare(b.symbol) || a.session_date.localeCompare(b.session_date) || a.bar_ts_ms - b.bar_ts_ms,
  );
  const pairsByGroup = new Map<'large' | 'thin', { x: number; y: number }[]>([
    ['large', []],
    ['thin', []],
  ]);
  for (let i = 0; i + 1 < sorted.length; i++) {
    const cur = sorted[i];
    const nxt = sorted[i + 1];
    if (cur.symbol !== nxt.symbol || cur.session_date !== nxt.session_date) continue;
    if ((nxt.bar_ts_ms - cur.bar_ts_ms) / 1000 > 90) continue;
    if (cur.obi_last === null || !Number.isFinite(cur.obi_last)) continue;
    if (nxt.ret_bps === null || !Number.isFinite(nxt.ret_bps)) continue;
    const grp = cur.group === 'thin' ? 'thin' : 'large';
    pairsByGroup.get(grp)!.push({ x: cur.obi_last, y: nxt.ret_bps });
  }

  const out: { group: 'large' | 'thin'; kappa_bps_per_s: number; se: number | null; r2: number | null; n: number }[] = [];
  for (const grp of ['large', 'thin'] as const) {
    const m = pairsByGroup.get(grp)!;
    const xx = m.reduce((a, p) => a + p.x * p.x, 0);
    if (m.length < 50 || xx <= 0) {
      out.push({ group: grp, kappa_bps_per_s: 0.0, se: null, r2: null, n: m.length });
      continue;
    }
    const xy = m.reduce((a, p) => a + p.x * p.y, 0);
    const kMin = xy / xx;
    let ssRes = 0;
    let ssTot = 0;
    for (const p of m) {
      ssRes += (p.y - kMin * p.x) ** 2;
      ssTot += p.y * p.y;
    }
    const se = Math.sqrt(ssRes / (m.length - 1) / xx);
    const r2 = 1 - ssRes / Math.max(ssTot, 1e-12);
    out.push({
      group: grp,
      kappa_bps_per_s: Math.max(kMin, 0.0) / 60.0,
      se: se / 60.0,
      r2,
      n: m.length,
    });
  }
  return out;
}

export function fitYRisk(trainRows: { sigma_used: number; tau_eff: number; e_resid: number }[]): [number, number, number] {
  const ratios: number[] = [];
  for (const r of trainRows) {
    const x = r.sigma_used * Math.sqrt(Math.max(r.tau_eff, 0));
    if (x > 1e-9 && Number.isFinite(r.e_resid)) {
      ratios.push(Math.abs(r.e_resid) / x);
    }
  }
  if (ratios.length < 30) return [1.0, 1.0, ratios.length];
  ratios.sort((a, b) => a - b);
  const yCov = quantileSorted(ratios, 0.9) / 1.6449;
  const yRmse = Math.sqrt(ratios.reduce((a, r) => a + r * r, 0) / ratios.length);
  return [Math.max(yCov, 0.05), Math.max(yRmse, 0.05), ratios.length];
}

export interface GeneratedOrder {
  order_id: string;
  symbol: string;
  session_date: string;
  group: 'large' | 'thin';
  ts: string;
  ts_ms: number;
  side: 1 | -1;
  qty_shares: number;
  notional_vnd: number;
  mid_arr: number;
}

export function generateOrdersForSession(params: {
  snapsSession: SnapRow[];
  sessionDate: string;
  symbols: string[];
  ordersPerSymbol: number;
  sizeRangeVnd: [number, number];
  seed: number;
  horizonS: number;
  groupOfSym: (sym: string) => 'large' | 'thin';
}): GeneratedOrder[] {
  const { snapsSession, sessionDate, symbols, ordersPerSymbol, sizeRangeVnd, seed, horizonS, groupOfSym } = params;
  const rng = createSeededRng(seed);
  const rows: GeneratedOrder[] = [];
  const lo = snapsSession.filter((s) => s.session === 'LO_AM' || s.session === 'LO_PM');

  for (const sym of symbols) {
    const s = lo.filter((x) => x.symbol === sym).sort((a, b) => a.ts_ms - b.ts_ms);
    if (!s.length) continue;

    const windows: { tMinMs: number; spanS: number }[] = [];
    for (const ph of ['LO_AM', 'LO_PM'] as const) {
      const sub = s.filter((x) => x.session === ph);
      if (!sub.length) continue;
      const tMinMs = sub[0].ts_ms + 3 * 60 * 1000;
      const tMaxMs = sub[sub.length - 1].ts_ms - (horizonS + 30) * 1000;
      const spanS = (tMaxMs - tMinMs) / 1000;
      if (spanS > 0) windows.push({ tMinMs, spanS });
    }
    const totalSpan = windows.reduce((a, w) => a + w.spanS, 0);
    if (totalSpan <= 0) continue;

    for (let k = 0; k < ordersPerSymbol; k++) {
      let offset = rng() * totalSpan;
      let tsMs = windows[0].tMinMs;
      for (const w of windows) {
        if (offset < w.spanS) {
          tsMs = Math.round(w.tMinMs + offset * 1000);
          break;
        }
        offset -= w.spanS;
      }
      const startPhase = vnDateAndPhaseOfMs(tsMs).session;
      const endPhase = vnDateAndPhaseOfMs(tsMs + horizonS * 1000).session;
      if ((startPhase !== 'LO_AM' && startPhase !== 'LO_PM') || endPhase !== startPhase) continue;

      const side: 1 | -1 = rng() < 0.5 ? -1 : 1;
      const logMin = Math.log(sizeRangeVnd[0]);
      const logMax = Math.log(sizeRangeVnd[1]);
      const notional = Math.exp(logMin + rng() * (logMax - logMin));

      let idx = -1;
      for (let i = 0; i < s.length; i++) {
        if (s[i].ts_ms <= tsMs) idx = i;
        else break;
      }
      if (idx < 0) continue;
      const mid = s[idx].mid;
      if (mid === null || !Number.isFinite(mid) || mid <= 0) continue;
      const qty = Math.max(Math.round(notional / mid / 100) * 100, 100);
      rows.push({
        order_id: `${sym}-${seed}-${k}`,
        symbol: sym,
        session_date: sessionDate,
        group: groupOfSym(sym),
        ts: new Date(tsMs).toISOString(),
        ts_ms: tsMs,
        side,
        qty_shares: qty,
        notional_vnd: qty * mid,
        mid_arr: mid,
      });
    }
  }
  return rows;
}

function wilsonCi(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [NaN, NaN];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [center - half, center + half];
}

function exactTwoSidedBinomP(kPos: number, n: number): number {
  if (n <= 0) return NaN;
  const k = Math.min(kPos, n - kPos);
  const comb = (nn: number, rr: number) => {
    let res = 1;
    for (let i = 1; i <= rr; i++) res = (res * (nn - rr + i)) / i;
    return res;
  };
  let oneTail = 0;
  const denom = 2 ** n;
  for (let i = 0; i <= k; i++) oneTail += comb(n, i) / denom;
  return Math.min(1, 2 * oneTail);
}

export function sessionClusterBootstrap(params: {
  predictions: Record<string, any>[];
  modelA: string;
  modelB: string;
  reps?: number;
  seed?: number;
  orderIds?: Set<string>;
}) {
  const { predictions, modelA, modelB, reps = 2000, seed = 7, orderIds } = params;
  const filtered = orderIds ? predictions.filter((p) => orderIds.has(String(p.order_id))) : predictions;
  const sumA = new Map<string, { sum: number; n: number }>();
  const sumB = new Map<string, { sum: number; n: number }>();
  for (const p of filtered) {
    const err = Math.abs(Number(p.e_is_bps) - Number(p.realized_is_bps));
    if (!Number.isFinite(err)) continue;
    const ds = String(p.session_date);
    if (p.model === modelA) {
      const cur = sumA.get(ds) || { sum: 0, n: 0 };
      cur.sum += err;
      cur.n += 1;
      sumA.set(ds, cur);
    } else if (p.model === modelB) {
      const cur = sumB.get(ds) || { sum: 0, n: 0 };
      cur.sum += err;
      cur.n += 1;
      sumB.set(ds, cur);
    }
  }
  const sessions = Array.from(sumA.keys()).filter((ds) => sumB.has(ds)).sort();
  if (!sessions.length) {
    return { model_a: modelA, model_b: modelB, delta_mae_bps: null, ci95_lo: null, ci95_hi: null, p_two_sided: null, n_sessions: 0, per_session: {} };
  }
  const perSession: Record<string, number> = {};
  const vals: number[] = [];
  for (const ds of sessions) {
    const a = sumA.get(ds)!;
    const b = sumB.get(ds)!;
    const d = a.sum / a.n - b.sum / b.n;
    perSession[ds] = d;
    vals.push(d);
  }
  const rng = createSeededRng(seed);
  const boots: number[] = [];
  for (let r = 0; r < reps; r++) {
    let s = 0;
    for (let i = 0; i < vals.length; i++) {
      s += vals[Math.floor(rng() * vals.length)];
    }
    boots.push(s / vals.length);
  }
  boots.sort((a, b) => a - b);
  const nz = vals.filter((v) => v !== 0);
  const pTwo = nz.length ? exactTwoSidedBinomP(nz.filter((v) => v > 0).length, nz.length) : null;
  return {
    model_a: modelA,
    model_b: modelB,
    delta_mae_bps: vals.reduce((a, b) => a + b, 0) / vals.length,
    ci95_lo: quantileSorted(boots, 0.025),
    ci95_hi: quantileSorted(boots, 0.975),
    p_two_sided: pTwo,
    n_sessions: vals.length,
    per_session: perSession,
  };
}

export function runLiveWalkForwardValidation(params: {
  settings: NeoScopeSettings;
  snapsAll: SnapRow[];
  barsAll: BarRow[];
  minTrainSessions?: number;
  ordersPerSymbolSession?: number;
  bootstrapReps?: number;
  bootstrapSeed?: number;
}) {
  const {
    settings,
    snapsAll,
    barsAll,
    minTrainSessions = 2,
    ordersPerSymbolSession = 30,
    bootstrapReps = 2000,
    bootstrapSeed = 7,
  } = params;

  const dates = Array.from(new Set(snapsAll.map((s) => s.session_date))).sort();
  if (dates.length <= minTrainSessions) {
    throw new Error(`Need > ${minTrainSessions} sessions for walk-forward, got ${dates.length}`);
  }

  const snapsBy = new Map<string, SnapRow[]>();
  for (const s of snapsAll) {
    const k = `${s.session_date}|${s.symbol}`;
    const arr = snapsBy.get(k) || [];
    arr.push(s);
    snapsBy.set(k, arr);
  }
  for (const arr of snapsBy.values()) arr.sort((a, b) => a.ts_ms - b.ts_ms);

  const barsBy = new Map<string, BarRow[]>();
  for (const b of barsAll) {
    const k = `${b.session_date}|${b.symbol}`;
    const arr = barsBy.get(k) || [];
    arr.push(b);
    barsBy.set(k, arr);
  }
  for (const arr of barsBy.values()) arr.sort((a, b) => a.bar_ts_ms - b.bar_ts_ms);

  const ex = settings.execution;
  const groupOfSym = (sym: string): 'large' | 'thin' =>
    settings.watchlist.large.includes(sym) ? 'large' : 'thin';

  const ordersAll: Record<string, any>[] = [];
  const featsById = new Map<string, NonNullable<ReturnType<typeof computeStaticFeatures>>>();

  for (let i = 0; i < dates.length; i++) {
    const ds = dates[i];
    const snapDay = snapsAll.filter((s) => s.session_date === ds);
    const gen = generateOrdersForSession({
      snapsSession: snapDay,
      sessionDate: ds,
      symbols: settings.allSymbols,
      ordersPerSymbol: ordersPerSymbolSession,
      sizeRangeVnd: ex.order_sizes_vnd,
      seed: 50_000 + i,
      horizonS: ex.horizon_s,
      groupOfSym,
    });
    for (const od of gen) {
      const key = `${ds}|${od.symbol}`;
      const symSnaps = snapsBy.get(key) || [];
      const symBars = barsBy.get(key) || [];
      const sim = simulateOrder({
        snapsSym: symSnaps,
        ts0Ms: od.ts_ms,
        side: od.side,
        qty: od.qty_shares,
        rho: ex.participation_rate,
        horizon_s: ex.horizon_s,
        fee_rate: ex.fee_rate,
        sell_tax_rate: ex.sell_tax_rate,
      });
      if (!sim.ok || !Number.isFinite(sim.realized_is_bps)) continue;
      const f = computeStaticFeatures(od.ts_ms, od.side, od.qty_shares, symSnaps, symBars, settings);
      if (!f) continue;

      featsById.set(od.order_id, f);
      ordersAll.push({
        ...od,
        realized_is_bps: sim.realized_is_bps,
        filled_frac: sim.filled_frac,
        unfilled_frac: sim.unfilled_frac,
        exec_time_s: sim.exec_time_s,
        sim_flags: (sim.flags || []).join(','),
      });
    }
  }

  const predictions: Record<string, any>[] = [];
  const foldParams: Record<string, any>[] = [];

  for (let k = minTrainSessions; k < dates.length; k++) {
    const trainDates = new Set(dates.slice(0, k));
    const testDate = dates[k];
    const barsTrain = barsAll.filter((b) => trainDates.has(b.session_date));
    const profile = buildVolumeProfile(barsTrain);
    const sigFb = buildSigmaFallback(barsTrain);
    const kappaRows = fitKappa(barsTrain);
    const kappaMap = new Map(kappaRows.map((r) => [r.group, r.kappa_bps_per_s]));

    const trainFit: Record<'large' | 'thin', { sigma_used: number; tau_eff: number; e_resid: number }[]> = {
      large: [],
      thin: [],
    };

    for (const od of ordersAll) {
      if (!trainDates.has(od.session_date)) continue;
      const f = featsById.get(od.order_id)!;
      const grp: 'large' | 'thin' = od.group;
      const sigma = f.sigma_trail ?? sigFb.get(`${grp}|${f.bucket}`) ?? null;
      const vr = profile.lookup(od.symbol, grp, f.bucket);
      const preds = predictAllModels({
        feat: f,
        side: od.side,
        qty: od.qty_shares,
        v_rate: vr,
        sigma,
        kappa: kappaMap.get(grp) ?? 0,
        y_risk: 1.0,
        settings,
      });
      trainFit[grp].push({
        e_resid: od.realized_is_bps - preds.full.e,
        sigma_used: preds._full_obj.detail.sigma_bps_per_s,
        tau_eff: preds._full_obj.detail.tau_eff,
      });
    }

    const yMap = {
      large: fitYRisk(trainFit.large),
      thin: fitYRisk(trainFit.thin),
    };

    for (const od of ordersAll) {
      if (od.session_date !== testDate) continue;
      const f = featsById.get(od.order_id)!;
      const grp: 'large' | 'thin' = od.group;
      const sigma = f.sigma_trail ?? sigFb.get(`${grp}|${f.bucket}`) ?? null;
      const vr = profile.lookup(od.symbol, grp, f.bucket);
      const yCov = yMap[grp][0];
      const preds = predictAllModels({
        feat: f,
        side: od.side,
        qty: od.qty_shares,
        v_rate: vr,
        sigma,
        kappa: kappaMap.get(grp) ?? 0,
        y_risk: yCov,
        settings,
      });
      const fullObj = preds._full_obj;
      for (const model of ['naive_mid', 'ladder_only', 'full'] as const) {
        const p = preds[model];
        predictions.push({
          fold: k,
          session_date: testDate,
          order_id: od.order_id,
          symbol: od.symbol,
          group: grp,
          model,
          e_is_bps: p.e,
          sigma_is_bps: p.sigma,
          lo_bps: p.lo,
          hi_bps: p.hi,
          realized_is_bps: od.realized_is_bps,
          notional_vnd: od.notional_vnd,
          side: od.side,
          coverage: fullObj.coverage,
          tau_s: fullObj.tau_s,
          w_res: fullObj.w_res,
          w_unf: fullObj.w_unf,
          flags: fullObj.flags.join(','),
        });
      }
    }

    for (const grp of ['large', 'thin'] as const) {
      const kr = kappaRows.find((r) => r.group === grp)!;
      foldParams.push({
        fold: k,
        test_date: testDate,
        group: grp,
        kappa_bps_per_s: kr.kappa_bps_per_s,
        kappa_se: kr.se,
        kappa_r2: kr.r2,
        n_kappa: kr.n,
        y_cov: yMap[grp][0],
        y_rmse: yMap[grp][1],
        n_train_orders: yMap[grp][2],
      });
    }
  }

  // Metrics
  const calcStats = (rows: Record<string, any>[]) => {
    const errs = rows.map((r) => Number(r.e_is_bps) - Number(r.realized_is_bps)).filter((v) => Number.isFinite(v));
    if (!errs.length) return { n: 0, mae_bps: null, rmse_bps: null, bias_bps: null };
    return {
      n: errs.length,
      mae_bps: errs.reduce((a, e) => a + Math.abs(e), 0) / errs.length,
      rmse_bps: Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / errs.length),
      bias_bps: errs.reduce((a, e) => a + e, 0) / errs.length,
    };
  };

  const metrics: Record<string, any>[] = [];
  for (const model of ['full', 'ladder_only', 'naive_mid']) {
    for (const grp of ['large', 'thin', 'ALL']) {
      const sub = predictions.filter((p) => p.model === model && (grp === 'ALL' || p.group === grp));
      metrics.push({ model, group: grp, ...calcStats(sub) });
    }
  }

  const metricsCoverage: Record<string, any>[] = [];
  for (const model of ['full', 'ladder_only', 'naive_mid']) {
    for (const regime of ['beyond_book', 'in_book']) {
      const sub = predictions.filter(
        (p) => p.model === model && (regime === 'in_book' ? p.coverage >= 1.0 : p.coverage < 1.0),
      );
      if (sub.length > 0) metricsCoverage.push({ model, regime, ...calcStats(sub) });
    }
  }

  // Coverage
  const fullPreds = predictions.filter((p) => p.model === 'full');
  const slices: { grp: string; reg: string; rows: Record<string, any>[] }[] = [
    { grp: 'ALL', reg: 'all', rows: fullPreds },
    { grp: 'large', reg: 'all', rows: fullPreds.filter((r) => r.group === 'large') },
    { grp: 'thin', reg: 'all', rows: fullPreds.filter((r) => r.group === 'thin') },
    { grp: 'ALL:beyond_book', reg: 'beyond_book', rows: fullPreds.filter((r) => r.coverage < 1.0) },
    { grp: 'ALL:in_book', reg: 'in_book', rows: fullPreds.filter((r) => r.coverage >= 1.0) },
  ];
  const coverage = slices
    .filter((s) => s.rows.length > 0)
    .map((s) => {
      const covered = s.rows.filter((r) => r.realized_is_bps >= r.lo_bps && r.realized_is_bps <= r.hi_bps).length;
      const n = s.rows.length;
      const [wilson_lo, wilson_hi] = wilsonCi(covered, n);
      const mean_width_bps = s.rows.reduce((a, r) => a + (r.hi_bps - r.lo_bps), 0) / n;
      return { group: s.grp, regime: s.reg, n, covered, coverage: covered / n, wilson_lo, wilson_hi, mean_width_bps };
    });

  const beyondIds = new Set(fullPreds.filter((p) => p.coverage < 1.0).map((p) => String(p.order_id)));
  const bootFullVsLadder = sessionClusterBootstrap({ predictions, modelA: 'full', modelB: 'ladder_only', reps: bootstrapReps, seed: bootstrapSeed });
  const bootFullVsLadderBeyond = sessionClusterBootstrap({ predictions, modelA: 'full', modelB: 'ladder_only', reps: bootstrapReps, seed: bootstrapSeed, orderIds: beyondIds });
  const bootFullVsNaive = sessionClusterBootstrap({ predictions, modelA: 'full', modelB: 'naive_mid', reps: bootstrapReps, seed: bootstrapSeed });

  return {
    testDates: dates.slice(minTrainSessions),
    orders: ordersAll,
    predictions,
    foldParams,
    metrics,
    metricsCoverage,
    coverage,
    bootFullVsLadder,
    bootFullVsLadderBeyond,
    bootFullVsNaive,
  };
}
