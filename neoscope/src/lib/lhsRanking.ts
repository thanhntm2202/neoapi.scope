import { fmtVnHm } from './format';

export interface LhsRankBarInput {
  symbol?: string;
  group?: string;
  lhs?: number | null;
  bar_ts?: string;
  bar_ts_ms?: number;
}

export interface LhsRankRow {
  symbol: string;
  group: string;
  lhs: number;
  bar_ts: string;
  bar_ts_ms: number;
}

export interface LhsCrossSectionResult {
  rows: LhsRankRow[];
  latestBarMs: number | null;
  latestBarTime: string;
  isCrossSectionAligned: boolean;
}

function resolveBarMs(b: LhsRankBarInput): number {
  if (typeof b.bar_ts_ms === 'number' && Number.isFinite(b.bar_ts_ms)) {
    return b.bar_ts_ms;
  }
  if (typeof b.bar_ts === 'string' && b.bar_ts) {
    const parsed = Date.parse(b.bar_ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

/**
 * Computes the horizontal LHS ranking cross-section for OverviewPage.
 * - Prefers the exact latest bar timestamp (`maxMs`) when it covers all active symbols.
 * - Falls back to each symbol's latest valid bar when `maxMs` is a partial live minute,
 *   preventing the ranking chart from collapsing to 1 bar during asynchronous live ticks.
 */
export function computeRankCrossSection(
  barsLhs: readonly LhsRankBarInput[] | null | undefined,
  watchlist: readonly { symbol?: string }[] | null | undefined,
): LhsCrossSectionResult {
  const valid = (barsLhs || [])
    .map((b): LhsRankRow | null => {
      const sym = typeof b?.symbol === 'string' ? b.symbol.trim() : '';
      const lhs = b?.lhs;
      const ms = resolveBarMs(b);
      if (!sym || lhs === null || lhs === undefined || !Number.isFinite(lhs) || !Number.isFinite(ms)) {
        return null;
      }
      return {
        symbol: sym,
        group: b.group === 'thin' ? 'thin' : 'large',
        lhs: Number(lhs),
        bar_ts: typeof b.bar_ts === 'string' && b.bar_ts ? b.bar_ts : new Date(ms).toISOString(),
        bar_ts_ms: ms,
      };
    })
    .filter((r): r is LhsRankRow => r !== null);

  const wlSet = new Set(
    (watchlist || [])
      .map((w) => (typeof w?.symbol === 'string' ? w.symbol.trim() : ''))
      .filter(Boolean),
  );
  const filtered = wlSet.size > 0 ? valid.filter((r) => wlSet.has(r.symbol)) : valid;
  if (!filtered.length) {
    return {
      rows: [],
      latestBarMs: null,
      latestBarTime: '',
      isCrossSectionAligned: true,
    };
  }

  let maxMs = -Infinity;
  let maxIso = '';
  const latestBySym = new Map<string, LhsRankRow>();

  for (const row of filtered) {
    if (row.bar_ts_ms > maxMs) {
      maxMs = row.bar_ts_ms;
      maxIso = row.bar_ts;
    }
    const prev = latestBySym.get(row.symbol);
    if (!prev || row.bar_ts_ms >= prev.bar_ts_ms) {
      latestBySym.set(row.symbol, row);
    }
  }

  const atMaxMs = filtered.filter((r) => r.bar_ts_ms === maxMs);
  const isAligned = atMaxMs.length >= latestBySym.size;
  const chosen = (isAligned ? atMaxMs : Array.from(latestBySym.values())).sort(
    (a, b) => a.lhs - b.lhs || a.symbol.localeCompare(b.symbol),
  );

  return {
    rows: chosen,
    latestBarMs: maxMs,
    latestBarTime: fmtVnHm(maxIso),
    isCrossSectionAligned: isAligned,
  };
}
