import { roomRiskBand, type RoomRiskBand } from '../src/lib/foreignFlow.ts';

export interface ForeignSnapLike {
  ts?: string | null;
  ts_ms?: number | null;
  symbol?: string | null;
  group?: string | null;
  mid?: number | null;
  d_val?: number | null;
  d_f_net_val?: number | null;
  f_remain?: number | null;
  f_room?: number | null;
}

export interface ForeignSessionPoint {
  session: string;
  remainShares: number | null;
  totalRoomShares: number | null;
  remainPct: number | null;
  remainValueVnd: number | null;
  dailyRoomDeltaPctPts: number | null;
  roomDeltaMa10PctPts: number | null;
  foreignNetVnd: number | null;
  netFlowMa10Vnd: number | null;
  absNetFlowMa10Vnd: number | null;
  sessionTurnoverVnd: number;
  foreignSharePct: number | null;
}

export interface ForeignWatchlistLeaderRow {
  symbol: string;
  group: string;
  latestRemainShares: number | null;
  latestRoomShares: number | null;
  remainPct: number | null;
  remainValueVnd: number | null;
  riskBand: RoomRiskBand;
  roomDelta10sPctPts: number | null;
  cumNetVnd10s: number | null;
  netFlowMa10Vnd: number | null;
  consecutiveBuyStreak: number;
  consecutiveSellStreak: number;
}

export interface ForeignContractProbe {
  provider: string;
  sessionsChecked: number;
  totalSnapshots: number;
  roomFieldCoveragePct: number;
  outOfBoundsRoomCount: number;
  softOvershootCount?: number;
  roomContractStatus: 'CONFIRMED' | 'PARTIAL' | 'MISSING';
  flowFieldCoveragePct: number;
  flowContractStatus: 'CONFIRMED' | 'LOCKED_SSI' | 'MISSING';
  explanation: string;
}

export interface ForeignMultiSessionResult {
  symbol: string;
  provider: string;
  limit: number;
  sessionsEvaluated: number;
  series: ForeignSessionPoint[];
  summary: {
    latestRemainShares: number | null;
    latestRoomShares: number | null;
    latestRemainPct: number | null;
    latestRemainValueVnd: number | null;
    roomDelta10sPctPts: number | null;
    avgDailyRoomDecayPctPts: number | null;
    estSessionsToCritical5Pct: number | null;
    estSessionsToZero: number | null;
    cumNetVnd10s: number | null;
    netFlowMa10Vnd: number | null;
    absNetFlowMa10Vnd: number | null;
    latestNetVnd: number | null;
    latestVsAbsMa10Ratio: number | null;
    consecutiveBuyStreak: number;
    consecutiveSellStreak: number;
    riskBand: RoomRiskBand;
  };
  leaderboard: ForeignWatchlistLeaderRow[];
  contractProbe: ForeignContractProbe;
}

export function probeForeignContractSemantics(
  snapsBySession: { session: string; snaps: readonly ForeignSnapLike[] }[],
  provider: string,
): ForeignContractProbe {
  let totalSnapshots = 0;
  let roomValidCount = 0;
  let outOfBoundsRoomCount = 0;
  let softOvershootCount = 0;
  let flowValidCount = 0;

  for (const { snaps } of snapsBySession) {
    for (const s of snaps) {
      totalSnapshots += 1;
      const rem = s.f_remain;
      const tot = s.f_room;
      if (
        typeof rem === 'number' &&
        typeof tot === 'number' &&
        Number.isFinite(rem) &&
        Number.isFinite(tot) &&
        tot > 0
      ) {
        roomValidCount += 1;
        if (rem < 0 || rem > tot * 1.01) {
          outOfBoundsRoomCount += 1;
        } else if (rem > tot) {
          softOvershootCount += 1;
        }
      }
      if (typeof s.d_f_net_val === 'number' && Number.isFinite(s.d_f_net_val)) {
        flowValidCount += 1;
      }
    }
  }

  const roomFieldCoveragePct = totalSnapshots > 0 ? (roomValidCount / totalSnapshots) * 100 : 0;
  const flowFieldCoveragePct = totalSnapshots > 0 ? (flowValidCount / totalSnapshots) * 100 : 0;
  const roomContractStatus: ForeignContractProbe['roomContractStatus'] =
    roomFieldCoveragePct >= 80 && outOfBoundsRoomCount === 0
      ? 'CONFIRMED'
      : roomValidCount > 0
        ? 'PARTIAL'
        : 'MISSING';

  const isSsi = provider === 'SSI';
  const flowContractStatus: ForeignContractProbe['flowContractStatus'] = isSsi
    ? 'LOCKED_SSI'
    : flowValidCount > 0
      ? 'CONFIRMED'
      : 'MISSING';

  const overshootNote =
    softOvershootCount > 0
      ? ` (${softOvershootCount} tick nhiễu nhẹ ≤1% vượt f_room)`
      : '';
  const explanation = isSsi
    ? `Room ngoại phủ ${roomFieldCoveragePct.toFixed(1)}% snapshot (${outOfBoundsRoomCount} lỗi cấu trúc${overshootNote}) → ĐÃ XÁC NHẬN. Trường buy/sell SSI giữ trạng thái LOCKED_SSI để không suy diễn sai giữa cumulative và per-event.`
    : `Room ngoại phủ ${roomFieldCoveragePct.toFixed(1)}% snapshot (${outOfBoundsRoomCount} lỗi cấu trúc${overshootNote}); dòng tiền ròng d_f_net_val phủ ${flowFieldCoveragePct.toFixed(1)}% bản ghi.`;

  return {
    provider,
    sessionsChecked: snapsBySession.length,
    totalSnapshots,
    roomFieldCoveragePct,
    outOfBoundsRoomCount,
    softOvershootCount,
    roomContractStatus,
    flowFieldCoveragePct,
    flowContractStatus,
    explanation,
  };
}

