import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Maximize2,
  Minimize2,
  Play,
  Radio,
  Square,
} from 'lucide-react';
import { PlotlyChart } from '../components/PlotlyChart';
import { AlertFeed, KpiGrid, SectionHeading, Sparkline } from '../components/ThemeParts';
import { WatchlistHeatmap } from '../components/WatchlistHeatmap';
import { LiquidityHeatmap } from '../components/LiquidityHeatmap';
import { OrderBookImbalance } from '../components/OrderBookImbalance';
import {
  C_ACCENT,
  C_BAD,
  C_GOOD,
  C_LARGE,
  C_MUTED,
  C_TEXT,
  C_THIN,
  downloadCsv,
  fmtAlertType,
  fmtAlertTypeDesc,
  fmtNum,
  fmtShares,
  fmtVnd,
  fmtVnHm,
  fmtVnHms,
  toVnIsoLocal,
} from '../lib/format';
import { computeRoomExhaustionAlert, summarizeForeignFlow } from '../lib/foreignFlow';
import {
  filterTapeWindow,
  SortDir,
  sortWatchlist,
  TapeWindowId,
  WatchlistSortKey,
} from '../lib/tradingview';
import { buildIntradayTapeViewModel } from '../lib/intradayTape';
import { buildLhs5mChartModel, type LhsNowSample } from '../lib/lhsHistory';
import { buildRawFrameViewModel } from '../lib/rawFrameDisplay';
import { computeRankCrossSection } from '../lib/lhsRanking';
import { LhsNowMiniChart } from '../components/LhsNowMiniChart';
import { findLatestBookSession, type SessionCapabilityLike } from '../lib/effectiveSession';
import type { ClientRealtimeState } from '../hooks/useRealtimeStream';

interface OverviewPageProps {
  dataset: string;
  session: string;
  sessionCapabilities?: SessionCapabilityLike[];
  sessionData: any;
  sessionLoading?: boolean;
  symbols: string[];
  summary: any;
  provider: string;
  liveStatus?: any;
  realtimeSnapshot?: ClientRealtimeState | null;
  liveOverlayEnabled?: boolean;
  lhsNowSamples?: LhsNowSample[];
  preferredTapeSym?: string | null;
  onConsumePreferredTapeSym?: () => void;
  onInspectAlert?: (alertRow: { session_date: string; symbol: string; ts_ms: number; type?: string }) => void;
  onJumpToPage?: (page: 'liquidity' | 'execution-cost', symbol: string) => void;
  onSelectSession?: (session: string) => void;
  onSelectDataset?: (dataset: string) => void;
  onStartSampleReplay?: () => void;
}

const TAPE_WINDOWS: { id: TapeWindowId; label: string }[] = [
  { id: 'ALL', label: 'Toàn phiên' },
  { id: 'AM', label: 'Sáng' },
  { id: 'PM', label: 'Chiều' },
  { id: '1H', label: '1H cuối' },
  { id: '30M', label: '30m cuối' },
];

function calcDelta(
  now: number | null,
  prev: number | null,
  digits: number,
  suffix: string,
  invert = false,
): { text: string; dir: 'up' | 'down' | 'flat' } {
  if (now === null || prev === null || !Number.isFinite(now) || !Number.isFinite(prev)) {
    return { text: '', dir: 'flat' };
  }
  const d = now - prev;
  if (Math.abs(d) <= 1e-12) return { text: '=', dir: 'flat' };
  const sign = d >= 0 ? '+' : '';
  const good = invert ? d < 0 : d > 0;
  return {
    text: `${sign}${d.toFixed(digits)}${suffix}`,
    dir: good ? 'up' : 'down',
  };
}

const EMPTY_SYMS: string[] = [];

