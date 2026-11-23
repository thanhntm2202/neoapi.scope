import type { SnapRow } from '../src/server/types.js';

export interface Spread2SigmaBaseline {
  symbol: string;
  group: 'large' | 'thin';
  sessionsUsed: number;
  nSamples10d: number;
  meanSpreadBps: number | null;
  stdSpreadBps: number | null;
  threshold2SigmaBps: number | null;
  targetSessionSamples: number;
  latestSpreadBps: number | null;
  latestZ: number | null;
  maxSpreadBps: number | null;
  maxZ: number | null;
  rawBreachTicks: number;
  episodeCount: number;
  status: 'ALERT' | 'NORMAL' | 'INSUFFICIENT_DATA';
}

export interface Spread2SigmaAlert {
  id: string;
  session_date: string;
  symbol: string;
  group: 'large' | 'thin';
  ts: string;
  ts_ms: number;
  startTs: string;
  endTs: string;
  durationS: number;
  tickCount: number;
  spreadBps: number;
  spreadVnd: number | null;
  bid1: number | null;
  ask1: number | null;
  mid: number | null;
  mean10dBps: number;
  std10dBps: number;
  threshold2SigmaBps: number;
  excessBps: number;
  zScore: number;
  severity: 'CRITICAL' | 'WARNING';
}

export interface Spread2SigmaResult {
  targetSession: string;
  windowSessions: string[];
  sigmaMultiplier: number;
  totalAlerts: number;
  criticalCount: number;
  warningCount: number;
  alertedSymbolsCount: number;
  baselines: Spread2SigmaBaseline[];
  alerts: Spread2SigmaAlert[];
}

function isContinuousEligible(s: SnapRow): boolean {
  if (s.spread_bps === null || !Number.isFinite(s.spread_bps) || s.spread_bps < 0) return false;
  if (s.session && s.session !== 'LO_AM' && s.session !== 'LO_PM') return false;
  return true;
}