export function buildForeignMultiSessionHistory(params: {
  symbol: string;
  sessionsData: { session: string; snaps: readonly ForeignSnapLike[] }[];
  watchlistSymbols?: string[];
  provider: string;
  limit?: number;
}): ForeignMultiSessionResult {
  const symbol = params.symbol.trim().toUpperCase();
  const limit = Math.max(1, Math.min(30, Math.round(params.limit ?? 10)));
  const ordered = [...params.sessionsData]
    .sort((a, b) => a.session.localeCompare(b.session, 'en'))
    .slice(-limit);

  const isSsi = params.provider === 'SSI';
  const symbolSet = new Set<string>(
    (params.watchlistSymbols || []).map((s) => s.trim().toUpperCase()).filter(Boolean),
  );
  if (!symbolSet.has(symbol)) symbolSet.add(symbol);

  // Per session -> per symbol aggregates
  type SymAgg = {
    group: string;
    latestTs: number;
    remainShares: number | null;
    totalRoomShares: number | null;
    mid: number | null;
    turnoverVnd: number;
    foreignNetVnd: number;
    hasFlow: boolean;
  };
  const perSessionSym = new Map<string, Map<string, SymAgg>>();

  for (const { session, snaps } of ordered) {
    const symMap = new Map<string, SymAgg>();
    for (const s of snaps) {
      const sym = String(s.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      if (params.watchlistSymbols?.length && !symbolSet.has(sym)) continue;
      symbolSet.add(sym);

      let agg = symMap.get(sym);
      if (!agg) {
        agg = {
          group: String(s.group || 'large'),
          latestTs: -Infinity,
          remainShares: null,
          totalRoomShares: null,
          mid: null,
          turnoverVnd: 0,
          foreignNetVnd: 0,
          hasFlow: false,
        };
        symMap.set(sym, agg);
      }

      const tsMs = typeof s.ts_ms === 'number' && Number.isFinite(s.ts_ms) ? s.ts_ms : 0;
      if (tsMs >= agg.latestTs) {
        agg.latestTs = tsMs;
        if (s.group) agg.group = String(s.group);
        if (
          typeof s.f_remain === 'number' &&
          typeof s.f_room === 'number' &&
          Number.isFinite(s.f_remain) &&
          Number.isFinite(s.f_room) &&
          s.f_room > 0
        ) {
          agg.remainShares = s.f_remain;
          agg.totalRoomShares = s.f_room;
        }
        if (typeof s.mid === 'number' && Number.isFinite(s.mid) && s.mid > 0) {
          agg.mid = s.mid;
        }
      }

      if (typeof s.d_val === 'number' && Number.isFinite(s.d_val) && s.d_val > 0) {
        agg.turnoverVnd += s.d_val;
      }
      if (!isSsi && typeof s.d_f_net_val === 'number' && Number.isFinite(s.d_f_net_val)) {
        agg.foreignNetVnd += s.d_f_net_val;
        agg.hasFlow = true;
      }
    }
    perSessionSym.set(session, symMap);
  }

  // Selected symbol 10-session timeline + rolling moving averages (up to 10 sessions)
  const series: ForeignSessionPoint[] = [];
  let prevPct: number | null = null;
  const rollingNets: number[] = [];
  const rollingAbsNets: number[] = [];
  const rollingRoomDeltas: number[] = [];

  for (const { session } of ordered) {
    const agg = perSessionSym.get(session)?.get(symbol);
    const remainShares = agg?.remainShares ?? null;
    const totalRoomShares = agg?.totalRoomShares ?? null;
    const remainPct =
      remainShares !== null && totalRoomShares !== null && totalRoomShares > 0
        ? (remainShares / totalRoomShares) * 100
        : null;
    const remainValueVnd =
      remainShares !== null && agg?.mid != null ? remainShares * agg.mid : null;
    const dailyRoomDeltaPctPts =
      remainPct !== null && prevPct !== null ? remainPct - prevPct : null;
    if (remainPct !== null) prevPct = remainPct;

    if (dailyRoomDeltaPctPts !== null && Number.isFinite(dailyRoomDeltaPctPts)) {
      rollingRoomDeltas.push(dailyRoomDeltaPctPts);
      if (rollingRoomDeltas.length > 10) rollingRoomDeltas.shift();
    }
    const roomDeltaMa10PctPts =
      rollingRoomDeltas.length > 0
        ? rollingRoomDeltas.reduce((a, b) => a + b, 0) / rollingRoomDeltas.length
        : null;

    const foreignNetVnd = !isSsi && agg?.hasFlow ? agg.foreignNetVnd : null;
    if (foreignNetVnd !== null && Number.isFinite(foreignNetVnd)) {
      rollingNets.push(foreignNetVnd);
      rollingAbsNets.push(Math.abs(foreignNetVnd));
      if (rollingNets.length > 10) rollingNets.shift();
      if (rollingAbsNets.length > 10) rollingAbsNets.shift();
    }
    const netFlowMa10Vnd =
      !isSsi && rollingNets.length > 0
        ? rollingNets.reduce((a, b) => a + b, 0) / rollingNets.length
        : null;
    const absNetFlowMa10Vnd =
      !isSsi && rollingAbsNets.length > 0
        ? rollingAbsNets.reduce((a, b) => a + b, 0) / rollingAbsNets.length
        : null;

    const sessionTurnoverVnd = agg?.turnoverVnd ?? 0;
    const foreignSharePct =
      foreignNetVnd !== null && sessionTurnoverVnd > 0
        ? (Math.abs(foreignNetVnd) / sessionTurnoverVnd) * 100
        : null;

    series.push({
      session,
      remainShares,
      totalRoomShares,
      remainPct,
      remainValueVnd,
      dailyRoomDeltaPctPts,
      roomDeltaMa10PctPts,
      foreignNetVnd,
      netFlowMa10Vnd,
      absNetFlowMa10Vnd,
      sessionTurnoverVnd,
      foreignSharePct,
    });
  }

  // Watchlist leaderboard
  const leaderboard: ForeignWatchlistLeaderRow[] = [];
  const allTargetSyms =
    params.watchlistSymbols && params.watchlistSymbols.length > 0
      ? params.watchlistSymbols.map((s) => s.trim().toUpperCase())
      : Array.from(symbolSet).sort();

  for (const sym of allTargetSyms) {
    let group = 'large';
    let firstPct: number | null = null;
    let latestPct: number | null = null;
    let latestRemainShares: number | null = null;
    let latestRoomShares: number | null = null;
    let latestRemainValueVnd: number | null = null;
    let cumNet = 0;
    let anyFlow = false;
    const sessionNets: number[] = [];

    for (const { session } of ordered) {
      const agg = perSessionSym.get(session)?.get(sym);
      if (!agg) continue;
      group = agg.group;
      if (agg.remainShares !== null && agg.totalRoomShares !== null && agg.totalRoomShares > 0) {
        const pct = (agg.remainShares / agg.totalRoomShares) * 100;
        if (firstPct === null) firstPct = pct;
        latestPct = pct;
        latestRemainShares = agg.remainShares;
        latestRoomShares = agg.totalRoomShares;
        latestRemainValueVnd = agg.mid !== null ? agg.remainShares * agg.mid : null;
      }
      if (!isSsi && agg.hasFlow) {
        cumNet += agg.foreignNetVnd;
        anyFlow = true;
        sessionNets.push(agg.foreignNetVnd);
      }
    }

    let consecutiveBuyStreak = 0;
    let consecutiveSellStreak = 0;
    for (let i = sessionNets.length - 1; i >= 0; i--) {
      if (sessionNets[i] > 0) {
        if (consecutiveSellStreak > 0) break;
        consecutiveBuyStreak += 1;
      } else if (sessionNets[i] < 0) {
        if (consecutiveBuyStreak > 0) break;
        consecutiveSellStreak += 1;
      } else {
        break;
      }
    }

    leaderboard.push({
      symbol: sym,
      group,
      latestRemainShares,
      latestRoomShares,
      remainPct: latestPct,
      remainValueVnd: latestRemainValueVnd,
      riskBand: roomRiskBand(latestPct),
      roomDelta10sPctPts: latestPct !== null && firstPct !== null ? latestPct - firstPct : null,
      cumNetVnd10s: !isSsi && anyFlow ? cumNet : null,
      netFlowMa10Vnd: !isSsi && anyFlow && sessionNets.length > 0 ? cumNet / sessionNets.length : null,
      consecutiveBuyStreak,
      consecutiveSellStreak,
    });
  }

  leaderboard.sort((a, b) => (a.remainPct ?? 999) - (b.remainPct ?? 999));

  const symLeader = leaderboard.find((l) => l.symbol === symbol);
  const contractProbe = probeForeignContractSemantics(ordered, params.provider);

  const validPointsWithRoom = series.filter((pt) => pt.remainPct !== null);
  let avgDailyRoomDecayPctPts: number | null = null;
  if (validPointsWithRoom.length >= 2) {
    const firstPt = validPointsWithRoom[0];
    const lastPt = validPointsWithRoom[validPointsWithRoom.length - 1];
    avgDailyRoomDecayPctPts =
      ((firstPt.remainPct as number) - (lastPt.remainPct as number)) / (validPointsWithRoom.length - 1);
  }
  const latestRemainPct = symLeader?.remainPct ?? null;
  const estSessionsToCritical5Pct =
    avgDailyRoomDecayPctPts !== null &&
    avgDailyRoomDecayPctPts > 0.02 &&
    latestRemainPct !== null &&
    latestRemainPct > 5
      ? (latestRemainPct - 5) / avgDailyRoomDecayPctPts
      : null;
  const estSessionsToZero =
    avgDailyRoomDecayPctPts !== null &&
    avgDailyRoomDecayPctPts > 0.02 &&
    latestRemainPct !== null &&
    latestRemainPct > 0
      ? latestRemainPct / avgDailyRoomDecayPctPts
      : null;

  const lastFlowPt = [...series].reverse().find((pt) => pt.foreignNetVnd !== null);
  const latestNetVnd = lastFlowPt?.foreignNetVnd ?? null;
  const netFlowMa10Vnd = lastFlowPt?.netFlowMa10Vnd ?? null;
  const absNetFlowMa10Vnd = lastFlowPt?.absNetFlowMa10Vnd ?? null;
  const latestVsAbsMa10Ratio =
    latestNetVnd !== null && absNetFlowMa10Vnd !== null && absNetFlowMa10Vnd > 0
      ? Math.abs(latestNetVnd) / absNetFlowMa10Vnd
      : null;

  return {
    symbol,
    provider: params.provider,
    limit,
    sessionsEvaluated: ordered.length,
    series,
    summary: {
      latestRemainShares: symLeader?.latestRemainShares ?? null,
      latestRoomShares: symLeader?.latestRoomShares ?? null,
      latestRemainPct,
      latestRemainValueVnd: symLeader?.remainValueVnd ?? null,
      roomDelta10sPctPts: symLeader?.roomDelta10sPctPts ?? null,
      avgDailyRoomDecayPctPts,
      estSessionsToCritical5Pct,
      estSessionsToZero,
      cumNetVnd10s: symLeader?.cumNetVnd10s ?? null,
      netFlowMa10Vnd,
      absNetFlowMa10Vnd,
      latestNetVnd,
      latestVsAbsMa10Ratio,
      consecutiveBuyStreak: symLeader?.consecutiveBuyStreak ?? 0,
      consecutiveSellStreak: symLeader?.consecutiveSellStreak ?? 0,
      riskBand: symLeader?.riskBand ?? 'NO_DATA',
    },
    leaderboard,
    contractProbe,
  };
}
