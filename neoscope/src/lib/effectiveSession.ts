import type { ClientRealtimeState } from '../hooks/useRealtimeStream';

export type ForeignNetSemanticsStatus = 'RAW_UNINFERRED' | 'CONFIRMED_SEMANTICS' | 'MISSING';

export interface ForeignNetMeta {
  provider: string;
  unlockedForSsi: boolean;
  rawUninferred: boolean;
  semanticsStatus: 'RAW_UNINFERRED' | 'CONFIRMED_SEMANTICS';
  flagLabel: string;
  validCount: number;
  totalCount: number;
}

export interface BuildEffectiveSessionParams {
  sessionData: any;
  realtime: ClientRealtimeState | null;
  liveOverlayEnabled: boolean;
  provider: string;
  isLiveOverride: boolean;
  symbols: string[];
  allSymsList: string[];
  symbolSignals: any[];
}

function normalizeForeignWatchlistRows(rows: any[], effectiveProvider: string): {
  watchlist: any[];
  meta: ForeignNetMeta;
} {
  const isSsi = String(effectiveProvider || '').toUpperCase() === 'SSI';
  let validCount = 0;

  const watchlist = (Array.isArray(rows) ? rows : []).map((w) => {
    // Unblock foreignNetVal across all providers including SSI so raw values are shown transparently.
    const rawVal = w?.foreignNetVal;
    const foreignNetVal =
      rawVal !== null && rawVal !== undefined && Number.isFinite(Number(rawVal))
        ? Number(rawVal)
        : null;

    if (foreignNetVal !== null) {
      validCount += 1;
    }

    const foreignNetRawUninferred = isSsi && foreignNetVal !== null;
    const foreignNetSemantics: ForeignNetSemanticsStatus =
      foreignNetVal === null
        ? 'MISSING'
        : isSsi
          ? 'RAW_UNINFERRED'
          : 'CONFIRMED_SEMANTICS';

    return {
      ...w,
      foreignNetVal,
      foreignFlowSource:
        w?.foreignFlowSource ?? (foreignNetVal !== null ? 'CONFIRMED' : 'MISSING'),
      foreignNetRawUninferred,
      foreignNetSemantics,
      foreignNetSemanticsLabel: foreignNetRawUninferred
        ? 'Dữ liệu thô · chưa suy diễn semantics'
        : foreignNetSemantics === 'CONFIRMED_SEMANTICS'
          ? 'Đã chuẩn hóa semantics'
          : 'Chưa có dữ liệu',
    };
  });

  return {
    watchlist,
    meta: {
      provider: effectiveProvider,
      unlockedForSsi: true,
      rawUninferred: isSsi,
      semanticsStatus: isSsi ? 'RAW_UNINFERRED' : 'CONFIRMED_SEMANTICS',
      flagLabel: isSsi
        ? 'Dữ liệu thô SSI · chưa suy diễn semantics'
        : 'Đã chuẩn hóa semantics mua/bán',
      validCount,
      totalCount: watchlist.length,
    },
  };
}

export interface RealtimeOverlayScopeParams {
  liveOverlayEnabled: boolean;
  realtime: ClientRealtimeState | null | undefined;
  datasetMode: string;
  session?: string | null;
}

export interface SessionCapabilityLike {
  date: string;
  hasBookSnapshots: boolean;
  hasRawReplay?: boolean;
}

/**
 * Determines whether the global SSE `realtime` snapshot should override the selected static session.
 * - `AUTO_RAW_STREAM` is an explicit sample replay mode activated by user click, so it applies while liveOverlayEnabled is true.
 * - `LIVE_SSI_API` / `LIVE_NEO_API` only apply when viewing the matching LIVE dataset AND the matching live session date
 *   (or no specific session is selected yet), preventing out-of-hours REST from blanking SYNTHETIC or historical LIVE sessions.
 */
export function shouldApplyRealtimeOverlay({
  liveOverlayEnabled,
  realtime,
  datasetMode,
  session,
}: RealtimeOverlayScopeParams): boolean {
  if (!liveOverlayEnabled || !realtime) return false;
  if (realtime.sourceMode === 'AUTO_RAW_STREAM') return true;

  const isLiveApi =
    realtime.apiConnected &&
    (realtime.sourceMode === 'LIVE_SSI_API' || realtime.sourceMode === 'LIVE_NEO_API');
  if (!isLiveApi) return false;

  const expectedDataset = `LIVE_${String(realtime.provider || '').toUpperCase()}`;
  if (String(datasetMode || '').toUpperCase() !== expectedDataset) return false;

  if (session && realtime.sessionDate && session !== realtime.sessionDate) {
    return false;
  }
  return true;
}

