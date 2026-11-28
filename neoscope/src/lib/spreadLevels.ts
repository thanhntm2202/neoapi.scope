export interface ThreeLevelBookInput {
  bid1?: number | null;
  bid2?: number | null;
  bid3?: number | null;
  ask1?: number | null;
  ask2?: number | null;
  ask3?: number | null;
  mid?: number | null;
}

export interface ThreeLevelSpreadMetrics {
  midRef: number | null;
  spreadL1Bps: number | null;
  spreadL2Bps: number | null;
  spreadL3Bps: number | null;
  spreadStepBps: number | null;
  tierGapL1L2Bps: number | null;
  tierGapL2L3Bps: number | null;
  halfSpreadL1Bps: number | null;
  halfSpreadL3Bps: number | null;
}

export interface SpreadCostClassification {
  code: 'TIGHT' | 'MODERATE' | 'WIDE_SLIPPAGE' | 'NO_BOOK';
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'muted';
}

function posNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function computeThreeLevelSpreads(input: ThreeLevelBookInput): ThreeLevelSpreadMetrics {
  const b1 = posNum(input.bid1);
  const a1 = posNum(input.ask1);
  const b2 = posNum(input.bid2);
  const a2 = posNum(input.ask2);
  const b3 = posNum(input.bid3);
  const a3 = posNum(input.ask3);

  const validL1 = b1 !== null && a1 !== null && b1 < a1;
  const rawMid = posNum(input.mid);
  const midRef =
    validL1 ? (rawMid !== null ? rawMid : (b1! + a1!) / 2) : rawMid;

  if (midRef === null || midRef <= 0) {
    return {
      midRef: null,
      spreadL1Bps: null,
      spreadL2Bps: null,
      spreadL3Bps: null,
      spreadStepBps: null,
      tierGapL1L2Bps: null,
      tierGapL2L3Bps: null,
      halfSpreadL1Bps: null,
      halfSpreadL3Bps: null,
    };
  }

  const spreadL1Bps = validL1 ? ((a1! - b1!) / midRef) * 10_000 : null;
  const spreadL2Bps =
    b2 !== null && a2 !== null && b2 < a2 ? ((a2 - b2) / midRef) * 10_000 : null;
  const spreadL3Bps =
    b3 !== null && a3 !== null && b3 < a3 ? ((a3 - b3) / midRef) * 10_000 : null;

  const spreadStepBps =
    spreadL3Bps !== null && spreadL1Bps !== null ? spreadL3Bps - spreadL1Bps : null;
  const tierGapL1L2Bps =
    spreadL2Bps !== null && spreadL1Bps !== null ? spreadL2Bps - spreadL1Bps : null;
  const tierGapL2L3Bps =
    spreadL3Bps !== null && spreadL2Bps !== null ? spreadL3Bps - spreadL2Bps : null;

  return {
    midRef,
    spreadL1Bps,
    spreadL2Bps,
    spreadL3Bps,
    spreadStepBps,
    tierGapL1L2Bps,
    tierGapL2L3Bps,
    halfSpreadL1Bps: spreadL1Bps !== null ? spreadL1Bps / 2 : null,
    halfSpreadL3Bps: spreadL3Bps !== null ? spreadL3Bps / 2 : null,
  };
}

export function classifySpreadCostTier(metrics: {
  spreadL1Bps?: number | null;
  spreadL3Bps?: number | null;
  spreadStepBps?: number | null;
}): SpreadCostClassification {
  const l1 = metrics.spreadL1Bps;
  const l3 = metrics.spreadL3Bps;
  if (l1 === null || l1 === undefined || !Number.isFinite(l1)) {
    return { code: 'NO_BOOK', label: 'Chưa mở sổ', tone: 'muted' };
  }
  const refBps = l3 !== null && l3 !== undefined && Number.isFinite(l3) ? l3 : l1;
  if (l1 <= 15 && refBps <= 35) {
    return { code: 'TIGHT', label: 'Khớp mượt (Thấp)', tone: 'good' };
  }
  if (l1 <= 30 && refBps <= 65) {
    return { code: 'MODERATE', label: 'Trung bình', tone: 'warn' };
  }
  return { code: 'WIDE_SLIPPAGE', label: 'Trượt giá cao', tone: 'bad' };
}
