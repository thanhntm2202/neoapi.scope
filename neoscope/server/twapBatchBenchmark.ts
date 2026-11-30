import type { BarRow, NeoScopeSettings, SnapRow } from '../src/server/types.ts';
import {
  buildOrderSlicingComparison,
  buildSigmaFallback,
  buildVolumeProfile,
  computeStaticFeatures,
  foldParamsFor,
} from '../src/server/analytics.ts';
import { runTwapSequentialReplay } from './twapReplayMath.ts';

export interface BatchSamplePoint {
  ts_ms: number;
  ts: string;
  sessionPhase: 'LO_AM' | 'LO_PM';
}

export interface BatchSliceDistributionRow {
  group: 'ALL' | 'large' | 'thin';
  slices: number;
  label: string;
  nSamples: number;
  medianIdealizedIsBps: number | null;
  medianSequentialIsBps: number | null;
  medianGapBps: number | null;
  p10GapBps: number | null;
  p90GapBps: number | null;
  medianDeltaVsSingleBps: number | null;
  unfilledRatePct: number;
  meanUnfilledPct: number;
  backfireRatePct: number | null;
}

export interface BatchPhaseComparisonRow {
  group: 'large' | 'thin';
  sessionPhase: 'LO_AM' | 'LO_PM';
  slices: number;
  nSamples: number;
  medianGapBps: number | null;
  p90GapBps: number | null;
  unfilledRatePct: number;
  backfireRatePct: number | null;
}

export interface BatchSymbolSummaryRow {
  symbol: string;
  group: 'large' | 'thin';
  nSamples: number;
  bestMedianSlices: number;
  medianGap4Bps: number | null;
  p90Gap4Bps: number | null;
  medianGap8Bps: number | null;
  p90Gap8Bps: number | null;
  unfilledRate8Pct: number;
  backfireRate8Pct: number | null;
}

export interface TwapBatchBenchmarkResult {
  sessionDate: string;
  side: 1 | -1;
  notionalVnd: number;
  intervalS: number;
  sampleCountTarget: number;
  totalSamplePointsEvaluated: number;
  rho: number;
  horizonS: number;
  replenishmentRate: number;
  riskAversion: number;
  sliceCounts: number[];
  durationMs: number;
  overallRows: BatchSliceDistributionRow[];
  largeRows: BatchSliceDistributionRow[];
  thinRows: BatchSliceDistributionRow[];
  phaseComparison: BatchPhaseComparisonRow[];
  bySymbol: BatchSymbolSummaryRow[];
  conclusion: {
    headline: string;
    whenCounterproductive: string[];
    vn30Takeaway: string;
    thinTakeaway: string;
  };
}

