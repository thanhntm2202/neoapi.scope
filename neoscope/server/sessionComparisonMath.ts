import { median } from '../src/server/analytics.js';
import type { BarRow, SnapRow } from '../src/server/types.js';

export interface SessionSlot15mStat {
  slot: string;
  vol1mBps: number | null;
  spreadBps: number | null;
  depthTotalB: number | null;
  valuePerMinB: number | null;
  lhs: number | null;
}

export interface SessionSymbolStats {
  volatility1mBps: number | null;
  intradayRangePct: number | null;
  maxSwingBps: number | null;
  medianSpreadBps: number | null;
  p90SpreadBps: number | null;
  medianBidDepthB: number | null;
  medianAskDepthB: number | null;
  medianTotalDepthB: number | null;
  medianObi: number | null;
  avgValuePerMinB: number | null;
  totalTurnoverB: number | null;
  medianLhs: number | null;
  snapCount: number;
  barCount: number;
  slots15m: SessionSlot15mStat[];
}

export interface UnifiedSlot15mRow {
  slot: string;
  vol1mBpsA: number | null;
  vol1mBpsB: number | null;
  spreadBpsA: number | null;
  spreadBpsB: number | null;
  depthTotalBA: number | null;
  depthTotalBB: number | null;
  valuePerMinBA: number | null;
  valuePerMinBB: number | null;
  lhsA: number | null;
  lhsB: number | null;
}

const VN_OFFSET_MS = 7 * 3600 * 1000;

export function vnTimeOfDaySec(tsOrMs: string | number): number {
  const ms = typeof tsOrMs === 'number' ? tsOrMs : new Date(tsOrMs).getTime();
  if (!Number.isFinite(ms)) return 0;
  const totalSec = Math.floor((ms + VN_OFFSET_MS) / 1000);
  return ((totalSec % 86400) + 86400) % 86400;
}

