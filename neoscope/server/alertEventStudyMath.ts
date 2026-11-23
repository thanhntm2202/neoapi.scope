import type { AlertRow, SnapRow } from '../src/server/types.js';

export const EVENT_STUDY_OFFSETS_S = [-300, -180, -60, -30, 0, 30, 60, 180, 300, 600] as const;

export interface EventStudyPoint {
  offsetS: number;
  label: string;
  n: number;
  meanSpreadDeltaBps: number | null;
  medianSpreadDeltaBps: number | null;
  meanDepthPct: number | null;
  medianDepthPct: number | null;
  meanAbsMoveBps: number | null;
}

export interface AlertEventStudyResult {
  alertType: string;
  nAlertsTotal: number;
  nAlertsMatched: number;
  points: EventStudyPoint[];
  summary: {
    peakSpreadDeltaBps: number | null;
    troughDepthPct: number | null;
    post5mSpreadDeltaBps: number | null;
    post5mDepthPct: number | null;
    post5mAbsMoveBps: number | null;
    verdict: string;
  };
}

function isFinitePos(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function mean(vals: number[]): number | null {
  if (!vals.length) return null;
  let sum = 0;
  for (const v of vals) sum += v;
  return sum / vals.length;
}

function median(vals: number[]): number | null {
  if (!vals.length) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[m - 1] + sorted[m]) / 2 : sorted[m];
}

function findNearestSnap(snaps: SnapRow[], targetMs: number, maxDiffMs = 30_000): SnapRow | null {
  if (!snaps.length) return null;
  let lo = 0;
  let hi = snaps.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = snaps[mid].ts_ms;
    if (t === targetMs) return snaps[mid];
    if (t < targetMs) lo = mid + 1;
    else hi = mid - 1;
  }
  const candA = lo < snaps.length ? snaps[lo] : null;
  const candB = hi >= 0 ? snaps[hi] : null;
  let best: SnapRow | null = null;
  let bestDiff = Infinity;
  for (const c of [candA, candB]) {
    if (!c) continue;
    const d = Math.abs(c.ts_ms - targetMs);
    if (d < bestDiff) {
      bestDiff = d;
      best = c;
    }
  }
  return best && bestDiff <= maxDiffMs ? best : null;
}

function totalDepthVnd(s: SnapRow): number | null {
  const b = isFiniteNum(s.depth_bid_vnd) ? s.depth_bid_vnd : 0;
  const a = isFiniteNum(s.depth_ask_vnd) ? s.depth_ask_vnd : 0;
  if (!isFiniteNum(s.depth_bid_vnd) && !isFiniteNum(s.depth_ask_vnd)) return null;
  const tot = b + a;
  return tot > 0 ? tot : null;
}

function formatOffsetLabel(offsetS: number): string {
  if (offsetS === 0) return 't0';
  const sign = offsetS > 0 ? '+' : '-';
  const abs = Math.abs(offsetS);
  if (abs >= 60 && abs % 60 === 0) return `${sign}${abs / 60}m`;
  return `${sign}${abs}s`;
}

