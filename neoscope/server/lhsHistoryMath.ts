export interface LhsBarInput {
  symbol?: string;
  bar_ts_ms?: number;
  session_date?: string;
  group?: string;
  lhs?: number | null;
  r_tightness?: number | null;
  r_depth?: number | null;
  r_immediacy?: number | null;
  r_stability?: number | null;
  r_balance?: number | null;
}

export interface LhsSessionPoint {
  session: string;
  lhsClose: number | null;
  lhsMean: number | null;
  lhsMedian: number | null;
  lhsP25: number | null;
  lhsP75: number | null;
  lhsMin: number | null;
  lhsMax: number | null;
  watchlistMedian: number | null;
  deltaVsWatchlist: number | null;
  barsCount: number;
  components: {
    tightness: number | null;
    depth: number | null;
    immediacy: number | null;
    stability: number | null;
    balance: number | null;
  };
}

export type LhsTrendLabel = 'Cải thiện' | 'Ổn định' | 'Suy yếu' | 'Thiếu dữ liệu';

export interface SymbolLhsHistoryResult {
  symbol: string;
  group: string;
  limit: number;
  sessionsEvaluated: number;
  validSessions: number;
  series: LhsSessionPoint[];
  summary: {
    latestLhs: number | null;
    latestSession: string | null;
    firstLhs: number | null;
    firstSession: string | null;
    deltaPts: number | null;
    avgCloseLhs: number | null;
    avgMeanLhs: number | null;
    slopePerSession: number | null;
    trendLabel: LhsTrendLabel;
    bestSession: { session: string; lhs: number } | null;
    weakestSession: { session: string; lhs: number } | null;
    driverComponent: {
      key: 'tightness' | 'depth' | 'immediacy' | 'stability' | 'balance';
      label: string;
      deltaPctPts: number;
    } | null;
  };
}

