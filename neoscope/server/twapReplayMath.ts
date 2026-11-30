import type { SnapRow } from '../src/server/types.ts';
import {
  ladderWalk,
  searchTsRight,
  simulateOrder,
  tradingCostsBps,
} from '../src/server/analytics.ts';

const BPS = 10_000.0;

export interface TwapSliceTrace {
  sliceIndex: number;
  targetTsMs: number;
  matchedTs: string;
  matchedTsMs: number;
  midAtSlice: number;
  targetQty: number;
  effectiveQty: number;
  filledVisible: number;
  filledFlow: number;
  carryOutQty: number;
  vwapSlice: number | null;
  sliceIsVsArrBps: number | null;
}

export interface TwapReplayRow {
  slices: number;
  label: string;
  qtyPerSlice: number;
  intervalS: number;
  idealizedIsBps: number | null;
  idealizedTotalBps: number | null;
  sequentialIsBps: number | null;
  sequentialTotalBps: number | null;
  sequentialVwap: number | null;
  filledFrac: number;
  unfilledShares: number;
  execTimeS: number;
  replenishmentGapBps: number | null;
  feeTaxBps: number;
  flags: string[];
  sliceTrace: TwapSliceTrace[];
}

export interface TwapReplayComparison {
  symbol: string;
  side: 1 | -1;
  qty: number;
  midArrival: number;
  ts0: string;
  ts0Ms: number;
  intervalS: number;
  rho: number;
  horizonS: number;
  rows: TwapReplayRow[];
  bestSequentialSlices: number;
  summaryVerdict: string;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Runs a sequential historical order-book TWAP replay across real curated snapshots
 * starting at t0, stepping t0 + i * intervalS, tracking carried unfilled balance
 * and comparing realized IS against the idealized 100%-replenishment lower bound.
 */
export function runTwapSequentialReplay(params: {
  symbol: string;
  snapsSym: SnapRow[];
  ts0Ms: number;
  side: 1 | -1;
  qty: number;
  rho: number;
  horizonS: number;
  feeRate: number;
  sellTaxRate: number;
  intervalS?: number;
  idealizedRows?: {
    slices: number;
    estIsBps: number | null;
    totalBps: number | null;
  }[];
  sliceCounts?: readonly number[];
}): TwapReplayComparison | null {
  const {
    symbol,
    snapsSym,
    ts0Ms,
    side,
    qty,
    rho,
    horizonS,
    feeRate,
    sellTaxRate,
    intervalS = 30,
    idealizedRows = [],
    sliceCounts = [1, 2, 4, 8, 12],
  } = params;

  if (!snapsSym.length || qty <= 0) return null;
  const idx0 = searchTsRight(snapsSym, ts0Ms) - 1;
  if (idx0 < 0) return null;
  const arrSnap = snapsSym[idx0];
  const midArrival = arrSnap.mid;
  if (!isFiniteNum(midArrival) || midArrival <= 0) return null;

  const cleanIntervalS = Math.max(5, Math.min(180, Math.round(intervalS)));
  const idealMap = new Map<number, { estIsBps: number | null; totalBps: number | null }>();
  for (const r of idealizedRows) {
    idealMap.set(r.slices, { estIsBps: r.estIsBps, totalBps: r.totalBps });
  }

  const rows: TwapReplayRow[] = [];

  for (const rawK of sliceCounts) {
    const k = Math.max(1, Math.round(rawK));
    const ideal = idealMap.get(k);

    if (k === 1) {
      // Single-shot baseline uses simulateOrder directly from t0
      const sim = simulateOrder({
        snapsSym,
        ts0Ms,
        side,
        qty,
        rho,
        horizon_s: horizonS,
        fee_rate: feeRate,
        sell_tax_rate: sellTaxRate,
      });

      const prices = side === -1 ? [arrSnap.bid1, arrSnap.bid2, arrSnap.bid3] : [arrSnap.ask1, arrSnap.ask2, arrSnap.ask3];
      const vols = side === -1 ? [arrSnap.bidvol1, arrSnap.bidvol2, arrSnap.bidvol3] : [arrSnap.askvol1, arrSnap.askvol2, arrSnap.askvol3];
      const lad = ladderWalk(side, qty, prices, vols, midArrival);
      const arrivalNotional = qty * midArrival;
      const feeTaxBps =
        sim.ok && isFiniteNum(sim.fee_vnd) && isFiniteNum(sim.tax_vnd) && arrivalNotional > 0
          ? ((sim.fee_vnd + sim.tax_vnd) / arrivalNotional) * BPS
          : 0;
      const seqIs = sim.ok && isFiniteNum(sim.realized_is_bps) ? sim.realized_is_bps : null;
      const seqTotal = seqIs !== null ? seqIs + feeTaxBps : null;
      const idealIs = ideal?.estIsBps ?? null;
      const gap = seqIs !== null && idealIs !== null ? seqIs - idealIs : null;

      rows.push({
        slices: 1,
        label: '1 lệnh gộp',
        qtyPerSlice: qty,
        intervalS: cleanIntervalS,
        idealizedIsBps: idealIs,
        idealizedTotalBps: ideal?.totalBps ?? null,
        sequentialIsBps: seqIs,
        sequentialTotalBps: seqTotal,
        sequentialVwap: sim.ok && isFiniteNum(sim.vwap_exec) ? sim.vwap_exec : null,
        filledFrac: sim.ok && isFiniteNum(sim.filled_frac) ? sim.filled_frac : 0,
        unfilledShares: sim.ok && isFiniteNum(sim.unfilled_frac) ? Math.round(sim.unfilled_frac * qty) : qty,
        execTimeS: sim.ok && isFiniteNum(sim.exec_time_s) ? sim.exec_time_s : 0,
        replenishmentGapBps: gap,
        feeTaxBps,
        flags: sim.flags || [],
        sliceTrace: [
          {
            sliceIndex: 1,
            targetTsMs: ts0Ms,
            matchedTs: arrSnap.ts,
            matchedTsMs: arrSnap.ts_ms,
            midAtSlice: midArrival,
            targetQty: qty,
            effectiveQty: qty,
            filledVisible: lad.filled_vis,
            filledFlow: Math.max(0, Math.round((sim.filled_frac ?? 0) * qty - lad.filled_vis)),
            carryOutQty: Math.round((sim.unfilled_frac ?? 0) * qty),
            vwapSlice: sim.ok && isFiniteNum(sim.vwap_exec) ? sim.vwap_exec : null,
            sliceIsVsArrBps: seqIs,
          },
        ],
      });
      continue;
    }

    // Sequential multi-slice TWAP across historical snapshots t0, t0+Δt, t0+2Δt...
    const baseSliceQty = Math.floor(qty / k);
    let remainder = qty - baseSliceQty * k;
    let carryQty = 0;
    let totalFilled = 0;
    let totalExecNotional = 0;
    let lastValidMid = midArrival;
    let lastExecTsMs = ts0Ms;
    const flagsSet = new Set<string>();
    const sliceTrace: TwapSliceTrace[] = [];

    // Track consumed book depth if consecutive slices hit the exact same snapshot timestamp
    let prevSnapTsMs: number | null = null;
    let prevConsumedVis = [0, 0, 0];

    for (let i = 0; i < k; i++) {
      const targetQty = baseSliceQty + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
      const effectiveQty = targetQty + carryQty;
      const targetTsMs = ts0Ms + i * cleanIntervalS * 1000;
      const windowEndMs = i < k - 1 ? ts0Ms + (i + 1) * cleanIntervalS * 1000 : targetTsMs + Math.max(horizonS, cleanIntervalS) * 1000;

      const sIdx = Math.max(0, searchTsRight(snapsSym, targetTsMs) - 1);
      const snap = snapsSym[sIdx];
      const snapMid = snap && isFiniteNum(snap.mid) && snap.mid > 0 ? snap.mid : lastValidMid;
      if (snap && isFiniteNum(snap.mid) && snap.mid > 0) {
        lastValidMid = snap.mid;
      }

      const rawPrices = snap
        ? side === -1
          ? [snap.bid1, snap.bid2, snap.bid3]
          : [snap.ask1, snap.ask2, snap.ask3]
        : [null, null, null];
      const rawVols = snap
        ? side === -1
          ? [snap.bidvol1, snap.bidvol2, snap.bidvol3]
          : [snap.askvol1, snap.askvol2, snap.askvol3]
        : [null, null, null];

      // If this slice hits the exact same snapshot as the previous slice (sparse/stale session), subtract already consumed visible depth
      const sameSnapAsPrev = snap && prevSnapTsMs === snap.ts_ms;
      const availVols = rawVols.map((v, lvl) => {
        if (!isFiniteNum(v) || v <= 0) return v;
        if (sameSnapAsPrev) return Math.max(0, v - prevConsumedVis[lvl]);
        return v;
      });
      if (!sameSnapAsPrev) {
        prevConsumedVis = [0, 0, 0];
      }

      // Walk adjusted 3-level visible book
      let sliceFilledVis = 0;
      let sliceNotional = 0;
      let remSlice = effectiveQty;
      for (let lvl = 0; lvl < 3; lvl++) {
        if (remSlice <= 0) break;
        const p = rawPrices[lvl];
        const v = availVols[lvl];
        if (!isFiniteNum(p) || p <= 0 || !isFiniteNum(v) || v <= 0) continue;
        const take = Math.min(remSlice, v);
        sliceNotional += take * p;
        sliceFilledVis += take;
        remSlice -= take;
        prevConsumedVis[lvl] += take;
      }
      if (snap) prevSnapTsMs = snap.ts_ms;
      if (sliceFilledVis > 0 && snap) lastExecTsMs = Math.max(lastExecTsMs, snap.ts_ms);

      // Fill any remainder from subsequent real snapshots within [targetTsMs, windowEndMs] via participation rate
      let sliceFilledFlow = 0;
      if (remSlice > 0) {
        const startIdx = searchTsRight(snapsSym, targetTsMs);
        const endIdx = searchTsRight(snapsSym, windowEndMs);
        for (let j = startIdx; j < endIdx; j++) {
          const row = snapsSym[j];
          if (remSlice <= 0) break;
          if (isFiniteNum(row.mid) && row.mid > 0) lastValidMid = row.mid;
          const cap = isFiniteNum(row.d_vol) && row.d_vol > 0 ? rho * row.d_vol : 0;
          const px = side === -1 ? row.bid1 : row.ask1;
          if (cap <= 0 || !isFiniteNum(px) || px <= 0) continue;
          const take = Math.min(remSlice, cap);
          sliceNotional += take * px;
          sliceFilledFlow += take;
          remSlice -= take;
          lastExecTsMs = Math.max(lastExecTsMs, row.ts_ms);
        }
      }

      carryQty = remSlice;
      const sliceTotalFilled = sliceFilledVis + sliceFilledFlow;
      totalFilled += sliceTotalFilled;
      totalExecNotional += sliceNotional;

      const vwapSlice = sliceTotalFilled > 0 ? sliceNotional / sliceTotalFilled : null;
      const sliceIsVsArrBps =
        vwapSlice !== null ? ((side * (vwapSlice - midArrival)) / midArrival) * BPS : null;

      sliceTrace.push({
        sliceIndex: i + 1,
        targetTsMs,
        matchedTs: snap?.ts || arrSnap.ts,
        matchedTsMs: snap?.ts_ms ?? arrSnap.ts_ms,
        midAtSlice: snapMid,
        targetQty,
        effectiveQty,
        filledVisible: Math.round(sliceFilledVis),
        filledFlow: Math.round(sliceFilledFlow),
        carryOutQty: Math.round(carryQty),
        vwapSlice,
        sliceIsVsArrBps,
      });
    }

    // Mark any residual unfilled quantity at end of replay to terminal mid (matching simulateOrder contract)
    let markNotional = totalExecNotional;
    if (carryQty > 0) {
      markNotional += carryQty * lastValidMid;
      flagsSet.add('UNFILLED_PARTIAL');
    }

    const sequentialVwap = markNotional / qty;
    const sequentialIsBps = ((side * (sequentialVwap - midArrival)) / midArrival) * BPS;
    const arrivalNotional = qty * midArrival;
    const tc = tradingCostsBps(totalExecNotional, side, feeRate, sellTaxRate);
    const feeTaxBps =
      totalExecNotional > 0 && arrivalNotional > 0
        ? ((tc.fee_vnd + tc.tax_vnd) / arrivalNotional) * BPS
        : 0;
    const sequentialTotalBps = sequentialIsBps + feeTaxBps;
    const idealIs = ideal?.estIsBps ?? null;
    const replenishmentGapBps = idealIs !== null ? sequentialIsBps - idealIs : null;
    const execTimeS = Math.max(0, (lastExecTsMs - ts0Ms) / 1000);

    rows.push({
      slices: k,
      label: `Chia ${k} đợt (TWAP)`,
      qtyPerSlice: Math.round(qty / k),
      intervalS: cleanIntervalS,
      idealizedIsBps: idealIs,
      idealizedTotalBps: ideal?.totalBps ?? null,
      sequentialIsBps,
      sequentialTotalBps,
      sequentialVwap,
      filledFrac: totalFilled / qty,
      unfilledShares: Math.round(carryQty),
      execTimeS,
      replenishmentGapBps,
      feeTaxBps,
      flags: Array.from(flagsSet),
      sliceTrace,
    });
  }

  const hasFilledRow = rows.some((r) => r.filledFrac > 0);
  let bestSequentialSlices = rows[0]?.slices ?? 1;
  let bestSeqCost = Infinity;
  for (const r of rows) {
    if (hasFilledRow && r.filledFrac <= 0) continue;
    if (r.sequentialTotalBps !== null && r.sequentialTotalBps < bestSeqCost) {
      bestSeqCost = r.sequentialTotalBps;
      bestSequentialSlices = r.slices;
    }
  }

  const single = rows.find((r) => r.slices === 1);
  const bestRow = rows.find((r) => r.slices === bestSequentialSlices) || rows[0];
  const avgGap =
    rows
      .filter((r) => r.slices > 1 && r.replenishmentGapBps !== null)
      .reduce((acc, r, _, arr) => acc + (r.replenishmentGapBps ?? 0) / arr.length, 0);

  const singleSeqIs = single?.sequentialIsBps ?? 0;
  const bestSeqIs = bestRow?.sequentialIsBps ?? 0;
  const savedSeqBps = singleSeqIs - bestSeqIs;

  const ts0Vn = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    hourCycle: 'h23',
  }).format(new Date(arrSnap.ts_ms));

  const summaryVerdict =
    bestSequentialSlices === 1
      ? `Trên sổ lệnh lịch sử thực tế từ ${ts0Vn} UTC+7, đi 1 lệnh gộp đạt hiệu quả tốt nhất (${bestSeqIs.toFixed(2)} bps IS thực tế) vì chia nhỏ qua các nhịp Δt=${cleanIntervalS}s chịu trôi giá bất lợi (chênh lệch bình quân so với cận dưới hồi 100%: ${avgGap >= 0 ? '+' : ''}${avgGap.toFixed(2)} bps).`
      : `Khớp tuần tự qua sổ lệnh lịch sử từ ${ts0Vn} UTC+7 (Δt=${cleanIntervalS}s) đạt tối ưu tại ${bestSequentialSlices} đợt: tiết kiệm ${savedSeqBps.toFixed(2)} bps IS so với 1 lệnh gộp; chênh lệch trung bình so với cận dưới lý tưởng là ${avgGap >= 0 ? '+' : ''}${avgGap.toFixed(2)} bps.`;

  return {
    symbol,
    side,
    qty,
    midArrival,
    ts0: arrSnap.ts,
    ts0Ms: arrSnap.ts_ms,
    intervalS: cleanIntervalS,
    rho,
    horizonS,
    rows,
    bestSequentialSlices,
    summaryVerdict,
  };
}
