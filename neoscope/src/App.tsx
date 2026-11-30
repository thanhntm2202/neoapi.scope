import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  BellRing,
  BookOpen,
  CandlestickChart,
  CheckSquare,
  Database,
  LayoutDashboard,
  Mail,
  Menu,
  Newspaper,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useRealtimeStream, type ClientRealtimeState } from './hooks/useRealtimeStream';
import {
  HeroBanner,
  NeoFooter,
  PillItem,
  PillRow,
  StatusStrip,
} from './components/ThemeParts';
import { NeoScopeLogo, NeoScopeWordmark } from './components/NeoScopeBrand';
import { GlossaryModal, TermHelpButton } from './components/GlossaryModal';
import { EmailAlertModal, type EmailAlertConfigClient } from './components/EmailAlertModal';
import { fmtNum } from './lib/format';
import {
  computeMarkerPercent,
  defaultThresholdForMode,
  filterSymbolsBySignal,
  getSignalRange,
  getSliderBounds,
  SignalFilterMode,
  snapThresholdToStep,
  SymbolSignal,
} from './lib/symbolFilter';
import { filterSymbolsByQuery } from './lib/tradingview';
import { appendLhsNowSample, type LhsNowSample } from './lib/lhsHistory';
import { buildEffectiveSessionData, shouldApplyRealtimeOverlay } from './lib/effectiveSession';
import {
  computeOfflineReconnectDelayMs,
  isLiveStatusOffline,
  MANUAL_REFRESH_RECONNECT_COOLDOWN_MS,
  mergeLiveStatusWithRealtime,
  shouldAttemptSsiReconnect,
} from './lib/liveReconnect';
import { fetchJsonWithRetry, parseApiJsonResponse } from './lib/safeFetchJson';
import {
  shouldApplySseLiveSyncEvent,
  shouldReloadBootstrapAfterLiveSync,
} from './lib/liveAutoSync';
import { AlertsPage } from './pages/AlertsPage';
import { DataQualityPage } from './pages/DataQualityPage';
import { ExecutionPage } from './pages/ExecutionPage';
import { LiquidityPage } from './pages/LiquidityPage';
import { MethodologyPage } from './pages/MethodologyPage';
import { OverviewPage } from './pages/OverviewPage';
import { ValidationPage } from './pages/ValidationPage';
import { NewsPanel } from './news/NewsPanel';

type PageId =
  | 'overview'
  | 'liquidity'
  | 'execution-cost'
  | 'alerts'
  | 'validation'
  | 'news'
  | 'data-quality'
  | 'methodology';

const PAGE_ORDER: PageId[] = [
  'overview',
  'liquidity',
  'execution-cost',
  'alerts',
  'validation',
  'news',
  'data-quality',
  'methodology',
];

const PAGE_TITLES: Record<PageId, string> = {
  overview: 'Tổng quan thị trường',
  liquidity: 'Thanh khoản · so sánh cấu phần LHS',
  'execution-cost': 'Mô phỏng chi phí thực thi',
  alerts: 'Cảnh báo bất thường',
  validation: 'Kiểm chứng ngoài mẫu',
  news: 'Tin tức & Sự kiện thị trường RSS',
  'data-quality': 'Dữ liệu & chất lượng',
  methodology: 'Phương pháp & giới hạn',
};

const NAV_ANALYSIS: { id: PageId; label: string; icon: React.ReactNode; kbd: string }[] = [
  { id: 'overview', label: 'Tổng quan', icon: <LayoutDashboard size={15} />, kbd: '1' },
  { id: 'liquidity', label: 'Thanh khoản', icon: <BarChart3 size={15} />, kbd: '2' },
  { id: 'execution-cost', label: 'Mô phỏng chi phí', icon: <CandlestickChart size={15} />, kbd: '3' },
  { id: 'alerts', label: 'Cảnh báo', icon: <BellRing size={15} />, kbd: '4' },
  { id: 'validation', label: 'Kiểm chứng', icon: <CheckSquare size={15} />, kbd: '5' },
  { id: 'news', label: 'Tin tức', icon: <Newspaper size={15} />, kbd: '6' },
];

const EMPTY_STRINGS: string[] = [];
const EMPTY_ARR: any[] = [];
const EMPTY_OBJ: Record<string, any> = {};

const NAV_ADMIN: { id: PageId; label: string; icon: React.ReactNode; kbd: string }[] = [
  { id: 'data-quality', label: 'Dữ liệu & chất lượng', icon: <Database size={15} />, kbd: '7' },
  { id: 'methodology', label: 'Phương pháp & giới hạn', icon: <BookOpen size={15} />, kbd: '8' },
];