function quantileSorted(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function meanOf(arr: number[]): number | null {
  if (!arr.length) return null;
  let sum = 0;
  for (const x of arr) sum += x;
  return sum / arr.length;
}

const COMP_NAME_MAP: Record<
  'tightness' | 'depth' | 'immediacy' | 'stability' | 'balance',
  string
> = {
  tightness: 'Độ chặt spread',
  depth: 'Độ sâu 3 mức',
  immediacy: 'Tức thời (ILLIQ)',
  stability: 'Ổn định spread',
  balance: 'Cân bằng OBI',
};

export function buildSymbolLhsHistory(params: {
  symbol: string;
  sessions: string[];
  barsLhs: readonly LhsBarInput[];
  watchlistSymbols?: string[];
  limit?: number;
}): SymbolLhsHistoryResult {
  const symbol = params.symbol.trim().toUpperCase();
  const limit = Math.max(1, Math.min(30, Math.round(params.limit ?? 10)));
  const orderedSessions = Array.from(new Set(params.sessions))
    .sort((a, b) => a.localeCompare(b, 'en'))
    .slice(-limit);

  const wlSet =
    params.watchlistSymbols && params.watchlistSymbols.length > 0
      ? new Set(params.watchlistSymbols.map((s) => s.trim().toUpperCase()))
      : null;

  let group = 'large';
  const symBySess = new Map<string, LhsBarInput[]>();
  const wlLastBySess = new Map<string, Map<string, { ts: number; lhs: number }>>();

  for (const row of params.barsLhs) {
    const sess = row.session_date;
    if (!sess || !orderedSessions.includes(sess)) continue;
    const lhsVal = row.lhs;
    if (lhsVal === null || lhsVal === undefined || !Number.isFinite(lhsVal)) continue;

    const rowSym = String(row.symbol || '').toUpperCase();
    if (rowSym === symbol) {
      if (row.group) group = String(row.group);
      const list = symBySess.get(sess) || [];
      list.push(row);
      symBySess.set(sess, list);
    }

    if (!wlSet || wlSet.has(rowSym)) {
      let bySym = wlLastBySess.get(sess);
      if (!bySym) {
        bySym = new Map();
        wlLastBySess.set(sess, bySym);
      }
      const prev = bySym.get(rowSym);
      const tsMs = Number(row.bar_ts_ms ?? 0);
      if (!prev || tsMs >= prev.ts) {
        bySym.set(rowSym, { ts: tsMs, lhs: Number(lhsVal) });
      }
    }
  }

  const series: LhsSessionPoint[] = orderedSessions.map((sess) => {
    const rows = (symBySess.get(sess) || []).sort(
      (a, b) => Number(a.bar_ts_ms ?? 0) - Number(b.bar_ts_ms ?? 0),
    );
    const vals = rows.map((r) => Number(r.lhs));
    const sortedVals = [...vals].sort((a, b) => a - b);

    const lhsClose = vals.length > 0 ? vals[vals.length - 1] : null;
    const lhsMean = meanOf(vals);
    const lhsMedian = quantileSorted(sortedVals, 0.5);
    const lhsP25 = quantileSorted(sortedVals, 0.25);
    const lhsP75 = quantileSorted(sortedVals, 0.75);
    const lhsMin = sortedVals.length > 0 ? sortedVals[0] : null;
    const lhsMax = sortedVals.length > 0 ? sortedVals[sortedVals.length - 1] : null;

    const wlMap = wlLastBySess.get(sess);
    const wlSorted = wlMap
      ? Array.from(wlMap.values())
          .map((v) => v.lhs)
          .sort((a, b) => a - b)
      : [];
    const watchlistMedian = quantileSorted(wlSorted, 0.5);
    const deltaVsWatchlist =
      lhsClose !== null && watchlistMedian !== null ? lhsClose - watchlistMedian : null;

    const compMean = (field: keyof LhsBarInput) => {
      const xs: number[] = [];
      for (const r of rows) {
        const v = r[field];
        if (typeof v === 'number' && Number.isFinite(v)) xs.push(v * 100);
      }
      return meanOf(xs);
    };

    return {
      session: sess,
      lhsClose,
      lhsMean,
      lhsMedian,
      lhsP25,
      lhsP75,
      lhsMin,
      lhsMax,
      watchlistMedian,
      deltaVsWatchlist,
      barsCount: vals.length,
      components: {
        tightness: compMean('r_tightness'),
        depth: compMean('r_depth'),
        immediacy: compMean('r_immediacy'),
        stability: compMean('r_stability'),
        balance: compMean('r_balance'),
      },
    };
  });

  const validPoints = series.filter((p) => p.lhsClose !== null) as (LhsSessionPoint & {
    lhsClose: number;
  })[];

  const latest = validPoints.length > 0 ? validPoints[validPoints.length - 1] : null;
  const first = validPoints.length > 0 ? validPoints[0] : null;
  const deltaPts =
    latest && first && validPoints.length >= 2 ? latest.lhsClose - first.lhsClose : null;

  const avgCloseLhs = meanOf(validPoints.map((p) => p.lhsClose));
  const avgMeanLhs = meanOf(
    validPoints.map((p) => p.lhsMean).filter((x): x is number => x !== null),
  );

  // Ordinary least squares slope across valid sessions
  let slopePerSession: number | null = null;
  if (validPoints.length >= 2) {
    const n = validPoints.length;
    const meanX = (n - 1) / 2;
    const meanY = validPoints.reduce((acc, p) => acc + p.lhsClose, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      const dx = i - meanX;
      num += dx * (validPoints[i].lhsClose - meanY);
      den += dx * dx;
    }
    slopePerSession = den > 0 ? num / den : 0;
  }

  let trendLabel: LhsTrendLabel = 'Thiếu dữ liệu';
  if (validPoints.length >= 2 && slopePerSession !== null && deltaPts !== null) {
    if (slopePerSession >= 0.45 || (slopePerSession > 0.15 && deltaPts >= 3)) {
      trendLabel = 'Cải thiện';
    } else if (slopePerSession <= -0.45 || (slopePerSession < -0.15 && deltaPts <= -3)) {
      trendLabel = 'Suy yếu';
    } else {
      trendLabel = 'Ổn định';
    }
  } else if (validPoints.length === 1) {
    trendLabel = 'Ổn định';
  }

  let bestSession: { session: string; lhs: number } | null = null;
  let weakestSession: { session: string; lhs: number } | null = null;
  for (const p of validPoints) {
    if (!bestSession || p.lhsClose > bestSession.lhs) {
      bestSession = { session: p.session, lhs: p.lhsClose };
    }
    if (!weakestSession || p.lhsClose < weakestSession.lhs) {
      weakestSession = { session: p.session, lhs: p.lhsClose };
    }
  }

  let driverComponent: SymbolLhsHistoryResult['summary']['driverComponent'] = null;
  if (first && latest && validPoints.length >= 2) {
    const keys: ('tightness' | 'depth' | 'immediacy' | 'stability' | 'balance')[] = [
      'tightness',
      'depth',
      'immediacy',
      'stability',
      'balance',
    ];
    let bestDiff = 0;
    let bestKey: (typeof keys)[number] | null = null;
    for (const k of keys) {
      const a = first.components[k];
      const b = latest.components[k];
      if (a !== null && b !== null) {
        const diff = b - a;
        if (bestKey === null || Math.abs(diff) > Math.abs(bestDiff)) {
          bestDiff = diff;
          bestKey = k;
        }
      }
    }
    if (bestKey !== null) {
      driverComponent = {
        key: bestKey,
        label: COMP_NAME_MAP[bestKey],
        deltaPctPts: bestDiff,
      };
    }
  }

  return {
    symbol,
    group,
    limit,
    sessionsEvaluated: orderedSessions.length,
    validSessions: validPoints.length,
    series,
    summary: {
      latestLhs: latest ? latest.lhsClose : null,
      latestSession: latest ? latest.session : null,
      firstLhs: first ? first.lhsClose : null,
      firstSession: first ? first.session : null,
      deltaPts,
      avgCloseLhs,
      avgMeanLhs,
      slopePerSession,
      trendLabel,
      bestSession,
      weakestSession,
      driverComponent,
    },
  };
}
