import { fmtVnHm, fmtVnHms } from './format';

export const LHS_WINDOW_MS = 5 * 60 * 1000;

export interface LhsNowSample {
  tsMs: number;
  label: string;
  lhs: number;
}

export interface LhsBarLike {
  symbol?: string | null;
  bar_ts?: string | null;
  bar_ts_ms?: number | null;
  lhs?: number | null;
}

export interface Lhs5mChartModel {
  points: LhsNowSample[];
  source: 'LIVE_SSE' | 'BARS_5M' | 'EMPTY';
  latest: number | null;
  first: number | null;
  delta5m: number | null;
  min: number | null;
  max: number | null;
  mean: number | null;
  domain: [number, number];
}

function medianOf(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Append a new `lhsNow` observation and prune samples outside the rolling 5-minute window.
 */
export function appendLhsNowSample(
  prev: readonly LhsNowSample[],
  nextLhs: number | null | undefined,
  tsMs: number = Date.now(),
  windowMs: number = LHS_WINDOW_MS,
  maxPoints = 300,
): LhsNowSample[] {
  if (nextLhs === null || nextLhs === undefined || !Number.isFinite(nextLhs) || !Number.isFinite(tsMs)) {
    return prev.filter((p) => p.tsMs >= tsMs - windowMs);
  }
  const cutoff = tsMs - windowMs;
  const pruned = prev.filter((p) => Number.isFinite(p.tsMs) && p.tsMs >= cutoff && Number.isFinite(p.lhs));
  const label = fmtVnHms(new Date(tsMs).toISOString());
  const entry: LhsNowSample = {
    tsMs,
    label,
    lhs: Number(nextLhs),
  };

  if (pruned.length > 0 && pruned[pruned.length - 1].tsMs === tsMs) {
    const updated = [...pruned.slice(0, -1), entry];
    return updated.length > maxPoints ? updated.slice(updated.length - maxPoints) : updated;
  }

  const next = [...pruned, entry];
  return next.length > maxPoints ? next.slice(next.length - maxPoints) : next;
}

/**
 * Extract cross-sectional median LHS points over the last 5 minutes of 1-minute bars.
 */
export function extractRecentBarsLhs5m(
  barsLhs: readonly LhsBarLike[],
  activeSymbols?: readonly string[],
  windowMs: number = LHS_WINDOW_MS,
): LhsNowSample[] {
  const symSet = activeSymbols && activeSymbols.length > 0
    ? new Set(activeSymbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
    : null;

  const byTs = new Map<number, { iso: string; vals: number[] }>();
  let maxTsMs = -Infinity;

  for (const b of barsLhs) {
    if (b.lhs === null || b.lhs === undefined || !Number.isFinite(Number(b.lhs))) continue;
    const sym = String(b.symbol || '').trim().toUpperCase();
    if (symSet && sym && !symSet.has(sym)) continue;
    const tsMs =
      typeof b.bar_ts_ms === 'number' && Number.isFinite(b.bar_ts_ms)
        ? b.bar_ts_ms
        : b.bar_ts
          ? Date.parse(b.bar_ts)
          : NaN;
    if (!Number.isFinite(tsMs)) continue;
    if (tsMs > maxTsMs) maxTsMs = tsMs;
    const existing = byTs.get(tsMs);
    if (existing) {
      existing.vals.push(Number(b.lhs));
    } else {
      byTs.set(tsMs, {
        iso: b.bar_ts || new Date(tsMs).toISOString(),
        vals: [Number(b.lhs)],
      });
    }
  }

  if (!Number.isFinite(maxTsMs)) return [];
  const cutoff = maxTsMs - windowMs;
  const timestamps = Array.from(byTs.keys())
    .filter((ts) => ts >= cutoff)
    .sort((a, b) => a - b);

  const out: LhsNowSample[] = [];
  for (const tsMs of timestamps) {
    const bucket = byTs.get(tsMs);
    if (!bucket) continue;
    const med = medianOf(bucket.vals);
    if (med === null) continue;
    out.push({
      tsMs,
      label: fmtVnHm(bucket.iso),
      lhs: med,
    });
  }
  return out;
}

/**
 * Build the Recharts view model for the 5-minute `lhsNow` mini LineChart.
 * Uses real-time SSE samples as soon as >= 2 points exist; seeds immediately from
 * the trailing 5-minute 1-min bar median baseline on initial paint.
 */
export function buildLhs5mChartModel(params: {
  liveSamples: readonly LhsNowSample[];
  barsLhs: readonly LhsBarLike[];
  activeSymbols?: readonly string[];
  currentLhsNow?: number | null;
  nowMs?: number;
  windowMs?: number;
}): Lhs5mChartModel {
  const windowMs = params.windowMs ?? LHS_WINDOW_MS;
  const nowMs = params.nowMs ?? Date.now();
  const validLive = params.liveSamples.filter(
    (p) => Number.isFinite(p.tsMs) && p.tsMs >= nowMs - windowMs && Number.isFinite(p.lhs),
  );

  let points: LhsNowSample[] = [];
  let source: Lhs5mChartModel['source'] = 'EMPTY';

  if (validLive.length >= 2) {
    points = validLive;
    source = 'LIVE_SSE';
  } else {
    const barSeed = extractRecentBarsLhs5m(params.barsLhs, params.activeSymbols, windowMs);
    if (barSeed.length >= 2) {
      points = barSeed;
      source = 'BARS_5M';
    } else if (validLive.length === 1) {
      points = validLive;
      source = 'LIVE_SSE';
    } else if (
      params.currentLhsNow !== null &&
      params.currentLhsNow !== undefined &&
      Number.isFinite(params.currentLhsNow)
    ) {
      points = [
        {
          tsMs: nowMs,
          label: fmtVnHms(new Date(nowMs).toISOString()),
          lhs: Number(params.currentLhsNow),
        },
      ];
      source = 'LIVE_SSE';
    }
  }

  if (!points.length) {
    return {
      points: [],
      source: 'EMPTY',
      latest: null,
      first: null,
      delta5m: null,
      min: null,
      max: null,
      mean: null,
      domain: [0, 100],
    };
  }

  const values = points.map((p) => p.lhs);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const first = values[0];
  const latest = values[values.length - 1];
  const delta5m = values.length >= 2 ? latest - first : 0;

  const span = max - min;
  const pad = Math.max(span * 0.25, 1.2);
  const lo = Math.max(0, Math.floor((min - pad) * 10) / 10);
  const hi = Math.min(100, Math.ceil((max + pad) * 10) / 10);

  return {
    points,
    source,
    latest,
    first,
    delta5m,
    min,
    max,
    mean,
    domain: [lo, hi > lo ? hi : Math.min(100, lo + 2)],
  };
}
