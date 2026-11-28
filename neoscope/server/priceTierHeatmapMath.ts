import type { SnapRow } from '../src/server/types.js';

export interface PriceTierBin {
  index: number;
  low: number;
  high: number;
  midPrice: number;
  label: string;
  avgBidQty: number;
  avgAskQty: number;
  avgTotalQty: number;
  netBidAskQty: number;
  avgTotalValB: number;
  tradeQty: number;
  tradeValB: number;
  densityScore: number;
  zoneRole: 'POC' | 'SUPPORT' | 'RESISTANCE' | 'NEUTRAL';
}

export interface PriceTierHeatmapResult {
  symbol: string;
  session: string;
  bins: number;
  snapCount: number;
  minPrice: number | null;
  maxPrice: number | null;
  latestMid: number | null;
  latestLastPrice: number | null;
  xSlots: string[];
  midBySlot: (number | null)[];
  yTierLabels: string[];
  yTierMids: number[];
  zTotalQty: (number | null)[][];
  zNetBidAskQty: (number | null)[][];
  zTradeQty: (number | null)[][];
  tiers: PriceTierBin[];
  pocTier: PriceTierBin | null;
  supportZone: PriceTierBin | null;
  resistanceZone: PriceTierBin | null;
  topSupportTiers: PriceTierBin[];
  topResistanceTiers: PriceTierBin[];
}

function getVnSlot15m(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
  }).formatToParts(d);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const hhRaw = Number(map.hour);
  const hh = hhRaw === 24 ? 0 : hhRaw;
  const mm = Number(map.minute);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const floored = Math.floor(mm / 15) * 15;
  return `${String(hh).padStart(2, '0')}:${String(floored).padStart(2, '0')}`;
}

function fmtPriceLabel(p: number): string {
  return Math.round(p).toLocaleString('en-US');
}