export function computeAlertEventStudy(params: {
  alerts: AlertRow[];
  snapsBySession: Map<string, SnapRow[]>;
  alertType?: string;
  offsetsS?: readonly number[];
}): AlertEventStudyResult {
  const { alerts, snapsBySession, alertType = 'ALL', offsetsS = EVENT_STUDY_OFFSETS_S } = params;
  const normalizedType = alertType.toUpperCase();
  const targetAlerts =
    normalizedType === 'ALL'
      ? alerts
      : alerts.filter((a) => String(a.type || '').toUpperCase() === normalizedType);

  // Index snapshots per (session_date|symbol) sorted by ts_ms
  const symSnapsMap = new Map<string, SnapRow[]>();
  for (const [sess, rows] of snapsBySession.entries()) {
    const bySym = new Map<string, SnapRow[]>();
    for (const r of rows) {
      let arr = bySym.get(r.symbol);
      if (!arr) {
        arr = [];
        bySym.set(r.symbol, arr);
      }
      arr.push(r);
    }
    for (const [sym, arr] of bySym.entries()) {
      arr.sort((a, b) => a.ts_ms - b.ts_ms);
      symSnapsMap.set(`${sess}|${sym}`, arr);
    }
  }

  const spreadDeltasByOffset = new Map<number, number[]>();
  const depthPctsByOffset = new Map<number, number[]>();
  const absMovesByOffset = new Map<number, number[]>();
  for (const off of offsetsS) {
    spreadDeltasByOffset.set(off, []);
    depthPctsByOffset.set(off, []);
    absMovesByOffset.set(off, []);
  }

  let matchedCount = 0;

  for (const alert of targetAlerts) {
    const snaps = symSnapsMap.get(`${alert.session_date}|${alert.symbol}`);
    if (!snaps || !snaps.length) continue;

    const snapT0 = findNearestSnap(snaps, alert.ts_ms);
    if (!snapT0 || !isFinitePos(snapT0.mid)) continue;

    // Pre-event baseline from [-300s, -180s, -60s]
    const preSpreads: number[] = [];
    const preDepths: number[] = [];
    for (const preOff of [-300, -180, -60]) {
      const s = findNearestSnap(snaps, alert.ts_ms + preOff * 1000);
      if (!s) continue;
      if (isFiniteNum(s.spread_bps)) preSpreads.push(s.spread_bps);
      const dep = totalDepthVnd(s);
      if (dep !== null) preDepths.push(dep);
    }

    const baseSpread = mean(preSpreads);
    const baseDepth = mean(preDepths);
    if (baseSpread === null && baseDepth === null) continue;

    matchedCount += 1;
    const mid0 = snapT0.mid;

    for (const off of offsetsS) {
      const s = findNearestSnap(snaps, alert.ts_ms + off * 1000);
      if (!s) continue;

      if (baseSpread !== null && isFiniteNum(s.spread_bps)) {
        spreadDeltasByOffset.get(off)!.push(s.spread_bps - baseSpread);
      }
      if (baseDepth !== null && baseDepth > 0) {
        const dep = totalDepthVnd(s);
        if (dep !== null) {
          depthPctsByOffset.get(off)!.push((dep / baseDepth) * 100);
        }
      }
      if (isFinitePos(s.mid)) {
        const moveBps = Math.abs(Math.log(s.mid / mid0)) * 10_000;
        if (Number.isFinite(moveBps)) {
          absMovesByOffset.get(off)!.push(moveBps);
        }
      }
    }
  }

  const points: EventStudyPoint[] = offsetsS.map((off) => {
    const spArr = spreadDeltasByOffset.get(off)!;
    const dpArr = depthPctsByOffset.get(off)!;
    const mvArr = absMovesByOffset.get(off)!;
    return {
      offsetS: off,
      label: formatOffsetLabel(off),
      n: Math.max(spArr.length, dpArr.length, mvArr.length),
      meanSpreadDeltaBps: mean(spArr),
      medianSpreadDeltaBps: median(spArr),
      meanDepthPct: mean(dpArr),
      medianDepthPct: median(dpArr),
      meanAbsMoveBps: mean(mvArr),
    };
  });

  const eventWindowPts = points.filter((p) => p.offsetS >= -30 && p.offsetS <= 60);
  const spreadVals = eventWindowPts
    .map((p) => p.meanSpreadDeltaBps)
    .filter((v): v is number => v !== null);
  const depthVals = eventWindowPts
    .map((p) => p.meanDepthPct)
    .filter((v): v is number => v !== null);

  const peakSpreadDeltaBps = spreadVals.length ? Math.max(...spreadVals) : null;
  const troughDepthPct = depthVals.length ? Math.min(...depthVals) : null;
  const pt5m = points.find((p) => p.offsetS === 300) || null;

  let verdict = 'Chưa đủ quan sát quanh cửa sổ sự kiện [-5m, +10m] để kết luận.';
  if (matchedCount > 0) {
    const spStr =
      peakSpreadDeltaBps !== null
        ? `Spread giãn đỉnh ${peakSpreadDeltaBps >= 0 ? '+' : ''}${peakSpreadDeltaBps.toFixed(1)} bps quanh t0`
        : 'Spread biến động nhẹ';
    const dpStr =
      troughDepthPct !== null
        ? `độ sâu sổ lệnh chạm đáy ${troughDepthPct.toFixed(0)}% so với nền trước cảnh báo`
        : '';
    const recStr =
      pt5m?.meanDepthPct !== null && pt5m?.meanDepthPct !== undefined
        ? `và hồi phục về ${pt5m.meanDepthPct.toFixed(0)}% sau +5 phút`
        : '';
    verdict = `Trên ${matchedCount} cảnh báo đối chiếu được chuỗi snapshot (không cần nhãn ground-truth): ${spStr}${dpStr ? `, ${dpStr}` : ''}${recStr ? ` ${recStr}` : ''}.`;
  }

  return {
    alertType: normalizedType,
    nAlertsTotal: targetAlerts.length,
    nAlertsMatched: matchedCount,
    points,
    summary: {
      peakSpreadDeltaBps,
      troughDepthPct,
      post5mSpreadDeltaBps: pt5m?.meanSpreadDeltaBps ?? null,
      post5mDepthPct: pt5m?.meanDepthPct ?? null,
      post5mAbsMoveBps: pt5m?.meanAbsMoveBps ?? null,
      verdict,
    },
  };
}