export function computeSpread2SigmaAlerts(params: {
  sessionsData: { session: string; snaps: SnapRow[] }[];
  targetSession: string;
  symbols: string[];
  groupMap: Record<string, 'large' | 'thin'>;
  sigmaMultiplier?: number;
  episodeGapMs?: number;
}): Spread2SigmaResult {
  const {
    sessionsData,
    targetSession,
    symbols,
    groupMap,
    sigmaMultiplier = 2.0,
    episodeGapMs = 60_000,
  } = params;

  const ordered = [...sessionsData].sort((a, b) => a.session.localeCompare(b.session));
  const windowSessions = ordered.slice(-10).map((d) => d.session);
  const windowSet = new Set(windowSessions);
  const windowData = ordered.filter((d) => windowSet.has(d.session));

  const targetEntry = windowData.find((d) => d.session === targetSession) || windowData[windowData.length - 1];
  const resolvedTargetSession = targetEntry?.session || targetSession;
  const targetSnaps = targetEntry?.snaps || [];

  const baselines: Spread2SigmaBaseline[] = [];
  const alerts: Spread2SigmaAlert[] = [];

  for (const sym of symbols) {
    const grp = groupMap[sym] || 'large';
    const values10d: number[] = [];
    const sessionsWithData = new Set<string>();

    for (const entry of windowData) {
      for (const s of entry.snaps) {
        if (s.symbol === sym && isContinuousEligible(s)) {
          values10d.push(s.spread_bps as number);
          sessionsWithData.add(entry.session);
        }
      }
    }

    const symTargetSnaps = targetSnaps
      .filter((s) => s.symbol === sym && isContinuousEligible(s))
      .sort((a, b) => a.ts_ms - b.ts_ms);

    if (values10d.length < 2) {
      baselines.push({
        symbol: sym,
        group: grp,
        sessionsUsed: sessionsWithData.size,
        nSamples10d: values10d.length,
        meanSpreadBps: values10d.length === 1 ? values10d[0] : null,
        stdSpreadBps: null,
        threshold2SigmaBps: null,
        targetSessionSamples: symTargetSnaps.length,
        latestSpreadBps: symTargetSnaps.length
          ? (symTargetSnaps[symTargetSnaps.length - 1].spread_bps as number)
          : null,
        latestZ: null,
        maxSpreadBps: null,
        maxZ: null,
        rawBreachTicks: 0,
        episodeCount: 0,
        status: 'INSUFFICIENT_DATA',
      });
      continue;
    }

    const mean = values10d.reduce((acc, v) => acc + v, 0) / values10d.length;
    let sqSum = 0;
    for (const v of values10d) {
      const d = v - mean;
      sqSum += d * d;
    }
    const std = Math.sqrt(sqSum / (values10d.length - 1));
    const threshold = mean + sigmaMultiplier * std;

    let latestSpreadBps: number | null = null;
    let latestZ: number | null = null;
    let maxSpreadBps: number | null = null;
    let maxZ: number | null = null;
    const breachSnaps: SnapRow[] = [];

    for (const s of symTargetSnaps) {
      const sp = s.spread_bps as number;
      const z = std > 1e-9 ? (sp - mean) / std : 0;
      latestSpreadBps = sp;
      latestZ = z;
      if (maxSpreadBps === null || sp > maxSpreadBps) {
        maxSpreadBps = sp;
        maxZ = z;
      }
      if (std > 1e-9 && sp > threshold) {
        breachSnaps.push(s);
      }
    }

    // Group consecutive breach ticks within episodeGapMs into clean alert episodes
    const episodes: SnapRow[][] = [];
    for (const s of breachSnaps) {
      const lastEp = episodes[episodes.length - 1];
      if (!lastEp || s.ts_ms - lastEp[lastEp.length - 1].ts_ms > episodeGapMs) {
        episodes.push([s]);
      } else {
        lastEp.push(s);
      }
    }

    for (let idx = 0; idx < episodes.length; idx++) {
      const ep = episodes[idx];
      let peak = ep[0];
      for (const s of ep) {
        if ((s.spread_bps ?? -Infinity) > (peak.spread_bps ?? -Infinity)) {
          peak = s;
        }
      }
      const peakSpread = peak.spread_bps as number;
      const zScore = (peakSpread - mean) / std;
      const spreadVnd =
        peak.ask1 !== null && peak.bid1 !== null && Number.isFinite(peak.ask1) && Number.isFinite(peak.bid1)
          ? peak.ask1 - peak.bid1
          : null;

      alerts.push({
        id: `${resolvedTargetSession}_${sym}_${peak.ts_ms}_${idx}`,
        session_date: resolvedTargetSession,
        symbol: sym,
        group: grp,
        ts: peak.ts,
        ts_ms: peak.ts_ms,
        startTs: ep[0].ts,
        endTs: ep[ep.length - 1].ts,
        durationS: Math.max(0, Math.round((ep[ep.length - 1].ts_ms - ep[0].ts_ms) / 1000)),
        tickCount: ep.length,
        spreadBps: peakSpread,
        spreadVnd,
        bid1: peak.bid1,
        ask1: peak.ask1,
        mid: peak.mid,
        mean10dBps: mean,
        std10dBps: std,
        threshold2SigmaBps: threshold,
        excessBps: peakSpread - threshold,
        zScore,
        severity: zScore >= 3.0 ? 'CRITICAL' : 'WARNING',
      });
    }

    baselines.push({
      symbol: sym,
      group: grp,
      sessionsUsed: sessionsWithData.size,
      nSamples10d: values10d.length,
      meanSpreadBps: mean,
      stdSpreadBps: std,
      threshold2SigmaBps: threshold,
      targetSessionSamples: symTargetSnaps.length,
      latestSpreadBps,
      latestZ,
      maxSpreadBps,
      maxZ,
      rawBreachTicks: breachSnaps.length,
      episodeCount: episodes.length,
      status: std <= 1e-9 ? 'INSUFFICIENT_DATA' : episodes.length > 0 ? 'ALERT' : 'NORMAL',
    });
  }

  baselines.sort((a, b) => {
    const rank = (st: Spread2SigmaBaseline['status']) => (st === 'ALERT' ? 0 : st === 'NORMAL' ? 1 : 2);
    return rank(a.status) - rank(b.status) || (b.maxZ ?? -Infinity) - (a.maxZ ?? -Infinity);
  });

  alerts.sort((a, b) => b.zScore - a.zScore || b.ts_ms - a.ts_ms);

  const criticalCount = alerts.filter((a) => a.severity === 'CRITICAL').length;
  const warningCount = alerts.filter((a) => a.severity === 'WARNING').length;
  const alertedSymbolsCount = new Set(alerts.map((a) => a.symbol)).size;

  return {
    targetSession: resolvedTargetSession,
    windowSessions,
    sigmaMultiplier,
    totalAlerts: alerts.length,
    criticalCount,
    warningCount,
    alertedSymbolsCount,
    baselines,
    alerts,
  };
}