function finitePos(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

export function buildPriceTierLiquidityHeatmap(params: {
  symbol: string;
  session: string;
  snaps: SnapRow[];
  bins?: number;
}): PriceTierHeatmapResult {
  const { symbol, session, snaps } = params;
  const bins = Math.max(6, Math.min(32, Math.round(params.bins ?? 16)));

  const symSnaps = snaps
    .filter((s) => s.symbol === symbol)
    .sort((a, b) => a.ts_ms - b.ts_ms);

  if (!symSnaps.length) {
    return {
      symbol,
      session,
      bins,
      snapCount: 0,
      minPrice: null,
      maxPrice: null,
      latestMid: null,
      latestLastPrice: null,
      xSlots: [],
      midBySlot: [],
      yTierLabels: [],
      yTierMids: [],
      zTotalQty: [],
      zNetBidAskQty: [],
      zTradeQty: [],
      tiers: [],
      pocTier: null,
      supportZone: null,
      resistanceZone: null,
      topSupportTiers: [],
      topResistanceTiers: [],
    };
  }

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  let latestMid: number | null = null;
  let latestLastPrice: number | null = null;

  for (const s of symSnaps) {
    if (finitePos(s.mid)) latestMid = s.mid;
    if (finitePos(s.last_price)) latestLastPrice = s.last_price;
    const priceCandidates = [s.bid1, s.bid2, s.bid3, s.ask1, s.ask2, s.ask3, s.last_price];
    for (const p of priceCandidates) {
      if (finitePos(p)) {
        if (p < minPrice) minPrice = p;
        if (p > maxPrice) maxPrice = p;
      }
    }
  }

  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) {
    return {
      symbol,
      session,
      bins,
      snapCount: symSnaps.length,
      minPrice: null,
      maxPrice: null,
      latestMid,
      latestLastPrice,
      xSlots: [],
      midBySlot: [],
      yTierLabels: [],
      yTierMids: [],
      zTotalQty: [],
      zNetBidAskQty: [],
      zTradeQty: [],
      tiers: [],
      pocTier: null,
      supportZone: null,
      resistanceZone: null,
      topSupportTiers: [],
      topResistanceTiers: [],
    };
  }

  if (maxPrice <= minPrice) {
    const pad = Math.max(100, minPrice * 0.01);
    minPrice = Math.max(100, minPrice - pad);
    maxPrice = maxPrice + pad;
  }

  const step = (maxPrice - minPrice) / bins;
  const binIndex = (price: number): number => {
    const raw = Math.floor((price - minPrice) / step);
    return Math.max(0, Math.min(bins - 1, raw));
  };

  const slotSet = new Set<string>();
  const slotSnapCounts = new Map<string, number>();
  const slotMidAcc = new Map<string, { sum: number; count: number }>();

  // Key: `${tierIdx}|${slot}`
  const cellBidQty = new Map<string, number>();
  const cellAskQty = new Map<string, number>();
  const cellTradeQty = new Map<string, number>();

  // Session totals per tier
  const tierBidQtySum = new Array<number>(bins).fill(0);
  const tierAskQtySum = new Array<number>(bins).fill(0);
  const tierBidValSum = new Array<number>(bins).fill(0);
  const tierAskValSum = new Array<number>(bins).fill(0);
  const tierTradeQtySum = new Array<number>(bins).fill(0);
  const tierTradeValSum = new Array<number>(bins).fill(0);

  let validSnapCount = 0;

  for (const s of symSnaps) {
    const slot = getVnSlot15m(s.ts);
    if (!slot) continue;
    slotSet.add(slot);
    validSnapCount += 1;
    slotSnapCounts.set(slot, (slotSnapCounts.get(slot) || 0) + 1);

    if (finitePos(s.mid)) {
      const m = slotMidAcc.get(slot) || { sum: 0, count: 0 };
      m.sum += s.mid;
      m.count += 1;
      slotMidAcc.set(slot, m);
    }

    const bidLevels: [number | null, number | null][] = [
      [s.bid1, s.bidvol1],
      [s.bid2, s.bidvol2],
      [s.bid3, s.bidvol3],
    ];
    for (const [p, v] of bidLevels) {
      if (finitePos(p) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        const ti = binIndex(p);
        const key = `${ti}|${slot}`;
        cellBidQty.set(key, (cellBidQty.get(key) || 0) + v);
        tierBidQtySum[ti] += v;
        tierBidValSum[ti] += p * v;
      }
    }

    const askLevels: [number | null, number | null][] = [
      [s.ask1, s.askvol1],
      [s.ask2, s.askvol2],
      [s.ask3, s.askvol3],
    ];
    for (const [p, v] of askLevels) {
      if (finitePos(p) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        const ti = binIndex(p);
        const key = `${ti}|${slot}`;
        cellAskQty.set(key, (cellAskQty.get(key) || 0) + v);
        tierAskQtySum[ti] += v;
        tierAskValSum[ti] += p * v;
      }
    }

    if (finitePos(s.last_price) && typeof s.d_vol === 'number' && Number.isFinite(s.d_vol) && s.d_vol > 0) {
      const ti = binIndex(s.last_price);
      const key = `${ti}|${slot}`;
      cellTradeQty.set(key, (cellTradeQty.get(key) || 0) + s.d_vol);
      tierTradeQtySum[ti] += s.d_vol;
      tierTradeValSum[ti] += s.last_price * s.d_vol;
    }
  }

  const xSlots = Array.from(slotSet).sort((a, b) => a.localeCompare(b, 'en'));
  const midBySlot = xSlots.map((slot) => {
    const acc = slotMidAcc.get(slot);
    return acc && acc.count > 0 ? acc.sum / acc.count : null;
  });

  const denomSnaps = Math.max(validSnapCount, 1);
  const rawTiers: PriceTierBin[] = [];
  let maxDensityMetric = 0;

  for (let ti = 0; ti < bins; ti++) {
    const low = minPrice + ti * step;
    const high = ti === bins - 1 ? maxPrice : minPrice + (ti + 1) * step;
    const midPrice = (low + high) / 2;
    const avgBidQty = tierBidQtySum[ti] / denomSnaps;
    const avgAskQty = tierAskQtySum[ti] / denomSnaps;
    const avgTotalQty = avgBidQty + avgAskQty;
    const avgTotalValB = (tierBidValSum[ti] + tierAskValSum[ti]) / denomSnaps / 1e9;
    const tradeQty = tierTradeQtySum[ti];
    const tradeValB = tierTradeValSum[ti] / 1e9;

    if (avgTotalQty > maxDensityMetric) maxDensityMetric = avgTotalQty;

    rawTiers.push({
      index: ti,
      low,
      high,
      midPrice,
      label: `${fmtPriceLabel(low)}–${fmtPriceLabel(high)}`,
      avgBidQty,
      avgAskQty,
      avgTotalQty,
      netBidAskQty: avgBidQty - avgAskQty,
      avgTotalValB,
      tradeQty,
      tradeValB,
      densityScore: 0,
      zoneRole: 'NEUTRAL',
    });
  }

  for (const t of rawTiers) {
    t.densityScore = maxDensityMetric > 0 ? (t.avgTotalQty / maxDensityMetric) * 100 : 0;
  }

  // Identify POC, Support (strongest bid density), and Resistance (strongest ask density)
  const nonEmptyTiers = rawTiers.filter((t) => t.avgTotalQty > 0 || t.tradeQty > 0);
  const pocTier =
    nonEmptyTiers.length > 0
      ? [...nonEmptyTiers].sort((a, b) => b.avgTotalQty - a.avgTotalQty || b.tradeQty - a.tradeQty)[0]
      : null;

  const refMid = latestMid ?? latestLastPrice ?? (minPrice + maxPrice) / 2;
  const bidCandidates = rawTiers.filter((t) => t.avgBidQty > 0);
  const belowMidBids = bidCandidates.filter((t) => t.midPrice <= refMid * 1.005);
  const supportPool = belowMidBids.length > 0 ? belowMidBids : bidCandidates;
  const topSupportTiers = [...supportPool]
    .sort((a, b) => b.avgBidQty - a.avgBidQty)
    .slice(0, 3);
  const supportZone = topSupportTiers[0] ?? null;

  const askCandidates = rawTiers.filter((t) => t.avgAskQty > 0);
  const aboveMidAsks = askCandidates.filter((t) => t.midPrice >= refMid * 0.995);
  const resistancePool = aboveMidAsks.length > 0 ? aboveMidAsks : askCandidates;
  const topResistanceTiers = [...resistancePool]
    .sort((a, b) => b.avgAskQty - a.avgAskQty)
    .slice(0, 3);
  const resistanceZone = topResistanceTiers[0] ?? null;

  if (supportZone) supportZone.zoneRole = 'SUPPORT';
  if (resistanceZone && resistanceZone.index !== supportZone?.index) {
    resistanceZone.zoneRole = 'RESISTANCE';
  }
  if (pocTier && pocTier.index !== supportZone?.index && pocTier.index !== resistanceZone?.index) {
    pocTier.zoneRole = 'POC';
  }

  // Build 2D matrices [tierIdx][slotIdx] ordered from lowest price tier to highest price tier
  const zTotalQty: (number | null)[][] = [];
  const zNetBidAskQty: (number | null)[][] = [];
  const zTradeQty: (number | null)[][] = [];

  for (let ti = 0; ti < bins; ti++) {
    const rowTotal: (number | null)[] = [];
    const rowNet: (number | null)[] = [];
    const rowTrade: (number | null)[] = [];

    for (const slot of xSlots) {
      const nSlot = slotSnapCounts.get(slot) || 1;
      const key = `${ti}|${slot}`;
      const bidSum = cellBidQty.get(key) || 0;
      const askSum = cellAskQty.get(key) || 0;
      const trSum = cellTradeQty.get(key) || 0;

      const avgBid = bidSum / nSlot;
      const avgAsk = askSum / nSlot;
      const avgTot = avgBid + avgAsk;

      rowTotal.push(avgTot > 0 ? Math.round(avgTot) : null);
      rowNet.push(avgTot > 0 ? Math.round(avgBid - avgAsk) : null);
      rowTrade.push(trSum > 0 ? Math.round(trSum) : null);
    }

    zTotalQty.push(rowTotal);
    zNetBidAskQty.push(rowNet);
    zTradeQty.push(rowTrade);
  }

  return {
    symbol,
    session,
    bins,
    snapCount: validSnapCount,
    minPrice,
    maxPrice,
    latestMid,
    latestLastPrice,
    xSlots,
    midBySlot,
    yTierLabels: rawTiers.map((t) => t.label),
    yTierMids: rawTiers.map((t) => t.midPrice),
    zTotalQty,
    zNetBidAskQty,
    zTradeQty,
    tiers: rawTiers,
    pocTier,
    supportZone,
    resistanceZone,
    topSupportTiers,
    topResistanceTiers,
  };
}