export function formatVnTimeOfDayLabel(sec: number): string {
  const s = ((Math.round(sec) % 86400) + 86400) % 86400;
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function getVnSlot15mFromMs(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const sec = vnTimeOfDaySec(ms);
  const hh = Math.floor(sec / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  const floored = Math.floor(mm / 15) * 15;
  return `${String(hh).padStart(2, '0')}:${String(floored).padStart(2, '0')}`;
}

function sampleStd(values: number[]): number | null {
  const finite = values.filter((x) => Number.isFinite(x));
  if (finite.length === 0) return null;
  if (finite.length === 1) return Math.abs(finite[0]);
  const mean = finite.reduce((a, b) => a + b, 0) / finite.length;
  let sumSq = 0;
  for (const v of finite) sumSq += (v - mean) ** 2;
  return Math.sqrt(sumSq / (finite.length - 1));
}

function mean(values: number[]): number | null {
  const finite = values.filter((x) => Number.isFinite(x));
  if (!finite.length) return null;
  return finite.reduce((a, b) => a + b, 0) / finite.length;
}

function quantile(values: number[], q: number): number | null {
  const finite = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!finite.length) return null;
  const pos = (finite.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return finite[lo];
  const w = pos - lo;
  return finite[lo] * (1 - w) + finite[hi] * w;
}

function roundTo(v: number | null, decimals = 2): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  const factor = 10 ** decimals;
  return Math.round(v * factor) / factor;
}

export function matchTimeOfDaySnapshot(
  snapsSym: SnapRow[],
  targetTimeOfDaySec: number,
): SnapRow | null {
  if (!snapsSym.length) return null;
  const loValid = snapsSym.filter(
    (s) =>
      (s.session === 'LO_AM' || s.session === 'LO_PM') &&
      s.mid !== null &&
      Number.isFinite(s.mid) &&
      s.mid > 0 &&
      (s.bid1 !== null || s.ask1 !== null),
  );
  const pool =
    loValid.length > 0
      ? loValid
      : snapsSym.filter(
          (s) =>
            s.mid !== null &&
            Number.isFinite(s.mid) &&
            s.mid > 0 &&
            (s.bid1 !== null || s.ask1 !== null),
        );
  if (!pool.length) return null;

  let best = pool[0];
  let bestDiff = Math.abs(vnTimeOfDaySec(best.ts_ms || best.ts) - targetTimeOfDaySec);
  for (let i = 1; i < pool.length; i++) {
    const cand = pool[i];
    const diff = Math.abs(vnTimeOfDaySec(cand.ts_ms || cand.ts) - targetTimeOfDaySec);
    if (diff < bestDiff) {
      best = cand;
      bestDiff = diff;
    }
  }
  return best;
}

export function summarizeSessionSymbolStats(
  snapsSym: SnapRow[],
  barsSym: BarRow[],
  barsLhsSym: Record<string, any>[] = [],
): SessionSymbolStats {
  const loSnaps = snapsSym.filter(
    (s) =>
      (s.session === 'LO_AM' || s.session === 'LO_PM') &&
      s.mid !== null &&
      Number.isFinite(s.mid) &&
      s.mid > 0,
  );
  const activeSnaps =
    loSnaps.length > 0
      ? loSnaps
      : snapsSym.filter((s) => s.mid !== null && Number.isFinite(s.mid) && s.mid > 0);

  const retVals = barsSym
    .map((b) => b.ret_bps)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const volatility1mBps = roundTo(sampleStd(retVals), 2);
  const maxSwingBps = retVals.length
    ? roundTo(Math.max(...retVals.map((v) => Math.abs(v))), 2)
    : null;

  let intradayRangePct: number | null = null;
  if (activeSnaps.length >= 2) {
    const mids = activeSnaps.map((s) => Number(s.mid));
    const firstMid = mids[0];
    const maxMid = Math.max(...mids);
    const minMid = Math.min(...mids);
    if (firstMid > 0) {
      intradayRangePct = roundTo(((maxMid - minMid) / firstMid) * 100, 2);
    }
  } else if (barsSym.length >= 2) {
    const closes = barsSym
      .map((b) => b.mid_close)
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v) && v > 0);
    if (closes.length >= 2) {
      const highs = barsSym
        .map((b) => b.mid_high ?? b.mid_close)
        .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v) && v > 0);
      const lows = barsSym
        .map((b) => b.mid_low ?? b.mid_close)
        .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v) && v > 0);
      const first = closes[0];
      const maxP = highs.length ? Math.max(...highs) : Math.max(...closes);
      const minP = lows.length ? Math.min(...lows) : Math.min(...closes);
      intradayRangePct = roundTo(((maxP - minP) / first) * 100, 2);
    }
  }

  const snapSpreads = activeSnaps
    .map((s) => s.spread_bps)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  const barSpreads = barsSym
    .map((b) => b.spread_bps)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  const spreadPool = snapSpreads.length > 0 ? snapSpreads : barSpreads;
  const medianSpreadBps = roundTo(median(spreadPool), 2);
  const p90SpreadBps = roundTo(quantile(spreadPool, 0.9), 2);

  const bidDepthsB = activeSnaps
    .map((s) => s.depth_bid_vnd)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)
    .map((v) => v / 1e9);
  const askDepthsB = activeSnaps
    .map((s) => s.depth_ask_vnd)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)
    .map((v) => v / 1e9);
  const totalDepthsB = activeSnaps
    .filter(
      (s) =>
        s.depth_bid_vnd !== null &&
        s.depth_ask_vnd !== null &&
        Number.isFinite(s.depth_bid_vnd) &&
        Number.isFinite(s.depth_ask_vnd),
    )
    .map((s) => (Number(s.depth_bid_vnd) + Number(s.depth_ask_vnd)) / 1e9);

  const fallbackBidB = barsSym
    .map((b) => b.depth_bid_vnd)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)
    .map((v) => v / 1e9);
  const fallbackAskB = barsSym
    .map((b) => b.depth_ask_vnd)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)
    .map((v) => v / 1e9);
  const fallbackTotB = barsSym
    .filter(
      (b) =>
        b.depth_bid_vnd !== null &&
        b.depth_ask_vnd !== null &&
        Number.isFinite(b.depth_bid_vnd) &&
        Number.isFinite(b.depth_ask_vnd),
    )
    .map((b) => (Number(b.depth_bid_vnd) + Number(b.depth_ask_vnd)) / 1e9);

  const medianBidDepthB = roundTo(median(bidDepthsB.length ? bidDepthsB : fallbackBidB), 3);
  const medianAskDepthB = roundTo(median(askDepthsB.length ? askDepthsB : fallbackAskB), 3);
  const medianTotalDepthB = roundTo(
    median(totalDepthsB.length ? totalDepthsB : fallbackTotB),
    3,
  );

  const obis = activeSnaps
    .map((s) => s.obi)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const barObis = barsSym
    .map((b) => b.obi_mean ?? b.obi_last)
    .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
  const medianObi = roundTo(median(obis.length ? obis : barObis), 3);

  const barValsB = barsSym
    .map((b) => {
      if (b.d_val !== null && b.d_val !== undefined && Number.isFinite(b.d_val)) {
        return Number(b.d_val) / 1e9;
      }
      if (
        b.d_vol !== null &&
        Number.isFinite(b.d_vol) &&
        b.mid_close !== null &&
        b.mid_close !== undefined &&
        Number.isFinite(b.mid_close)
      ) {
        return (Number(b.d_vol) * Number(b.mid_close)) / 1e9;
      }
      return null;
    })
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);

  const avgValuePerMinB = roundTo(mean(barValsB), 3);
  const snapMaxCumValB = activeSnaps.reduce((mx, s) => {
    const cv = s.cum_val !== null && Number.isFinite(s.cum_val) ? Number(s.cum_val) / 1e9 : 0;
    return Math.max(mx, cv);
  }, 0);
  const sumBarValB = barValsB.reduce((a, b) => a + b, 0);
  const totalTurnoverB =
    snapMaxCumValB > 0
      ? roundTo(snapMaxCumValB, 2)
      : barValsB.length > 0
        ? roundTo(sumBarValB, 2)
        : null;

  const lhsPool = (barsLhsSym.length ? barsLhsSym : barsSym)
    .map((r) => r.lhs)
    .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(Number(v)))
    .map(Number);
  const medianLhs = roundTo(median(lhsPool), 1);

  // Build 15m intraday slot aggregation
  interface SlotAgg {
    rets: number[];
    spreads: number[];
    depthsB: number[];
    valsB: number[];
    lhsVals: number[];
  }
  const slotMap = new Map<string, SlotAgg>();
  const ensureSlot = (slot: string): SlotAgg => {
    let agg = slotMap.get(slot);
    if (!agg) {
      agg = { rets: [], spreads: [], depthsB: [], valsB: [], lhsVals: [] };
      slotMap.set(slot, agg);
    }
    return agg;
  };

  for (const b of barsSym) {
    const ms = b.bar_ts_ms || new Date(b.bar_ts).getTime();
    const slot = getVnSlot15mFromMs(ms);
    if (!slot) continue;
    const agg = ensureSlot(slot);
    if (b.ret_bps !== null && Number.isFinite(b.ret_bps)) agg.rets.push(b.ret_bps);
    if (b.spread_bps !== null && Number.isFinite(b.spread_bps) && b.spread_bps >= 0) {
      agg.spreads.push(b.spread_bps);
    }
    if (
      b.depth_bid_vnd !== null &&
      b.depth_ask_vnd !== null &&
      Number.isFinite(b.depth_bid_vnd) &&
      Number.isFinite(b.depth_ask_vnd)
    ) {
      agg.depthsB.push((Number(b.depth_bid_vnd) + Number(b.depth_ask_vnd)) / 1e9);
    }
    if (b.d_val !== null && b.d_val !== undefined && Number.isFinite(b.d_val)) {
      agg.valsB.push(Number(b.d_val) / 1e9);
    } else if (b.d_vol !== null && Number.isFinite(b.d_vol) && b.mid_close) {
      agg.valsB.push((Number(b.d_vol) * Number(b.mid_close)) / 1e9);
    }
    if (!barsLhsSym.length && b.lhs !== null && b.lhs !== undefined && Number.isFinite(b.lhs)) {
      agg.lhsVals.push(Number(b.lhs));
    }
  }

  for (const r of barsLhsSym) {
    const ms = Number(r.bar_ts_ms || new Date(r.bar_ts).getTime());
    const slot = getVnSlot15mFromMs(ms);
    if (!slot) continue;
    const agg = ensureSlot(slot);
    if (r.lhs !== null && r.lhs !== undefined && Number.isFinite(Number(r.lhs))) {
      agg.lhsVals.push(Number(r.lhs));
    }
  }

  if (activeSnaps.length > 0) {
    // Supplement spread/depth per 15m slot if bars lacked them
    const snapSpreadsBySlot = new Map<string, number[]>();
    const snapDepthsBySlot = new Map<string, number[]>();
    for (const s of activeSnaps) {
      const slot = getVnSlot15mFromMs(s.ts_ms || new Date(s.ts).getTime());
      if (!slot) continue;
      if (s.spread_bps !== null && Number.isFinite(s.spread_bps) && s.spread_bps >= 0) {
        const arr = snapSpreadsBySlot.get(slot) || [];
        arr.push(s.spread_bps);
        snapSpreadsBySlot.set(slot, arr);
      }
      if (
        s.depth_bid_vnd !== null &&
        s.depth_ask_vnd !== null &&
        Number.isFinite(s.depth_bid_vnd) &&
        Number.isFinite(s.depth_ask_vnd)
      ) {
        const arr = snapDepthsBySlot.get(slot) || [];
        arr.push((Number(s.depth_bid_vnd) + Number(s.depth_ask_vnd)) / 1e9);
        snapDepthsBySlot.set(slot, arr);
      }
    }
    for (const [slot, arr] of snapSpreadsBySlot.entries()) {
      const agg = ensureSlot(slot);
      if (agg.spreads.length === 0) agg.spreads.push(...arr);
    }
    for (const [slot, arr] of snapDepthsBySlot.entries()) {
      const agg = ensureSlot(slot);
      if (agg.depthsB.length === 0) agg.depthsB.push(...arr);
    }
  }

  const slots15m: SessionSlot15mStat[] = Array.from(slotMap.keys())
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((slot) => {
      const agg = slotMap.get(slot)!;
      return {
        slot,
        vol1mBps: roundTo(sampleStd(agg.rets), 2),
        spreadBps: roundTo(median(agg.spreads), 2),
        depthTotalB: roundTo(mean(agg.depthsB), 3),
        valuePerMinB: roundTo(mean(agg.valsB), 3),
        lhs: roundTo(mean(agg.lhsVals), 1),
      };
    });

  return {
    volatility1mBps,
    intradayRangePct,
    maxSwingBps,
    medianSpreadBps,
    p90SpreadBps,
    medianBidDepthB,
    medianAskDepthB,
    medianTotalDepthB,
    medianObi,
    avgValuePerMinB,
    totalTurnoverB,
    medianLhs,
    snapCount: activeSnaps.length,
    barCount: barsSym.length,
    slots15m,
  };
}