export const OverviewPage: React.FC<OverviewPageProps> = ({
  dataset,
  session,
  sessionCapabilities = [],
  sessionData,
  sessionLoading = false,
  symbols,
  summary,
  provider,
  liveStatus,
  realtimeSnapshot,
  liveOverlayEnabled = true,
  lhsNowSamples = [],
  preferredTapeSym,
  onConsumePreferredTapeSym,
  onInspectAlert,
  onJumpToPage,
  onSelectSession,
  onSelectDataset,
  onStartSampleReplay,
}) => {
  const availableSyms = useMemo<string[]>(
    () => sessionData?.availableTapeSymbols || EMPTY_SYMS,
    [sessionData?.availableTapeSymbols],
  );
  const symbolsKey = useMemo(() => symbols.join(','), [symbols]);
  const consumePreferredTapeSymRef = useRef(onConsumePreferredTapeSym);
  consumePreferredTapeSymRef.current = onConsumePreferredTapeSym;
  const [tapeSym, setTapeSym] = useState<string>('');
  const [tapeRows, setTapeRows] = useState<any[]>([]);
  const [tapeLoading, setTapeLoading] = useState(false);
  const [tapeSourceMode, setTapeSourceMode] = useState<'live' | 'historical'>('live');
  const [trends, setTrends] = useState<any[]>([]);

  // TradingView chart micro-interactions
  const [tapeWindow, setTapeWindow] = useState<TapeWindowId>('ALL');
  const [showTrades, setShowTrades] = useState<boolean>(true);
  const [showAlertMarkers, setShowAlertMarkers] = useState<boolean>(true);
  const [showSpreadPane, setShowSpreadPane] = useState<boolean>(false);
  const [showRefLine, setShowRefLine] = useState<boolean>(true);
  const [tapeExpanded, setTapeExpanded] = useState<boolean>(false);
  const [hoveredVnIso, setHoveredVnIso] = useState<string | null>(null);

  // Sortable watchlist state
  const [sortKey, setSortKey] = useState<WatchlistSortKey>('symbol');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [csvSaved, setCsvSaved] = useState(false);

  // 10-session Foreign History (for MA10 & multi-session decay fallback)
  const [foreignHistory, setForeignHistory] = useState<any>(null);

  // Live RAW Stream Replay (SSE) state
  const [sseSymbol, setSseSymbol] = useState<string>('ALL');
  const [ssePhase, setSsePhase] = useState<'ALL' | 'LO_AM' | 'LO_PM'>('ALL');
  const [sseSpeed, setSseSpeed] = useState<5 | 20 | 50>(20);
  const [sseRunning, setSseRunning] = useState<boolean>(false);
  const [sseMeta, setSseMeta] = useState<any>(null);
  const [sseFrame, setSseFrame] = useState<any>(null);
  const [sseToasts, setSseToasts] = useState<any[]>([]);
  const [sseError, setSseError] = useState<string>('');
  const sseSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    if (preferredTapeSym && availableSyms.includes(preferredTapeSym)) {
      setTapeSym((prev) => (prev === preferredTapeSym ? prev : preferredTapeSym));
      consumePreferredTapeSymRef.current?.();
      const el = document.getElementById('intraday-tape-section');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [preferredTapeSym, availableSyms]);

  useEffect(() => {
    if (availableSyms.length && (!tapeSym || !availableSyms.includes(tapeSym))) {
      setTapeSym(availableSyms[0]);
    }
  }, [availableSyms, tapeSym]);

  useEffect(() => {
    if (!tapeExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTapeExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tapeExpanded]);

  useEffect(() => {
    if (!session || !tapeSym) {
      setTapeRows((prev) => (prev.length === 0 ? prev : EMPTY_SYMS as any[]));
      return;
    }
    let cancelled = false;
    setTapeLoading(true);
    setHoveredVnIso((prev) => (prev === null ? prev : null));
    const qs = dataset ? `?dataset=${encodeURIComponent(dataset)}` : '';
    fetch(`/api/tape/${encodeURIComponent(session)}/${encodeURIComponent(tapeSym)}${qs}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setTapeRows(d.rows || []);
      })
      .catch(() => {
        if (!cancelled) setTapeRows([]);
      })
      .finally(() => {
        if (!cancelled) setTapeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session, tapeSym, dataset]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (dataset) params.set('dataset', dataset);
    params.set('symbols', symbolsKey);
    fetch(`/api/trends?${params.toString()}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setTrends(d.rows || []);
      })
      .catch(() => {
        if (!cancelled) setTrends([]);
      });
    return () => {
      cancelled = true;
    };
  }, [dataset, symbolsKey]);

  useEffect(() => {
    if (!tapeSym) {
      setForeignHistory((prev: any) => (prev === null ? prev : null));
      return;
    }
    const ctrl = new AbortController();
    const params = new URLSearchParams({ symbol: tapeSym, limit: '10' });
    if (dataset) params.set('dataset', dataset);
    if (symbolsKey) params.set('symbols', symbolsKey);
    fetch(`/api/foreign/history?${params.toString()}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setForeignHistory(d);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [dataset, tapeSym, symbolsKey]);

  const latestBookSession = useMemo(
    () => findLatestBookSession(sessionCapabilities),
    [sessionCapabilities],
  );
  const hasLiveBookQuotes = Boolean(
    liveOverlayEnabled && realtimeSnapshot?.kpis?.spreadNow != null,
  );
  const isSessionMissingBook = Boolean(
    session &&
      !sessionLoading &&
      sessionData &&
      sessionData.sessionReadiness?.hasBookSnapshots === false &&
      !hasLiveBookQuotes,
  );

  const stopSseReplay = () => {
    if (sseSourceRef.current) {
      sseSourceRef.current.close();
      sseSourceRef.current = null;
    }
    setSseRunning(false);
  };

  const startSseReplay = () => {
    stopSseReplay();
    setSseError('');
    setSseFrame(null);
    setSseToasts([]);
    const curCap = sessionCapabilities.find((c) => c.date === session);
    const currentHasBook =
      curCap ? curCap.hasBookSnapshots : sessionData?.sessionReadiness?.hasBookSnapshots !== false;
    let replayDataset = dataset;
    let replaySession = session;
    if (!currentHasBook) {
      if (latestBookSession) {
        replaySession = latestBookSession;
      } else {
        replayDataset = 'SYNTHETIC';
        replaySession = '';
      }
    }
    const params = new URLSearchParams({
      symbol: sseSymbol,
      speed: String(sseSpeed),
      startPhase: ssePhase,
    });
    if (replaySession) params.set('session', replaySession);
    if (replayDataset) params.set('dataset', replayDataset);
    const es = new EventSource(`/api/stream/replay?${params.toString()}`);
    sseSourceRef.current = es;
    setSseRunning(true);

    es.addEventListener('meta', (ev: MessageEvent) => {
      try {
        setSseMeta(JSON.parse(ev.data));
      } catch {
        // ignore parse failure
      }
    });
    es.addEventListener('tick', (ev: MessageEvent) => {
      try {
        const frame = JSON.parse(ev.data);
        setSseFrame(frame);
        if (frame?.madAlert) {
          setSseToasts((prev) => [frame.madAlert, ...prev].slice(0, 8));
        }
      } catch {
        // ignore parse failure
      }
    });
    es.addEventListener('done', () => {
      es.close();
      if (sseSourceRef.current === es) sseSourceRef.current = null;
      setSseRunning(false);
    });
    es.onerror = () => {
      es.close();
      if (sseSourceRef.current === es) sseSourceRef.current = null;
      setSseRunning(false);
      setSseError('Luồng SSE RAW replay đã dừng hoặc không tìm thấy file RAW .jsonl.gz.');
    };
  };

  useEffect(() => {
    return () => {
      if (sseSourceRef.current) {
        sseSourceRef.current.close();
        sseSourceRef.current = null;
      }
    };
  }, [dataset, session]);

  const kpis = sessionData?.kpis || {};
  const dSpread = calcDelta(kpis.spreadNow, kpis.spreadPrev, 2, ' bps', true);
  const dDepth = calcDelta(kpis.depthNow, kpis.depthPrev, 2, ' tỷ', false);
  const dLhs = calcDelta(kpis.lhsNow, kpis.lhsPrev, 1, ' điểm', false);

  const lhs5mModel = useMemo(
    () =>
      buildLhs5mChartModel({
        liveSamples: lhsNowSamples,
        barsLhs: sessionData?.barsLhs || [],
        activeSymbols: symbols,
        currentLhsNow: kpis.lhsNow ?? null,
      }),
    [lhsNowSamples, sessionData?.barsLhs, symbols, kpis.lhsNow],
  );

  const alertItems = useMemo(() => {
    return (sessionData?.alertPulse || []).map((r: any) => ({
      priority: r.priority || 'P3',
      title: `${r.symbol} · ${fmtAlertType(r.type)}`,
      sub: `${fmtAlertTypeDesc(r.type)} · z = ${Number(r.z).toFixed(2)} · phân vị ${Number(r.pct).toFixed(3)}`,
      time: fmtVnHms(r.ts),
      raw: r,
    }));
  }, [sessionData?.alertPulse]);

  // Breadth chart
  const breadthData = useMemo(() => {
    const idxRows = sessionData?.indices || [];
    if (!idxRows.length) return [];
    const xs = idxRows.map((r: any) => toVnIsoLocal(r.ts));
    return [
      {
        x: xs,
        y: idxRows.map((r: any) => r.advances),
        name: 'Số mã tăng',
        stackgroup: 'one',
        type: 'scatter',
        mode: 'lines',
        line: { width: 0.7, color: C_GOOD },
        fillcolor: 'rgba(38,166,154,0.28)',
        yaxis: 'y',
      },
      {
        x: xs,
        y: idxRows.map((r: any) => -(r.declines || 0)),
        name: 'Số mã giảm (âm)',
        stackgroup: 'two',
        type: 'scatter',
        mode: 'lines',
        line: { width: 0.7, color: C_BAD },
        fillcolor: 'rgba(239,83,80,0.28)',
        yaxis: 'y',
      },
      {
        x: xs,
        y: idxRows.map((r: any) => r.index_value),
        name: 'VNINDEX',
        type: 'scatter',
        mode: 'lines',
        line: { color: C_ACCENT, width: 2 },
        yaxis: 'y2',
      },
    ];
  }, [sessionData?.indices]);

  // LHS ranking at latest bar
  const { rankData, latestBarTime } = useMemo(() => {
    const { rows: atLatest, latestBarTime: barHm } = computeRankCrossSection(
      sessionData?.barsLhs,
      sessionData?.watchlist,
    );
    if (!atLatest.length) return { rankData: [], latestBarTime: '' };

    return {
      latestBarTime: barHm,
      rankData: [
        {
          type: 'bar',
          orientation: 'h',
          x: atLatest.map((d) => d.lhs),
          y: atLatest.map((d) => d.symbol),
          marker: {
            color: atLatest.map((d) => (d.group === 'thin' ? C_THIN : C_LARGE)),
          },
          text: atLatest.map((d) => Number(d.lhs).toFixed(1)),
          textposition: 'outside',
          cliponaxis: false,
          hovertemplate: '%{y}: LHS %{x:.1f}/100<extra></extra>',
        },
      ],
    };
  }, [sessionData?.barsLhs, sessionData?.watchlist]);

  const liveTapeRows = useMemo(() => {
    if (!liveOverlayEnabled || !realtimeSnapshot || !tapeSym) return [];
    return realtimeSnapshot.ticksBySymbol?.[tapeSym] || [];
  }, [liveOverlayEnabled, realtimeSnapshot, tapeSym]);

  const usingLiveTape = Boolean(liveOverlayEnabled && tapeSourceMode === 'live' && liveTapeRows.length > 0);
  const activeTapeSourceRows = usingLiveTape ? liveTapeRows : tapeRows;

  // Filtered Intraday Liquidity Tape
  const filteredTapeRows = useMemo(
    () => filterTapeWindow(activeTapeSourceRows, tapeWindow),
    [activeTapeSourceRows, tapeWindow],
  );

  // Map local VN ISO strings -> row for instant O(1) TradingView HUD lookup on crosshair hover
  const tapeByVnIso = useMemo(() => {
    const map = new Map<string, any>();
    for (const r of filteredTapeRows) {
      map.set(toVnIsoLocal(r.ts), r);
    }
    return map;
  }, [filteredTapeRows]);

  const activeHudRow = useMemo(() => {
    if (hoveredVnIso) {
      const exact = tapeByVnIso.get(hoveredVnIso);
      if (exact) return exact;
      const prefix = hoveredVnIso.slice(0, 19);
      const found = tapeByVnIso.get(prefix);
      if (found) return found;
    }
    for (let i = filteredTapeRows.length - 1; i >= 0; i--) {
      const r = filteredTapeRows[i];
      if (r.mid != null && r.depth_bid_vnd != null && r.depth_ask_vnd != null) {
        return r;
      }
    }
    return filteredTapeRows.length ? filteredTapeRows[filteredTapeRows.length - 1] : null;
  }, [hoveredVnIso, tapeByVnIso, filteredTapeRows]);

  const foreignTracker = useMemo(() => {
    const summary = summarizeForeignFlow(filteredTapeRows, provider);
    const roomConfirmed = summary.roomSeries.length > 0 || (
      provider === 'SSI' &&
      Number(liveStatus?.foreign_room_audit?.room_records_with_fields || 0) > 0
    );
    const roomSeriesWithMs = summary.roomSeries.map((r) => ({
      tsMs: Date.parse(r.ts),
      remain: r.remain,
      total: r.total,
      remainPct: r.remainPct,
    }));
    const exhaustionAlert = computeRoomExhaustionAlert({
      roomSeries: roomSeriesWithMs,
      avgDailyRoomDecayPctPts: foreignHistory?.summary?.avgDailyRoomDecayPctPts ?? null,
    });
    return {
      ...summary,
      exhaustionAlert,
      providerSsi: provider === 'SSI',
      providerSupportsConfirmedFlow: summary.flowSeries.length > 0,
      roomConfirmed,
      roomRecordsInCapture: Number(liveStatus?.foreign_room_audit?.room_records_with_fields || 0),
    };
  }, [filteredTapeRows, provider, liveStatus, foreignHistory]);

  const roomChartData = useMemo(() => {
    if (!foreignTracker.roomSeries.length) return [];
    const xs = foreignTracker.roomSeries.map((r) => toVnIsoLocal(r.ts));
    return [
      {
        type: 'scatter',
        mode: 'lines+markers',
        name: 'Room còn lại (tr cp)',
        x: xs,
        y: foreignTracker.roomSeries.map((r) => r.remain / 1e6),
        line: { color: C_LARGE, width: 2 },
        marker: { size: 4, color: C_LARGE },
        hovertemplate: 'Room còn lại: %{y:.3f} tr cp<extra></extra>',
      },
      {
        type: 'scatter',
        mode: 'lines',
        name: 'Room tổng (tr cp)',
        x: xs,
        y: foreignTracker.roomSeries.map((r) => r.total / 1e6),
        line: { color: C_MUTED, width: 1, dash: 'dash' },
        hovertemplate: 'Room tổng: %{y:.3f} tr cp<extra></extra>',
      },
      {
        type: 'scatter',
        mode: 'lines',
        name: 'Tỷ lệ còn lại (%)',
        x: xs,
        y: foreignTracker.roomSeries.map((r) => r.remainPct),
        yaxis: 'y2',
        line: { color: C_GOOD, width: 2 },
        hovertemplate: 'Còn lại: %{y:.2f}%<extra></extra>',
      },
    ];
  }, [foreignTracker.roomSeries]);

  const flowChartData = useMemo(() => {
    if (!foreignTracker.flowSeries.length) return [];
    const xs = foreignTracker.flowSeries.map((r) => toVnIsoLocal(r.ts));
    return [
      {
        type: 'bar',
        name: 'Net từng nhịp (đ)',
        x: xs,
        y: foreignTracker.flowSeries.map((r) => r.net),
        marker: { color: foreignTracker.flowSeries.map((r) => (r.net >= 0 ? C_GOOD : C_BAD)), opacity: 0.72 },
        hovertemplate: 'Net nhịp: %{y:,.0f} đ<extra></extra>',
      },
      {
        type: 'scatter',
        mode: 'lines',
        name: 'Lũy kế ròng (đ)',
        x: xs,
        y: foreignTracker.flowSeries.map((r) => r.cumulativeNet),
        yaxis: 'y2',
        line: { color: '#fbbf24', width: 2.3 },
        hovertemplate: 'Lũy kế: %{y:,.0f} đ<extra></extra>',
      },
    ];
  }, [foreignTracker.flowSeries]);

  const foreignHistChartData = useMemo(() => {
    if (!Array.isArray(foreignHistory?.series)) return [];
    const xs = foreignHistory.series.map((pt: any) => String(pt.session).slice(5));
    return [
      {
        type: 'bar',
        name: 'Ròng từng phiên (tỷ đ)',
        x: xs,
        y: foreignHistory.series.map((pt: any) => (pt.foreignNetVnd != null ? pt.foreignNetVnd / 1e9 : null)),
        marker: {
          color: foreignHistory.series.map((pt: any) =>
            (pt.foreignNetVnd ?? 0) >= 0 ? 'rgba(52, 211, 153, 0.72)' : 'rgba(248, 113, 113, 0.72)',
          ),
        },
        hovertemplate: '%{x}: %{y:+.2f} tỷ đ<extra></extra>',
      },
      {
        type: 'scatter',
        mode: 'lines+markers',
        name: 'MA10 ròng (tỷ đ)',
        x: xs,
        y: foreignHistory.series.map((pt: any) => (pt.netFlowMa10Vnd != null ? pt.netFlowMa10Vnd / 1e9 : null)),
        line: { color: '#38bdf8', width: 2.3 },
        marker: { size: 5, color: '#38bdf8' },
        hovertemplate: '%{x} MA10: %{y:+.2f} tỷ đ<extra></extra>',
      },
    ];
  }, [foreignHistory]);

  const foreignRoomHistChartData = useMemo(() => {
    if (!Array.isArray(foreignHistory?.series)) return [];
    const xs = foreignHistory.series.map((pt: any) => String(pt.session).slice(5));
    return [
      {
        type: 'bar',
        name: 'Δ Room/phiên (đpt)',
        x: xs,
        y: foreignHistory.series.map((pt: any) => pt.dailyRoomDeltaPctPts),
        marker: {
          color: foreignHistory.series.map((pt: any) =>
            (pt.dailyRoomDeltaPctPts ?? 0) >= 0 ? 'rgba(52, 211, 153, 0.65)' : 'rgba(248, 113, 113, 0.65)',
          ),
        },
      },
      {
        type: 'scatter',
        mode: 'lines+markers',
        name: 'MA10 Δ Room (đpt)',
        x: xs,
        y: foreignHistory.series.map((pt: any) => pt.roomDeltaMa10PctPts),
        line: { color: '#38bdf8', width: 2.2 },
      },
    ];
  }, [foreignHistory]);

  // Match session alerts for the active symbol & visible tape window onto the Mid price line
  const alertMarkers = useMemo(() => {
    const dayAlerts: any[] = sessionData?.dayAlerts || sessionData?.alertPulse || [];
    if (!tapeSym || !dayAlerts.length || !filteredTapeRows.length) return [];

    const validPriceRows = filteredTapeRows.filter((r) => {
      const px = r.mid !== null && Number.isFinite(r.mid) ? r.mid : r.last_price;
      return px !== null && Number.isFinite(px);
    });
    if (!validPriceRows.length) return [];

    const firstMs = filteredTapeRows[0].ts_ms ?? Date.parse(filteredTapeRows[0].ts);
    const lastMs =
      filteredTapeRows[filteredTapeRows.length - 1].ts_ms ??
      Date.parse(filteredTapeRows[filteredTapeRows.length - 1].ts);

    const priorityColor = (p: string | undefined) => {
      if (p === 'P1') return C_BAD;
      if (p === 'P2') return C_THIN;
      return C_LARGE;
    };

    const symAlerts = dayAlerts
      .filter(
        (a) =>
          a.symbol === tapeSym &&
          Number.isFinite(a.ts_ms) &&
          a.ts_ms >= firstMs - 60_000 &&
          a.ts_ms <= lastMs + 60_000,
      )
      .sort((a, b) => a.ts_ms - b.ts_ms);

    return symAlerts.map((a) => {
      let bestRow = validPriceRows[0];
      let bestDiff = Math.abs((bestRow.ts_ms ?? Date.parse(bestRow.ts)) - a.ts_ms);
      for (let i = 1; i < validPriceRows.length; i++) {
        const r = validPriceRows[i];
        const diff = Math.abs((r.ts_ms ?? Date.parse(r.ts)) - a.ts_ms);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestRow = r;
        }
      }
      const bestPx =
        bestRow.mid !== null && Number.isFinite(bestRow.mid) ? bestRow.mid : bestRow.last_price;
      return {
        x: toVnIsoLocal(bestRow.ts),
        y: bestPx,
        color: priorityColor(a.priority),
        alert: a,
      };
    });
  }, [sessionData, tapeSym, filteredTapeRows]);

  // Redesigned Intraday Liquidity Tape view model (Mid + Ref baseline + Mirrored Bid/Ask Depth + Lunch Break Shading)
  const tapeViewModel = useMemo(
    () =>
      buildIntradayTapeViewModel({
        rows: filteredTapeRows,
        alertMarkers,
        showTrades,
        showAlertMarkers,
        showSpreadPane,
        showRefLine,
      }),
    [filteredTapeRows, alertMarkers, showTrades, showAlertMarkers, showSpreadPane, showRefLine],
  );
  const tapeData = tapeViewModel.traces;

  // Multi-session trends chart
  const trendData = useMemo(() => {
    if (trends.length < 2) return [];
    const xs = trends.map((r) => r.session.slice(5));
    return [
      {
        x: xs,
        y: trends.map((r) => r.spreadMed),
        name: 'Spread trung vị (bps)',
        type: 'scatter',
        mode: 'lines+markers',
        line: { color: C_ACCENT, width: 2 },
        marker: { size: 6 },
        yaxis: 'y',
      },
      {
        x: xs,
        y: trends.map((r) => r.depthMed),
        name: 'Độ sâu TB (tỷ đ)',
        type: 'scatter',
        mode: 'lines+markers',
        line: { color: C_LARGE, width: 2 },
        marker: { size: 6 },
        yaxis: 'y2',
      },
      {
        x: xs,
        y: trends.map((r) => r.lhsMed),
        name: 'LHS trung vị',
        type: 'scatter',
        mode: 'lines+markers',
        line: { color: C_GOOD, width: 2, dash: 'dot' },
        marker: { size: 6 },
        yaxis: 'y3',
      },
    ];
  }, [trends]);

  const rawWatchlist = sessionData?.watchlist || [];
  const sortedWatchlist = useMemo(
    () => sortWatchlist(rawWatchlist, sortKey, sortDir),
    [rawWatchlist, sortKey, sortDir],
  );

  const toggleSort = (key: WatchlistSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'symbol' || key === 'groupLabel' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (key: WatchlistSortKey) => {
    if (sortKey !== key) return null;
    return <span className="sort-arrow">{sortDir === 'asc' ? '↑' : '↓'}</span>;
  };

  const handleWatchlistKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!sortedWatchlist.length) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    e.preventDefault();
    const curIdx = sortedWatchlist.findIndex((r: any) => r.symbol === tapeSym);
    const nextIdx =
      e.key === 'ArrowDown'
        ? (curIdx + 1) % sortedWatchlist.length
        : (curIdx - 1 + sortedWatchlist.length) % sortedWatchlist.length;
    setTapeSym(sortedWatchlist[nextIdx].symbol);
  };

  const ds = summary?.dataset || {};
  const q = summary?.quality || {};

  const sourceLabel =
    provider === 'NEO'
      ? 'NEO marketInfo'
      : provider === 'SSI'
        ? 'SSI indexsummary'
        : 'bộ sinh dữ liệu mô phỏng';

  const selectTapeSymbol = (sym: string, scroll = true) => {
    setTapeSym(sym);
    if (scroll) {
      const el = document.getElementById('intraday-tape-section');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  if (!session) {
    return (
      <div className="neon-page-stack">
        <header className="neon-page-header">
          <h2 className="page-subheader">Tổng quan thị trường</h2>
        </header>
        <div className="callout info">
          Chưa có phiên dữ liệu nào trong chế độ <strong>{dataset}</strong>. Vui lòng nhấn
          &ldquo;Làm mới dữ liệu&rdquo; ở thanh bên trái để nạp phiên mới nhất.
        </div>
      </div>
    );
  }

  return (
    <div className={`neon-page-stack ${sessionLoading ? 'is-loading-panel' : ''}`}>
      <header className="neon-page-header">
        <h2 className="page-subheader">Tổng quan thị trường</h2>
        <p className="page-caption">
          Bảng điều khiển nghiên cứu cho nhà đầu tư, môi giới và chuyên viên phân tích. Bắt đầu bằng
          trạng thái thanh khoản của phiên, sau đó mở chi tiết hoặc thử một lệnh giả định.
        </p>
      </header>

      <KpiGrid
        cards={[
          {
            label: 'Số mã theo dõi',
            value: `${(kpis.symbolCount ?? 0).toLocaleString('en-US')}`,
            sub: 'có dữ liệu trong phiên',
            color: C_LARGE,
          },
          {
            label: 'Chênh lệch mua–bán trung vị',
            value:
              kpis.spreadNow !== null && Number.isFinite(kpis.spreadNow)
                ? `${Number(kpis.spreadNow).toFixed(2)} bps`
                : '—',
            sub: 'chi phí khớp tức thời · thấp hơn = tốt hơn',
            color: C_ACCENT,
            delta: dSpread.text,
            delta_dir: dSpread.dir,
          },
          {
            label: 'Độ sâu sổ lệnh',
            value:
              kpis.depthNow !== null && Number.isFinite(kpis.depthNow)
                ? `${Number(kpis.depthNow).toFixed(2)} tỷ đ`
                : '—',
            sub: 'tổng 3 bước giá mua/bán tốt nhất cuối phiên',
            color: C_LARGE,
            delta: dDepth.text,
            delta_dir: dDepth.dir,
          },
          {
            label: 'Điểm thanh khoản trung vị',
            value:
              kpis.lhsNow !== null && Number.isFinite(kpis.lhsNow)
                ? `${Number(kpis.lhsNow).toFixed(1)}/100`
                : '—',
            sub: 'chỉ số sức khỏe thanh khoản (LHS)',
            color: C_GOOD,
            delta: dLhs.text,
            delta_dir: dLhs.dir,
          },
          {
            label: 'Cảnh báo · P1/P2',
            value: `${kpis.rareCount ?? 0} / ${kpis.alertCount ?? 0}`,
            sub: 'mức độ cao / tổng cảnh báo phiên',
            color: kpis.rareCount ? C_THIN : '#8b99b0',
          },
        ]}
      />

      {isSessionMissingBook && (
        <div
          id="overview-readiness-banner"
          className="callout warning"
          style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
        >
          <span>
            <strong>Phiên {session} ({dataset})</strong> ghi nhận ngoài giờ khớp lệnh HOSE (09:00–15:00): nguồn REST chỉ có giá khớp &amp; room ngoại, chưa có chào giá sổ lệnh 3 bước L1–L3 nên Spread/Độ sâu/OBI giữ trung thực bằng <strong>—</strong>.
          </span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {latestBookSession && latestBookSession !== session && onSelectSession && (
              <button
                type="button"
                id="overview-switch-book-session-btn"
                className="btn btn-primary"
                onClick={() => onSelectSession(latestBookSession)}
              >
                Xem phiên {latestBookSession} (đủ sổ lệnh L1–L3)
              </button>
            )}
            {onStartSampleReplay && (
              <button
                type="button"
                className="btn"
                onClick={onStartSampleReplay}
              >
                Phát lại phiên mẫu
              </button>
            )}
            {dataset !== 'SYNTHETIC' && onSelectDataset && (
              <button
                type="button"
                className="btn"
                onClick={() => onSelectDataset('SYNTHETIC')}
              >
                Chuyển sang dữ liệu mô phỏng
              </button>
            )}
          </div>
        </div>
      )}

      <LhsNowMiniChart model={lhs5mModel} />

      {sessionData?.narrative && (
        <section className="narrative-card" aria-label="Tóm tắt vi cấu trúc phiên">
          <div className="narrative-head">
            <span className="narrative-badge">Tóm tắt diễn biến phiên</span>
            <h3 className="narrative-title">{sessionData.narrative.headline}</h3>
          </div>
          <ul className="narrative-list">
            {(sessionData.narrative.bullets || []).map((b: string, i: number) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
          <div className="narrative-caveat">{sessionData.narrative.caveat}</div>
        </section>
      )}

      {alertItems.length > 0 && (
        <section className="neon-section-block">
          <SectionHeading
            title="Tín hiệu cảnh báo mới nhất trong phiên"
            note="Nhấp vào một cảnh báo để chuyển thẳng tới trang Cảnh báo với đầy đủ bằng chứng."
          />
          <AlertFeed
            items={alertItems}
            onItemClick={
              onInspectAlert
                ? (item) => {
                    if (item.raw) onInspectAlert(item.raw);
                  }
                : undefined
            }
          />
        </section>
      )}

      <div className="grid-2-weighted">
        <div className="card-panel neon-dual-glow" style={{ margin: 0 }}>
          <SectionHeading title="Độ rộng thị trường" />
          {breadthData.length > 0 ? (
            <>
              <PlotlyChart
                data={breadthData}
                height={330}
                crosshair
                layout={{
                  xaxis: { title: 'Giờ (UTC+7)' },
                  yaxis: { title: 'Số mã (watchlist quy mô hóa)' },
                  yaxis2: {
                    title: 'Điểm chỉ số',
                    overlaying: 'y',
                    side: 'right',
                    gridcolor: 'rgba(0,0,0,0)',
                    automargin: true,
                  },
                  margin: { l: 48, r: 62, t: 54, b: 36 },
                }}
                alt="Độ rộng thị trường: số mã tăng, giảm và đứng giá trong phiên đã chọn."
              />
              <div className="small-caption" style={{ marginBottom: 0 }}>
                Nguồn: {sourceLabel} · trạng thái chỉ số của phiên đang xem.
              </div>
            </>
          ) : (
            <div className="callout info">Nguồn hiện tại không có dữ liệu độ rộng cho phiên này.</div>
          )}
        </div>

        <div className="card-panel" style={{ margin: 0 }}>
          <SectionHeading title="Xếp hạng thanh khoản" />
          {rankData.length > 0 ? (
            <>
              <PlotlyChart
                data={rankData}
                height={330}
                layout={{
                  xaxis: { range: [0, 118], title: 'Liquidity Health Score (0–100)' },
                  margin: { l: 54, r: 30, t: 24, b: 42 },
                }}
                alt="Xếp hạng LHS của các mã được chọn tại thời điểm có dữ liệu mới nhất."
              />
              <div className="small-caption" style={{ marginBottom: 0 }}>
                Cắt ngang lúc {latestBarTime} UTC+7 · điểm tương đối.
              </div>
            </>
          ) : (
            <div className="callout info">
              Chưa đủ dữ liệu liên tục để tính chỉ số thanh khoản; cần tối thiểu 5 nến 1 phút.
            </div>
          )}
        </div>
      </div>

      {/* Live RAW Stream Replay via SSE */}
      <div className="card-panel neon-dual-glow" id="live-raw-stream-replay">
        <div className="h2h-header-row" style={{ marginBottom: 8 }}>
          <div>
            <div className="narrative-head" style={{ marginBottom: 4 }}>
              <span className="narrative-badge">
                <Radio size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Luồng dữ liệu trực tiếp
              </span>
              <h4 className="narrative-title">
                Giám sát &amp; Phát lại luồng phiên (Lọc nhiễu → Sổ lệnh 3 bước giá → Cảnh báo bất thường)
              </h4>
            </div>
            <p className="small-caption" style={{ margin: 0 }}>
              Theo dõi từng nhịp giao dịch từ sàn đi qua bộ lọc 12 lỗi dữ liệu, cập nhật sổ lệnh 3 bước giá và phát hiện biến động bất thường bền vững qua 3 nhịp liên tiếp.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              aria-label="Chọn mã phát lại RAW"
              className="tv-select-compact"
              value={sseSymbol}
              onChange={(e) => setSseSymbol(e.target.value)}
              disabled={sseRunning}
            >
              <option value="ALL">Tất cả mã</option>
              {availableSyms.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <select
              aria-label="Chọn pha bắt đầu phát lại"
              className="tv-select-compact"
              value={ssePhase}
              onChange={(e) => setSsePhase(e.target.value as 'ALL' | 'LO_AM' | 'LO_PM')}
              disabled={sseRunning}
            >
              <option value="ALL">Từ đầu phiên (có ATO_ATC)</option>
              <option value="LO_AM">Khớp liên tục (LO_AM)</option>
              <option value="LO_PM">Phiên chiều (LO_PM)</option>
            </select>
            <div className="tv-seg-group" role="group" aria-label="Tốc độ phát lại RAW">
              {([5, 20, 50] as const).map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`tv-seg-btn ${sseSpeed === spd ? 'active' : ''}`}
                  onClick={() => setSseSpeed(spd)}
                  disabled={sseRunning}
                >
                  {spd}×
                </button>
              ))}
            </div>
            {sseRunning ? (
              <button
                type="button"
                id="sse-replay-stop-btn"
                className="btn"
                style={{ borderColor: C_BAD, color: '#f87171' }}
                onClick={stopSseReplay}
              >
                <Square size={13} /> Dừng phát lại
              </button>
            ) : (
              <button
                type="button"
                id="sse-replay-start-btn"
                className="btn btn-primary"
                onClick={startSseReplay}
              >
                <Play size={13} /> Phát lại phiên mẫu
              </button>
            )}
          </div>
        </div>

        {sseError && <div className="callout warning">{sseError}</div>}

        {(() => {
          const activeFrame = sseFrame || (liveOverlayEnabled ? realtimeSnapshot?.latestFrame : null);
          const activeToasts =
            sseToasts.length > 0
              ? sseToasts
              : liveOverlayEnabled
                ? (realtimeSnapshot?.recentAlerts || []).slice(0, 6)
                : [];
          const isAutoMode = !sseFrame && Boolean(liveOverlayEnabled && realtimeSnapshot?.latestFrame);

          if (!activeFrame) {
            return (
              <div className="small-caption" style={{ marginTop: 6, marginBottom: 0 }}>
                Nhấn <strong>&ldquo;Phát lại phiên mẫu&rdquo;</strong> để xem trực tiếp từng nhịp dữ liệu đi qua bộ lọc nhiễu, cập nhật sổ lệnh 3 bước giá và kích hoạt cảnh báo bất thường.
              </div>
            );
          }

          const frameVm = buildRawFrameViewModel(activeFrame);

          return (
            <div className="sse-console-grid">
              <div className="sse-stage-box">
                <div className="sse-stage-head">
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <span className="sse-step-num">1</span>
                    <span>Kiểm tra dữ liệu &amp; Bẫy</span>
                    <span className="sse-mode-tag">{isAutoMode ? 'Tự động' : 'Phát lại'}</span>
                  </span>
                  <span className="mono" style={{ color: '#7dd3fc', fontSize: 10.5 }}>
                    #{activeFrame.seq} · {activeFrame.arrivalTsVn}
                  </span>
                </div>

                <div className="sse-frame-hero">
                  <div className="sse-frame-sym-group">
                    <span className="sse-frame-sym">{activeFrame.symbol}</span>
                    <span className="sse-frame-price">
                      {frameVm.displayPrice !== null
                        ? `${Math.round(frameVm.displayPrice).toLocaleString('en-US')} đ`
                        : '—'}
                    </span>
                    {frameVm.changePctVsRef !== null && (
                      <span
                        className={`sse-frame-delta ${
                          frameVm.changePctVsRef > 0.005
                            ? 'pos'
                            : frameVm.changePctVsRef < -0.005
                              ? 'neg'
                              : 'flat'
                        }`}
                      >
                        {frameVm.changePctVsRef >= 0 ? '+' : ''}
                        {frameVm.changePctVsRef.toFixed(2)}%
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <span style={{ fontSize: 10.5, color: C_MUTED }}>{frameVm.phaseLabel}</span>
                    <span
                      className={`trap-badge ${activeFrame.droppedDuplicate ? 'critical' : 'clean'}`}
                    >
                      {frameVm.statusLabel}
                    </span>
                  </div>
                </div>

                <div className="trap-badge-row" aria-label="Cờ bẫy dữ liệu phát hiện">
                  {frameVm.traps.length > 0 ? (
                    frameVm.traps.map((t) => (
                      <span
                        key={t.code}
                        className={`trap-badge ${t.severity === 'critical' ? 'critical' : ''}`}
                        title={t.description}
                      >
                        ⚠ {t.label}
                      </span>
                    ))
                  ) : (
                    <span className="trap-badge clean">✓ Dữ liệu sạch · Đạt chuẩn</span>
                  )}
                </div>

                <div className="sse-frame-grid">
                  {frameVm.summaryRows.map((row) => (
                    <div key={row.label} className="sse-frame-cell">
                      <span className="sse-frame-cell-label">{row.label}</span>
                      <span
                        className={`sse-frame-cell-val ${
                          row.tone === 'positive'
                            ? 'pos'
                            : row.tone === 'negative'
                              ? 'neg'
                              : row.tone === 'accent'
                                ? 'accent'
                                : row.tone === 'muted'
                                  ? 'muted'
                                  : ''
                        }`}
                      >
                        {row.value}
                      </span>
                      {row.subValue && <span className="sse-frame-cell-sub">{row.subValue}</span>}
                    </div>
                  ))}
                </div>

                <details className="sse-raw-details">
                  <summary>Xem dữ liệu kỹ thuật gốc (JSON)</summary>
                  <pre className="sse-raw-pre">{JSON.stringify(activeFrame.rawSnippet, null, 2)}</pre>
                </details>
              </div>

              <div className="sse-stage-box">
                <div className="sse-stage-head">
                  <span>
                    <span className="sse-step-num">2</span>Sổ lệnh 3 bước giá trực tiếp · {activeFrame.symbol}
                    {sseMeta?.session && sseMeta.session !== session ? ` (${sseMeta.session})` : ''}
                  </span>
                  <span className="mono" style={{ color: C_MUTED }}>
                    Mid: {activeFrame.normalized?.mid != null ? `${Math.round(activeFrame.normalized.mid).toLocaleString('en-US')} đ` : '—'}
                  </span>
                </div>
                {!(activeFrame.dom?.asks || []).some((l: any) => l.price != null) &&
                  !(activeFrame.dom?.bids || []).some((l: any) => l.price != null) && (
                    <div
                      className="callout info"
                      style={{ marginBottom: 6, padding: '6px 10px', fontSize: 11.5, justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
                    >
                      <span>Ngoài giờ khớp lệnh (09:00–15:00) — luồng REST hiện tại chưa có chào giá L1–L3.</span>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '2px 8px', fontSize: 11 }}
                        onClick={startSseReplay}
                      >
                        <Play size={11} /> Phát lại L1–L3
                      </button>
                    </div>
                  )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {(activeFrame.dom?.asks || []).map((l: any) => {
                    const pct = l.vol && activeFrame.dom?.maxVol ? Math.min(100, (l.vol / activeFrame.dom.maxVol) * 100) : 0;
                    return (
                      <div key={`sse-ask-${l.level}`} className="ob-row" style={{ padding: '4px 6px', cursor: 'default' }}>
                        <div className="ob-depth-fill ask" style={{ width: `${pct}%` }} />
                        <span className="ob-cell" style={{ color: '#f87171', fontSize: 11 }}>Bán {l.level}</span>
                        <span className="ob-cell num ob-price-ask">{l.price != null ? Math.round(l.price).toLocaleString('en-US') : '—'}</span>
                        <span className="ob-cell num">{l.vol != null ? Math.round(l.vol).toLocaleString('en-US') : '—'}</span>
                        <span className="ob-cell num" style={{ color: C_MUTED }}>
                          {l.price && l.vol ? fmtVnd(l.price * l.vol) : '—'}
                        </span>
                      </div>
                    );
                  })}
                  <div className="ob-spread-bar" style={{ margin: '2px 0', padding: '4px 8px' }}>
                    <span>Spread: <strong className="mono">{fmtNum(activeFrame.normalized?.spreadBps, 1)} bps</strong></span>
                    <span>OBI: <strong className="mono">{fmtNum(activeFrame.normalized?.obi, 2)}</strong></span>
                    <span>KL khớp: <strong className="mono">{activeFrame.normalized?.dVol != null ? fmtShares(activeFrame.normalized.dVol) : '—'}</strong></span>
                  </div>
                  {(activeFrame.dom?.bids || []).map((l: any) => {
                    const pct = l.vol && activeFrame.dom?.maxVol ? Math.min(100, (l.vol / activeFrame.dom.maxVol) * 100) : 0;
                    return (
                      <div key={`sse-bid-${l.level}`} className="ob-row" style={{ padding: '4px 6px', cursor: 'default' }}>
                        <div className="ob-depth-fill bid" style={{ width: `${pct}%` }} />
                        <span className="ob-cell" style={{ color: '#34d399', fontSize: 11 }}>Mua {l.level}</span>
                        <span className="ob-cell num ob-price-bid">{l.price != null ? Math.round(l.price).toLocaleString('en-US') : '—'}</span>
                        <span className="ob-cell num">{l.vol != null ? Math.round(l.vol).toLocaleString('en-US') : '—'}</span>
                        <span className="ob-cell num" style={{ color: C_MUTED }}>
                          {l.price && l.vol ? fmtVnd(l.price * l.vol) : '—'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="sse-stage-box">
                <div className="sse-stage-head">
                  <span><span className="sse-step-num">3</span>Thống kê &amp; Cảnh báo (3 nhịp)</span>
                  <span className="mono" style={{ color: sseRunning || isAutoMode ? C_GOOD : C_MUTED }}>
                    {activeFrame.stats?.rawCount ?? 0}
                    {sseMeta?.totalQueued ? `/${sseMeta.totalQueued}` : ''} gói
                  </span>
                </div>
                <div className="room-exhaust-metrics" style={{ borderTop: 'none', paddingTop: 0 }}>
                  <div className="room-exhaust-stat">
                    <span>Bản ghi hợp lệ</span>
                    <strong>{activeFrame.stats?.curatedCount ?? 0}</strong>
                  </div>
                  <div className="room-exhaust-stat">
                    <span>Trùng loại bỏ</span>
                    <strong style={{ color: '#fbbf24' }}>{activeFrame.stats?.duplicateCount ?? 0}</strong>
                  </div>
                  <div className="room-exhaust-stat">
                    <span>Gói lỗi/nhiễu</span>
                    <strong style={{ color: '#fbbf24' }}>{activeFrame.stats?.trapCount ?? 0}</strong>
                  </div>
                  <div className="room-exhaust-stat">
                    <span>Cảnh báo bất thường</span>
                    <strong style={{ color: '#f87171' }}>{activeFrame.stats?.alertCount ?? 0}</strong>
                  </div>
                </div>
                <div className="mad-toast-stack" aria-live="polite">
                  {activeToasts.length > 0 ? (
                    activeToasts.map((t: any) => (
                      <div key={t.id} className={`mad-toast-item ${t.priority === 'P2' ? 'p2' : ''}`}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, marginBottom: 2 }}>
                          <span>{t.priority} · {t.symbol || ''} · {t.type}</span>
                          <span className="mono">{fmtVnHms(t.ts)}</span>
                        </div>
                        <div>{t.message}</div>
                      </div>
                    ))
                  ) : (
                    <div className="small-caption" style={{ margin: 0 }}>
                      Đang tích lũy cửa sổ MAD (cần tối thiểu 10 tick liên tiếp và dai dẳng 3 tick vượt ±3σ)...
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      <section className="neon-section-block">
        <SectionHeading
          title="Theo dõi Room &amp; Dòng tiền khối ngoại"
          note="Theo dõi đồng thời sức chứa room ngoại (cổ phiếu &amp; quy đổi tỷ VND), tốc độ tiêu thụ room, lũy kế mua/bán ròng và tác động lên giá/chênh lệch mua–bán."
        />
        <div className="grid-2-weighted">
          <div className="card-panel" id="foreign-room-tracker-panel" style={{ margin: 0 }}>
            <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
              <div className="kpi-card">
                <div className="kpi-label">Room còn lại (cp)</div>
                <div className="kpi-value" style={{ color: C_LARGE, fontSize: 16 }}>
                  {fmtShares(foreignTracker.latestRemain)}
                </div>
                <div className="kpi-sub">
                  {foreignTracker.latestRemainValueVnd != null
                    ? `Sức chứa ≈ ${fmtVnd(foreignTracker.latestRemainValueVnd)} đ`
                    : 'Dư địa sở hữu'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Room tổng (cp)</div>
                <div className="kpi-value" style={{ color: C_LARGE, fontSize: 16 }}>
                  {fmtShares(foreignTracker.latestRoom)}
                </div>
                <div className="kpi-sub">
                  Đã dùng: {foreignTracker.consumedPct != null ? `${foreignTracker.consumedPct.toFixed(1)}%` : '—'}
                </div>
              </div>
              <div
                className="kpi-card"
                data-neon={
                  foreignTracker.riskBand === 'CRITICAL'
                    ? 'bear'
                    : foreignTracker.riskBand === 'SUFFICIENT'
                      ? 'bull'
                      : undefined
                }
              >
                <div className="kpi-label">Tỷ lệ dư địa (%)</div>
                <div className="kpi-value" style={{
                  fontSize: 16,
                  color: foreignTracker.riskBand === 'CRITICAL' ? C_BAD
                    : foreignTracker.riskBand === 'LOW' || foreignTracker.riskBand === 'WATCH' ? '#fbbf24'
                    : C_GOOD,
                }}>
                  {foreignTracker.remainPct != null ? `${foreignTracker.remainPct.toFixed(2)}%` : '—'}
                </div>
                <div className="kpi-sub">
                  Δ phiên:{' '}
                  {foreignTracker.changePctPoints != null
                    ? `${foreignTracker.changePctPoints >= 0 ? '+' : ''}${foreignTracker.changePctPoints.toFixed(2)}%`
                    : '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Tốc độ dùng room</div>
                <div className="kpi-value" style={{ fontSize: 16, color: C_TEXT }}>
                  {foreignTracker.roomBurnRatePctPtsPerHr != null
                    ? `${foreignTracker.roomBurnRatePctPtsPerHr >= 0 ? '−' : '+'}${Math.abs(foreignTracker.roomBurnRatePctPtsPerHr).toFixed(2)}%/h`
                    : '—'}
                </div>
                <div className="kpi-sub">
                  {foreignTracker.estHoursToCritical5Pct != null
                    ? `Chạm 5%: ~${foreignTracker.estHoursToCritical5Pct.toFixed(1)}h`
                    : foreignTracker.roomBurnRateSharesPerHr != null
                      ? `${fmtShares(Math.abs(foreignTracker.roomBurnRateSharesPerHr))}/h`
                      : 'Chuỗi ngắn'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Ngưỡng quản trị</div>
                <div className="kpi-value" style={{
                  fontSize: 15,
                  color: foreignTracker.riskBand === 'CRITICAL' ? C_BAD
                    : foreignTracker.riskBand === 'LOW' || foreignTracker.riskBand === 'WATCH' ? '#fbbf24'
                    : foreignTracker.riskBand === 'SUFFICIENT' ? C_GOOD : C_TEXT,
                }}>
                  {foreignTracker.riskBand === 'NO_DATA' ? 'CHƯA CÓ'
                    : foreignTracker.riskBand === 'CRITICAL' ? 'CẠN <5%'
                    : foreignTracker.riskBand === 'LOW' ? 'THẤP <10%'
                    : foreignTracker.riskBand === 'WATCH' ? 'THEO DÕI <20%' : 'AN TOÀN'}
                </div>
                <div className="kpi-sub">Ngưỡng 5% / 10% / 20%</div>
              </div>
            </div>

            {foreignTracker.roomSeries.length > 0 ? (
              <PlotlyChart
                data={roomChartData}
                height={280}
                layout={{
                  xaxis: { title: 'Giờ (UTC+7)' },
                  yaxis: { title: 'Khối lượng (tr cp)', automargin: true },
                  yaxis2: { title: '% còn lại', overlaying: 'y', side: 'right', range: [0, 105], gridcolor: 'rgba(0,0,0,0)' },
                  margin: { l: 64, r: 56, t: 44, b: 44 },
                  legend: { orientation: 'h', y: 1.15, x: 0 },
                  shapes: [
                    { type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y2', y0: 20, y1: 20, line: { color: '#fbbf24', width: 1, dash: 'dot' } },
                    { type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y2', y0: 10, y1: 10, line: { color: C_BAD, width: 1, dash: 'dot' } },
                    { type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y2', y0: 5, y1: 5, line: { color: C_BAD, width: 1, dash: 'dash' } },
                  ],
                }}
                alt={`Room foreign flow của ${tapeSym} theo thời gian, gồm remain, total (triệu cp) và phần trăm còn lại.`}
              />
            ) : (
              <div className="callout info" style={{ marginTop: 12 }}>
                <span>Chưa có chuỗi room hợp lệ trong cửa sổ đang xem.</span>
              </div>
            )}

            {/* Room Exhaustion Alert Component */}
            {(() => {
              const ex = foreignTracker.exhaustionAlert;
              const levelCls =
                ex.level === 'EXHAUSTED' || ex.level === 'CRITICAL'
                  ? 'critical'
                  : ex.level === 'WARNING'
                    ? 'warning'
                    : ex.level === 'WATCH'
                      ? 'watch'
                      : 'stable';
              const trendText =
                ex.trendDirection === 'ACCELERATING'
                  ? 'Hút nhanh hơn (Tăng tốc)'
                  : ex.trendDirection === 'DECELERATING'
                    ? 'Hút chậm lại'
                    : ex.trendDirection === 'REFILLING'
                      ? 'Đang hở room trở lại'
                      : ex.trendDirection === 'STEADY'
                        ? 'Tiêu thụ đều'
                        : 'Chưa đủ chuỗi';
              return (
                <div className={`room-exhaust-card ${levelCls}`} id="room-exhaustion-alert-card" role="status">
                  <div className="room-exhaust-top">
                    <span className="room-exhaust-title">
                      <AlertTriangle size={14} color={levelCls === 'critical' ? '#f87171' : levelCls === 'warning' ? '#fbbf24' : '#38bdf8'} />
                      <span>Cảnh báo Tốc độ Cạn Room ({tapeSym}): {ex.headline}</span>
                    </span>
                    <span className={`room-risk-pill ${levelCls === 'critical' ? 'critical' : levelCls === 'warning' ? 'low' : levelCls === 'watch' ? 'watch' : 'sufficient'}`}>
                      {ex.level}
                    </span>
                  </div>
                  <div className="small-caption" style={{ margin: 0, color: '#d1d4dc' }}>
                    {ex.explanation}
                  </div>
                  <div className="room-exhaust-metrics">
                    <div className="room-exhaust-stat">
                      <span>Tốc độ dùng room</span>
                      <strong>
                        {ex.decaySpeedPctPtsPerHr != null
                          ? `${ex.decaySpeedPctPtsPerHr >= 0 ? '−' : '+'}${Math.abs(ex.decaySpeedPctPtsPerHr).toFixed(2)} đpt/h`
                          : '—'}
                      </strong>
                    </div>
                    <div className="room-exhaust-stat">
                      <span>Tốc độ (cp/giờ)</span>
                      <strong>
                        {ex.decaySpeedSharesPerHr != null
                          ? `${fmtShares(Math.abs(ex.decaySpeedSharesPerHr))}/h`
                          : '—'}
                      </strong>
                    </div>
                    <div className="room-exhaust-stat">
                      <span>Xu hướng gia tốc</span>
                      <strong>{trendText}</strong>
                    </div>
                    <div className="room-exhaust-stat">
                      <span>Dự kiến chạm 5% / 0%</span>
                      <strong>
                        {ex.estSessionsToCritical5Pct != null || ex.estSessionsToZero != null
                          ? `~${ex.estSessionsToCritical5Pct?.toFixed(1) ?? '—'}p / ~${ex.estSessionsToZero?.toFixed(1) ?? '—'}p`
                          : 'An toàn'}
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })()}

            {foreignTracker.roomConfirmed ? (
              <div className="callout info" style={{ marginTop: 12 }}>
                <span>
                  <strong>{provider} · Room đã xác nhận:</strong> {tapeSym} có chuỗi <code>foreignRemain / foreignRoom</code> hợp lệ
                  {foreignTracker.latestRemainValueVnd != null ? ` (sức chứa ≈ ${fmtVnd(foreignTracker.latestRemainValueVnd)} đ)` : ''}. Đây là hạn mức dư địa sở hữu, không phải dòng tiền mua/bán ròng.
                </span>
              </div>
            ) : (
              <div className="callout info" style={{ marginTop: 12 }}>
                <span>
                  <strong>Trạng thái provenance:</strong> phiên hiện chưa ghi nhận room hợp lệ cho mã đang chọn. Không suy diễn room từ dữ liệu khác.
                </span>
              </div>
            )}
          </div>

          <div className="card-panel neon-dual-glow" id="foreign-net-flow-panel" style={{ margin: 0 }}>
            <SectionHeading title="Dòng tiền ngoại ròng &amp; So sánh Trung bình 10 phiên (MA10)" />
            {foreignTracker.providerSupportsConfirmedFlow ? (
              <>
                <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
                  <div className="kpi-card" data-neon={foreignTracker.netFlowWindow >= 0 ? 'bull' : 'bear'}>
                    <div className="kpi-label">Net flow cửa sổ</div>
                    <div className="kpi-value" style={{ color: foreignTracker.netFlowWindow >= 0 ? C_GOOD : C_BAD, fontSize: 15.5 }}>
                      {foreignTracker.netFlowWindow >= 0 ? '+' : ''}{fmtVnd(foreignTracker.netFlowWindow)} đ
                    </div>
                    <div className="kpi-sub">
                      {sessionData?.foreignNetMeta?.rawUninferred || provider === 'SSI'
                        ? `Dữ liệu thô SSI · chưa suy diễn semantics (${foreignTracker.contractAudit.flowState === 'DERIVED_ROOM' ? '−Δf_remain × Mid' : 'raw'})`
                        : foreignTracker.contractAudit.flowState === 'DERIVED_ROOM'
                          ? 'nội suy −Δf_remain × Mid'
                          : 'buy − sell xác nhận'}
                    </div>
                  </div>
                  <div
                    className="kpi-card"
                    data-neon={(foreignHistory?.summary?.netFlowMa10Vnd ?? 0) >= 0 ? 'bull' : 'bear'}
                  >
                    <div className="kpi-label">MA10 phiên ({tapeSym})</div>
                    <div className="kpi-value" style={{
                      color: (foreignHistory?.summary?.netFlowMa10Vnd ?? 0) >= 0 ? C_GOOD : C_BAD,
                      fontSize: 15.5,
                    }}>
                      {foreignHistory?.summary?.netFlowMa10Vnd != null
                        ? `${foreignHistory.summary.netFlowMa10Vnd >= 0 ? '+' : ''}${fmtVnd(foreignHistory.summary.netFlowMa10Vnd)} đ`
                        : '—'}
                    </div>
                    <div className="kpi-sub">
                      {foreignHistory?.summary?.latestVsAbsMa10Ratio != null
                        ? `Biên độ hôm nay: ×${foreignHistory.summary.latestVsAbsMa10Ratio.toFixed(2)} |MA10|`
                        : `TB ${foreignHistory?.sessionsEvaluated ?? 10} phiên`}
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Tỷ trọng ngoại</div>
                    <div className="kpi-value" style={{ color: C_ACCENT, fontSize: 15.5 }}>
                      {foreignTracker.netParticipationPct != null ? `${foreignTracker.netParticipationPct.toFixed(1)}%` : '—'}
                    </div>
                    <div className="kpi-sub">
                      {foreignTracker.grossForeignSharePct != null
                        ? `Gross: ${foreignTracker.grossForeignSharePct.toFixed(1)}% GTGD`
                        : 'trên GTGD cửa sổ'}
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Tác động giá (Impulse)</div>
                    <div className="kpi-value" style={{ fontSize: 13.5, color: '#f0f3fa' }}>
                      {foreignTracker.impulseStats.regimeVerdict}
                    </div>
                    <div className="kpi-sub">
                      {foreignTracker.impulseStats.posReturnBpsMean != null
                        ? `ΔMid(+): ${foreignTracker.impulseStats.posReturnBpsMean >= 0 ? '+' : ''}${foreignTracker.impulseStats.posReturnBpsMean.toFixed(2)} bps`
                        : 'theo phản ứng Mid'}
                    </div>
                  </div>
                </div>
                {foreignTracker.flowSeries.length > 0 ? (
                  <PlotlyChart
                    data={flowChartData}
                    height={220}
                    layout={{
                      xaxis: { title: 'Giờ (UTC+7)' },
                      yaxis: { title: 'Net từng nhịp (đ)' },
                      yaxis2: { title: 'Lũy kế ròng (đ)', overlaying: 'y', side: 'right', gridcolor: 'rgba(0,0,0,0)' },
                      legend: { orientation: 'h', y: 1.16, x: 0 },
                      margin: { l: 58, r: 58, t: 36, b: 38 },
                    }}
                    alt="Dòng tiền ngoại ròng từng nhịp và đường lũy kế ròng theo thời gian."
                  />
                ) : null}

                {Array.isArray(foreignHistory?.series) &&
                  foreignHistory.series.filter((pt: any) => pt.foreignNetVnd !== null).length >= 2 && (
                  <div style={{ marginTop: 10 }}>
                    <PlotlyChart
                      data={foreignHistChartData}
                      height={220}
                      title={`Đối chiếu Dòng tiền Ngoại 10 phiên vs Đường MA10 (${tapeSym})`}
                      layout={{
                        xaxis: { type: 'category' },
                        yaxis: { title: 'tỷ VND', zeroline: true },
                        legend: { orientation: 'h', y: 1.09, x: 0 },
                        margin: { l: 50, r: 18, t: 74, b: 32 },
                      }}
                      alt={`So sánh giá trị mua bán ròng từng phiên với trung bình trượt 10 phiên của ${tapeSym}.`}
                    />
                  </div>
                )}

                {(foreignTracker.impulseStats.posSpreadBpsMean != null || foreignTracker.impulseStats.negSpreadBpsMean != null) && (
                  <div className="small-caption" style={{ marginTop: 8, marginBottom: 0 }}>
                    Vi cấu trúc khi NN giao dịch: Spread TB lúc mua ròng{' '}
                    <strong>{fmtNum(foreignTracker.impulseStats.posSpreadBpsMean, 1)} bps</strong> vs lúc bán ròng{' '}
                    <strong>{fmtNum(foreignTracker.impulseStats.negSpreadBpsMean, 1)} bps</strong>.
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="callout info">
                  Nguồn {provider} chưa có bước nhảy room hay dòng tiền ròng trong cửa sổ lọc hiện tại. Khi có tick mới hoặc mở rộng cửa sổ giờ, biểu đồ dòng tiền ngoại &amp; MA10 sẽ tự động hiển thị.
                </div>
                {Array.isArray(foreignHistory?.series) &&
                  foreignHistory.series.filter((pt: any) => pt.dailyRoomDeltaPctPts !== null).length >= 2 && (
                  <PlotlyChart
                    data={foreignRoomHistChartData}
                    height={220}
                    title={`Biến động Room Ngoại 10 phiên vs MA10 (${tapeSym} · ${provider})`}
                    layout={{
                      xaxis: { type: 'category' },
                      yaxis: { title: 'đpt', zeroline: true },
                      margin: { l: 50, r: 18, t: 62, b: 34 },
                    }}
                    alt={`Biến động room ngoại 10 phiên so với MA10 của ${tapeSym}.`}
                  />
                )}
              </>
            )}
          </div>
        </div>

        <div className="card-panel neon-dual-glow" id="foreign-watchlist-table-card" style={{ margin: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <SectionHeading title="Room &amp; Dư địa ngoại theo Watchlist" note="Nhấn vào mã để chuyển biểu đồ chi tiết phía trên; tách bạch trạng thái Room vs Flow theo hợp đồng nguồn." />
            <button
              type="button"
              className="btn"
              onClick={() => downloadCsv(
                `foreign-room-${session}-${tapeSym}.csv`,
                ['symbol', 'foreignRemainShares', 'foreignRoomShares', 'remainPct', 'remainValueVnd', 'foreignNetVal', 'roomStatus', 'flowStatus', 'semanticsFlag'],
                (sessionData?.watchlist || []).map((r: any) => [
                  r.symbol,
                  r.foreignRemain ?? '',
                  r.foreignRoom ?? '',
                  r.foreignRemainPct != null ? r.foreignRemainPct.toFixed(4) : '',
                  r.foreignRemainValueVnd != null ? Math.round(r.foreignRemainValueVnd) : '',
                  r.foreignNetVal ?? '',
                  r.foreignRemainPct != null ? 'ROOM_CONFIRMED' : 'ROOM_MISSING',
                  r.foreignNetVal == null
                    ? 'FLOW_MISSING'
                    : r.foreignFlowSource === 'DERIVED_ROOM'
                      ? 'FLOW_DERIVED_ROOM'
                      : 'FLOW_CONFIRMED',
                  r.foreignNetSemantics ??
                    (r.foreignNetVal == null
                      ? 'MISSING'
                      : provider === 'SSI'
                        ? 'RAW_UNINFERRED'
                        : 'CONFIRMED_SEMANTICS'),
                ]),
              )}
            >
              <Download size={14} /> Tải CSV tracker
            </button>
          </div>
          {(sessionData?.foreignNetMeta?.rawUninferred || provider === 'SSI') && (
            <div className="callout info" style={{ marginTop: 10, marginBottom: 10 }}>
              <span>
                <strong>Lưu ý dữ liệu khối ngoại SSI:</strong> Giá trị dòng tiền ròng hiển thị trực tiếp từ dữ liệu gốc của sàn và được gắn nhãn minh bạch để bạn đối chiếu cùng tỷ lệ room ngoại còn lại.
              </span>
            </div>
          )}
          <div className="table-wrap">
            <table className="neo-table compact">
              <thead>
                <tr>
                  <th>Mã</th>
                  <th className="num">Room còn lại (cp)</th>
                  <th className="num">Tổng room (cp)</th>
                  <th className="num">% Còn lại</th>
                  <th className="num">Sức chứa (VND)</th>
                  <th className="num">NN ròng (phiên)</th>
                  <th>Trạng thái Room</th>
                  <th>Nguồn dòng tiền</th>
                </tr>
              </thead>
              <tbody>
                {(sessionData?.watchlist || []).map((r: any) => {
                  const remainVal =
                    r.foreignRemainValueVnd != null
                      ? r.foreignRemainValueVnd
                      : r.foreignRemain != null && r.midLast != null
                        ? Number(r.foreignRemain) * Number(r.midLast)
                        : null;
                  const roomOk = r.foreignRemainPct != null && Number.isFinite(r.foreignRemainPct);
                  const isRawUninferred = Boolean(
                    r.foreignNetVal != null && (r.foreignNetRawUninferred || provider === 'SSI'),
                  );
                  return (
                    <tr key={r.symbol} className={r.symbol === tapeSym ? 'active-tape-row' : undefined}>
                      <td>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '2px 8px', fontSize: 12, fontWeight: 700 }}
                          onClick={() => selectTapeSymbol(r.symbol, true)}
                          aria-label={`Chọn mã ${r.symbol} trong bảng theo dõi khối ngoại`}
                        >
                          {r.symbol}
                        </button>
                      </td>
                      <td className="num">{fmtShares(r.foreignRemain)}</td>
                      <td className="num">{fmtShares(r.foreignRoom)}</td>
                      <td className="num">{roomOk ? `${Number(r.foreignRemainPct).toFixed(2)}%` : '—'}</td>
                      <td className="num">{remainVal != null ? `${fmtVnd(remainVal)} đ` : '—'}</td>
                      <td className="num">
                        {r.foreignNetVal != null
                          ? `${Number(r.foreignNetVal) >= 0 ? '+' : ''}${fmtVnd(r.foreignNetVal)} đ`
                          : '—'}
                      </td>
                      <td>
                        <span className={`room-risk-pill ${roomOk ? 'sufficient' : 'nodata'}`}>
                          {roomOk ? 'Đã xác nhận' : 'Chưa có'}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`room-risk-pill ${
                            r.foreignNetVal == null
                              ? 'nodata'
                              : isRawUninferred || r.foreignFlowSource === 'DERIVED_ROOM'
                                ? 'watch'
                                : 'sufficient'
                          }`}
                          title={
                            isRawUninferred
                              ? 'Giá trị trực tiếp từ nguồn SSI'
                              : undefined
                          }
                        >
                          {r.foreignNetVal == null
                            ? 'Chưa có'
                            : isRawUninferred
                              ? `Dữ liệu gốc (${r.foreignFlowSource === 'DERIVED_ROOM' ? 'ΔRoom' : 'SSI'})`
                              : r.foreignFlowSource === 'DERIVED_ROOM'
                                ? 'Suy từ ΔRoom'
                                : 'Mua − Bán trực tiếp'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="small-caption" style={{ marginBottom: 0 }}>
            <strong>Ghi chú nguồn dữ liệu:</strong> Dư địa sở hữu tính bằng tỷ lệ room còn lại trên tổng room (quy đổi VND theo giá mid gần nhất); dòng tiền ròng ưu tiên trực tiếp từ cặp Mua − Bán, hoặc ước tính từ biến động room khi thiếu dữ liệu đối ứng.
          </div>
        </div>
      </section>

      <WatchlistHeatmap
        symbols={symbols}
        watchlist={sessionData?.watchlist || []}
        barsLhs={sessionData?.barsLhs || []}
        loading={sessionLoading}
        activeSymbol={tapeSym}
        onSelectSymbol={(sym) => selectTapeSymbol(sym, true)}
      />

      <LiquidityHeatmap
        symbols={symbols}
        watchlist={sessionData?.watchlist || []}
        barsLhs={sessionData?.barsLhs || []}
        loading={sessionLoading}
        activeSymbol={tapeSym}
        onSelectSymbol={(sym) => selectTapeSymbol(sym, true)}
      />

      {availableSyms.length > 0 && (
        <div
          id="intraday-tape-section"
          className={`tv-chart-frame ${tapeExpanded ? 'expanded' : ''}`}
          aria-label={`Biểu đồ TradingView băng thanh khoản ${tapeSym}`}
        >
          {/* Tier 1: Symbol + Clean Unboxed Session Stats + Quick Actions */}
          <div className="tv-tape-head">
            <div className="tv-tape-title-group">
              <div className="tv-symbol-badge">
                <label htmlFor="tape-sym-select" className="field-label" style={{ margin: 0, color: '#f0f3fa', fontSize: 13 }}>
                  Băng nội phiên
                </label>
                <select
                  id="tape-sym-select"
                  className="tv-select-compact"
                  value={tapeSym}
                  onChange={(e) => setTapeSym(e.target.value)}
                >
                  {availableSyms.map((sym) => (
                    <option key={sym} value={sym}>
                      {sym}
                    </option>
                  ))}
                </select>
              </div>
              <div className="tv-tape-meta-inline">
                <span>
                  Biến động:{' '}
                  <strong
                    className="mono"
                    style={{
                      color:
                        tapeViewModel.summary.changePct == null
                          ? '#d1d4dc'
                          : tapeViewModel.summary.changePct >= 0
                            ? '#34d399'
                            : '#f87171',
                    }}
                  >
                    {tapeViewModel.summary.changePct != null
                      ? `${tapeViewModel.summary.changePct >= 0 ? '+' : ''}${tapeViewModel.summary.changePct.toFixed(2)}%`
                      : '—'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Cao / Thấp:{' '}
                  <strong className="mono" style={{ color: '#d1d4dc' }}>
                    {tapeViewModel.summary.sessionHighMid != null
                      ? Math.round(tapeViewModel.summary.sessionHighMid).toLocaleString('en-US')
                      : '—'}{' '}
                    /{' '}
                    {tapeViewModel.summary.sessionLowMid != null
                      ? Math.round(tapeViewModel.summary.sessionLowMid).toLocaleString('en-US')
                      : '—'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Spread TB:{' '}
                  <strong className="mono" style={{ color: '#d1d4dc' }}>
                    {tapeViewModel.summary.avgSpreadBps != null
                      ? `${tapeViewModel.summary.avgSpreadBps.toFixed(1)} bps`
                      : '—'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span className="mono">{tapeViewModel.summary.tickCount.toLocaleString('en-US')} tick</span>
              </div>
            </div>

            <div className="tv-toolbar-right">
              {onJumpToPage && tapeSym && (
                <>
                  <button
                    type="button"
                    className="tv-tool-btn"
                    onClick={() => onJumpToPage('liquidity', tapeSym)}
                  >
                    LHS {tapeSym} →
                  </button>
                  <button
                    type="button"
                    className="tv-tool-btn"
                    onClick={() => onJumpToPage('execution-cost', tapeSym)}
                  >
                    Chi phí {tapeSym} →
                  </button>
                </>
              )}
              <button
                type="button"
                className="tv-tool-btn"
                onClick={() => setTapeExpanded((v) => !v)}
                aria-label={tapeExpanded ? 'Thu gọn biểu đồ' : 'Phóng to biểu đồ'}
                title={tapeExpanded ? 'Thu gọn (Esc)' : 'Phóng to'}
              >
                {tapeExpanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
            </div>
          </div>

          {/* Tier 2: Timeframe Filter & Layer Toggles */}
          <div className="tv-tape-controls-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {liveOverlayEnabled && liveTapeRows.length > 0 && (
                <div className="tv-seg-group" role="group" aria-label="Nguồn băng nội phiên">
                  <button
                    type="button"
                    id="tape-src-live-btn"
                    className={`tv-seg-btn ${tapeSourceMode === 'live' ? 'active' : ''}`}
                    aria-pressed={tapeSourceMode === 'live'}
                    onClick={() => setTapeSourceMode('live')}
                  >
                    Luồng Live (Server)
                  </button>
                  <button
                    type="button"
                    id="tape-src-hist-btn"
                    className={`tv-seg-btn ${tapeSourceMode === 'historical' ? 'active' : ''}`}
                    aria-pressed={tapeSourceMode === 'historical'}
                    onClick={() => setTapeSourceMode('historical')}
                  >
                    Full phiên tĩnh
                  </button>
                </div>
              )}
              <div className="tv-seg-group" role="group" aria-label="Khung thời gian trong phiên">
                {TAPE_WINDOWS.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className={`tv-seg-btn ${tapeWindow === w.id ? 'active' : ''}`}
                    aria-pressed={tapeWindow === w.id}
                    onClick={() => setTapeWindow(w.id)}
                  >
                    {w.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`tv-tool-btn ${showRefLine ? 'active' : ''}`}
                onClick={() => setShowRefLine((v) => !v)}
                aria-pressed={showRefLine}
              >
                {tapeViewModel.summary.refPrice !== null ? 'Tham chiếu' : 'Mốc mở phiên'}
              </button>
              <button
                type="button"
                className={`tv-tool-btn ${showTrades ? 'active' : ''}`}
                onClick={() => setShowTrades((v) => !v)}
                aria-pressed={showTrades}
              >
                Giá khớp
              </button>
              <button
                type="button"
                className={`tv-tool-btn ${showAlertMarkers ? 'active' : ''}`}
                onClick={() => setShowAlertMarkers((v) => !v)}
                aria-pressed={showAlertMarkers}
              >
                Cảnh báo{alertMarkers.length > 0 ? ` (${alertMarkers.length})` : ''}
              </button>
              <button
                type="button"
                className={`tv-tool-btn ${showSpreadPane ? 'active' : ''}`}
                onClick={() => setShowSpreadPane((v) => !v)}
                aria-pressed={showSpreadPane}
              >
                Spread (bps)
              </button>
              {(tapeWindow !== 'ALL' || !showTrades || !showAlertMarkers || showSpreadPane || !showRefLine) && (
                <button
                  type="button"
                  className="tv-tool-btn"
                  onClick={() => {
                    setTapeWindow('ALL');
                    setShowRefLine(true);
                    setShowTrades(true);
                    setShowAlertMarkers(true);
                    setShowSpreadPane(false);
                  }}
                  title="Đặt lại khung giờ và lớp hiển thị mặc định"
                >
                  Đặt lại
                </button>
              )}
            </div>
          </div>

          {/* Structured Telemetry Grid (Crosshair Responsive) */}
          <div className="tv-tape-telemetry-grid" aria-live="polite">
            <div className="tv-tape-cell">
              <span className="tv-tape-cell-label">Thời điểm (UTC+7)</span>
              <span className="tv-tape-cell-val" style={{ color: '#7dd3fc' }}>
                {activeHudRow ? fmtVnHms(activeHudRow.ts) : '—'}
              </span>
            </div>
            <div className="tv-tape-cell">
              <span className="tv-tape-cell-label">Giá Mid</span>
              <span className="tv-tape-cell-val">
                {activeHudRow?.mid != null ? `${Math.round(activeHudRow.mid).toLocaleString('en-US')} đ` : '—'}
              </span>
            </div>
            <div className="tv-tape-cell">
              <span className="tv-tape-cell-label">Giá khớp gần nhất</span>
              <span className="tv-tape-cell-val">
                {activeHudRow?.last_price != null
                  ? `${Math.round(activeHudRow.last_price).toLocaleString('en-US')} đ`
                  : '—'}
              </span>
            </div>
            <div className="tv-tape-cell">
              <span className="tv-tape-cell-label">Spread</span>
              <span className="tv-tape-cell-val" style={{ color: '#fbbf24' }}>
                {activeHudRow?.spread_bps != null ? `${fmtNum(activeHudRow.spread_bps, 2)} bps` : '—'}
              </span>
            </div>
            <div className="tv-tape-cell">
              <span className="tv-tape-cell-label">Bid 3 mức (+)</span>
              <span className="tv-tape-cell-val" style={{ color: '#34d399' }}>
                {activeHudRow?.depth_bid_vnd != null ? `${fmtVnd(activeHudRow.depth_bid_vnd)} đ` : '—'}
              </span>
            </div>
            <div className="tv-tape-cell">
              <span className="tv-tape-cell-label">Ask 3 mức (−)</span>
              <span className="tv-tape-cell-val" style={{ color: '#f87171' }}>
                {activeHudRow?.depth_ask_vnd != null ? `${fmtVnd(activeHudRow.depth_ask_vnd)} đ` : '—'}
              </span>
            </div>
            <div className="tv-tape-cell">
              <span className="tv-tape-cell-label">Cân bằng OBI</span>
              <span
                className="tv-tape-cell-val"
                style={{
                  color:
                    activeHudRow?.obi == null
                      ? '#d1d4dc'
                      : activeHudRow.obi >= 0
                        ? '#34d399'
                        : '#f87171',
                }}
              >
                {activeHudRow?.obi != null
                  ? `${activeHudRow.obi >= 0 ? '+' : ''}${fmtNum(activeHudRow.obi, 2)}`
                  : '—'}
              </span>
            </div>
          </div>

          <div className="tv-chart-canvas">
            {tapeLoading && !usingLiveTape ? (
              <div className="small-caption" style={{ padding: 12 }}>
                Đang tải băng giao dịch nội phiên của {tapeSym}…
              </div>
            ) : tapeData.length > 0 ? (
              <PlotlyChart
                data={tapeData}
                height={tapeExpanded ? Math.max(500, window.innerHeight - 210) : showSpreadPane ? 500 : 440}
                crosshair
                onHoverX={(xVal) => setHoveredVnIso((prev) => (prev === xVal ? prev : xVal))}
                onClickPoint={(pt) => {
                  if (pt.customdata?.session_date && pt.customdata?.symbol && onInspectAlert) {
                    onInspectAlert(pt.customdata);
                  }
                }}
                layout={
                  showSpreadPane
                    ? {
                        xaxis: { title: 'Giờ giao dịch (UTC+7 · vùng mờ = nghỉ trưa 11:30–13:00)', anchor: 'y3' },
                        yaxis: {
                          side: 'right',
                          domain: [0.56, 1.0],
                          title: { text: 'Giá (đ)', font: { size: 11, color: '#94a3b8' }, standoff: 6 },
                        },
                        yaxis2: {
                          side: 'right',
                          domain: [0.30, 0.49],
                          title: { text: 'Spread (bps)', font: { size: 11, color: '#94a3b8' }, standoff: 6 },
                          rangemode: 'tozero',
                        },
                        yaxis3: {
                          side: 'right',
                          domain: [0.0, 0.23],
                          title: { text: 'Bid/Ask (tỷ đ)', font: { size: 11, color: '#94a3b8' }, standoff: 6 },
                          range: [-tapeViewModel.depthAbsRangeB, tapeViewModel.depthAbsRangeB],
                          zeroline: true,
                          zerolinecolor: '#475569',
                          zerolinewidth: 1.2,
                        },
                        shapes: tapeViewModel.lunchBreakShapes,
                        legend: { orientation: 'h', yanchor: 'bottom', y: 1.03, x: 0 },
                        margin: { l: 18, r: 86, t: 44, b: 44 },
                      }
                    : {
                        xaxis: { title: 'Giờ giao dịch (UTC+7 · vùng mờ = nghỉ trưa 11:30–13:00)', anchor: 'y2' },
                        yaxis: {
                          side: 'right',
                          domain: [0.40, 1.0],
                          title: { text: 'Giá (đ)', font: { size: 11, color: '#94a3b8' }, standoff: 6 },
                        },
                        yaxis2: {
                          side: 'right',
                          domain: [0.0, 0.33],
                          title: { text: 'Bid/Ask (tỷ đ)', font: { size: 11, color: '#94a3b8' }, standoff: 6 },
                          range: [-tapeViewModel.depthAbsRangeB, tapeViewModel.depthAbsRangeB],
                          zeroline: true,
                          zerolinecolor: '#475569',
                          zerolinewidth: 1.2,
                        },
                        shapes: tapeViewModel.lunchBreakShapes,
                        legend: { orientation: 'h', yanchor: 'bottom', y: 1.03, x: 0 },
                        margin: { l: 18, r: 86, t: 44, b: 44 },
                      }
                }
                alt={`Băng giao dịch nội phiên thiết kế lại của ${tapeSym}: Mid, giá tham chiếu, giá khớp, cảnh báo và độ sâu Bid dương / Ask âm đối xứng.`}
              />
            ) : (
              <div className="callout info" style={{ margin: 12 }}>
                Không có tick khớp khung giờ đã chọn ({tapeWindow}). Thử chọn &ldquo;Toàn phiên&rdquo;.
              </div>
            )}
          </div>
        </div>
      )}

      {availableSyms.length > 0 && tapeSym && (
        <OrderBookImbalance
          symbol={tapeSym}
          rows={filteredTapeRows}
          focusRow={activeHudRow}
          loading={tapeLoading && !usingLiveTape}
          windowLabel={TAPE_WINDOWS.find((w) => w.id === tapeWindow)?.label}
          emptyHint={
            isSessionMissingBook
              ? `Phiên ${session} ngoài giờ khớp lệnh nên chỉ có giá khớp/OHLC, chưa có sổ chào giá L1–L3 cho ${tapeSym}.${latestBookSession ? ` Chọn phiên ${latestBookSession} hoặc bấm "Phát lại phiên mẫu" để xem áp lực sổ lệnh đầy đủ.` : ''}`
              : undefined
          }
        />
      )}

      <section className="neon-section-block">
        <SectionHeading
          title="Bảng theo dõi cổ phiếu · Trạng thái gần nhất theo mã"
          note="Nhấp tiêu đề cột để sắp xếp, nhấp dòng hoặc dùng phím ↑ / ↓ để chuyển mã trên biểu đồ."
        />
        {sortedWatchlist.length === 0 ? (
          <div className="callout info" style={{ margin: 0 }}>
            Không có snapshot phù hợp bộ lọc. Chọn mã khác hoặc kiểm tra lại nguồn dữ liệu.
          </div>
        ) : (
          <div className="card-panel neon-dual-glow" style={{ margin: 0 }} tabIndex={0} onKeyDown={handleWatchlistKeyDown}>
          <div className="table-wrap">
            <table className="neo-table">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      className={`sort-th-btn ${sortKey === 'symbol' ? 'active' : ''}`}
                      onClick={() => toggleSort('symbol')}
                    >
                      Mã {renderSortIcon('symbol')}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className={`sort-th-btn ${sortKey === 'groupLabel' ? 'active' : ''}`}
                      onClick={() => toggleSort('groupLabel')}
                    >
                      Nhóm {renderSortIcon('groupLabel')}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className={`sort-th-btn ${sortKey === 'lhs' ? 'active' : ''}`}
                      onClick={() => toggleSort('lhs')}
                    >
                      LHS trong phiên {renderSortIcon('lhs')}
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${sortKey === 'midLast' ? 'active' : ''}`}
                      onClick={() => toggleSort('midLast')}
                    >
                      {renderSortIcon('midLast')} Mid cuối (đ)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${sortKey === 'spreadBps' ? 'active' : ''}`}
                      onClick={() => toggleSort('spreadBps')}
                    >
                      {renderSortIcon('spreadBps')} Spread (bps)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${sortKey === 'volatilityBps' ? 'active' : ''}`}
                      onClick={() => toggleSort('volatilityBps')}
                    >
                      {renderSortIcon('volatilityBps')} σ 1m (bps)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${sortKey === 'depthBidB' ? 'active' : ''}`}
                      onClick={() => toggleSort('depthBidB')}
                    >
                      {renderSortIcon('depthBidB')} Depth bid (tỷ đ)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${sortKey === 'obi' ? 'active' : ''}`}
                      onClick={() => toggleSort('obi')}
                    >
                      {renderSortIcon('obi')} OBI
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${sortKey === 'cumVolM' ? 'active' : ''}`}
                      onClick={() => toggleSort('cumVolM')}
                    >
                      {renderSortIcon('cumVolM')} KL phiên (triệu cp)
                    </button>
                  </th>
                  <th>Thao tác nhanh</th>
                </tr>
              </thead>
              <tbody>
                {sortedWatchlist.map((row: any) => {
                  const isActiveTape = row.symbol === tapeSym;
                  const alertTotal = Number(row.alertCount ?? 0);
                  const rareTotal = Number(row.rareAlertCount ?? 0);
                  return (
                    <tr
                      key={row.symbol}
                      className={`clickable-row ${isActiveTape ? 'active-tape-row' : ''}`}
                      onClick={() => selectTapeSymbol(row.symbol, false)}
                    >
                      <td className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {row.symbol}
                          {alertTotal > 0 && (
                            <span
                              className={`wl-alert-badge ${rareTotal > 0 ? 'rare' : ''}`}
                              title={`${alertTotal} cảnh báo trong phiên (${rareTotal} P1/P2)`}
                            >
                              {rareTotal > 0 ? `${rareTotal} P1/P2` : `${alertTotal} CB`}
                            </span>
                          )}
                        </span>
                      </td>
                      <td>{row.groupLabel}</td>
                      <td>
                        <Sparkline
                          values={row.lhsSeries}
                          color={row.group === 'thin' ? C_THIN : C_LARGE}
                        />
                      </td>
                      <td className="num">
                        {row.midLast !== null ? Math.round(row.midLast).toLocaleString('en-US') : '—'}
                      </td>
                      <td className="num">{fmtNum(row.spreadBps, 1)}</td>
                      <td className="num">{fmtNum(row.volatilityBps, 1)}</td>
                      <td className="num">{fmtNum(row.depthBidB, 2)}</td>
                      <td className="num">{fmtNum(row.obi, 2)}</td>
                      <td className="num">{fmtNum(row.cumVolM, 2)}</td>
                      <td>
                        <div className="quick-actions-cell">
                          <button
                            type="button"
                            className="quick-action-btn"
                            aria-label={`Soi băng nội phiên ${row.symbol}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectTapeSymbol(row.symbol, true);
                            }}
                          >
                            Băng
                          </button>
                          {onJumpToPage && (
                            <>
                              <button
                                type="button"
                                className="quick-action-btn"
                                aria-label={`Xem LHS của ${row.symbol}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onJumpToPage('liquidity', row.symbol);
                                }}
                              >
                                LHS
                              </button>
                              <button
                                type="button"
                                className="quick-action-btn"
                                aria-label={`Mô phỏng chi phí ${row.symbol}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onJumpToPage('execution-cost', row.symbol);
                                }}
                              >
                                Chi phí
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                downloadCsv(
                  `neoscope_watchlist_${session}.csv`,
                  [
                    'Mã',
                    'Nhóm',
                    'Mid cuối (đ)',
                    'Spread (bps)',
                    'σ 1m (bps)',
                    'Depth bid (tỷ đ)',
                    'OBI',
                    'KL phiên (triệu cp)',
                    'Cảnh báo',
                  ],
                  sortedWatchlist.map((r: any) => [
                    r.symbol,
                    r.groupLabel,
                    r.midLast !== null ? Math.round(r.midLast) : '',
                    r.spreadBps !== null ? r.spreadBps.toFixed(1) : '',
                    r.volatilityBps != null ? Number(r.volatilityBps).toFixed(1) : '',
                    r.depthBidB !== null ? r.depthBidB.toFixed(2) : '',
                    r.obi !== null ? r.obi.toFixed(2) : '',
                    r.cumVolM !== null ? r.cumVolM.toFixed(2) : '',
                    r.alertCount ?? 0,
                  ]),
                );
                setCsvSaved(true);
                window.setTimeout(() => setCsvSaved(false), 1800);
              }}
            >
              <Download size={14} /> Tải watchlist (CSV)
            </button>
            {csvSaved && (
              <span className="inline-feedback-text" role="status">
                Đã xuất neoscope_watchlist_{session}.csv
              </span>
            )}
          </div>
        </div>
      )}
      </section>

      {trendData.length > 0 && (
        <details className="expander" open>
          <summary>Diễn biến thanh khoản liên phiên ({trends.length} phiên)</summary>
          <div className="expander-body">
            <PlotlyChart
              data={trendData}
              height={360}
              crosshair
              title="Xu hướng Spread, Độ sâu và LHS trung vị qua các phiên"
              layout={{
                xaxis: { type: 'category', title: 'Phiên (MM-DD)', anchor: 'y3' },
                yaxis: { domain: [0.68, 1.0], title: 'Spread (bps)' },
                yaxis2: { domain: [0.34, 0.62], title: 'Độ sâu (tỷ đ)' },
                yaxis3: { domain: [0.0, 0.28], title: 'LHS (0–100)', range: [0, 100] },
                legend: { orientation: 'h', yanchor: 'top', y: -0.18, x: 0 },
                margin: { l: 64, r: 22, t: 48, b: 60 },
              }}
              alt="Diễn biến Spread trung vị, Độ sâu và LHS qua các phiên."
            />
          </div>
        </details>
      )}

      <details className="expander">
        <summary>Phạm vi sử dụng &amp; độ bao phủ nghiên cứu</summary>
        <div className="expander-body">
          <div className="callout info">
            <span>
              NeoScope là <strong>công cụ phân tích học thuật</strong> — không phải khuyến nghị
              mua/bán, không đặt lệnh thật, không dự báo giá dài hạn.
            </span>
          </div>
          <div className="metric-grid">
            <div className="metric-card">
              <div className="m-label">Phiên trong tập</div>
              <div className="m-val">{ds.n_sessions ?? '—'}</div>
            </div>
            <div className="metric-card">
              <div className="m-label">Mã trong tập</div>
              <div className="m-val">{ds.n_symbols ?? '—'}</div>
            </div>
            <div className="metric-card">
              <div className="m-label">Điểm dữ liệu đã lưu</div>
              <div className="m-val">{(ds.n_snapshots ?? 0).toLocaleString('en-US')}</div>
            </div>
            <div className="metric-card">
              <div className="m-label">Lệnh kiểm chứng</div>
              <div className="m-val">{(summary?.orders?.n ?? 0).toLocaleString('en-US')}</div>
            </div>
            {q && q.n_raw_total ? (
              <>
                <div className="metric-card">
                  <div className="m-label">Dữ liệu đạt chuẩn</div>
                  <div className="m-val">
                    {((q.n_curated_total / Math.max(q.n_raw_total, 1)) * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="metric-card">
                  <div className="m-label">Bản ghi lặp đã loại</div>
                  <div className="m-val">{(q.n_duplicates_dropped ?? 0).toLocaleString('en-US')}</div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </details>
    </div>
  );
};