interface RawObservation {
  symbol: string;
  group: 'large' | 'thin';
  sessionPhase: 'LO_AM' | 'LO_PM';
  ts0Ms: number;
  slices: number;
  idealizedIsBps: number | null;
  sequentialIsBps: number | null;
  sequentialTotalBps: number | null;
  singleTotalBps: number | null;
  replenishmentGapBps: number | null;
  filledFrac: number;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function quantileSorted(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const clamped = Math.max(0, Math.min(1, q));
  const pos = (sorted.length - 1) * clamped;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function computeStats(values: number[]): {
  median: number | null;
  p10: number | null;
  p90: number | null;
} {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return {
    median: quantileSorted(sorted, 0.5),
    p10: quantileSorted(sorted, 0.1),
    p90: quantileSorted(sorted, 0.9),
  };
}

/**
 * Evenly samples 30–50 timestamps across LO_AM and LO_PM valid order-book snapshots.
 */
export function sampleEvenSessionTimestamps(
  snapsSym: SnapRow[],
  targetCount = 36,
): BatchSamplePoint[] {
  const cleanTarget = Math.max(30, Math.min(50, Math.round(targetCount)));
  const amSnaps: SnapRow[] = [];
  const pmSnaps: SnapRow[] = [];

  for (const s of snapsSym) {
    if (
      !isFiniteNum(s.mid) ||
      s.mid <= 0 ||
      !isFiniteNum(s.bid1) ||
      !isFiniteNum(s.ask1) ||
      s.bid1 <= 0 ||
      s.ask1 <= 0
    ) {
      continue;
    }
    if (s.session === 'LO_AM') amSnaps.push(s);
    else if (s.session === 'LO_PM') pmSnaps.push(s);
  }

  const totalAvail = amSnaps.length + pmSnaps.length;
  if (totalAvail === 0) return [];

  const pickEven = (arr: SnapRow[], count: number, phase: 'LO_AM' | 'LO_PM'): BatchSamplePoint[] => {
    if (!arr.length || count <= 0) return [];
    const n = Math.min(arr.length, count);
    const out: BatchSamplePoint[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < n; i++) {
      const idx = Math.min(arr.length - 1, Math.floor(((i + 0.5) * arr.length) / n));
      const row = arr[idx];
      if (seen.has(row.ts_ms)) continue;
      seen.add(row.ts_ms);
      out.push({ ts_ms: row.ts_ms, ts: row.ts, sessionPhase: phase });
    }
    return out;
  };

  if (amSnaps.length > 0 && pmSnaps.length > 0) {
    const amShare = Math.round((cleanTarget * amSnaps.length) / totalAvail);
    const amQuota = Math.max(1, Math.min(amSnaps.length, amShare));
    const pmQuota = Math.max(1, Math.min(pmSnaps.length, cleanTarget - amQuota));
    const points = [
      ...pickEven(amSnaps, amQuota, 'LO_AM'),
      ...pickEven(pmSnaps, pmQuota, 'LO_PM'),
    ];
    return points.sort((a, b) => a.ts_ms - b.ts_ms);
  }

  if (amSnaps.length > 0) return pickEven(amSnaps, cleanTarget, 'LO_AM');
  return pickEven(pmSnaps, cleanTarget, 'LO_PM');
}

function summarizeGroupSlice(
  obs: RawObservation[],
  group: 'ALL' | 'large' | 'thin',
  slices: number,
): BatchSliceDistributionRow {
  const idealVals: number[] = [];
  const seqVals: number[] = [];
  const gapVals: number[] = [];
  const deltaVsSingleVals: number[] = [];
  let unfilledCount = 0;
  let sumUnfilledFrac = 0;
  let backfireCount = 0;
  let backfireTotal = 0;

  for (const o of obs) {
    if (isFiniteNum(o.idealizedIsBps)) idealVals.push(o.idealizedIsBps);
    if (isFiniteNum(o.sequentialIsBps)) seqVals.push(o.sequentialIsBps);
    if (isFiniteNum(o.replenishmentGapBps)) gapVals.push(o.replenishmentGapBps);
    if (o.filledFrac < 0.999) unfilledCount += 1;
    sumUnfilledFrac += Math.max(0, 1 - o.filledFrac);

    if (slices > 1 && isFiniteNum(o.sequentialTotalBps) && isFiniteNum(o.singleTotalBps)) {
      const d = o.sequentialTotalBps - o.singleTotalBps;
      deltaVsSingleVals.push(d);
      backfireTotal += 1;
      if (d > 0.05) backfireCount += 1;
    }
  }

  const idealStats = computeStats(idealVals);
  const seqStats = computeStats(seqVals);
  const gapStats = computeStats(gapVals);
  const deltaStats = computeStats(deltaVsSingleVals);
  const n = obs.length;

  return {
    group,
    slices,
    label: slices === 1 ? '1 lệnh gộp' : `TWAP ${slices} đợt`,
    nSamples: n,
    medianIdealizedIsBps: idealStats.median,
    medianSequentialIsBps: seqStats.median,
    medianGapBps: gapStats.median,
    p10GapBps: gapStats.p10,
    p90GapBps: gapStats.p90,
    medianDeltaVsSingleBps: slices === 1 ? 0 : deltaStats.median,
    unfilledRatePct: n > 0 ? (unfilledCount / n) * 100 : 0,
    meanUnfilledPct: n > 0 ? (sumUnfilledFrac / n) * 100 : 0,
    backfireRatePct: slices > 1 && backfireTotal > 0 ? (backfireCount / backfireTotal) * 100 : null,
  };
}

export function runTwapBatchBenchmark(params: {
  sessionDate: string;
  settings: NeoScopeSettings;
  symbols: string[];
  groupOf: (sym: string) => 'large' | 'thin';
  snapsAll: SnapRow[];
  barsAll: BarRow[];
  foldParams: Record<string, any>[];
  testDates?: string[];
  side: 1 | -1;
  notionalVnd: number;
  intervalS?: number;
  sampleCount?: number;
  rho?: number;
  feeRate?: number;
  replenishmentRate?: number;
  riskAversion?: number;
  sliceCounts?: readonly number[];
}): TwapBatchBenchmarkResult {
  const tStart = Date.now();
  const {
    sessionDate,
    settings,
    symbols,
    groupOf,
    snapsAll,
    barsAll,
    foldParams,
    testDates = [],
    side,
    notionalVnd,
    intervalS = 30,
    sampleCount = 36,
    rho = settings.execution.participation_rate,
    feeRate = settings.execution.fee_rate,
    replenishmentRate = 1.0,
    riskAversion = 0.0,
    sliceCounts = [1, 2, 4, 8, 12],
  } = params;

  const cleanIntervalS = Math.max(5, Math.min(180, Math.round(intervalS)));
  const cleanSampleTarget = Math.max(30, Math.min(50, Math.round(sampleCount)));
  const cleanSlices = [...sliceCounts].map((k) => Math.max(1, Math.round(k)));

  const snapsBySym = new Map<string, SnapRow[]>();
  for (const s of snapsAll) {
    const arr = snapsBySym.get(s.symbol);
    if (arr) arr.push(s);
    else snapsBySym.set(s.symbol, [s]);
  }

  const barsBySym = new Map<string, BarRow[]>();
  for (const b of barsAll) {
    const arr = barsBySym.get(b.symbol);
    if (arr) arr.push(b);
    else barsBySym.set(b.symbol, [b]);
  }

  const sigmaByGroupBucket = buildSigmaFallback(barsAll);
  const volumeProfile = buildVolumeProfile(barsAll);
  const { rows: foldRows } = foldParamsFor(foldParams, sessionDate, testDates);
  const allObs: RawObservation[] = [];
  let totalSamplePointsEvaluated = 0;
  const symbolBestSliceVotes = new Map<string, Map<number, number>>();

  for (const sym of symbols) {
    const snapsSym = snapsBySym.get(sym) || [];
    if (!snapsSym.length) continue;

    const grp = groupOf(sym);
    const fpRow = foldRows.find((r) => r.group === grp) || foldRows[0] || null;
    const hasFoldModel = Boolean(fpRow);
    const kappa = fpRow ? Number(fpRow.kappa_bps_per_s) : 0;
    const yRisk = fpRow ? Number(fpRow.y_cov) : 1.0;

    const barsSym = barsBySym.get(sym) || [];
    const samplePoints = sampleEvenSessionTimestamps(snapsSym, cleanSampleTarget);
    if (!samplePoints.length) continue;

    const votes = new Map<number, number>();
    symbolBestSliceVotes.set(sym, votes);

    for (const pt of samplePoints) {
      // Estimate qty from snapshot mid first, then compute static features matching /api/execution/estimate
      const roughFeat = computeStaticFeatures(pt.ts_ms, side, 100, snapsSym, barsSym, settings);
      if (!roughFeat) continue;
      const qty = Math.max(100, Math.round(notionalVnd / roughFeat.mid_arr / 100) * 100);
      const feat = computeStaticFeatures(pt.ts_ms, side, qty, snapsSym, barsSym, settings);
      if (!feat) continue;

      const vRate = volumeProfile.lookup(sym, grp, feat.bucket);
      const sigma = feat.sigma_trail ?? sigmaByGroupBucket.get(`${grp}|${feat.bucket}`) ?? null;

      const slicing = buildOrderSlicingComparison({
        mid: feat.mid_arr,
        side,
        qty,
        prices: feat.prices,
        vols: feat.vols,
        hs_bps: feat.hs_bps,
        obi_now: feat.obi_now,
        v_rate: vRate,
        sigma,
        kappa,
        y_risk: yRisk,
        settings,
        hasFoldModel,
        sliceCounts: cleanSlices,
        feeRateOverride: feeRate,
        participationRateOverride: rho,
        replenishmentRate,
        riskAversion,
        sliceIntervalS: cleanIntervalS,
      });

      const replay = runTwapSequentialReplay({
        symbol: sym,
        snapsSym,
        ts0Ms: pt.ts_ms,
        side,
        qty,
        rho,
        horizonS: settings.execution.horizon_s,
        feeRate,
        sellTaxRate: settings.execution.sell_tax_rate,
        intervalS: cleanIntervalS,
        idealizedRows: slicing.rows,
        sliceCounts: cleanSlices,
      });
      if (!replay) continue;

      totalSamplePointsEvaluated += 1;
      votes.set(replay.bestSequentialSlices, (votes.get(replay.bestSequentialSlices) || 0) + 1);

      const singleRow = replay.rows.find((r) => r.slices === 1);
      const singleTotalBps = singleRow?.sequentialTotalBps ?? null;

      for (const r of replay.rows) {
        allObs.push({
          symbol: sym,
          group: grp,
          sessionPhase: pt.sessionPhase,
          ts0Ms: pt.ts_ms,
          slices: r.slices,
          idealizedIsBps: r.idealizedIsBps,
          sequentialIsBps: r.sequentialIsBps,
          sequentialTotalBps: r.sequentialTotalBps,
          singleTotalBps,
          replenishmentGapBps: r.replenishmentGapBps,
          filledFrac: r.filledFrac,
        });
      }
    }
  }

  const overallRows = cleanSlices.map((k) =>
    summarizeGroupSlice(
      allObs.filter((o) => o.slices === k),
      'ALL',
      k,
    ),
  );
  const largeRows = cleanSlices.map((k) =>
    summarizeGroupSlice(
      allObs.filter((o) => o.group === 'large' && o.slices === k),
      'large',
      k,
    ),
  );
  const thinRows = cleanSlices.map((k) =>
    summarizeGroupSlice(
      allObs.filter((o) => o.group === 'thin' && o.slices === k),
      'thin',
      k,
    ),
  );

  const phaseComparison: BatchPhaseComparisonRow[] = [];
  for (const grp of ['large', 'thin'] as const) {
    for (const phase of ['LO_AM', 'LO_PM'] as const) {
      for (const k of cleanSlices.filter((s) => s > 1)) {
        const sub = allObs.filter(
          (o) => o.group === grp && o.sessionPhase === phase && o.slices === k,
        );
        const sRow = summarizeGroupSlice(sub, grp, k);
        phaseComparison.push({
          group: grp,
          sessionPhase: phase,
          slices: k,
          nSamples: sRow.nSamples,
          medianGapBps: sRow.medianGapBps,
          p90GapBps: sRow.p90GapBps,
          unfilledRatePct: sRow.unfilledRatePct,
          backfireRatePct: sRow.backfireRatePct,
        });
      }
    }
  }

  const bySymbol: BatchSymbolSummaryRow[] = [];
  for (const sym of symbols) {
    const symObs = allObs.filter((o) => o.symbol === sym);
    if (!symObs.length) continue;
    const grp = groupOf(sym);
    const r4 = summarizeGroupSlice(symObs.filter((o) => o.slices === 4), grp, 4);
    const r8 = summarizeGroupSlice(symObs.filter((o) => o.slices === 8), grp, 8);
    const r1 = summarizeGroupSlice(symObs.filter((o) => o.slices === 1), grp, 1);

    const votes = symbolBestSliceVotes.get(sym) || new Map<number, number>();
    let bestMedianSlices = 1;
    let bestVotes = -1;
    for (const [k, cnt] of votes.entries()) {
      if (cnt > bestVotes) {
        bestVotes = cnt;
        bestMedianSlices = k;
      }
    }

    bySymbol.push({
      symbol: sym,
      group: grp,
      nSamples: r1.nSamples,
      bestMedianSlices,
      medianGap4Bps: r4.medianGapBps,
      p90Gap4Bps: r4.p90GapBps,
      medianGap8Bps: r8.medianGapBps,
      p90Gap8Bps: r8.p90GapBps,
      unfilledRate8Pct: r8.unfilledRatePct,
      backfireRate8Pct: r8.backfireRatePct,
    });
  }

  // Build quantitative conclusion answering "Khi nào chia nhỏ lệnh trên HOSE bị phản tác dụng?"
  const large8 = largeRows.find((r) => r.slices === 8) || largeRows[largeRows.length - 1];
  const thin8 = thinRows.find((r) => r.slices === 8) || thinRows[thinRows.length - 1];
  const thin12 = thinRows.find((r) => r.slices === 12) || thin8;
  const large4 = largeRows.find((r) => r.slices === 4) || large8;

  const fmtSigned = (v: number | null | undefined, digits = 2) =>
    v !== null && v !== undefined && Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(digits)} bps` : '—';

  const vn30Takeaway = large8
    ? `VN30 lớn (n=${large8.nSamples} điểm): tại 4 đợt chênh lệch hồi sổ trung vị ${fmtSigned(large4?.medianGapBps)} (p90: ${fmtSigned(large4?.p90GapBps)}), tại 8 đợt là ${fmtSigned(large8.medianGapBps)} (p90: ${fmtSigned(large8.p90GapBps)}); tỷ lệ phản tác dụng (đắt hơn 1 lệnh gộp) = ${large8.backfireRatePct?.toFixed(1) ?? '—'}%, chưa khớp hết = ${large8.unfilledRatePct.toFixed(1)}%.`
    : 'Chưa đủ mẫu VN30.';

  const thinTakeaway = thin8
    ? `Midcap mỏng (n=${thin8.nSamples} điểm): tại 8 đợt, chênh lệch hồi sổ trung vị ${fmtSigned(thin8.medianGapBps)} (p90: ${fmtSigned(thin8.p90GapBps)}), tỷ lệ chưa khớp hết = ${thin8.unfilledRatePct.toFixed(1)}%, tỷ lệ chia nhỏ bị phản tác dụng = ${thin8.backfireRatePct?.toFixed(1) ?? '—'}% (tại 12 đợt: p90 = ${fmtSigned(thin12?.p90GapBps)}, chưa khớp = ${thin12?.unfilledRatePct.toFixed(1) ?? '—'}%).`
    : 'Chưa đủ mẫu Midcap mỏng.';

  const thinAm8 = phaseComparison.find((p) => p.group === 'thin' && p.sessionPhase === 'LO_AM' && p.slices === 8);
  const thinPm8 = phaseComparison.find((p) => p.group === 'thin' && p.sessionPhase === 'LO_PM' && p.slices === 8);

  const conditions: string[] = [];
  if (thin8 && large8 && (thin8.medianGapBps ?? 0) > (large8.medianGapBps ?? 0)) {
    conditions.push(
      `Khi sổ lệnh mỏng (Midcap) không hồi 100% giữa các nhịp Δt=${cleanIntervalS}s: gap hồi sổ trung vị tăng lên ${fmtSigned(thin8.medianGapBps)} (p90 ${fmtSigned(thin8.p90GapBps)}) so với ${fmtSigned(large8.medianGapBps)} ở VN30.`,
    );
  } else if (thin8) {
    conditions.push(
      `Khi chia quá dày (${thin12?.slices ?? 8} đợt) với độ trễ Δt=${cleanIntervalS}s trên sổ thật: phần dư dồn lại tạo đuôi p90 gap ${fmtSigned(thin12?.p90GapBps ?? thin8.p90GapBps)} và ${thin8.unfilledRatePct.toFixed(1)}% lượt không khớp hết.`,
    );
  }
  if (large4 && (large4.backfireRatePct ?? 0) >= 35) {
    conditions.push(
      `Khi 1 lệnh gộp đã khớp gọn trong 3 mức giá hiển thị (VN30 / cỡ lệnh nhỏ): chia nhỏ làm kéo dài thời gian phơi nhiễm trôi giá bất lợi, khiến ${large4.backfireRatePct?.toFixed(1)}% trường hợp TWAP 4 đợt đắt hơn sweep 1 lần.`,
    );
  } else {
    conditions.push(
      `Khi OBI nghiêng bất lợi hoặc cỡ lệnh nhỏ đã vừa DOM 3 mức: chờ qua các nhịp Δt=${cleanIntervalS}s chịu rủi ro giá chạy trước (adverse drift) thay vì tiết kiệm trượt giá.`,
    );
  }
  if (thinAm8 && thinPm8) {
    const worsePhase =
      (thinPm8.p90GapBps ?? 0) >= (thinAm8.p90GapBps ?? 0) ? 'LO_PM (chiều)' : 'LO_AM (sáng)';
    conditions.push(
      `Theo khung giờ HOSE: pha ${worsePhase} trên nhóm mỏng có đuôi bất lợi cao hơn (LO_AM p90=${fmtSigned(thinAm8.p90GapBps)} vs LO_PM p90=${fmtSigned(thinPm8.p90GapBps)}).`,
    );
  }

  const headline =
    thin8 && (thin8.backfireRatePct ?? 0) > 50
      ? `Trên ${totalSamplePointsEvaluated} điểm mẫu toàn phiên ${sessionDate}: chia nhỏ 8 đợt phản tác dụng ở ${thin8.backfireRatePct?.toFixed(1)}% lượt trên Midcap mỏng (p90 gap ${fmtSigned(thin8.p90GapBps)}), trong khi VN30 chỉ phản tác dụng ${large8?.backfireRatePct?.toFixed(1) ?? '—'}%.`
      : `Batch Benchmark ${totalSamplePointsEvaluated} điểm mẫu (${sessionDate} · Δt=${cleanIntervalS}s): chênh lệch hồi sổ thực tế vs lý tưởng đạt trung vị ${fmtSigned(overallRows.find((r) => r.slices === 8)?.medianGapBps)} (p90 ${fmtSigned(overallRows.find((r) => r.slices === 8)?.p90GapBps)}) tại 8 đợt.`;

  return {
    sessionDate,
    side,
    notionalVnd,
    intervalS: cleanIntervalS,
    sampleCountTarget: cleanSampleTarget,
    totalSamplePointsEvaluated,
    rho,
    horizonS: settings.execution.horizon_s,
    replenishmentRate,
    riskAversion,
    sliceCounts: cleanSlices,
    durationMs: Date.now() - tStart,
    overallRows,
    largeRows,
    thinRows,
    phaseComparison,
    bySymbol,
    conclusion: {
      headline,
      whenCounterproductive: conditions,
      vn30Takeaway,
      thinTakeaway,
    },
  };
}