export function App() {
  const [page, setPage] = useState<PageId>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [dataset, setDataset] = useState<string>('');
  const [boot, setBoot] = useState<any>(null);
  const [bootErr, setBootErr] = useState<string>('');
  const [session, setSession] = useState<string>('');
  const [symbols, setSymbols] = useState<string[]>([]);
  const [sessionData, setSessionData] = useState<any>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshDone, setRefreshDone] = useState(false);
  const [manualSessionTick, setManualSessionTick] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [liveSyncBusy, setLiveSyncBusy] = useState(false);
  const [liveSyncNotice, setLiveSyncNotice] = useState<string>('');
  const [liveStatus, setLiveStatus] = useState<any>(null);
  const [liveOverlayEnabled, setLiveOverlayEnabled] = useState<boolean>(true);
  const {
    realtime,
    connected: rtConnected,
    connecting: rtConnecting,
    error: rtError,
    controlBusy: rtBusy,
    lastLiveSyncEvent,
    sendControl: sendRtControl,
  } = useRealtimeStream(true);
  const [lhsNowSamples, setLhsNowSamples] = useState<LhsNowSample[]>([]);
  const prevLhsSliceKeyRef = useRef<string>('');

  const [focusedAlert, setFocusedAlert] = useState<{
    session_date: string;
    symbol: string;
    ts_ms: number;
    type?: string;
  } | null>(null);
  const [preferredSym, setPreferredSym] = useState<string | null>(null);
  const [preferredExecTsMs, setPreferredExecTsMs] = useState<number | null>(null);
  const [preferredTapeSym, setPreferredTapeSym] = useState<string | null>(null);
  const [providerStatus, setProviderStatus] = useState<any>(null);
  const [providerProbe, setProviderProbe] = useState<any>(null);
  const [neoProbe, setNeoProbe] = useState<any>(null);
  const [probeLoading, setProbeLoading] = useState(false);
  const [ssiReconnecting, setSsiReconnecting] = useState(false);
  const [offlineRetryAttempt, setOfflineRetryAttempt] = useState(0);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [emailAlertSummary, setEmailAlertSummary] = useState<{
    enabled: boolean;
    watchedCount: number;
    recipientCount?: number;
  } | null>(null);
  const [liveAutoStatus, setLiveAutoStatus] = useState<any>(null);
  const [chaosBanner, setChaosBanner] = useState<{
    msg: string;
    severity: 'warning' | 'info' | 'error';
  } | null>(null);

  const realtimeRef = useRef<ClientRealtimeState | null>(null);
  const liveStatusRef = useRef<any>(null);
  const providerStatusRef = useRef<any>(null);
  const lastSsiReconnectAttemptMsRef = useRef<number>(0);
  const ssiReconnectingRef = useRef<boolean>(false);
  const datasetRef = useRef<string>('');
  const bootstrapSeqRef = useRef<number>(0);
  const bootstrapAbortRef = useRef<AbortController | null>(null);
  const lastLiveAutoRunIsoRef = useRef<string | null>(null);
  const lastSseLiveSyncTsRef = useRef<number>(0);
  const [datasetSwitching, setDatasetSwitching] = useState(false);

  useEffect(() => {
    realtimeRef.current = realtime;
  }, [realtime]);

  useEffect(() => {
    liveStatusRef.current = liveStatus;
  }, [liveStatus]);

  useEffect(() => {
    providerStatusRef.current = providerStatus;
  }, [providerStatus]);

  useEffect(() => {
    datasetRef.current = dataset;
  }, [dataset]);

  // TradingView Quick Symbol Palette (/ or Cmd/Ctrl+K)
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIdx, setPaletteIdx] = useState(0);
  const paletteInputRef = useRef<HTMLInputElement | null>(null);

  // Sidebar Signal Filter (Volatility & LHS)
  const [signalMode, setSignalMode] = useState<SignalFilterMode>('none');
  const [signalThreshold, setSignalThreshold] = useState<number>(20);
  const [symbolSignals, setSymbolSignals] = useState<SymbolSignal[]>([]);

  const loadBootstrap = useCallback(async (dsOverride?: string) => {
    const seq = ++bootstrapSeqRef.current;
    if (bootstrapAbortRef.current) {
      bootstrapAbortRef.current.abort();
    }
    const ctrl = new AbortController();
    bootstrapAbortRef.current = ctrl;
    try {
      const targetDs = dsOverride !== undefined ? dsOverride : datasetRef.current;
      const qs = targetDs ? `?dataset=${encodeURIComponent(targetDs)}` : '';
      const d = await fetchJsonWithRetry<any>(
        `/api/bootstrap${qs}`,
        { signal: ctrl.signal, headers: { Accept: 'application/json' } },
        { maxRetries: 3, baseDelayMs: 900 },
      );
      if (seq !== bootstrapSeqRef.current) return;
      setBoot(d);
      setBootErr('');
      setLiveStatus(d.liveStatus || null);
      const resolvedDs = d.settings?.dataset_mode || 'SYNTHETIC';
      datasetRef.current = resolvedDs;
      setDataset(resolvedDs);
      const sessList: string[] = d.sessions || [];
      setSession((prev) =>
        sessList.length ? (prev && sessList.includes(prev) ? prev : sessList[sessList.length - 1]) : '',
      );
      const allSyms: string[] = d.allSymbols || [];
      const defaultWl: string[] = [
        ...(d.settings?.watchlist?.large || []),
        ...(d.settings?.watchlist?.thin || []),
      ].filter((x) => allSyms.includes(x));
      setSymbols((prev) =>
        prev.length ? prev.filter((x) => allSyms.includes(x)) : defaultWl.length ? defaultWl : allSyms,
      );
    } catch (e: any) {
      if (e?.name === 'AbortError' || seq !== bootstrapSeqRef.current) return;
      setBootErr(e.message || 'Lỗi kết nối máy chủ');
    } finally {
      if (seq === bootstrapSeqRef.current) {
        setDatasetSwitching(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const bootLoaded = Boolean(boot);
  const bootDatasetMode = boot?.settings?.dataset_mode || '';
  const bootFreshness = boot?.freshness || '';
  const symbolsKey = useMemo(() => symbols.join(','), [symbols]);

  const prevRealtimeDateRef = useRef<string>('');
  useEffect(() => {
    const curDate = realtime?.sessionDate || '';
    if (!curDate || !bootLoaded) return;
    if (prevRealtimeDateRef.current && prevRealtimeDateRef.current !== curDate) {
      void loadBootstrap(dataset);
    }
    prevRealtimeDateRef.current = curDate;
  }, [realtime?.sessionDate, bootLoaded, dataset, loadBootstrap]);

  useEffect(() => {
    if (!bootLoaded) return;
    let cancelled = false;
    const ds = bootDatasetMode || dataset || '';
    const qs = ds ? `?dataset=${encodeURIComponent(ds)}` : '';
    fetch(`/api/provider/status${qs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setProviderStatus(d);
      })
      .catch(() => {});
    fetch('/api/alerts/email-config')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.config) {
          const recCount = Array.isArray(d.config.recipientEmails)
            ? d.config.recipientEmails.length
            : d.config.recipientEmail
              ? 1
              : 0;
          setEmailAlertSummary({
            enabled: Boolean(d.config.enabled),
            watchedCount: Array.isArray(d.config.watchedSymbols) ? d.config.watchedSymbols.length : 0,
            recipientCount: recCount,
          });
        }
      })
      .catch(() => {});
    fetch('/api/live-sync/auto-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) {
          setLiveAutoStatus(d);
          if (d.lastRunAtIso) lastLiveAutoRunIsoRef.current = d.lastRunAtIso;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bootLoaded, bootDatasetMode, dataset]);

  const handleRunProviderProbe = useCallback(
    async (target: 'SSI' | 'NEO' | 'BOTH' = 'BOTH') => {
      setProbeLoading(true);
      try {
        const ds = boot?.settings?.dataset_mode || dataset || '';
        const r = await fetch('/api/provider/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ dataset: ds, target }),
        });
        const d = await parseApiJsonResponse<any>(r);
        if (d.status) setProviderStatus(d.status);
        if (d.probe !== undefined) setProviderProbe(d.probe);
        if (d.neoProbe !== undefined) setNeoProbe(d.neoProbe);
      } catch {
        // ignore transient probe proxy error
      } finally {
        setProbeLoading(false);
      }
    },
    [boot?.settings?.dataset_mode, dataset],
  );

  useEffect(() => {
    const bootSessions: string[] = boot?.sessions || [];
    if (!session || !bootLoaded || !bootSessions.includes(session)) {
      if (bootLoaded && !session) setSessionData(null);
      return;
    }
    if (dataset && bootDatasetMode && bootDatasetMode !== dataset) {
      return;
    }
    let cancelled = false;
    setSessionLoading(true);
    const params = new URLSearchParams();
    if (dataset) params.set('dataset', dataset);
    params.set('symbols', symbolsKey);
    const qs = params.toString() ? `?${params.toString()}` : '';
    fetchJsonWithRetry<any>(
      `/api/session/${encodeURIComponent(session)}${qs}`,
      { headers: { Accept: 'application/json' } },
      { maxRetries: 2, baseDelayMs: 700 },
    )
      .then((d) => {
        if (!cancelled) {
          setSessionData(d);
          if (Array.isArray(d?.symbolSignals)) {
            setSymbolSignals(d.symbolSignals);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSessionLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session, symbolsKey, bootLoaded, bootFreshness, bootDatasetMode, boot?.sessions, dataset, manualSessionTick]);

  // Global TradingView keyboard shortcuts: / or Cmd/Ctrl+K opens symbol jump; 1..8 switches tab
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (paletteOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setPaletteOpen(false);
        }
        return;
      }
      if (inInput) return;

      if (e.key === '/') {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setGlossaryOpen((v) => !v);
        return;
      }
      const num = Number(e.key);
      if (num >= 1 && num <= PAGE_ORDER.length && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setPage(PAGE_ORDER[num - 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen]);

  useEffect(() => {
    if (paletteOpen) {
      setPaletteQuery('');
      setPaletteIdx(0);
      window.setTimeout(() => paletteInputRef.current?.focus(), 20);
    }
  }, [paletteOpen]);

  useEffect(() => {
    setPaletteIdx(0);
  }, [paletteQuery]);

  useEffect(() => {
    if (!paletteOpen) return;
    const el = document.querySelector('.tv-palette-row.highlighted');
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [paletteOpen, paletteIdx]);

  const triggerSsiReconnect = useCallback(async (): Promise<boolean> => {
    if (ssiReconnectingRef.current) return false;
    ssiReconnectingRef.current = true;
    setSsiReconnecting(true);
    lastSsiReconnectAttemptMsRef.current = Date.now();
    try {
      const qs = dataset ? `?dataset=${encodeURIComponent(dataset)}` : '';
      const ctrlRes = await fetch('/api/realtime/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'probe_live' }),
      });
      const ctrlJson = ctrlRes.ok ? await ctrlRes.json().catch(() => null) : null;
      if (ctrlJson?.liveStatus !== undefined) {
        setLiveStatus(ctrlJson.liveStatus || null);
      } else {
        const statusRes = await fetch(`/api/live-status${qs}`).catch(() => null);
        if (statusRes && statusRes.ok) {
          const statusJson = await statusRes.json().catch(() => null);
          if (statusJson && 'liveStatus' in statusJson) {
            setLiveStatus(statusJson.liveStatus || null);
          }
        }
      }
      const pRes = await fetch(`/api/provider/status${qs}`).catch(() => null);
      if (pRes && pRes.ok) {
        const pJson = await pRes.json().catch(() => null);
        if (pJson) setProviderStatus(pJson);
      }
      return Boolean(ctrlJson?.ok && ctrlJson?.apiConnected);
    } catch {
      return false;
    } finally {
      ssiReconnectingRef.current = false;
      setSsiReconnecting(false);
    }
  }, [dataset]);

  const handleRefresh = useCallback(async (isManual = true) => {
    setRefreshing(true);
    setRefreshDone(false);
    try {
      const qs = dataset ? `?dataset=${encodeURIComponent(dataset)}` : '';
      await fetch('/api/refresh', { method: 'POST' });

      const statusRes = await fetch(`/api/live-status${qs}`).catch(() => null);
      const statusJson =
        statusRes && statusRes.ok ? await statusRes.json().catch(() => null) : null;
      const latestLiveStatus = statusJson ? (statusJson.liveStatus ?? null) : liveStatusRef.current;
      if (statusJson && 'liveStatus' in statusJson) {
        setLiveStatus(latestLiveStatus);
      }

      const offlineNow = isLiveStatusOffline({
        liveStatus: latestLiveStatus,
        realtime: realtimeRef.current,
        providerStatus: providerStatusRef.current,
      });

      if (
        shouldAttemptSsiReconnect({
          isOffline: offlineNow,
          providerStatus: providerStatusRef.current,
          liveStatus: latestLiveStatus,
          nowMs: Date.now(),
          lastAttemptMs: lastSsiReconnectAttemptMsRef.current,
          cooldownMs: MANUAL_REFRESH_RECONNECT_COOLDOWN_MS,
          inFlight: ssiReconnectingRef.current,
        })
      ) {
        await triggerSsiReconnect();
      }

      await loadBootstrap(dataset);
      if (isManual) {
        setManualSessionTick((t) => t + 1);
      }
      setRefreshDone(true);
      window.setTimeout(() => setRefreshDone(false), 1400);
    } finally {
      setRefreshing(false);
    }
  }, [dataset, loadBootstrap, triggerSsiReconnect]);

  // Đồng bộ liveStatus theo telemetry thực tế từ SSE khi không dùng file recorder rời
  useEffect(() => {
    if (!realtime) return;
    setLiveStatus((prev: any) => {
      const next = mergeLiveStatusWithRealtime(prev, realtime, providerStatus);
      if (!next && !prev) return prev;
      if (
        prev &&
        next &&
        prev.state === next.state &&
        prev.api_connected === next.api_connected &&
        prev.messages === next.messages &&
        prev.source_mode === next.source_mode
      ) {
        return prev;
      }
      return next;
    });
  }, [
    realtime?.apiConnected,
    realtime?.sourceMode,
    realtime?.stats?.rawCount,
    realtime?.provider,
    realtime?.sessionDate,
    providerStatus,
  ]);

  const liveIsOffline = useMemo(
    () => isLiveStatusOffline({ liveStatus, realtime, providerStatus }),
    [liveStatus, realtime, providerStatus],
  );

  // Tự động kích hoạt lại kết nối SSI API nếu phát hiện trạng thái 'offline' sau một khoảng thời gian
  useEffect(() => {
    if (!liveIsOffline) {
      if (offlineRetryAttempt !== 0) setOfflineRetryAttempt(0);
      return;
    }

    let cancelled = false;
    const delayMs = computeOfflineReconnectDelayMs(offlineRetryAttempt);
    const timer = window.setTimeout(async () => {
      if (cancelled) return;
      const canAttempt = shouldAttemptSsiReconnect({
        isOffline: true,
        providerStatus: providerStatusRef.current,
        liveStatus: liveStatusRef.current,
        nowMs: Date.now(),
        lastAttemptMs: lastSsiReconnectAttemptMsRef.current,
        cooldownMs: MANUAL_REFRESH_RECONNECT_COOLDOWN_MS,
        inFlight: ssiReconnectingRef.current,
      });
      if (!canAttempt) return;

      const recovered = await triggerSsiReconnect();
      if (cancelled) return;
      if (recovered) {
        setOfflineRetryAttempt(0);
        await handleRefresh(false);
      } else {
        setOfflineRetryAttempt((prev) => prev + 1);
      }
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [liveIsOffline, offlineRetryAttempt, triggerSsiReconnect, handleRefresh]);

  const runNodeLiveSync = useCallback(
    async (isAuto: boolean) => {
      if (boot?.settings?.mode !== 'LIVE') return;
      if (!isAuto) setLiveSyncBusy(true);
      try {
        const qs = dataset ? `?dataset=${encodeURIComponent(dataset)}` : '';
        const syncRes = await fetch(`/api/live-sync${qs}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ auto: isAuto }),
        });
        const syncJson = await parseApiJsonResponse<any>(syncRes);
        if (syncJson?.liveStatus) {
          setLiveStatus(syncJson.liveStatus);
        }
        if (syncJson?.autoStatus) {
          setLiveAutoStatus(syncJson.autoStatus);
        }
        if (!isAuto && syncJson?.output) {
          setLiveSyncNotice(String(syncJson.output));
        }

        const shouldReload = shouldReloadBootstrapAfterLiveSync({
          flushedCount: syncJson?.flushedCount,
          rebuilt: syncJson?.rebuilt,
          previousAutoRunIso: lastLiveAutoRunIsoRef.current,
          nextAutoRunIso: syncJson?.autoStatus?.lastRunAtIso ?? null,
        });
        if (syncJson?.autoStatus?.lastRunAtIso) {
          lastLiveAutoRunIsoRef.current = syncJson.autoStatus.lastRunAtIso;
        }
        if (shouldReload) {
          await loadBootstrap(dataset);
        }
      } catch {
        // ignore transient polling error
      } finally {
        if (!isAuto) setLiveSyncBusy(false);
      }
    },
    [boot?.settings?.mode, dataset, loadBootstrap],
  );

  // Real-time SSE push từ Node.js LiveAutoValidationCoordinator / LIVE-SYNC
  useEffect(() => {
    if (!lastLiveSyncEvent) return;
    if (lastLiveSyncEvent.autoStatus) {
      setLiveAutoStatus(lastLiveSyncEvent.autoStatus);
    }
    const shouldReload = shouldApplySseLiveSyncEvent({
      autoRefresh,
      mode: boot?.settings?.mode,
      event: lastLiveSyncEvent,
      lastAppliedEventTsMs: lastSseLiveSyncTsRef.current,
      previousAutoRunIso: lastLiveAutoRunIsoRef.current,
    });
    lastSseLiveSyncTsRef.current = Math.max(lastSseLiveSyncTsRef.current, lastLiveSyncEvent.tsMs);
    if (lastLiveSyncEvent.autoStatus?.lastRunAtIso) {
      lastLiveAutoRunIsoRef.current = lastLiveSyncEvent.autoStatus.lastRunAtIso;
    }
    if (shouldReload) {
      void loadBootstrap(dataset);
    }
  }, [lastLiveSyncEvent, autoRefresh, boot?.settings?.mode, dataset, loadBootstrap]);

  // LIVE (mặc định bật tự động): đồng bộ Node.js archive & Walk-Forward mỗi 30 giây + SSE realtime
  useEffect(() => {
    if (!autoRefresh || boot?.settings?.mode !== 'LIVE') return;
    const timer = window.setInterval(() => {
      void runNodeLiveSync(true);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, boot?.settings?.mode, runNodeLiveSync]);

  const handleDatasetChange = useCallback(
    async (newDs: string) => {
      datasetRef.current = newDs;
      setDataset(newDs);
      setDatasetSwitching(true);
      setSessionData(null);
      setSymbolSignals([]);
      await loadBootstrap(newDs);
    },
    [loadBootstrap],
  );

  const toggleSymbol = useCallback((sym: string) => {
    setSignalMode('none');
    setSymbols((prev) =>
      prev.includes(sym) ? prev.filter((x) => x !== sym) : [...prev, sym],
    );
  }, []);

  const ensureSymbolActive = useCallback((sym: string) => {
    setSymbols((prev) => (prev.includes(sym) ? prev : [...prev, sym]));
  }, []);

  const handleConsumePreferredTapeSym = useCallback(() => setPreferredTapeSym(null), []);
  const handleConsumePreferredSym = useCallback(() => setPreferredSym(null), []);
  const handleConsumePreferredExecTsMs = useCallback(() => setPreferredExecTsMs(null), []);
  const handleConsumeFocusedAlert = useCallback(() => setFocusedAlert(null), []);
  const handleSelectSession = useCallback((nextSess: string) => setSession(nextSess), []);
  const handleSelectDataset = useCallback(
    (nextDs: string) => {
      void handleDatasetChange(nextDs);
    },
    [handleDatasetChange],
  );
  const handleStartSampleReplay = useCallback(() => {
    setLiveOverlayEnabled(true);
    void sendRtControl('use_raw_stream');
  }, [sendRtControl]);
  const handleInspectAlert = useCallback(
    (a: { session_date: string; symbol: string; ts_ms: number; type?: string }) => {
      setFocusedAlert({
        session_date: a.session_date,
        symbol: a.symbol,
        ts_ms: a.ts_ms,
        type: a.type,
      });
      setPage('alerts');
    },
    [],
  );
  const handleJumpToPage = useCallback(
    (targetPage: 'liquidity' | 'execution-cost', sym: string) => {
      ensureSymbolActive(sym);
      setPreferredSym(sym);
      setPage(targetPage);
    },
    [ensureSymbolActive],
  );
  const bootSessions = useMemo<string[]>(() => boot?.sessions || EMPTY_STRINGS, [boot?.sessions]);
  const bootSessionCapabilities = useMemo<any[]>(
    () => boot?.sessionCapabilities || EMPTY_ARR,
    [boot?.sessionCapabilities],
  );
  const handleSimulateAtAlert = useCallback(
    (sym: string, tsMs: number, sessionDate?: string) => {
      if (sessionDate && bootSessions.includes(sessionDate)) {
        setSession(sessionDate);
      }
      ensureSymbolActive(sym);
      setPreferredSym(sym);
      setPreferredExecTsMs(tsMs);
      setPage('execution-cost');
    },
    [bootSessions, ensureSymbolActive],
  );
  const handleSelectNewsTicker = useCallback(
    (sym: string) => {
      ensureSymbolActive(sym);
      setPreferredTapeSym(sym);
      setPage('overview');
    },
    [ensureSymbolActive],
  );
  const handleChaosBanner = useCallback(
    (msg: string | null, severity?: 'warning' | 'info' | 'error') => {
      setChaosBanner(msg ? { msg, severity: severity || 'warning' } : null);
    },
    [],
  );

  const settings = boot?.settings;
  const mode = settings?.mode || 'SYNTHETIC';
  const provider = settings?.provider || 'SYNTHETIC';
  const datasetMode = settings?.dataset_mode || dataset || 'SYNTHETIC';
  const chash = settings?.config_hash || '';
  const largeList: string[] = useMemo(() => settings?.watchlist?.large || [], [settings]);
  const thinList: string[] = useMemo(() => settings?.watchlist?.thin || [], [settings]);
  const largeSet = useMemo(() => new Set<string>(largeList), [largeList]);
  const allSymsList: string[] = useMemo(() => boot?.allSymbols || [], [boot]);

  const isLiveOverride = shouldApplyRealtimeOverlay({
    liveOverlayEnabled,
    realtime,
    datasetMode,
    session,
  });
  const effectiveProvider = isLiveOverride && realtime ? realtime.provider : provider;
  const effectiveSessionLabel =
    isLiveOverride && realtime?.sessionDate ? realtime.sessionDate : session || '—';

  const activeSymbolSignals = useMemo(() => {
    if (isLiveOverride && realtime?.symbolSignals?.length) {
      return realtime.symbolSignals;
    }
    return symbolSignals;
  }, [isLiveOverride, realtime?.symbolSignals, symbolSignals]);

  const signalBySymbol = useMemo(() => {
    const m = new Map<string, SymbolSignal>();
    for (const s of activeSymbolSignals) m.set(s.symbol, s);
    return m;
  }, [activeSymbolSignals]);

  const activeSignalRange = useMemo(() => {
    if (signalMode === 'high_vol') return getSignalRange(activeSymbolSignals, 'volatilityBps');
    if (signalMode === 'high_lhs' || signalMode === 'low_lhs') {
      return getSignalRange(activeSymbolSignals, 'lhsLast');
    }
    return null;
  }, [signalMode, activeSymbolSignals]);

  const sliderBounds = useMemo(
    () => getSliderBounds(signalMode, activeSignalRange),
    [signalMode, activeSignalRange],
  );

  const signalMarkers = useMemo(() => {
    if (signalMode === 'none' || !activeSignalRange) return null;
    const metric = signalMode === 'high_vol' ? 'volatilityBps' : 'lhsLast';
    const { min, max } = sliderBounds;
    const points = activeSymbolSignals
      .map((s) => {
        const val = s[metric];
        if (typeof val !== 'number' || !Number.isFinite(val)) return null;
        return {
          symbol: s.symbol,
          group: s.group,
          value: val,
          pct: computeMarkerPercent(val, min, max),
        };
      })
      .filter((p): p is { symbol: string; group: 'large' | 'thin'; value: number; pct: number } => p !== null);

    return {
      minPct: computeMarkerPercent(activeSignalRange.min, min, max),
      maxPct: computeMarkerPercent(activeSignalRange.max, min, max),
      meanPct: computeMarkerPercent(activeSignalRange.mean, min, max),
      medianPct: computeMarkerPercent(activeSignalRange.median, min, max),
      snappedMean: snapThresholdToStep(activeSignalRange.mean, sliderBounds),
      snappedMedian: snapThresholdToStep(activeSignalRange.median, sliderBounds),
      points,
    };
  }, [signalMode, activeSignalRange, sliderBounds, activeSymbolSignals]);

  // Keep active symbols synced when a Volatility or LHS signal filter is active
  useEffect(() => {
    if (signalMode === 'none' || !allSymsList.length || !activeSymbolSignals.length) return;
    const next = filterSymbolsBySignal(allSymsList, activeSymbolSignals, signalMode, signalThreshold);
    setSymbols((prev) =>
      prev.length === next.length && prev.every((s, idx) => s === next[idx]) ? prev : next,
    );
  }, [signalMode, signalThreshold, activeSymbolSignals, allSymsList]);

  const handleSelectSignalMode = (nextMode: SignalFilterMode) => {
    setSignalMode(nextMode);
    if (nextMode === 'none') {
      if (!symbols.length && allSymsList.length) {
        setSymbols(allSymsList);
      }
      return;
    }
    const defThreshold = defaultThresholdForMode(nextMode, activeSymbolSignals);
    setSignalThreshold(defThreshold);
  };

  const activePreset = useMemo(() => {
    if (!allSymsList.length) return 'custom';
    const selSet = new Set(symbols);
    if (allSymsList.every((s) => selSet.has(s))) return 'all';
    const lg = largeList.filter((s) => allSymsList.includes(s));
    const th = thinList.filter((s) => allSymsList.includes(s));
    if (lg.length && symbols.length === lg.length && lg.every((s) => selSet.has(s))) return 'large';
    if (th.length && symbols.length === th.length && th.every((s) => selSet.has(s))) return 'thin';
    return 'custom';
  }, [symbols, allSymsList, largeList, thinList]);

  const applyPreset = (preset: 'all' | 'large' | 'thin') => {
    setSignalMode('none');
    if (preset === 'all') {
      setSymbols(allSymsList);
    } else if (preset === 'large') {
      setSymbols(largeList.filter((s) => allSymsList.includes(s)));
    } else {
      setSymbols(thinList.filter((s) => allSymsList.includes(s)));
    }
  };

  const effectiveSessionData = useMemo(
    () =>
      buildEffectiveSessionData({
        sessionData,
        realtime,
        liveOverlayEnabled,
        provider,
        isLiveOverride,
        symbols,
        allSymsList,
        symbolSignals,
      }),
    [sessionData, liveOverlayEnabled, realtime, provider, isLiveOverride, symbols, allSymsList, symbolSignals],
  );

  const effectiveDayAlerts = useMemo<any[]>(
    () => effectiveSessionData?.dayAlerts || EMPTY_ARR,
    [effectiveSessionData?.dayAlerts],
  );
  const bootQuality = useMemo<any[]>(() => boot?.quality || EMPTY_ARR, [boot?.quality]);
  const bootQualityMeta = useMemo<any[]>(
    () => boot?.quality_meta || EMPTY_ARR,
    [boot?.quality_meta],
  );
  const bootFlagDescriptions = useMemo<Record<string, string>>(
    () => boot?.flag_descriptions || EMPTY_OBJ,
    [boot?.flag_descriptions],
  );
  const bootManifests = useMemo<any[]>(() => boot?.manifests || EMPTY_ARR, [boot?.manifests]);

  const lhsSliceKey = useMemo(
    () => `${dataset}:${effectiveProvider}:${[...symbols].sort().join(',')}`,
    [dataset, effectiveProvider, symbols],
  );
  const latestLhsNow = effectiveSessionData?.kpis?.lhsNow ?? null;
  const latestRealtimeSeq = realtime?.seq ?? 0;

  useEffect(() => {
    const keyChanged = prevLhsSliceKeyRef.current !== lhsSliceKey;
    prevLhsSliceKeyRef.current = lhsSliceKey;
    const nowMs = Date.now();
    if (keyChanged) {
      if (latestLhsNow !== null && Number.isFinite(latestLhsNow)) {
        setLhsNowSamples(appendLhsNowSample([], latestLhsNow, nowMs));
      } else {
        setLhsNowSamples((prev) => (prev.length === 0 ? prev : EMPTY_ARR));
      }
      return;
    }
    if (latestLhsNow !== null && Number.isFinite(latestLhsNow)) {
      setLhsNowSamples((prev) => appendLhsNowSample(prev, latestLhsNow, nowMs));
    }
  }, [latestLhsNow, latestRealtimeSeq, lhsSliceKey]);

  const paletteItems = useMemo(
    () => filterSymbolsByQuery(allSymsList, effectiveSessionData?.watchlist || [], paletteQuery),
    [allSymsList, effectiveSessionData?.watchlist, paletteQuery],
  );

  const pills: PillItem[] = useMemo(() => {
    const items: PillItem[] = [];
    if (realtime) {
      const isActivelyStreaming = rtConnected && realtime.running;
      items.push({
        label: isActivelyStreaming
          ? `Đang phát trực tiếp · ${realtime.speed}× · ${realtime.stats.rawCount.toLocaleString('en-US')} nhịp`
          : `Tạm dừng luồng trực tiếp · ${realtime.stats.rawCount.toLocaleString('en-US')} nhịp`,
        color: isActivelyStreaming ? 'green' : 'amber',
        tip: realtime.apiNote || 'Luồng giám sát thời gian thực tự động',
        isLiveStream: true,
      });
    } else if (mode === 'SYNTHETIC') {
      items.push({
        label: 'Chế độ mô phỏng (dữ liệu thử nghiệm)',
        color: 'amber',
        tip: 'Bộ dữ liệu mô phỏng phục vụ kiểm chứng cơ chế; không phải dữ liệu thị trường thật',
        isLiveStream: false,
      });
    } else {
      const wsState = liveStatus?.state || 'offline';
      const msgCount = liveStatus?.messages;
      const wsColor: PillItem['color'] =
        wsState === 'connected' ? 'green' : wsState === 'reconnecting' ? 'amber' : 'gray';
      const msgSuffix = typeof msgCount === 'number' ? ` · ${msgCount.toLocaleString('en-US')} gói` : '';
      items.push({
        label: `Kết nối sàn · ${wsState === 'connected' ? 'Đã kết nối' : wsState === 'reconnecting' ? 'Đang kết nối lại' : 'Ngoại tuyến'}${msgSuffix}`,
        color: wsColor,
        tip: 'Trạng thái luồng dữ liệu thời gian thực từ sở giao dịch',
        isLiveStream: true,
      });
    }
    if (isLiveOverride && realtime) {
      items.push({
        label: `Dữ liệu thật ${realtime.provider} · Trực tiếp`,
        color: 'green',
        tip: realtime.apiNote || 'Dữ liệu thị trường thật từ SSI FastConnect API v3',
      });
    }
    items.push({
      label: `Nguồn · ${effectiveProvider}`,
      color: 'blue',
      tip: 'SSI FastConnect API v3 là nguồn chính; VPBankS NEO là nguồn dự phòng',
    });
    items.push({
      label: `Phiên · ${effectiveSessionLabel}`,
      color: 'gray',
      tip: 'Phiên giao dịch đang phân tích',
    });
    items.push({
      label: `Cập nhật · ${realtime?.latestEventTsVn && liveOverlayEnabled ? realtime.latestEventTsVn.slice(11, 19) : boot?.freshness || '—'}`,
      color: 'gray',
      tip: 'Thời điểm dữ liệu gần nhất (UTC+7)',
    });
    return items;
  }, [realtime, rtConnected, liveOverlayEnabled, mode, isLiveOverride, effectiveProvider, effectiveSessionLabel, boot?.freshness, liveStatus]);

  if (bootErr) {
    return (
      <div style={{ padding: 32, maxWidth: 720, margin: '40px auto' }}>
        <div className="callout error" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <strong>Không đọc được dữ liệu đã chuẩn hóa:</strong> {bootErr}
          </div>
          <div style={{ fontSize: 13, color: '#cbd5e1', lineHeight: 1.5 }}>
            Lưu ý: Khi chạy qua URL preview Cloud Run, lỗi HTTP 429 (<em>Rate exceeded</em>), trang HTML (
            <em>&lt;!doctype...</em>) hoặc thông báo cổng 502/503 (<em>The page c...</em>) thường xảy ra nếu
            gửi quá nhiều yêu cầu liên tiếp, phiên xác thực preview hết hạn hoặc máy chủ vừa khởi động lại.
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setBootErr('');
                void loadBootstrap();
              }}
            >
              <RefreshCw size={14} /> Thử tải lại dữ liệu
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => window.location.reload()}
            >
              <RotateCcw size={14} /> Tải lại trang
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!boot) {
    return (
      <div
        style={{
          display: 'flex',
          minHeight: '100vh',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#8b99b0',
          gap: 10,
        }}
      >
        <Activity size={20} color="#38bdf8" />
        <span>Đang tải dữ liệu phân tích NeoScope…</span>
      </div>
    );
  }

  const availableDatasets: { id: string; label: string; sessions: number }[] =
    boot.availableDatasets || [];

  return (
    <div className="app-shell">
      <div className="mobile-topbar">
        <div className="sidebar-brand">
          <NeoScopeLogo variant="sidebar" />
          <NeoScopeWordmark variant="sidebar" />
        </div>
        <button
          type="button"
          className="btn"
          aria-label="Mở hoặc đóng thanh điều hướng"
          onClick={() => setMobileMenuOpen((v) => !v)}
        >
          <Menu size={16} />
        </button>
      </div>

      <aside className={`sidebar ${mobileMenuOpen ? '' : 'collapsed-mobile'}`}>
        <div className="sidebar-brand-row">
          <div className="sidebar-brand">
            <NeoScopeLogo variant="sidebar" />
            <NeoScopeWordmark variant="sidebar" />
          </div>
          <span className="tv-kbd" title="Phím tắt đổi trang 1–8">
            1-8
          </span>
        </div>

        <button
          type="button"
          className="tv-search-trigger"
          onClick={() => setPaletteOpen(true)}
          aria-label="Tìm nhanh mã cổ phiếu hoặc nhảy trang"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Search size={13} />
            Tìm mã nhanh…
          </span>
          <span className="tv-kbd">/</span>
        </button>

        <div>
          <div className="nav-group-label">Phân tích</div>
          <div className="nav-list">
            {NAV_ANALYSIS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${page === item.id ? 'active' : ''}`}
                aria-current={page === item.id ? 'page' : undefined}
                onClick={() => {
                  setPage(item.id);
                  setMobileMenuOpen(false);
                }}
              >
                {item.icon}
                <span>{item.label}</span>
                <span className="nav-kbd">{item.kbd}</span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="nav-group-label">Quản trị nghiên cứu</div>
          <div className="nav-list">
            {NAV_ADMIN.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${page === item.id ? 'active' : ''}`}
                aria-current={page === item.id ? 'page' : undefined}
                onClick={() => {
                  setPage(item.id);
                  setMobileMenuOpen(false);
                }}
              >
                {item.icon}
                <span>{item.label}</span>
                <span className="nav-kbd">{item.kbd}</span>
              </button>
            ))}
          </div>
        </div>

        <hr className="sidebar-divider" />

        <div className="sidebar-section">
          <div className="nav-group-label" style={{ margin: '0 0 2px 0' }}>
            Bộ lọc dữ liệu
          </div>

          {availableDatasets.length > 0 && (
            <div>
              <label className="field-label" htmlFor="dataset-select">
                Chế độ dữ liệu
              </label>
              <select
                id="dataset-select"
                className="select-input"
                value={datasetMode}
                onChange={(e) => handleDatasetChange(e.target.value)}
              >
                {availableDatasets.map((ds) => {
                  const displayName =
                    ds.id === 'SYNTHETIC'
                      ? 'Mô phỏng chuẩn hóa'
                      : ds.id === 'LIVE_SSI'
                        ? 'Dữ liệu thực SSI'
                        : ds.label;
                  return (
                    <option
                      key={ds.id}
                      value={ds.id}
                      disabled={ds.sessions === 0 && ds.id !== datasetMode}
                    >
                      {displayName} ({ds.sessions} phiên)
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          <div>
            <label className="field-label" htmlFor="session-select">
              Phiên giao dịch
            </label>
            <select
              id="session-select"
              className="select-input"
              value={session}
              onChange={(e) => setSession(e.target.value)}
              disabled={!(boot.sessions || []).length}
            >
              {(boot.sessions || []).length ? (
                (boot.sessions || []).map((s: string) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))
              ) : (
                <option value="">Chưa có phiên dữ liệu</option>
              )}
            </select>
          </div>

          <div>
            <div className="field-label-row">
              <label className="field-label">Mã theo dõi</label>
              <span className="field-count" aria-live="polite">
                {symbols.length}/{allSymsList.length}
              </span>
            </div>
            <div className="preset-btn-row" role="group" aria-label="Bộ chọn nhanh nhóm mã">
              <button
                type="button"
                className={`preset-btn ${activePreset === 'all' ? 'active' : ''}`}
                aria-pressed={activePreset === 'all'}
                onClick={() => applyPreset('all')}
              >
                Tất cả
              </button>
              <button
                type="button"
                className={`preset-btn ${activePreset === 'large' ? 'active' : ''}`}
                aria-pressed={activePreset === 'large'}
                onClick={() => applyPreset('large')}
              >
                VN30 lớn
              </button>
              <button
                type="button"
                className={`preset-btn ${activePreset === 'thin' ? 'active' : ''}`}
                aria-pressed={activePreset === 'thin'}
                onClick={() => applyPreset('thin')}
              >
                Midcap mỏng
              </button>
            </div>
            <div className="symbol-chips">
              {allSymsList.map((sym: string) => {
                const isSelected = symbols.includes(sym);
                const grpClass = largeSet.has(sym) ? 'large' : 'thin';
                const sig = signalBySymbol.get(sym);
                const isDimmed = signalMode !== 'none' && !isSelected;
                const tipParts = [sym];
                if (sig?.volatilityBps != null) tipParts.push(`σ 1m: ${sig.volatilityBps.toFixed(1)} bps`);
                if (sig?.lhsLast != null) tipParts.push(`LHS: ${sig.lhsLast.toFixed(1)}/100`);
                if (sig && sig.alertCount > 0) tipParts.push(`Cảnh báo: ${sig.alertCount} (${sig.rareAlertCount} P1/P2)`);
                return (
                  <button
                    key={sym}
                    type="button"
                    className={`sym-chip ${isSelected ? `selected ${grpClass}` : ''} ${isDimmed ? 'dimmed' : ''}`}
                    aria-pressed={isSelected}
                    title={tipParts.join(' · ')}
                    onClick={() => toggleSymbol(sym)}
                  >
                    {sym}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="signal-filter-box">
            <div className="field-label-row" style={{ marginBottom: 0 }}>
              <label className="field-label" style={{ marginBottom: 0 }}>
                Lọc tín hiệu (Vol / LHS)
              </label>
              {signalMode !== 'none' && (
                <span className="field-count" aria-live="polite">
                  Khớp {symbols.length}/{allSymsList.length}
                </span>
              )}
            </div>

            <div className="signal-btn-grid" role="group" aria-label="Bộ lọc tín hiệu biến động và thanh khoản">
              <button
                type="button"
                className={`signal-btn ${signalMode === 'none' ? 'active' : ''}`}
                aria-pressed={signalMode === 'none'}
                onClick={() => handleSelectSignalMode('none')}
              >
                Thủ công
              </button>
              <button
                type="button"
                className={`signal-btn ${signalMode === 'high_vol' ? 'active vol' : ''}`}
                aria-pressed={signalMode === 'high_vol'}
                onClick={() => handleSelectSignalMode('high_vol')}
                disabled={!symbolSignals.length}
              >
                Biến động cao
              </button>
              <button
                type="button"
                className={`signal-btn ${signalMode === 'high_lhs' ? 'active lhs-hi' : ''}`}
                aria-pressed={signalMode === 'high_lhs'}
                onClick={() => handleSelectSignalMode('high_lhs')}
                disabled={!symbolSignals.length}
              >
                LHS cao
              </button>
              <button
                type="button"
                className={`signal-btn ${signalMode === 'low_lhs' ? 'active lhs-lo' : ''}`}
                aria-pressed={signalMode === 'low_lhs'}
                onClick={() => handleSelectSignalMode('low_lhs')}
                disabled={!symbolSignals.length}
              >
                LHS thấp
              </button>
            </div>

            {signalMode !== 'none' && (
              <div className="signal-slider-wrap">
                <div className="signal-slider-head">
                  <label htmlFor="signal-threshold-slider">
                    {signalMode === 'high_vol'
                      ? 'Độ lệch chuẩn 1m (σ)'
                      : signalMode === 'high_lhs'
                        ? 'LHS tối thiểu'
                        : 'LHS tối đa'}
                  </label>
                  <span className="signal-slider-val">
                    {signalMode === 'high_vol'
                      ? `≥ ${signalThreshold} bps`
                      : signalMode === 'high_lhs'
                        ? `≥ ${signalThreshold.toFixed(1)}`
                        : `≤ ${signalThreshold.toFixed(1)}`}
                  </span>
                </div>

                {activeSignalRange && signalMarkers && (
                  <>
                    <div className="signal-stat-chips" role="group" aria-label="Điểm tham chiếu trung bình và trung vị">
                      <button
                        type="button"
                        className={`signal-stat-chip mean ${signalThreshold === signalMarkers.snappedMean ? 'active' : ''}`}
                        onClick={() => setSignalThreshold(signalMarkers.snappedMean)}
                        title={`Nhấn để căn ngưỡng theo giá trị trung bình phiên (${activeSignalRange.mean.toFixed(1)}${signalMode === 'high_vol' ? ' bps' : ''})`}
                      >
                        <span className="signal-stat-swatch mean" aria-hidden="true" />
                        <span>
                          TB: <strong>{activeSignalRange.mean.toFixed(1)}</strong>
                          {signalMode === 'high_vol' ? ' bps' : ''}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={`signal-stat-chip median ${signalThreshold === signalMarkers.snappedMedian ? 'active' : ''}`}
                        onClick={() => setSignalThreshold(signalMarkers.snappedMedian)}
                        title={`Nhấn để căn ngưỡng theo trung vị phiên (${activeSignalRange.median.toFixed(1)}${signalMode === 'high_vol' ? ' bps' : ''})`}
                      >
                        <span className="signal-stat-swatch median" aria-hidden="true" />
                        <span>
                          Med: <strong>{activeSignalRange.median.toFixed(1)}</strong>
                          {signalMode === 'high_vol' ? ' bps' : ''}
                        </span>
                      </button>
                    </div>

                    <div className="signal-marker-rail" aria-hidden="false">
                      <div className="signal-rail-inner">
                        <div className="signal-rail-track" />
                        <div
                          className="signal-rail-band"
                          style={{
                            left: `${signalMarkers.minPct}%`,
                            width: `${Math.max(2, signalMarkers.maxPct - signalMarkers.minPct)}%`,
                          }}
                        />
                        {signalMarkers.points.map((pt) => {
                          const isMatched = symbols.includes(pt.symbol);
                          return (
                            <span
                              key={pt.symbol}
                              className={`signal-sym-tick ${pt.group} ${isMatched ? 'matched' : ''}`}
                              style={{ left: `${pt.pct}%` }}
                              title={`${pt.symbol}: ${pt.value.toFixed(1)}${signalMode === 'high_vol' ? ' bps' : ''}`}
                            />
                          );
                        })}
                        <button
                          type="button"
                          data-marker="mean"
                          className={`signal-rail-marker mean ${signalThreshold === signalMarkers.snappedMean ? 'active' : ''}`}
                          style={{ left: `${signalMarkers.meanPct}%` }}
                          onClick={() => setSignalThreshold(signalMarkers.snappedMean)}
                          aria-label={`Căn theo trung bình ${activeSignalRange.mean.toFixed(1)}`}
                          title={`Trung bình (Mean): ${activeSignalRange.mean.toFixed(1)}${signalMode === 'high_vol' ? ' bps' : ''} — nhấn để căn`}
                        >
                          <span className="signal-marker-pin" />
                        </button>
                        <button
                          type="button"
                          data-marker="median"
                          className={`signal-rail-marker median ${signalThreshold === signalMarkers.snappedMedian ? 'active' : ''}`}
                          style={{ left: `${signalMarkers.medianPct}%` }}
                          onClick={() => setSignalThreshold(signalMarkers.snappedMedian)}
                          aria-label={`Căn theo trung vị ${activeSignalRange.median.toFixed(1)}`}
                          title={`Trung vị (Median): ${activeSignalRange.median.toFixed(1)}${signalMode === 'high_vol' ? ' bps' : ''} — nhấn để căn`}
                        >
                          <span className="signal-marker-pin" />
                        </button>
                      </div>
                    </div>
                  </>
                )}

                <input
                  id="signal-threshold-slider"
                  type="range"
                  className="range-slider signal-range-input"
                  aria-label="Ngưỡng lọc tín hiệu"
                  min={sliderBounds.min}
                  max={sliderBounds.max}
                  step={sliderBounds.step}
                  value={signalThreshold}
                  onChange={(e) => setSignalThreshold(Number(e.target.value))}
                />
                {activeSignalRange && (
                  <div className="signal-slider-meta">
                    <span>
                      Dải phiên: {activeSignalRange.min.toFixed(1)}–{activeSignalRange.max.toFixed(1)}
                      {signalMode === 'high_vol' ? ' bps' : ''}
                    </span>
                    <span>
                      Thang: {sliderBounds.min}–{sliderBounds.max}
                    </span>
                  </div>
                )}
                {symbols.length === 0 && (
                  <div className="signal-empty-note" role="status">
                    Không có mã đạt ngưỡng này — hãy nới lỏng thanh trượt hoặc chọn Thủ công.
                  </div>
                )}
              </div>
            )}
          </div>

          <details className="expander">
            <summary>Trạng thái kết nối &amp; tái lập</summary>
            <div className="expander-body">
              <div className="small-caption" style={{ margin: '6px 0 0 0' }}>
                Múi giờ Việt Nam (UTC+7) · Mã cấu hình: <code>{chash}</code>
              </div>
              {liveStatus && (
                <div className="live-status-card">
                  <div>
                    <strong>{liveStatus.provider || provider}</strong> · Trạng thái:{' '}
                    <code>{liveStatus.state || '—'}</code>
                  </div>
                  <div>
                    Số gói tin: <strong>{(liveStatus.messages ?? 0).toLocaleString('en-US')}</strong> ·
                    Hàng đợi: {liveStatus.queue_depth ?? 0} · Lỗi: {liveStatus.callback_errors ?? 0}
                  </div>
                  {(ssiReconnecting || liveIsOffline) && (
                    <div style={{ marginTop: 4, color: '#fbbf24', fontSize: 11 }}>
                      {ssiReconnecting
                        ? 'Đang tự động kích hoạt lại kết nối SSI API…'
                        : `Mất kết nối · tự kích hoạt lại SSI sau ${Math.round(
                            computeOfflineReconnectDelayMs(offlineRetryAttempt) / 1000,
                          )}s`}
                    </div>
                  )}
                </div>
              )}
              {providerStatus && (
                <div className="live-status-card">
                  <div>
                    REST SSI: <strong>{providerStatus.readyForLiveRest ? 'Đủ khóa' : 'Chưa có khóa'}</strong> ·
                    Giới hạn: <code>{providerStatus.rateLimitRps} lượt/giây</code>
                  </div>
                  <div>
                    NEO dự phòng: <strong>{providerStatus.neoBackupReady ? 'Sẵn sàng' : 'Chưa cấu hình'}</strong>
                  </div>
                </div>
              )}
              <button
                type="button"
                className="btn btn-full"
                style={{ marginTop: 8, fontSize: 11.5, padding: '5px 8px' }}
                onClick={() => handleRunProviderProbe('BOTH')}
                disabled={probeLoading}
              >
                {probeLoading ? 'Đang kiểm tra API…' : 'Kiểm tra kết nối API'}
              </button>
              {providerProbe && (
                <div className="live-status-card" style={{ marginTop: 6 }}>
                  <div style={{ color: providerProbe.ok ? '#34d399' : '#fbbf24', fontWeight: 700 }}>
                    {providerProbe.ok ? 'SSI OK' : `SSI · ${providerProbe.stage}`} ({providerProbe.latencyMs} ms)
                  </div>
                  <div style={{ marginTop: 2 }}>{providerProbe.message}</div>
                </div>
              )}
              {mode === 'LIVE' && (
                <>
                  <label className="auto-refresh-label">
                    <input
                      type="checkbox"
                      checked={autoRefresh}
                      onChange={(e) => setAutoRefresh(e.target.checked)}
                    />
                    <span>Tự động LIVE-SYNC &amp; Walk-Forward (Node · SSE + 30s)</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-full"
                    style={{ marginTop: 6, fontSize: 11.5, padding: '5px 8px' }}
                    onClick={() => void runNodeLiveSync(false)}
                    disabled={liveSyncBusy}
                  >
                    {liveSyncBusy ? 'Đang đồng bộ LIVE…' : 'Đồng bộ LIVE ngay'}
                  </button>
                  {liveSyncNotice && (
                    <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 4, lineHeight: 1.35 }}>
                      {liveSyncNotice}
                    </div>
                  )}
                </>
              )}
              {liveAutoStatus && (
                <div className="live-status-card">
                  <div>
                    Walk-Forward tự động:{' '}
                    <strong>
                      {liveAutoStatus.running
                        ? 'Đang tính…'
                        : liveAutoStatus.lastStatus === 'completed'
                          ? `${liveAutoStatus.sessionsIncluded} phiên`
                          : 'Chờ phiên mới'}
                    </strong>
                  </div>
                  {liveAutoStatus.lastRunAtVn && (
                    <div style={{ fontSize: 10.5, color: '#94a3b8' }}>
                      Cập nhật: {liveAutoStatus.lastRunAtVn}
                    </div>
                  )}
                </div>
              )}
            </div>
          </details>

          <button
            type="button"
            id="open-email-alert-modal-btn"
            className="btn btn-full"
            style={{
              marginBottom: 6,
              justifyContent: 'space-between',
              borderColor: emailAlertSummary?.enabled ? 'rgba(52, 211, 153, 0.45)' : undefined,
            }}
            onClick={() => setEmailModalOpen(true)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Mail size={14} color={emailAlertSummary?.enabled ? '#34d399' : '#38bdf8'} />
              Thông báo Email
            </span>
            <span
              className="mono"
              style={{
                fontSize: 10.5,
                color: emailAlertSummary?.enabled ? '#34d399' : '#94a3b8',
              }}
            >
              {emailAlertSummary?.enabled
                ? `Bật · ${emailAlertSummary.watchedCount} mã`
                : 'Tắt'}
            </span>
          </button>

          <TermHelpButton onClick={() => setGlossaryOpen(true)} />

          <button
            type="button"
            className="btn btn-full"
            onClick={() => handleRefresh(true)}
            disabled={refreshing}
          >
            <RefreshCw size={14} className={refreshing ? 'spin-icon' : ''} />
            {refreshing ? 'Đang làm mới…' : refreshDone ? 'Đã cập nhật dữ liệu' : 'Làm mới dữ liệu'}
          </button>
        </div>
      </aside>

      <main className="main-content">
        {page === 'overview' ? (
          <>
            <HeroBanner
              brand={`NEOSCOPE · NGUỒN ${effectiveProvider} FASTCONNECT v3`}
              providerLabel={`NGUỒN DỮ LIỆU ${effectiveProvider}`}
              title="Phân tích thanh khoản & vi cấu trúc thị trường Việt Nam"
              subtitle="Theo dõi sức khỏe thanh khoản (LHS), ước tính chi phí khớp lệnh thực tế theo Implementation Shortfall và phát hiện sớm tín hiệu bất thường trên sổ lệnh. Dữ liệu chỉ đọc — không đặt lệnh thật, không phải khuyến nghị đầu tư."
            />
            <PillRow items={pills} />
            {isLiveOverride && realtime ? (
              <div className="callout info">
                <span>
                  <strong>DỮ LIỆU THỊ TRƯỜNG THẬT ({realtime.provider})</strong> ·{' '}
                  {realtime.apiNote}{' '}
                  {datasetMode === 'LIVE_SSI'
                    ? 'Bảng lịch sử & kiểm chứng đang sử dụng 6 phiên giao dịch thực tế đã lưu.'
                    : 'Đang xem dữ liệu mô phỏng cho phân tích lịch sử — chọn "Dữ liệu thực SSI" ở thanh bên trái để xem 6 phiên thực tế & kiểm chứng 4 kỳ.'}
                </span>
              </div>
            ) : (
              mode === 'SYNTHETIC' && (
                <div className="callout warning">
                  <span>
                    <strong>CHẾ ĐỘ MÔ PHỎNG</strong> · Kết quả dùng để kiểm chứng cơ chế trên dữ liệu thử nghiệm, không đại diện cho thị trường thật.
                  </span>
                </div>
              )
            )}
          </>
        ) : (
          <StatusStrip brand="NEOSCOPE" title={PAGE_TITLES[page]} pills={pills} />
        )}

        {chaosBanner && (
          <div
            id="chaos-resilience-banner"
            className={`callout ${chaosBanner.severity}`}
            style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}
          >
            <span>{chaosBanner.msg}</span>
            <button
              type="button"
              className="btn"
              style={{ padding: '3px 8px', fontSize: 11.5 }}
              onClick={() => setChaosBanner(null)}
            >
              <X size={13} /> Đóng
            </button>
          </div>
        )}

        <section
          id="rt-surveillance-bar"
          className={`rt-surveillance-bar ${!realtime?.running || !rtConnected ? 'paused' : ''}`}
          aria-label="Thanh điều phối luồng giám sát thời gian thực"
        >
          <div className="rt-surveillance-left">
            <span className={`rt-status-pill ${!realtime?.running || !rtConnected ? 'paused' : ''}`}>
              <span
                className={`live-dot ${rtConnected && realtime?.running ? 'green' : 'amber'}`}
                aria-hidden="true"
              />
              {realtime?.apiConnected && realtime?.sourceMode !== 'AUTO_RAW_STREAM'
                ? realtime.sourceMode === 'LIVE_SSI_API'
                  ? 'Trực tiếp SSI'
                  : realtime.sourceMode === 'LIVE_NEO_API'
                    ? 'Trực tiếp NEO'
                    : realtime.sourceMode
                : rtConnecting && !realtime
                  ? 'Đang kết nối luồng…'
                  : realtime?.running
                    ? 'Luồng trực tiếp tự động'
                    : 'Đã tạm dừng'}
            </span>
            <div className="rt-metrics-strip">
              <span>
                Sự kiện: <strong id="rt-event-time">{realtime?.latestEventTsVn?.slice(11, 19) || '—'}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Nhịp: <strong>{realtime ? `${realtime.tickRateMsgPerSec.toFixed(1)} gói/giây` : '—'}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Đã nhận:{' '}
                <strong id="rt-raw-count">
                  {realtime ? realtime.stats.rawCount.toLocaleString('en-US') : '0'}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Lọc nhiễu:{' '}
                <strong style={{ color: '#fbbf24' }}>
                  {realtime ? realtime.stats.trapCount.toLocaleString('en-US') : '0'}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Cảnh báo bất thường:{' '}
                <strong style={{ color: '#f87171' }}>
                  {realtime ? realtime.stats.alertCount.toLocaleString('en-US') : '0'}
                </strong>
              </span>
            </div>
          </div>

          <div className="rt-controls-right">
            <div className="tv-seg-group" role="group" aria-label="Chế độ nguồn hiển thị Dashboard">
              <button
                type="button"
                id="rt-mode-live-btn"
                className={`tv-seg-btn ${liveOverlayEnabled ? 'active' : ''}`}
                aria-pressed={liveOverlayEnabled}
                onClick={() => setLiveOverlayEnabled(true)}
              >
                <Radio size={11} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Thời gian thực
              </button>
              <button
                type="button"
                id="rt-mode-hist-btn"
                className={`tv-seg-btn ${!liveOverlayEnabled ? 'active' : ''}`}
                aria-pressed={!liveOverlayEnabled}
                onClick={() => setLiveOverlayEnabled(false)}
              >
                Lịch sử phiên
              </button>
            </div>
            <div className="tv-seg-group" role="group" aria-label="Tốc độ đẩy dữ liệu realtime">
              {([1, 5, 20] as const).map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`tv-seg-btn ${realtime?.speed === spd ? 'active' : ''}`}
                  disabled={rtBusy}
                  onClick={() => sendRtControl('set_speed', spd)}
                >
                  {spd}×
                </button>
              ))}
            </div>
            <button
              type="button"
              id="rt-toggle-play-btn"
              className="tv-tool-btn"
              disabled={rtBusy || !realtime}
              onClick={() => sendRtControl(realtime?.running ? 'pause' : 'resume')}
              title={realtime?.running ? 'Tạm dừng luồng đẩy từ server' : 'Tiếp tục đẩy realtime từ server'}
            >
              {realtime?.running ? <Pause size={12} /> : <Play size={12} />}
              {realtime?.running ? 'Tạm dừng' : 'Chạy tiếp'}
            </button>
            <button
              type="button"
              id="rt-reset-btn"
              className="tv-tool-btn"
              disabled={rtBusy || !realtime}
              onClick={() => sendRtControl('reset')}
              title="Khởi động lại chu kỳ stream"
            >
              <RotateCcw size={12} />
            </button>
            {realtime?.sourceMode === 'LIVE_SSI_API' || realtime?.sourceMode === 'LIVE_NEO_API' ? (
              <button
                type="button"
                id="rt-use-raw-btn"
                className="tv-tool-btn"
                disabled={rtBusy}
                onClick={() => {
                  setLiveOverlayEnabled(true);
                  void sendRtControl('use_raw_stream');
                }}
                title="Ngoài giờ giao dịch (09:00–15:00), chuyển sang phát lại phiên mẫu để quan sát dữ liệu chạy"
              >
                Phát lại phiên mẫu
              </button>
            ) : providerStatus?.readyForLiveRest ? (
              <button
                type="button"
                id="rt-use-live-btn"
                className="tv-tool-btn"
                disabled={rtBusy}
                onClick={() => {
                  setLiveOverlayEnabled(true);
                  void sendRtControl('probe_live');
                }}
                title="Kết nối lại luồng trực tiếp SSI FastConnect v3"
              >
                Kết nối Live SSI
              </button>
            ) : null}
          </div>
          {(realtime?.sourceMode === 'LIVE_SSI_API' || realtime?.sourceMode === 'LIVE_NEO_API') &&
            realtime.tickRateMsgPerSec === 0 && (
              <div className="small-caption" style={{ width: '100%', color: '#8b99b0', margin: 0 }}>
                SSI đang kết nối bình thường nhưng ngoài giờ khớp lệnh HOSE (09:00–15:00 UTC+7) nên chưa có tick mới từ sàn — bấm <strong>Phát lại phiên mẫu</strong> nếu muốn quan sát dữ liệu chạy liên tục.
              </div>
            )}
          {rtError && (
            <div className="small-caption" style={{ width: '100%', color: '#fbbf24', margin: 0 }}>
              {rtError}
            </div>
          )}
        </section>

        {(sessionLoading || datasetSwitching) && (
          <div className="skeleton-bar" aria-label="Đang tải dữ liệu phiên" />
        )}

        <div key={page} className="page-transition">
          {page === 'overview' && (
            <OverviewPage
              dataset={datasetMode}
              session={session}
              sessionCapabilities={bootSessionCapabilities}
              sessionData={effectiveSessionData}
              sessionLoading={sessionLoading}
              symbols={symbols}
              summary={boot.summary}
              provider={effectiveProvider}
              liveStatus={liveStatus}
              realtimeSnapshot={realtime as ClientRealtimeState | null}
              liveOverlayEnabled={isLiveOverride}
              lhsNowSamples={lhsNowSamples}
              preferredTapeSym={preferredTapeSym}
              onConsumePreferredTapeSym={handleConsumePreferredTapeSym}
              onInspectAlert={handleInspectAlert}
              onJumpToPage={handleJumpToPage}
              onSelectSession={handleSelectSession}
              onSelectDataset={handleSelectDataset}
              onStartSampleReplay={handleStartSampleReplay}
            />
          )}
          {page === 'liquidity' && (
            <LiquidityPage
              dataset={datasetMode}
              session={session}
              provider={effectiveProvider}
              settings={settings}
              sessionData={effectiveSessionData}
              symbols={symbols}
              results={boot.results}
              realtimeSnapshot={realtime as ClientRealtimeState | null}
              liveOverlayEnabled={isLiveOverride}
              preferredSym={preferredSym}
              onConsumePreferredSym={handleConsumePreferredSym}
            />
          )}
          {page === 'execution-cost' && (
            <ExecutionPage
              dataset={datasetMode}
              session={session}
              sessions={bootSessions}
              sessionCapabilities={bootSessionCapabilities}
              sessionReadiness={sessionData?.sessionReadiness || null}
              onSelectSession={handleSelectSession}
              onSelectDataset={handleSelectDataset}
              onEnsureSymbolActive={ensureSymbolActive}
              symbols={symbols}
              settings={settings}
              sessionAlerts={effectiveDayAlerts}
              realtimeSnapshot={realtime as ClientRealtimeState | null}
              liveOverlayEnabled={isLiveOverride}
              preferredSym={preferredSym}
              onConsumePreferredSym={handleConsumePreferredSym}
              preferredTsMs={preferredExecTsMs}
              onConsumePreferredTsMs={handleConsumePreferredExecTsMs}
            />
          )}
          {page === 'alerts' && (
            <AlertsPage
              dataset={datasetMode}
              session={session}
              symbols={symbols}
              results={boot.results}
              mode={mode}
              realtimeSnapshot={realtime as ClientRealtimeState | null}
              liveOverlayEnabled={isLiveOverride}
              focusedAlert={focusedAlert}
              onConsumeFocusedAlert={handleConsumeFocusedAlert}
              onSimulateAtAlert={handleSimulateAtAlert}
              onOpenEmailModal={() => setEmailModalOpen(true)}
              emailAlertSummary={emailAlertSummary}
            />
          )}
          {page === 'validation' && (
            <ValidationPage dataset={datasetMode} summary={boot.summary} results={boot.results} />
          )}
          {page === 'news' && (
            <NewsPanel
              knownSymbols={allSymsList}
              onSelectTicker={handleSelectNewsTicker}
            />
          )}
          {page === 'data-quality' && (
            <DataQualityPage
              dataset={datasetMode}
              activeSession={session}
              allSymbols={allSymsList}
              quality={bootQuality}
              qualityMeta={bootQualityMeta}
              flagDescriptions={bootFlagDescriptions}
              manifests={bootManifests}
              sessions={bootSessions}
              provider={effectiveProvider}
              providerStatus={providerStatus}
              providerProbe={providerProbe}
              neoProbe={neoProbe}
              probeLoading={probeLoading}
              onRunProviderProbe={handleRunProviderProbe}
              onChaosBanner={handleChaosBanner}
            />
          )}
          {page === 'methodology' && <MethodologyPage />}
        </div>

        <NeoFooter provider={effectiveProvider} mode={mode} configHash={chash} />
      </main>

      {paletteOpen && (
        <div
          className="tv-palette-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Tìm mã và nhảy nhanh trong NeoScope"
          onClick={() => setPaletteOpen(false)}
        >
          <div className="tv-palette-modal" onClick={(e) => e.stopPropagation()}>
            <div className="tv-palette-search-row">
              <Search size={16} color="#787b86" />
              <input
                ref={paletteInputRef}
                type="text"
                className="tv-palette-input"
                placeholder="Nhập mã (VD: FPT, SSI, DIG) hoặc dùng ↑ / ↓ + Enter…"
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' && paletteItems.length) {
                    e.preventDefault();
                    setPaletteIdx((prev) => (prev + 1) % paletteItems.length);
                    return;
                  }
                  if (e.key === 'ArrowUp' && paletteItems.length) {
                    e.preventDefault();
                    setPaletteIdx((prev) => (prev - 1 + paletteItems.length) % paletteItems.length);
                    return;
                  }
                  if (e.key === 'Enter' && paletteItems.length) {
                    const chosen = paletteItems[Math.min(paletteIdx, paletteItems.length - 1)] || paletteItems[0];
                    ensureSymbolActive(chosen.symbol);
                    setPreferredTapeSym(chosen.symbol);
                    setPage('overview');
                    setPaletteOpen(false);
                  }
                }}
              />
              <button
                type="button"
                className="tv-tool-btn"
                aria-label="Đóng hộp tìm mã"
                onClick={() => setPaletteOpen(false)}
              >
                <X size={13} /> Esc
              </button>
            </div>
            <div className="tv-palette-list">
              {paletteItems.length === 0 ? (
                <div className="small-caption" style={{ padding: 12 }}>
                  Không khớp mã nào với &ldquo;{paletteQuery}&rdquo;.
                </div>
              ) : (
                paletteItems.map((item, idx) => (
                  <div
                    key={item.symbol}
                    className={`tv-palette-row ${idx === paletteIdx ? 'highlighted' : ''}`}
                    onMouseEnter={() => setPaletteIdx(idx)}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>
                          {item.symbol}
                        </span>
                        <span style={{ fontSize: 11.5, color: '#787b86' }}>{item.groupLabel}</span>
                      </div>
                      <div className="mono" style={{ fontSize: 11.5, color: '#787b86', marginTop: 2 }}>
                        Mid:{' '}
                        {item.midLast !== null
                          ? `${Math.round(item.midLast).toLocaleString('en-US')} đ`
                          : '—'}{' '}
                        · Spread: {fmtNum(item.spreadBps, 1)} bps · LHS:{' '}
                        {item.lhsLast !== null ? item.lhsLast.toFixed(1) : '—'}
                      </div>
                    </div>
                    <div className="quick-actions-cell">
                      <button
                        type="button"
                        className="quick-action-btn"
                        onClick={() => {
                          ensureSymbolActive(item.symbol);
                          setPreferredTapeSym(item.symbol);
                          setPage('overview');
                          setPaletteOpen(false);
                        }}
                      >
                        Băng
                      </button>
                      <button
                        type="button"
                        className="quick-action-btn"
                        onClick={() => {
                          ensureSymbolActive(item.symbol);
                          setPreferredSym(item.symbol);
                          setPage('liquidity');
                          setPaletteOpen(false);
                        }}
                      >
                        LHS
                      </button>
                      <button
                        type="button"
                        className="quick-action-btn"
                        onClick={() => {
                          ensureSymbolActive(item.symbol);
                          setPreferredSym(item.symbol);
                          setPage('execution-cost');
                          setPaletteOpen(false);
                        }}
                      >
                        Chi phí
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <GlossaryModal
        open={glossaryOpen}
        onClose={() => setGlossaryOpen(false)}
        onJumpToPage={(p) => setPage(p)}
      />

      <EmailAlertModal
        open={emailModalOpen}
        onClose={() => setEmailModalOpen(false)}
        allSymbols={allSymsList}
        largeSymbols={settings?.watchlist?.large}
        thinSymbols={settings?.watchlist?.thin}
        onSaved={(cfg: EmailAlertConfigClient) =>
          setEmailAlertSummary({
            enabled: Boolean(cfg.enabled),
            watchedCount: cfg.watchedSymbols.length,
            recipientCount: cfg.recipientEmails?.length ?? (cfg.recipientEmail ? 1 : 0),
          })
        }
      />
    </div>
  );
}

export default App;