export function mergeUnifiedSlots15m(
  slotsA: SessionSlot15mStat[],
  slotsB: SessionSlot15mStat[],
): UnifiedSlot15mRow[] {
  const mapA = new Map(slotsA.map((s) => [s.slot, s]));
  const mapB = new Map(slotsB.map((s) => [s.slot, s]));
  const allSlots = Array.from(new Set([...mapA.keys(), ...mapB.keys()])).sort((a, b) =>
    a.localeCompare(b, 'en'),
  );
  return allSlots.map((slot) => {
    const a = mapA.get(slot);
    const b = mapB.get(slot);
    return {
      slot,
      vol1mBpsA: a?.vol1mBps ?? null,
      vol1mBpsB: b?.vol1mBps ?? null,
      spreadBpsA: a?.spreadBps ?? null,
      spreadBpsB: b?.spreadBps ?? null,
      depthTotalBA: a?.depthTotalB ?? null,
      depthTotalBB: b?.depthTotalB ?? null,
      valuePerMinBA: a?.valuePerMinB ?? null,
      valuePerMinBB: b?.valuePerMinB ?? null,
      lhsA: a?.lhs ?? null,
      lhsB: b?.lhs ?? null,
    };
  });
}

export function buildSessionComparisonVerdict(params: {
  symbol: string;
  sessionA: string;
  sessionB: string;
  statsA: SessionSymbolStats;
  statsB: SessionSymbolStats;
  allInBpsA: number | null;
  allInBpsB: number | null;
  notionalVnd: number;
}): string {
  const { symbol, sessionA, sessionB, statsA, statsB, allInBpsA, allInBpsB, notionalVnd } = params;
  const parts: string[] = [];

  if (statsA.volatility1mBps !== null && statsB.volatility1mBps !== null) {
    const diffVol = statsB.volatility1mBps - statsA.volatility1mBps;
    if (Math.abs(diffVol) < 0.4) {
      parts.push(
        `Biến động giá 1 phút (σ) của ${symbol} tương đương giữa hai phiên (~${statsA.volatility1mBps.toFixed(1)} bps).`,
      );
    } else if (diffVol > 0) {
      parts.push(
        `Phiên ${sessionB} biến động mạnh hơn ${sessionA} (+${diffVol.toFixed(1)} bps, từ ${statsA.volatility1mBps.toFixed(1)} lên ${statsB.volatility1mBps.toFixed(1)} bps/phút).`,
      );
    } else {
      parts.push(
        `Phiên ${sessionB} êm hơn ${sessionA} (${diffVol.toFixed(1)} bps, từ ${statsA.volatility1mBps.toFixed(1)} xuống ${statsB.volatility1mBps.toFixed(1)} bps/phút).`,
      );
    }
  }

  if (statsA.medianTotalDepthB !== null && statsB.medianTotalDepthB !== null) {
    const dDepth = statsB.medianTotalDepthB - statsA.medianTotalDepthB;
    const pct =
      statsA.medianTotalDepthB > 0 ? (dDepth / statsA.medianTotalDepthB) * 100 : 0;
    if (Math.abs(pct) >= 8) {
      parts.push(
        dDepth > 0
          ? `Độ sâu sổ 3 mức phiên ${sessionB} dày hơn ${pct.toFixed(0)}% (${statsB.medianTotalDepthB.toFixed(2)} vs ${statsA.medianTotalDepthB.toFixed(2)} tỷ đ).`
          : `Độ sâu sổ 3 mức phiên ${sessionB} mỏng hơn ${Math.abs(pct).toFixed(0)}% (${statsB.medianTotalDepthB.toFixed(2)} vs ${statsA.medianTotalDepthB.toFixed(2)} tỷ đ).`,
      );
    }
  }

  if (allInBpsA !== null && allInBpsB !== null) {
    const dCost = allInBpsB - allInBpsA;
    const dVndM = ((dCost / 1e4) * notionalVnd) / 1e6;
    if (Math.abs(dCost) >= 0.25) {
      parts.push(
        dCost > 0
          ? `Cùng quy mô lệnh, chi phí trọn gói tại phiên ${sessionB} đắt hơn +${dCost.toFixed(2)} bps (+${dVndM.toFixed(2)} triệu đ).`
          : `Cùng quy mô lệnh, chi phí trọn gói tại phiên ${sessionB} tiết kiệm hơn ${Math.abs(dCost).toFixed(2)} bps (${Math.abs(dVndM).toFixed(2)} triệu đ).`,
      );
    } else {
      parts.push('Tổng chi phí thực thi ước tính giữa hai phiên gần như tương đương.');
    }
  }

  return parts.join(' ') || `So sánh vi cấu trúc biến động và thanh khoản của ${symbol} giữa phiên ${sessionA} và ${sessionB}.`;
}