/**
 * Finds the most recent session date that contains curated L1-L3 LO book snapshots.
 */
export function findLatestBookSession(
  capabilities: SessionCapabilityLike[] | null | undefined,
  sessions?: string[] | null,
): string | null {
  const caps = Array.isArray(capabilities) ? capabilities : [];
  const allowedSet = Array.isArray(sessions) && sessions.length ? new Set(sessions) : null;
  const bookCaps = caps.filter(
    (c) => c.hasBookSnapshots && (!allowedSet || allowedSet.has(c.date)),
  );
  if (!bookCaps.length) return null;
  const withRaw = bookCaps.filter((c) => c.hasRawReplay !== false);
  const pool = withRaw.length ? withRaw : bookCaps;
  return pool[pool.length - 1]?.date ?? null;
}

/**
 * Pure builder for effectiveSessionData:
 * - Preserves & unblocks `foreignNetVal` when provider is SSI (both live overlay and session history)
 * - Attaches explicit `RAW_UNINFERRED` / `foreignNetRawUninferred` flags indicating raw data without inferred buy/sell semantics
 */
export function buildEffectiveSessionData({
  sessionData,
  realtime,
  liveOverlayEnabled,
  provider,
  isLiveOverride,
  symbols,
  allSymsList,
  symbolSignals,
}: BuildEffectiveSessionParams): any {
  const canOverlay = Boolean(
    liveOverlayEnabled && realtime && isLiveOverride,
  );
  if (!sessionData && !canOverlay) return null;

  const effectiveProvider = isLiveOverride && realtime ? realtime.provider : provider;

  if (!canOverlay || !realtime || !realtime.watchlist.length) {
    if (!sessionData) return null;
    const { watchlist, meta } = normalizeForeignWatchlistRows(
      sessionData.watchlist || [],
      effectiveProvider,
    );
    return {
      ...sessionData,
      watchlist,
      foreignNetMeta: meta,
    };
  }

  const symSet = new Set(symbols.length ? symbols : allSymsList);
  const filteredLiveWl = realtime.watchlist.filter((w) => symSet.has(w.symbol));
  const { watchlist: liveWl, meta: foreignNetMeta } = normalizeForeignWatchlistRows(
    filteredLiveWl,
    effectiveProvider,
  );

  const medOf = (vals: number[]) => {
    const s = [...vals].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    if (!s.length) return null;
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
  };

  const liveSpreads = liveWl
    .map((w) => w.spreadBps)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const liveDepths = liveWl
    .map((w) => w.depthBidB)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const liveLhs = liveWl
    .map((w) => w.lhsSeries[w.lhsSeries.length - 1])
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const liveAlertsFiltered = realtime.recentAlerts.filter((a) => symSet.has(a.symbol));
  const liveRareCount = liveAlertsFiltered.filter(
    (a) => a.priority === 'P1' || a.priority === 'P2',
  ).length;

  const baseAlerts = isLiveOverride ? [] : sessionData?.dayAlerts || [];
  const mergedAlerts = [...liveAlertsFiltered, ...baseAlerts];
  const mergedPulse =
    liveAlertsFiltered.length > 0
      ? liveAlertsFiltered.slice(0, 6)
      : isLiveOverride
        ? []
        : sessionData?.alertPulse || [];

  const liveBars =
    realtime.barsLhs.length > 0 ? realtime.barsLhs : isLiveOverride ? [] : sessionData?.barsLhs || [];
  const liveSpreadNow =
    medOf(liveSpreads) ??
    realtime.kpis.spreadNow ??
    (isLiveOverride ? null : sessionData?.kpis?.spreadNow ?? null);
  const liveDepthNow =
    medOf(liveDepths) ??
    realtime.kpis.depthNow ??
    (isLiveOverride ? null : sessionData?.kpis?.depthNow ?? null);
  const liveLhsNow =
    medOf(liveLhs) ??
    realtime.kpis.lhsNow ??
    (isLiveOverride ? null : sessionData?.kpis?.lhsNow ?? null);

  let liveNarrative = sessionData?.narrative;
  if (isLiveOverride) {
    const scored = liveWl
      .map((w) => ({
        symbol: w.symbol,
        lhs: w.lhsSeries[w.lhsSeries.length - 1],
        midLast: w.midLast,
        foreignRemainPct: w.foreignRemainPct,
        foreignNetVal: w.foreignNetVal,
      }))
      .filter((x) => x.lhs !== null && Number.isFinite(x.lhs))
      .sort((a, b) => Number(b.lhs) - Number(a.lhs));
    const leader = scored[0];
    const laggard = scored[scored.length - 1];

    const foreignValidRows = liveWl.filter(
      (w) => w.foreignNetVal !== null && Number.isFinite(w.foreignNetVal),
    );
    const foreignSumVnd = foreignValidRows.reduce(
      (acc, w) => acc + Number(w.foreignNetVal),
      0,
    );
    const fmtB = `${(Math.abs(foreignSumVnd) / 1e9).toFixed(2)} tỷ đ`;
    const isSsiProvider = String(effectiveProvider || '').toUpperCase() === 'SSI';
    const foreignBullet = isSsiProvider
      ? foreignValidRows.length > 0
        ? `Dòng tiền ngoại thô (SSI · chưa suy diễn semantics): tổng giá trị ròng ${foreignSumVnd >= 0 ? '+' : '−'}${fmtB} trên ${foreignValidRows.length}/${liveWl.length} mã đang theo dõi.`
        : 'Dòng tiền ngoại thô (SSI · chưa suy diễn semantics): chưa ghi nhận giá trị hợp lệ trên các mã đang theo dõi.'
      : `Dòng tiền khối ngoại ghi nhận tổng ${foreignSumVnd >= 0 ? 'mua ròng' : 'bán ròng'} ${fmtB} trên các mã đang theo dõi.`;

    liveNarrative = {
      headline: `Tổng hợp thời gian thực ${effectiveProvider} · Phiên ${realtime.sessionDate}`,
      bullets: [
        `Đang theo dõi ${liveWl.length}/${allSymsList.length} mã trực tiếp qua ${effectiveProvider} FastConnect v3 (REST poll 30s + WebSocket).`,
        leader && laggard
          ? `Phân hạng LHS hiện tại: dẫn đầu là ${leader.symbol} (${Number(leader.lhs).toFixed(1)}/100), thấp nhất là ${laggard.symbol} (${Number(laggard.lhs).toFixed(1)}/100).`
          : 'Đang tích lũy thêm bar 1 phút để phân hạng LHS chéo toàn rổ.',
        liveSpreadNow !== null && liveDepthNow !== null
          ? `Sổ lệnh 3 mức đang mở: spread trung vị ${liveSpreadNow.toFixed(2)} bps, độ sâu bid ${liveDepthNow.toFixed(2)} tỷ đ.`
          : 'Ngoài giờ khớp lệnh / chưa có luồng chào giá L1–L3 trên WS: Spread và Độ sâu giữ trung thực bằng rỗng (—), không bịa sổ lệnh.',
        foreignBullet,
      ],
      caveat: `Nguồn trực tiếp ${realtime.provider} FastConnect API v3 (tự động đồng bộ nền mỗi 30 giây).`,
    };
  }

  return {
    ...(isLiveOverride ? {} : sessionData || {}),
    session: isLiveOverride ? realtime.sessionDate : sessionData?.session || realtime.sessionDate,
    narrative: liveNarrative,
    indices: isLiveOverride ? realtime.indices || [] : sessionData?.indices || [],
    kpis: {
      ...(isLiveOverride ? {} : sessionData?.kpis || {}),
      symbolCount: liveWl.length,
      spreadNow: liveSpreadNow,
      spreadPrev: isLiveOverride ? null : sessionData?.kpis?.spreadPrev ?? null,
      depthNow: liveDepthNow,
      depthPrev: isLiveOverride ? null : sessionData?.kpis?.depthPrev ?? null,
      lhsNow: liveLhsNow,
      lhsPrev: isLiveOverride ? null : sessionData?.kpis?.lhsPrev ?? null,
      alertCount: liveAlertsFiltered.length,
      rareCount: liveRareCount,
    },
    alertPulse: mergedPulse,
    dayAlerts: mergedAlerts,
    barsLhs: liveBars,
    watchlist: liveWl,
    foreignNetMeta,
    availableTapeSymbols: liveWl.map((w) => w.symbol).sort(),
    symbolSignals: realtime.symbolSignals.length ? realtime.symbolSignals : symbolSignals,
  };
}
