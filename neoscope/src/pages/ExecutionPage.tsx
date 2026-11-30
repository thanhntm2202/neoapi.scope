import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, ChevronLeft, ChevronRight, Clock, Download, FileText, Pause, Play, X } from 'lucide-react';
import { PlotlyChart } from '../components/PlotlyChart';
import { SessionComparisonPanel } from '../components/SessionComparisonPanel';
import { TwapBatchBenchmarkPanel } from '../components/TwapBatchBenchmarkPanel';
import { C_ACCENT, C_BAD, C_GOOD, downloadCsv, fmtNum, fmtVnd, fmtVnHms } from '../lib/format';
import type { ClientRealtimeState } from '../hooks/useRealtimeStream';

interface ExecutionPageProps {
  dataset: string;
  session: string;
  sessions?: string[];
  sessionCapabilities?: {
    date: string;
    name: string;
    hasBookSnapshots: boolean;
    hasRawReplay: boolean;
    isMerged: boolean;
    isRecovered: boolean;
  }[];
  sessionReadiness?: {
    hasBookSnapshots?: boolean;
    hasBars?: boolean;
    hasForeign?: boolean;
    snapshotCount?: number;
  } | null;
  onSelectSession?: (session: string) => void;
  onSelectDataset?: (dataset: string) => void;
  onEnsureSymbolActive?: (sym: string) => void;
  symbols: string[];
  settings: any;
  sessionAlerts?: any[];
  realtimeSnapshot?: ClientRealtimeState | null;
  liveOverlayEnabled?: boolean;
  preferredSym?: string | null;
  onConsumePreferredSym?: () => void;
  preferredTsMs?: number | null;
  onConsumePreferredTsMs?: () => void;
}

const NOTIONAL_OPTIONS = [50e6, 100e6, 200e6, 500e6, 1e9, 2e9, 3e9, 5e9];

interface ExecDemoPreset {
  id: string;
  label: string;
  sym: string;
  side: 1 | -1;
  notionalIdx: number;
  intervalS: 15 | 30 | 60;
  traceSlices: 2 | 4 | 8 | 12;
  takeaway: string;
}

const EXEC_DEMO_PRESETS: ExecDemoPreset[] = [
  {
    id: 'pdr-sell-2b',
    label: 'PDR · 2 tỷ · BÁN · TWAP 15s',
    sym: 'PDR',
    side: -1,
    notionalIdx: 5,
    intervalS: 15,
    traceSlices: 4,
    takeaway:
      'Midcap mỏng (PDR): 1 lệnh gộp 2 tỷ thường vượt quá độ sâu 3 mức bid -> chia TWAP 15s giảm trượt giá rõ rệt.',
  },
  {
    id: 'hpg-sell-2b',
    label: 'HPG · 2 tỷ · BÁN · TWAP 15s',
    sym: 'HPG',
    side: -1,
    notionalIdx: 5,
    intervalS: 15,
    traceSlices: 4,
    takeaway:
      'Bluechip thanh khoản cao (HPG): cùng 2 tỷ VND nhưng sổ 3 mức dày -> khớp tỷ lệ lớn ngay tại t0, tránh chia quá vụn.',
  },
  {
    id: 'fpt-buy-5b',
    label: 'FPT · 5 tỷ · MUA · TWAP 30s',
    sym: 'FPT',
    side: 1,
    notionalIdx: 7,
    intervalS: 30,
    traceSlices: 8,
    takeaway:
      'Lệnh tổ chức 5 tỷ MUA FPT: kiểm định biên Almgren–Chriss đánh đổi trôi giá κ·OBI vs rủi ro thời gian √τ.',
  },
];

export const ExecutionPage: React.FC<ExecutionPageProps> = ({
  dataset,
  session,
  sessions = [],
  sessionCapabilities = [],
  sessionReadiness,
  onSelectSession,
  onSelectDataset,
  onEnsureSymbolActive,
  symbols,
  settings,
  sessionAlerts = [],
  realtimeSnapshot,
  liveOverlayEnabled = true,
  preferredSym,
  onConsumePreferredSym,
  preferredTsMs,
  onConsumePreferredTsMs,
}) => {
  const symbolsKey = useMemo(() => symbols.join(','), [symbols]);
  const [sym, setSym] = useState<string>(symbols[0] || '');
  const [bookSource, setBookSource] = useState<'historical' | 'live'>('historical');
  const [side, setSide] = useState<1 | -1>(-1);
  const [notionalIdx, setNotionalIdx] = useState<number>(3); // 500M
  const [timestamps, setTimestamps] = useState<{ ts: string; ts_ms: number }[]>([]);
  const [foldNote, setFoldNote] = useState<string>('');
  const [tsIdx, setTsIdx] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [alertJumpContext, setAlertJumpContext] = useState<{
    sym: string;
    tsMs: number;
    matchedTs: string;
  } | null>(null);
  const pendingTsMsRef = useRef<number | null>(null);
  const consumePreferredSymRef = useRef(onConsumePreferredSym);
  const consumePreferredTsMsRef = useRef(onConsumePreferredTsMs);
  consumePreferredSymRef.current = onConsumePreferredSym;
  consumePreferredTsMsRef.current = onConsumePreferredTsMs;

  const [selectedDomLevel, setSelectedDomLevel] = useState<{
    bookSide: 'ask' | 'bid';
    level: number;
  } | null>(null);

  const [estimate, setEstimate] = useState<any>(null);
  const [estimateLoading, setEstimateLoading] = useState<boolean>(false);
  const [estimateErr, setEstimateErr] = useState<string>('');
  const [compareSym, setCompareSym] = useState<string>('');
  const [compareEstimate, setCompareEstimate] = useState<any>(null);
  const [compareLoading, setCompareLoading] = useState<boolean>(false);
  const [compareErr, setCompareErr] = useState<string>('');
  const [simResult, setSimResult] = useState<any>(null);
  const [simLoading, setSimLoading] = useState<boolean>(false);
  const [simErr, setSimErr] = useState<string>('');

  const [execFeeRate, setExecFeeRate] = useState<number>(
    Number(settings?.execution?.fee_rate ?? 0.0015),
  );
  const [execRho, setExecRho] = useState<number>(
    Number(settings?.execution?.participation_rate ?? 0.15),
  );
  const [execRepRate, setExecRepRate] = useState<number>(0.75);
  const [execRiskLambda, setExecRiskLambda] = useState<number>(0.45);
  const userTouchedFrontierRef = useRef<boolean>(false);

  // TWAP Replay Simulator state
  const [twapIntervalS, setTwapIntervalS] = useState<15 | 30 | 60>(30);
  const [twapOverride, setTwapOverride] = useState<any>(null);
  const [twapLoading, setTwapLoading] = useState<boolean>(false);
  const [twapErr, setTwapErr] = useState<string>('');
  const [selectedTwapTraceSlices, setSelectedTwapTraceSlices] = useState<2 | 4 | 8 | 12>(4);
  const [activePresetId, setActivePresetId] = useState<string>('');
  const pendingTwapRunRef = useRef<{
    sym: string;
    side: 1 | -1;
    notionalIdx: number;
    intervalS: 15 | 30 | 60;
  } | null>(null);

  useEffect(() => {
    if (userTouchedFrontierRef.current) return;
    if (typeof settings?.execution?.fee_rate === 'number') {
      setExecFeeRate(settings.execution.fee_rate);
    }
    if (typeof settings?.execution?.participation_rate === 'number') {
      setExecRho(settings.execution.participation_rate);
    }
  }, [settings?.execution?.fee_rate, settings?.execution?.participation_rate]);

  useEffect(() => {
    if (preferredTsMs !== null && preferredTsMs !== undefined && Number.isFinite(preferredTsMs)) {
      pendingTsMsRef.current = preferredTsMs;
    }
  }, [preferredTsMs]);

  useEffect(() => {
    if (preferredSym && symbols.includes(preferredSym)) {
      setSym(preferredSym);
      consumePreferredSymRef.current?.();
    }
  }, [preferredSym, symbols]);

  useEffect(() => {
    if (symbols.length && (!sym || !symbols.includes(sym))) {
      setSym(symbols[0]);
    }
  }, [symbols, sym]);

  useEffect(() => {
    setIsPlaying(false);
    setSelectedDomLevel(null);
    if (!session || !sym) return;
    let cancelled = false;
    setSimResult(null);
    setSimErr('');
    const params = new URLSearchParams({ session, symbol: sym });
    if (dataset) params.set('dataset', dataset);
    fetch(`/api/execution/timestamps?${params.toString()}`)
      .then((r) => r.json())
      .then((d) => {
        if (cancelled) return;
        const tsList: { ts: string; ts_ms: number }[] = d.timestamps || [];
        setTimestamps(tsList);
        setFoldNote(d.foldNote || '');
        const targetTs = pendingTsMsRef.current;
        if (targetTs !== null && tsList.length > 0) {
          let bestIdx = 0;
          let bestDiff = Infinity;
          for (let i = 0; i < tsList.length; i++) {
            const diff = Math.abs(tsList[i].ts_ms - targetTs);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestIdx = i;
            }
          }
          setTsIdx(bestIdx);
          setAlertJumpContext({ sym, tsMs: targetTs, matchedTs: tsList[bestIdx].ts });
          pendingTsMsRef.current = null;
          consumePreferredTsMsRef.current?.();
        } else {
          setTsIdx(Math.floor(tsList.length / 2));
        }
      })
      .catch(() => {
        if (!cancelled) setTimestamps([]);
      });
    return () => {
      cancelled = true;
    };
  }, [dataset, session, sym]);

  // Handle jump when staying on the same symbol and timestamps are already loaded
  useEffect(() => {
    if (
      preferredTsMs === null ||
      preferredTsMs === undefined ||
      !Number.isFinite(preferredTsMs) ||
      !timestamps.length
    ) {
      return;
    }
    if (preferredSym && preferredSym !== sym) return;
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < timestamps.length; i++) {
      const diff = Math.abs(timestamps[i].ts_ms - preferredTsMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    setIsPlaying(false);
    setTsIdx(bestIdx);
    setAlertJumpContext({ sym, tsMs: preferredTsMs, matchedTs: timestamps[bestIdx].ts });
    pendingTsMsRef.current = null;
    consumePreferredTsMsRef.current?.();
  }, [preferredTsMs, preferredSym, sym, timestamps]);

  // TradingView bar-replay timer
  useEffect(() => {
    if (!isPlaying || timestamps.length <= 1) return;
    const id = window.setInterval(() => {
      setTsIdx((prev) => {
        if (prev >= timestamps.length - 1) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 950);
    return () => window.clearInterval(id);
  }, [isPlaying, timestamps.length]);

  const selectedTs = timestamps[Math.min(tsIdx, Math.max(timestamps.length - 1, 0))];
  const notional = NOTIONAL_OPTIONS[notionalIdx];
  const liveTick = sym && realtimeSnapshot?.latestTickBySymbol?.[sym] ? realtimeSnapshot.latestTickBySymbol[sym] : null;
  const liveSeqKey = bookSource === 'live' ? Math.floor((realtimeSnapshot?.seq ?? 0) / 2) : 0;

  useEffect(() => {
    if (!sym) return;
    if (bookSource === 'historical' && (!session || !selectedTs)) return;
    if (
      bookSource === 'live' &&
      realtimeSnapshot &&
      (!liveTick || liveTick.mid === null || !Number.isFinite(liveTick.mid) || liveTick.mid <= 0)
    ) {
      setEstimate(null);
      setEstimateLoading(false);
      setEstimateErr(
        'Luồng live hiện chưa có sổ lệnh 3 mức hợp lệ cho mã này (có thể ngoài giờ khớp lệnh / chưa có quote L1–L3).',
      );
      return;
    }
    let cancelled = false;
    setSimResult(null);
    setSimErr('');
    setEstimateErr('');
    setEstimateLoading(true);
    const endpoint = bookSource === 'live' ? '/api/execution/estimate-live' : '/api/execution/estimate';
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataset,
        session,
        symbol: sym,
        side,
        notional,
        ts_ms: selectedTs?.ts_ms,
        feeRate: execFeeRate,
        participationRate: execRho,
        replenishmentRate: execRepRate,
        riskAversion: execRiskLambda,
        twapIntervalS,
        sliceCounts: [1, 2, 4, 8, 12],
      }),
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Lỗi ước tính chi phí');
        return d;
      })
      .then((d) => {
        if (!cancelled) {
          setEstimate(d);
          setTwapOverride(null);
          setTwapErr('');
          setEstimateErr('');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setEstimate(null);
          setEstimateErr(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setEstimateLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    bookSource,
    liveSeqKey,
    dataset,
    session,
    sym,
    side,
    notional,
    selectedTs?.ts_ms,
    execFeeRate,
    execRho,
    execRepRate,
    execRiskLambda,
  ]);

  // Smart default contrast symbol for Head-to-Head comparator (VN30 vs Midcap mỏng)
  useEffect(() => {
    const others = symbols.filter((s) => s !== sym);
    if (!others.length) {
      setCompareSym((prev) => (prev === '' ? prev : ''));
      setCompareEstimate((prev: any) => (prev === null ? prev : null));
      return;
    }
    if (compareSym && compareSym !== sym && others.includes(compareSym)) return;
    const largeSet = new Set<string>(settings?.watchlist?.large || []);
    const thinSet = new Set<string>(settings?.watchlist?.thin || []);
    const primaryIsLarge = largeSet.has(sym);
    const contrast = primaryIsLarge
      ? others.find((s) => thinSet.has(s))
      : thinSet.has(sym)
        ? others.find((s) => largeSet.has(s))
        : undefined;
    const nextCompare = contrast || others[0];
    setCompareSym((prev) => (prev === nextCompare ? prev : nextCompare));
  }, [sym, symbolsKey, symbols, settings, compareSym]);

  useEffect(() => {
    if (!session || !compareSym || compareSym === sym || !selectedTs) {
      setCompareEstimate(null);
      return;
    }
    let cancelled = false;
    setCompareErr('');
    setCompareLoading(true);
    fetch('/api/execution/estimate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataset,
        session,
        symbol: compareSym,
        side,
        notional,
        ts_ms: selectedTs.ts_ms,
        feeRate: execFeeRate,
        participationRate: execRho,
        replenishmentRate: execRepRate,
        riskAversion: execRiskLambda,
        sliceCounts: [1, 2, 4, 8, 12],
      }),
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Không ước tính được mã đối chứng');
        return d;
      })
      .then((d) => {
        if (!cancelled) {
          setCompareEstimate(d);
          setCompareErr('');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setCompareEstimate(null);
          setCompareErr(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setCompareLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    dataset,
    session,
    sym,
    compareSym,
    side,
    notional,
    selectedTs?.ts_ms,
    execFeeRate,
    execRho,
    execRepRate,
    execRiskLambda,
  ]);

  const runSimulator = async () => {
    if (!estimate || !selectedTs) return;
    setSimLoading(true);
    setSimErr('');
    try {
      const r = await fetch('/api/execution/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset,
          session,
          symbol: sym,
          side,
          qty: estimate.qty,
          ts_ms: selectedTs.ts_ms,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Lỗi chạy mô phỏng khớp lệnh');
      setSimResult(d);
    } catch (err: any) {
      setSimResult(null);
      setSimErr(err?.message || 'Không chạy được mô phỏng khớp lệnh');
    } finally {
      setSimLoading(false);
    }
  };

  const handleTwapIntervalChange = async (nextInterval: 15 | 30 | 60) => {
    setTwapIntervalS(nextInterval);
    if (!estimate || !selectedTs) return;
    setTwapLoading(true);
    setTwapErr('');
    try {
      const r = await fetch('/api/execution/twap-replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset,
          session,
          symbol: sym,
          side,
          qty: estimate.qty,
          ts_ms: selectedTs.ts_ms,
          intervalS: nextInterval,
          feeRate: execFeeRate,
          participationRate: execRho,
          idealizedRows: estimate.slicingComparison?.rows || [],
          sliceCounts: [1, 2, 4, 8, 12],
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Không chạy được TWAP Replay');
      setTwapOverride(d);
    } catch (err: any) {
      setTwapErr(err?.message || 'Lỗi chạy TWAP Replay');
    } finally {
      setTwapLoading(false);
    }
  };

  useEffect(() => {
    const pending = pendingTwapRunRef.current;
    if (!pending) return;
    if (
      sym !== pending.sym ||
      side !== pending.side ||
      notionalIdx !== pending.notionalIdx ||
      estimateLoading ||
      !estimate?.qty ||
      !selectedTs
    ) {
      return;
    }
    pendingTwapRunRef.current = null;
    void handleTwapIntervalChange(pending.intervalS);
  }, [sym, side, notionalIdx, estimateLoading, estimate?.qty, selectedTs]);

  const applyDemoPreset = (preset: ExecDemoPreset) => {
    setActivePresetId(preset.id);
    setBookSource('historical');
    onEnsureSymbolActive?.(preset.sym);
    setSym(preset.sym);
    setSide(preset.side);
    setNotionalIdx(preset.notionalIdx);
    setTwapIntervalS(preset.intervalS);
    setSelectedTwapTraceSlices(preset.traceSlices);
    pendingTwapRunRef.current = {
      sym: preset.sym,
      side: preset.side,
      notionalIdx: preset.notionalIdx,
      intervalS: preset.intervalS,
    };
  };

  // Book ladder chart
  const ladderChart = useMemo(() => {
    if (!estimate) return { data: [], title: '' };
    const prices: (number | null)[] = estimate.ladder?.prices || [];
    const vols: (number | null)[] = estimate.ladder?.vols || [];
    let remaining = estimate.qty;
    const xs: number[] = [];
    const ys: string[] = [];
    const taken: number[] = [];
    for (let i = 0; i < Math.min(prices.length, vols.length); i++) {
      const p = prices[i];
      const v = vols[i];
      if (p === null || v === null || !Number.isFinite(p) || !Number.isFinite(v)) continue;
      const t = Math.min(remaining, v);
      remaining -= t;
      xs.push(v);
      ys.push(`Mức ${i + 1} · ${Math.round(p).toLocaleString('en-US')}đ`);
      taken.push(t);
    }
    const ttlBase = side === 1 ? 'Lệnh MUA quét phía BÁN (ask)' : 'Lệnh BÁN quét phía MUA (bid)';
    const title =
      remaining <= 0
        ? ttlBase
        : `${ttlBase} — còn ${Math.round(remaining).toLocaleString('en-US')} cp vượt sổ hiển thị`;
    return {
      title,
      data: [
        {
          type: 'bar',
          orientation: 'h',
          x: xs,
          y: ys,
          name: 'KL hiển thị',
          marker: { color: '#363a45' },
          hovertemplate: '%{y}: %{x:,.0f} cp<extra></extra>',
        },
        {
          type: 'bar',
          orientation: 'h',
          x: taken,
          y: ys,
          name: 'Lệnh của bạn ăn vào',
          marker: { color: side === 1 ? C_BAD : C_GOOD },
          hovertemplate: '%{y}: lệnh ăn %{x:,.0f} cp<extra></extra>',
        },
      ],
    };
  }, [estimate, side]);

  // Waterfall chart
  const waterfallData = useMemo(() => {
    if (!estimate?.waterfallParts || !estimate?.full) return [];
    const labels = [...Object.keys(estimate.waterfallParts), 'Tổng IS kỳ vọng'];
    const vals = Object.values(estimate.waterfallParts) as number[];
    const total = estimate.full.e_is_bps;
    return [
      {
        type: 'waterfall',
        x: labels,
        y: [...vals, 0],
        measure: [...vals.map(() => 'relative'), 'total'],
        connector: { line: { color: '#787b86' } },
        increasing: { marker: { color: C_BAD } },
        decreasing: { marker: { color: C_GOOD } },
        totals: { marker: { color: C_ACCENT } },
        text: [...vals.map((v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`), `${total.toFixed(1)} bps`],
        textposition: 'outside',
      },
    ];
  }, [estimate]);

  // Order Size Cost Curve (50tr -> 5B VND)
  const costCurveData = useMemo(() => {
    const curve: any[] = estimate?.costCurve || [];
    if (!curve.length) return [];
    const xLabels = curve.map((p) =>
      p.notional >= 1e9 ? `${p.notional / 1e9} tỷ` : `${p.notional / 1e6} triệu`,
    );
    const idxs = curve.map((_, i) => i);
    const traces: any[] = [];
    const fullMode =
      estimate?.hasFoldModel !== false && curve.some((p) => p.e_is_bps !== null && Number.isFinite(p.e_is_bps));

    if (fullMode) {
      traces.push(
        {
          x: xLabels,
          y: curve.map((p) => p.hi_bps),
          type: 'scatter',
          mode: 'lines',
          line: { width: 0 },
          showlegend: false,
          hoverinfo: 'skip',
        },
        {
          x: xLabels,
          y: curve.map((p) => p.lo_bps),
          type: 'scatter',
          mode: 'lines',
          fill: 'tonexty',
          fillcolor: 'rgba(56, 189, 248, 0.14)',
          line: { width: 0 },
          name: 'Khoảng dự báo 90%',
          hoverinfo: 'skip',
        },
      );
    }

    if (fullMode) {
      traces.push({
        x: xLabels,
        y: curve.map((p) => p.e_is_bps),
        customdata: idxs,
        type: 'scatter',
        mode: 'lines+markers',
        name: 'IS kỳ vọng full (bps)',
        line: { color: C_ACCENT, width: 2.3 },
        marker: { size: 7, color: C_ACCENT },
        hovertemplate: 'Quy mô %{x}<br>E[IS]: %{y:.2f} bps<extra></extra>',
      });
    }

    traces.push({
      x: xLabels,
      y: curve.map((p) => p.cost_vis_bps),
      customdata: idxs,
      type: 'scatter',
      mode: 'lines+markers',
      name: 'Quét sổ tất định (bps)',
      line: { color: '#fbbf24', width: 2, dash: 'dot' },
      marker: { size: 6, color: '#fbbf24', symbol: 'circle-open' },
      hovertemplate: 'Quy mô %{x}<br>Quét sổ: %{y:.2f} bps<extra></extra>',
    });

    const activePt = curve[notionalIdx];
    const activeY = fullMode ? activePt?.e_is_bps : activePt?.cost_vis_bps;
    if (activePt && activeY !== null && activeY !== undefined && Number.isFinite(activeY)) {
      traces.push({
        x: [xLabels[notionalIdx]],
        y: [activeY],
        customdata: [notionalIdx],
        type: 'scatter',
        mode: 'markers',
        name: 'Quy mô đang chọn',
        marker: {
          size: 12,
          symbol: 'diamond',
          color: '#38bdf8',
          line: { color: '#f0f3fa', width: 1.5 },
        },
        hovertemplate: `Đang chọn %{x}: %{y:.2f} bps · đáp ứng ${(activePt.coverage * 100).toFixed(0)}% sổ<extra></extra>`,
      });
    }

    return traces;
  }, [estimate, notionalIdx]);

  const h2hCurveData = useMemo(() => {
    const c1: any[] = estimate?.costCurve || [];
    const c2: any[] = compareEstimate?.costCurve || [];
    if (!c1.length || !c2.length) return [];
    const xLabels = c1.map((p) =>
      p.notional >= 1e9 ? `${p.notional / 1e9} tỷ` : `${p.notional / 1e6} triệu`,
    );
    const full1 =
      estimate?.hasFoldModel !== false && c1.some((p) => p.e_is_bps !== null && Number.isFinite(p.e_is_bps));
    const full2 =
      compareEstimate?.hasFoldModel !== false &&
      c2.some((p) => p.e_is_bps !== null && Number.isFinite(p.e_is_bps));
    const y1 = c1.map((p) => (full1 ? p.e_is_bps : p.cost_vis_bps));
    const y2 = c2.map((p) => (full2 ? p.e_is_bps : p.cost_vis_bps));
    return [
      {
        x: xLabels,
        y: y1,
        type: 'scatter',
        mode: 'lines+markers',
        name: `${sym} (Mã chính)`,
        line: { color: C_ACCENT, width: 2.5 },
        marker: { size: 6, color: C_ACCENT },
        hovertemplate: `${sym} %{x}: %{y:.2f} bps<extra></extra>`,
      },
      {
        x: xLabels,
        y: y2,
        type: 'scatter',
        mode: 'lines+markers',
        name: `${compareSym} (Đối chứng)`,
        line: { color: '#fbbf24', width: 2.5, dash: 'dash' },
        marker: { size: 6, color: '#fbbf24', symbol: 'diamond' },
        hovertemplate: `${compareSym} %{x}: %{y:.2f} bps<extra></extra>`,
      },
    ];
  }, [estimate, compareEstimate, sym, compareSym]);

  const ob = estimate?.orderBook;
  const domSummary = useMemo(() => {
    if (!ob || !selectedDomLevel) return null;
    const rows = selectedDomLevel.bookSide === 'ask' ? ob.asks : ob.bids;
    let cumQty = 0;
    let cumVal = 0;
    let targetPrice: number | null = null;
    for (const r of rows) {
      if (r.level <= selectedDomLevel.level) {
        if (r.vol != null) cumQty += Number(r.vol);
        if (r.notional != null) cumVal += Number(r.notional);
        if (r.level === selectedDomLevel.level) targetPrice = r.price;
      }
    }
    return {
      sideLabel: selectedDomLevel.bookSide === 'ask' ? 'Bán' : 'Mua',
      level: selectedDomLevel.level,
      price: targetPrice,
      cumQty,
      cumVal,
    };
  }, [ob, selectedDomLevel]);

  if (!symbols.length) {
    return (
      <div className="callout info">Chọn ít nhất một mã trong bộ lọc watchlist để mô phỏng.</div>
    );
  }

  const hasFold = estimate?.hasFoldModel !== false && Boolean(estimate?.full);

  const readySessionDates = sessionCapabilities
    .filter((c) => c.hasBookSnapshots)
    .map((c) => c.date)
    .sort();
  const latestReadySession =
    readySessionDates.length > 0
      ? readySessionDates[readySessionDates.length - 1]
      : sessions.length > 0
        ? sessions[sessions.length - 1]
        : '';
  const showReadinessWarning =
    bookSource === 'historical' &&
    Boolean(session) &&
    ((sessionReadiness && sessionReadiness.hasBookSnapshots === false) ||
      (!estimateLoading && timestamps.length === 0));
  const activePresetObj = EXEC_DEMO_PRESETS.find((p) => p.id === activePresetId) || null;

  return (
    <div>
      <h2 className="page-subheader">Mô phỏng chi phí · Lệnh giả định sẽ tác động sổ ra sao?</h2>
      <p className="page-caption">
        Mô hình Implementation Shortfall (Perold 1988): quét sổ 3 mức (chi phí tức thời) + phần dư
        thực thi dần với trôi giá theo mất cân bằng sổ lệnh và rủi ro thời điểm √τ (Almgren et al. 2005).
        Tham số được hiệu chuẩn cuốn chiếu trên các phiên trước — không khớp ngược phiên đang xem.
      </p>
      {foldNote && <div className="small-caption">{foldNote}</div>}

      {showReadinessWarning && (
        <div
          id="exec-readiness-banner"
          className="callout warning"
          style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 8 }}
        >
          <span>
            <strong>Phiên {session}</strong> chưa có dữ liệu sổ lệnh 3 bước giá cho mã{' '}
            <strong>{sym || 'đang chọn'}</strong>. Chuyển sang phiên có dữ liệu sổ đầy đủ để chạy mô
            phỏng &amp; chia đợt TWAP.
          </span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {latestReadySession && latestReadySession !== session && onSelectSession && (
              <button
                type="button"
                className="btn"
                onClick={() => onSelectSession(latestReadySession)}
              >
                Chuyển tới phiên {latestReadySession}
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

      {alertJumpContext && (
        <div
          id="alert-jump-banner"
          className="callout info"
          style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <BellRing size={15} />
            <span>
              Đang mô phỏng tại thời điểm cảnh báo của <strong>{alertJumpContext.sym}</strong> ·
              khớp snapshot sổ lệnh LO gần nhất lúc{' '}
              <strong className="mono">{fmtVnHms(alertJumpContext.matchedTs)} UTC+7</strong>.
            </span>
          </span>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 11.5 }}
            onClick={() => setAlertJumpContext(null)}
            aria-label="Đóng thông báo chuyển từ cảnh báo"
          >
            <X size={13} /> Đóng
          </button>
        </div>
      )}

      <div className="card-panel">
        <div
          id="exec-demo-presets"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 12,
            paddingBottom: 10,
            borderBottom: '1px solid #262b38',
          }}
        >
          <span className="field-label" style={{ margin: 0 }}>
            Kịch bản mẫu 1 chạm (tự chạy TWAP Replay):
          </span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {EXEC_DEMO_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                data-preset-id={preset.id}
                className={`preset-btn ${activePresetId === preset.id ? 'active' : ''}`}
                onClick={() => applyDemoPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {activePresetObj && (
            <div className="small-caption" style={{ width: '100%', margin: '2px 0 0 0', color: '#93c5fd' }}>
              {activePresetObj.takeaway}
            </div>
          )}
        </div>

        <div className="grid-3">
          <div>
            <label className="field-label" htmlFor="exec-sym-select">
              Mã cổ phiếu
            </label>
            <select
              id="exec-sym-select"
              className="select-input"
              value={sym}
              onChange={(e) => setSym(e.target.value)}
            >
              {symbols.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <span className="field-label">Hướng lệnh</span>
            <div className="radio-group">
              <button
                type="button"
                className={`radio-pill sell ${side === -1 ? 'active' : ''}`}
                onClick={() => setSide(-1)}
              >
                BÁN (khớp vào mua)
              </button>
              <button
                type="button"
                className={`radio-pill buy ${side === 1 ? 'active' : ''}`}
                onClick={() => setSide(1)}
              >
                MUA (khớp vào bán)
              </button>
            </div>
          </div>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
              <label className="field-label" htmlFor="exec-notional-range" style={{ margin: 0 }}>
                Quy mô lệnh (VND)
              </label>
              <span className="mono" style={{ fontSize: 13, color: '#38bdf8', fontWeight: 700 }}>
                {fmtVnd(notional)}
              </span>
            </div>
            <input
              id="exec-notional-range"
              type="range"
              className="range-slider"
              min={0}
              max={NOTIONAL_OPTIONS.length - 1}
              value={notionalIdx}
              onChange={(e) => setNotionalIdx(Number(e.target.value))}
            />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginTop: 12, paddingTop: 10, borderTop: '1px solid rgba(148, 163, 184, 0.14)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="field-label" style={{ margin: 0 }}>Nguồn sổ lệnh:</span>
            <div className="tv-seg-group" role="group" aria-label="Nguồn sổ lệnh thực thi">
              <button
                type="button"
                id="exec-book-hist-btn"
                className={`tv-seg-btn ${bookSource === 'historical' ? 'active' : ''}`}
                onClick={() => setBookSource('historical')}
              >
                Lịch sử đã chuẩn hóa (TWAP)
              </button>
              <button
                type="button"
                id="exec-book-live-btn"
                className={`tv-seg-btn ${bookSource === 'live' ? 'active' : ''}`}
                disabled={!liveTick}
                onClick={() => setBookSource('live')}
              >
                Sổ lệnh trực tiếp ({liveTick ? fmtVnHms(liveTick.ts) : '—'})
              </button>
            </div>
          </div>
          {liveOverlayEnabled && liveTick && (
            <div className="rt-metrics-strip" id="exec-live-dom-strip" style={{ fontSize: 11.5 }}>
              <span>Trực tiếp <strong>{sym}</strong>:</span>
              <span>Giá giữa <strong>{liveTick.mid != null ? `${Math.round(liveTick.mid).toLocaleString('en-US')} đ` : '—'}</strong></span>
              <span>Chênh lệch <strong style={{ color: '#fbbf24' }}>{fmtNum(liveTick.spread_bps, 1)} bps</strong></span>
              <span>Mua 3M <strong style={{ color: '#34d399' }}>{liveTick.depth_bid_vnd != null ? fmtVnd(liveTick.depth_bid_vnd) : '—'}</strong></span>
              <span>Bán 3M <strong style={{ color: '#f87171' }}>{liveTick.depth_ask_vnd != null ? fmtVnd(liveTick.depth_ask_vnd) : '—'}</strong></span>
            </div>
          )}
        </div>

        {bookSource === 'historical' && timestamps.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                marginBottom: 6,
              }}
            >
              <label className="field-label" htmlFor="exec-ts-range" style={{ margin: 0 }}>
                Thời điểm đặt lệnh (UTC+7)
              </label>
              <div className="tv-replay-bar">
                <button
                  type="button"
                  className="tv-replay-btn"
                  aria-label="Lùi một nhịp"
                  disabled={tsIdx <= 0}
                  onClick={() => {
                    setIsPlaying(false);
                    setTsIdx((i) => Math.max(0, i - 1));
                  }}
                >
                  <ChevronLeft size={13} /> -1
                </button>
                <button
                  type="button"
                  className={`tv-replay-btn ${isPlaying ? 'playing' : ''}`}
                  aria-label={isPlaying ? 'Tạm dừng phát sổ lệnh' : 'Phát qua các nhịp trong phiên'}
                  onClick={() => {
                    if (!isPlaying && tsIdx >= timestamps.length - 1) setTsIdx(0);
                    setIsPlaying((p) => !p);
                  }}
                >
                  {isPlaying ? <Pause size={12} /> : <Play size={12} />}
                  {isPlaying ? 'Tạm dừng' : 'Phát'}
                </button>
                <button
                  type="button"
                  className="tv-replay-btn"
                  aria-label="Tiến một nhịp"
                  disabled={tsIdx >= timestamps.length - 1}
                  onClick={() => {
                    setIsPlaying(false);
                    setTsIdx((i) => Math.min(timestamps.length - 1, i + 1));
                  }}
                >
                  +1 <ChevronRight size={13} />
                </button>
                <span className="mono" style={{ fontSize: 12.5, color: '#38bdf8', fontWeight: 700, marginLeft: 4 }}>
                  {selectedTs ? fmtVnHms(selectedTs.ts) : '—'} ({tsIdx + 1}/{timestamps.length})
                </span>
              </div>
            </div>
            <input
              id="exec-ts-range"
              type="range"
              className="range-slider"
              min={0}
              max={Math.max(timestamps.length - 1, 0)}
              value={Math.min(tsIdx, Math.max(timestamps.length - 1, 0))}
              onChange={(e) => {
                setIsPlaying(false);
                setTsIdx(Number(e.target.value));
              }}
            />
          </div>
        )}
      </div>

      {estimateLoading && <div className="skeleton-bar" aria-label="Đang tính chi phí thực thi" />}
      {estimateErr && <div className="callout error">{estimateErr}</div>}

      {estimate && (
        <div className={estimateLoading && !isPlaying ? 'is-loading-panel' : undefined}>
          {estimate.liveSource ? (
            <div className="callout info">
              <span>
                <strong>Sổ lệnh trực tiếp ({estimate.liveTs ? fmtVnHms(estimate.liveTs) : '—'}):</strong>{' '}
                chi phí quét sổ 3 bước giá, độ phủ khối lượng, kiểm tra room ngoại và phí/thuế đang
                cập nhật tự động theo nhịp thị trường. Chuyển sang{' '}
                <em>Lịch sử đã chuẩn hóa (TWAP)</em> để xem đầy đủ chi phí phần dư &amp; mô phỏng chia đợt.
              </span>
            </div>
          ) : !hasFold ? (
            <div className="callout info">
              <span>
                <strong>Chế độ quét sổ tức thời:</strong> phiên này chưa đủ dữ liệu kiểm chứng đa kỳ
                nên hệ thống hiển thị chi phí quét sổ 3 bước giá, tỷ lệ đáp ứng lệnh và phí/thuế chuẩn xác theo sổ lệnh thực tế.
              </span>
            </div>
          ) : null}

          <div className="metric-grid" style={{ marginTop: 12 }}>
            <div className="metric-card">
              <div className="m-label">{hasFold ? 'IS kỳ vọng' : 'Chi phí quét sổ (tất định)'}</div>
              <div className="m-val">
                {hasFold
                  ? `${estimate.full.e_is_bps.toFixed(1)} bps`
                  : `${fmtNum(estimate.ladder?.cost_vis_bps, 1)} bps`}
              </div>
            </div>
            <div className="metric-card">
              <div className="m-label">Khoảng dự báo 90%</div>
              <div className="m-val">
                {hasFold
                  ? `[${estimate.full.lo_bps.toFixed(1)}, ${estimate.full.hi_bps.toFixed(1)}]`
                  : '—'}
              </div>
            </div>
            <div className="metric-card">
              <div className="m-label">Đáp ứng trong sổ</div>
              <div className="m-val">{(estimate.ladder.coverage * 100).toFixed(0)}%</div>
            </div>
            <div className="metric-card">
              <div className="m-label">Thời gian mô phỏng</div>
              <div className="m-val">
                {hasFold && Number.isFinite(estimate.full.tau_s)
                  ? `${Math.round(estimate.full.tau_s)} giây`
                  : 'Tức thời'}
              </div>
            </div>
            <div className="metric-card">
              <div className="m-label">Phí + thuế ước tính</div>
              <div className="m-val">
                {((estimate.costs.fee_vnd + estimate.costs.tax_vnd) / 1e6).toFixed(2)} triệu đ
              </div>
              <div className="m-delta">
                phí {((estimate.effectiveFeeRate ?? settings.execution.fee_rate) * 100).toFixed(2)}%, thuế bán{' '}
                {(settings.execution.sell_tax_rate * 100).toFixed(1)}%
              </div>
            </div>
          </div>

          <div className="small-caption">
            Lệnh {estimate.qty.toLocaleString('en-US')} cp × mid{' '}
            {Math.round(estimate.mid).toLocaleString('en-US')} đ ≈{' '}
            {fmtVnd(estimate.qty * estimate.mid)} đ
            {hasFold && (
              <>
                {' '}
                · chi phí tác động ước tính ≈{' '}
                {fmtVnd((estimate.qty * estimate.mid * estimate.full.e_is_bps) / 1e4)} đ (chưa gồm
                phí/thuế) · lưu ý:{' '}
                {estimate.full.flags?.length ? estimate.full.flags.join(', ') : 'không có'}
              </>
            )}
          </div>

          {estimate.foreignRoomCheck &&
            estimate.side === 1 &&
            estimate.foreignRoomCheck.status !== 'NOT_APPLICABLE' && (
              <div
                id="execution-foreign-room-check"
                className={`callout ${
                  estimate.foreignRoomCheck.status === 'EXCEEDS_ROOM'
                    ? 'error'
                    : estimate.foreignRoomCheck.status === 'TIGHT'
                      ? 'warning'
                      : 'info'
                }`}
                style={{ marginTop: 8 }}
              >
                <span>
                  <strong>Ràng buộc Room Ngoại (Lệnh Mua NĐT Nước Ngoài):</strong>{' '}
                  {estimate.foreignRoomCheck.message}
                </span>
              </div>
            )}

          <div className="grid-2" style={{ marginTop: 12, alignItems: 'start' }}>
            {ob && (
              <div className="orderbook-panel" aria-label="Sổ lệnh 3 mức tại thời điểm đến">
                <div className="ob-header">
                  <span className="ob-title">Sổ lệnh 3 mức (DOM) · {sym}</span>
                  <span className="mono" style={{ fontSize: 11.5, color: '#787b86' }}>
                    {fmtVnHms(ob.ts)} UTC+7
                  </span>
                </div>
                <div className="ob-col-heads">
                  <span>Mức</span>
                  <span className="num">Giá (đ)</span>
                  <span className="num">KL (cp)</span>
                  <span className="num">Giá trị</span>
                </div>
                {[...ob.asks].reverse().map((lvl: any) => {
                  const pct = lvl.vol ? Math.min((lvl.vol / ob.maxVol) * 100, 100) : 0;
                  const isSel =
                    selectedDomLevel?.bookSide === 'ask' && selectedDomLevel.level === lvl.level;
                  return (
                    <button
                      type="button"
                      key={`ask-${lvl.level}`}
                      className={`ob-row ${side === 1 ? 'active-side' : ''} ${isSel ? 'selected-level' : ''}`}
                      onClick={() =>
                        setSelectedDomLevel((cur) =>
                          cur?.bookSide === 'ask' && cur.level === lvl.level
                            ? null
                            : { bookSide: 'ask', level: lvl.level },
                        )
                      }
                    >
                      <div className="ob-depth-fill ask" style={{ width: `${pct}%` }} />
                      <span className="ob-cell" style={{ color: '#f87171', fontSize: 11.5 }}>
                        Bán {lvl.level}
                      </span>
                      <span className="ob-cell num ob-price-ask">
                        {lvl.price !== null ? Math.round(lvl.price).toLocaleString('en-US') : '—'}
                      </span>
                      <span className="ob-cell num">
                        {lvl.vol !== null ? Math.round(lvl.vol).toLocaleString('en-US') : '—'}
                      </span>
                      <span className="ob-cell num">{fmtVnd(lvl.notional)}</span>
                    </button>
                  );
                })}

                <div className="ob-spread-bar">
                  <span>
                    Mid: <strong className="mono">{Math.round(ob.mid).toLocaleString('en-US')} đ</strong>
                  </span>
                  <span>
                    Spread: <strong className="mono">{fmtNum(ob.spread_bps, 2)} bps</strong>
                  </span>
                  <span>
                    OBI: <strong className="mono">{fmtNum(ob.obi, 2)}</strong>
                  </span>
                </div>

                {ob.bids.map((lvl: any) => {
                  const pct = lvl.vol ? Math.min((lvl.vol / ob.maxVol) * 100, 100) : 0;
                  const isSel =
                    selectedDomLevel?.bookSide === 'bid' && selectedDomLevel.level === lvl.level;
                  return (
                    <button
                      type="button"
                      key={`bid-${lvl.level}`}
                      className={`ob-row ${side === -1 ? 'active-side' : ''} ${isSel ? 'selected-level' : ''}`}
                      onClick={() =>
                        setSelectedDomLevel((cur) =>
                          cur?.bookSide === 'bid' && cur.level === lvl.level
                            ? null
                            : { bookSide: 'bid', level: lvl.level },
                        )
                      }
                    >
                      <div className="ob-depth-fill bid" style={{ width: `${pct}%` }} />
                      <span className="ob-cell" style={{ color: '#34d399', fontSize: 11.5 }}>
                        Mua {lvl.level}
                      </span>
                      <span className="ob-cell num ob-price-bid">
                        {lvl.price !== null ? Math.round(lvl.price).toLocaleString('en-US') : '—'}
                      </span>
                      <span className="ob-cell num">
                        {lvl.vol !== null ? Math.round(lvl.vol).toLocaleString('en-US') : '—'}
                      </span>
                      <span className="ob-cell num">{fmtVnd(lvl.notional)}</span>
                    </button>
                  );
                })}

                {domSummary && (
                  <div className="ob-cum-summary">
                    Tích lũy tới <strong>{domSummary.sideLabel} {domSummary.level}</strong> (
                    <span className="mono">
                      {domSummary.price !== null
                        ? `${Math.round(domSummary.price).toLocaleString('en-US')} đ`
                        : '—'}
                    </span>
                    ): <strong className="mono">{Math.round(domSummary.cumQty).toLocaleString('en-US')} cp</strong>{' '}
                    ≈ <strong className="mono">{fmtVnd(domSummary.cumVal)} đ</strong>
                  </div>
                )}

                <div className="ob-meta-row">
                  <span>
                    Khớp gần nhất:{' '}
                    <strong className="mono">
                      {ob.last_price !== null ? `${Math.round(ob.last_price).toLocaleString('en-US')} đ` : '—'}
                    </strong>
                  </span>
                  {ob.ref !== null && (
                    <span>
                      TC / Trần / Sàn:{' '}
                      <strong className="mono">
                        {Math.round(ob.ref).toLocaleString('en-US')} /{' '}
                        {ob.ceiling !== null ? Math.round(ob.ceiling).toLocaleString('en-US') : '—'} /{' '}
                        {ob.floor !== null ? Math.round(ob.floor).toLocaleString('en-US') : '—'}
                      </strong>
                    </span>
                  )}
                </div>
              </div>
            )}

            <div>
              <PlotlyChart
                data={ladderChart.data}
                height={300}
                title={ladderChart.title}
                layout={{
                  barmode: 'overlay',
                  xaxis: { title: 'Khối lượng (cổ phiếu)' },
                  margin: { l: 120, r: 22, t: 70, b: 44 },
                }}
                alt="Khối lượng hiển thị ở ba mức giá và phần lệnh mô phỏng khớp tại từng mức."
              />
              {estimate.ladder.fills?.length > 0 && (
                <div className="table-wrap" style={{ marginTop: 10 }}>
                  <table className="neo-table">
                    <thead>
                      <tr>
                        <th className="num">Giá khớp (đ)</th>
                        <th className="num">KL ăn (cp)</th>
                        <th className="num">Chi phí (bps)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {estimate.ladder.fills.map((f: any, idx: number) => (
                        <tr key={idx}>
                          <td className="num">{Math.round(f.price).toLocaleString('en-US')}</td>
                          <td className="num">{Math.round(f.qty).toLocaleString('en-US')}</td>
                          <td className="num">{fmtNum(f.cost_bps, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {costCurveData.length > 0 && (
            <div className="card-panel" style={{ marginTop: 14 }}>
              <PlotlyChart
                data={costCurveData}
                height={340}
                crosshair
                title="Đường cong tác động theo quy mô lệnh (50 triệu → 5 tỷ đ)"
                onClickPoint={(pt) => {
                  const idx =
                    typeof pt.customdata === 'number'
                      ? pt.customdata
                      : typeof pt.pointIndex === 'number'
                        ? pt.pointIndex
                        : -1;
                  if (idx >= 0 && idx < NOTIONAL_OPTIONS.length) {
                    setNotionalIdx(idx);
                  }
                }}
                layout={{
                  xaxis: { type: 'category', title: 'Quy mô lệnh (VND)' },
                  yaxis: { side: 'right', title: 'Chi phí thực thi (bps)', rangemode: 'tozero' },
                  margin: { l: 30, r: 64, t: 74, b: 44 },
                }}
                alt="Đường cong chi phí thực thi kỳ vọng và quét sổ tất định theo quy mô lệnh từ 50 triệu đến 5 tỷ đồng."
              />
              <div className="small-caption" style={{ marginBottom: 0 }}>
                Nhấp vào bất kỳ điểm nào trên đường cong để đổi nhanh quy mô lệnh mô phỏng. Độ dốc
                tăng mạnh khi lệnh vượt thanh khoản 3 mức hiển thị.
              </div>
            </div>
          )}

          {estimate?.slicingComparison?.rows?.length > 0 && (() => {
            const cmp = estimate.slicingComparison;
            const rows: any[] = cmp.rows;
            const optRow = rows.find((r) => r.isOptimal || r.slices === cmp.optimalSlices) || rows[0];
            const totalOrderVnd = Number(estimate.qty || 0) * Number(estimate.mid || 0);
            const maxAbsTotal = Math.max(
              ...rows.map(
                (r) =>
                  Math.max(0, Number(r.estIsBps ?? 0)) +
                  Math.max(0, Number(r.feeTaxBps ?? 0)) +
                  Math.max(0, Number(r.timingRiskBps ?? 0)),
              ),
              1,
            );
            const activeFeeRate = estimate.effectiveFeeRate ?? execFeeRate;
            const activeRho = estimate.effectiveRho ?? execRho;
            const frontierTraces: any[] = [
              {
                type: 'bar',
                x: rows.map((r) => (r.slices === 1 ? '1 lệnh' : `${r.slices} đợt`)),
                y: rows.map((r) => Number(r.estIsBps ?? 0) + Number(r.feeTaxBps ?? 0)),
                name: 'All-in kỳ vọng (IS + Phí/Thuế)',
                marker: {
                  color: 'rgba(56, 189, 248, 0.28)',
                  line: { color: '#38bdf8', width: 1 },
                },
              },
              {
                type: 'scatter',
                mode: 'lines+markers',
                x: rows.map((r) => (r.slices === 1 ? '1 lệnh' : `${r.slices} đợt`)),
                y: rows.map((r) => Number(r.timingRiskBps ?? 0)),
                name: `Phạt rủi ro thời gian (λ=${execRiskLambda.toFixed(2)})`,
                line: { color: '#fbbf24', width: 2, dash: 'dot' },
                marker: { size: 7, color: '#fbbf24' },
              },
              {
                type: 'scatter',
                mode: 'lines+markers',
                x: rows.map((r) => (r.slices === 1 ? '1 lệnh' : `${r.slices} đợt`)),
                y: rows.map((r) => Number(r.objectiveBps ?? r.totalBps ?? 0)),
                name: 'Hàm mục tiêu U-Curve (IS + Phí + Rủi ro)',
                line: { color: '#34d399', width: 2.8 },
                marker: {
                  size: rows.map((r) => (r.slices === cmp.optimalSlices ? 13 : 8)),
                  symbol: rows.map((r) => (r.slices === cmp.optimalSlices ? 'diamond' : 'circle')),
                  color: rows.map((r) => (r.slices === cmp.optimalSlices ? '#fbbf24' : '#34d399')),
                  line: { color: '#070b14', width: 1.5 },
                },
              },
            ];
            return (
              <div className="card-panel" id="slicing-comparison-card" style={{ marginTop: 14 }}>
                <div className="h2h-header-row" style={{ marginBottom: 8 }}>
                  <div>
                    <div className="narrative-head" style={{ marginBottom: 4 }}>
                      <span className="narrative-badge">Biên tối ưu chia nhỏ lệnh</span>
                      <h4 className="narrative-title">
                        Biên Tối Ưu Chia Nhỏ Lệnh (1 / 2 / 4 / 8 / 12 đợt) · Độ nhạy Phí &amp; Rủi ro
                      </h4>
                    </div>
                    <p className="small-caption" style={{ margin: 0 }}>
                      Tối ưu đánh đổi giữa trượt giá tức thời (tác động sổ + IS) và rủi ro biến động
                      theo thời gian <code>λ·σ·√(T/3)</code>. Điểm tối ưu hiện tại:{' '}
                      <strong className="mono" style={{ color: '#fbbf24' }}>
                        K* = {cmp.optimalSlices === 1 ? '1 lệnh gộp' : `${cmp.optimalSlices} đợt`}
                      </strong>{' '}
                      (hàm mục tiêu <strong className="mono">{fmtNum(optRow?.objectiveBps, 2)} bps</strong>) · Giá trị lệnh:{' '}
                      <strong className="mono">{fmtVnd(totalOrderVnd)} đ</strong>.
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {[
                      { label: 'λ=0.00 (Tất định)', val: 0 },
                      { label: 'λ=0.45 (Cân bằng)', val: 0.45 },
                      { label: 'λ=0.85 (Chuẩn AC)', val: 0.85 },
                      { label: 'λ=1.50 (Ngại rủi ro)', val: 1.5 },
                    ].map((p) => (
                      <button
                        key={p.val}
                        type="button"
                        className={`preset-btn ${Math.abs(execRiskLambda - p.val) < 0.03 ? 'active' : ''}`}
                        onClick={() => {
                          userTouchedFrontierRef.current = true;
                          setExecRiskLambda(p.val);
                        }}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="frontier-controls-grid" aria-label="Tham số ma sát giao dịch và biên tối ưu">
                  <div className="lab-control-item">
                    <div className="lab-control-head">
                      <label htmlFor="frontier-fee-slider">Phí môi giới (CTCK)</label>
                      <span className="mono">{(execFeeRate * 100).toFixed(2)}%</span>
                    </div>
                    <input
                      id="frontier-fee-slider"
                      type="range"
                      className="range-slider"
                      min={0.001}
                      max={0.0035}
                      step={0.0005}
                      value={execFeeRate}
                      onChange={(e) => {
                        userTouchedFrontierRef.current = true;
                        setExecFeeRate(Number(e.target.value));
                      }}
                    />
                  </div>
                  <div className="lab-control-item">
                    <div className="lab-control-head">
                      <label htmlFor="frontier-rho-slider">Tỷ lệ tham gia ρ</label>
                      <span className="mono">{(execRho * 100).toFixed(0)}%</span>
                    </div>
                    <input
                      id="frontier-rho-slider"
                      type="range"
                      className="range-slider"
                      min={0.05}
                      max={0.3}
                      step={0.05}
                      value={execRho}
                      onChange={(e) => {
                        userTouchedFrontierRef.current = true;
                        setExecRho(Number(e.target.value));
                      }}
                    />
                  </div>
                  <div className="lab-control-item">
                    <div className="lab-control-head">
                      <label htmlFor="frontier-rep-slider">Hồi sổ giữa các đợt</label>
                      <span className="mono">{(execRepRate * 100).toFixed(0)}%</span>
                    </div>
                    <input
                      id="frontier-rep-slider"
                      type="range"
                      className="range-slider"
                      min={0.4}
                      max={1.0}
                      step={0.05}
                      value={execRepRate}
                      onChange={(e) => {
                        userTouchedFrontierRef.current = true;
                        setExecRepRate(Number(e.target.value));
                      }}
                    />
                  </div>
                  <div className="lab-control-item">
                    <div className="lab-control-head">
                      <label htmlFor="frontier-lambda-slider">Hệ số ngại rủi ro λ</label>
                      <span className="mono">{execRiskLambda.toFixed(2)}</span>
                    </div>
                    <input
                      id="frontier-lambda-slider"
                      type="range"
                      className="range-slider"
                      min={0}
                      max={2.0}
                      step={0.05}
                      value={execRiskLambda}
                      onChange={(e) => {
                        userTouchedFrontierRef.current = true;
                        setExecRiskLambda(Number(e.target.value));
                      }}
                    />
                  </div>
                </div>

                <div style={{ marginTop: 12 }}>
                  <PlotlyChart
                    data={frontierTraces}
                    height={275}
                    title={`Biên Tối Ưu Almgren-Chriss (U-Curve) · Phí ${(activeFeeRate * 100).toFixed(2)}% · ρ=${(activeRho * 100).toFixed(0)}%`}
                    layout={{
                      yaxis: { title: 'Chi phí & Rủi ro (bps)', rangemode: 'tozero' },
                      margin: { l: 54, r: 24, t: 54, b: 40 },
                    }}
                    alt="Đồ thị U-Curve so sánh chi phí kỳ vọng all-in và phạt rủi ro thời gian theo số đợt chia lệnh."
                  />
                </div>

                <div className="slicing-bars" style={{ marginTop: 12 }} aria-label="Biểu đồ thanh so sánh cấu phần chi phí theo số đợt chia lệnh">
                  {rows.map((r) => {
                    const estIsVal = Number(r.estIsBps ?? 0);
                    const feeVal = Number(r.feeTaxBps ?? 0);
                    const riskVal = Number(r.timingRiskBps ?? 0);
                    const isPositive = Math.max(0, estIsVal);
                    const isWidthPct = (isPositive / maxAbsTotal) * 100;
                    const feeWidthPct = (Math.max(0, feeVal) / maxAbsTotal) * 100;
                    const riskWidthPct = (Math.max(0, riskVal) / maxAbsTotal) * 100;
                    return (
                      <div key={r.slices} className={`slicing-bar-row ${r.isOptimal ? 'is-optimal-row' : ''}`}>
                        <div className="slicing-bar-label">
                          <strong>
                            {r.label}{' '}
                            {r.isOptimal && <span className="slice-optimal-badge">K* Tối ưu</span>}
                          </strong>
                          <span className="mono">{Math.round(Number(r.qtyPerSlice ?? 0)).toLocaleString('en-US')} cp/đợt</span>
                        </div>
                        <div
                          className="slicing-bar-track"
                          title={`IS: ${fmtNum(r.estIsBps, 2)} · Phí+thuế: ${fmtNum(r.feeTaxBps, 2)} · Rủi ro TG: ${fmtNum(r.timingRiskBps, 2)} bps`}
                        >
                          <div
                            className="slicing-bar-seg is"
                            style={{ width: `${Math.min(100, isWidthPct)}%` }}
                          />
                          <div
                            className="slicing-bar-seg fee"
                            style={{ width: `${Math.min(100 - Math.min(100, isWidthPct), feeWidthPct)}%` }}
                          />
                          <div
                            className="slicing-bar-seg risk"
                            style={{
                              width: `${Math.min(
                                100 - Math.min(100, isWidthPct + feeWidthPct),
                                riskWidthPct,
                              )}%`,
                            }}
                          />
                        </div>
                        <div className="slicing-bar-val mono">
                          {fmtNum(r.objectiveBps ?? r.totalBps, 2)} bps
                        </div>
                      </div>
                    );
                  })}
                  <div className="slicing-legend">
                    <span>
                      <i className="slicing-swatch is" /> Tác động sổ &amp; IS kỳ vọng (bps)
                    </span>
                    <span>
                      <i className="slicing-swatch fee" /> Phí + thuế bán ({(activeFeeRate * 100).toFixed(2)}% + {(settings.execution.sell_tax_rate * 100).toFixed(1)}%)
                    </span>
                    <span>
                      <i className="slicing-swatch risk" /> Phạt rủi ro thời gian λ·σ·√(T/3)
                    </span>
                  </div>
                </div>

                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table className="neo-table compact">
                    <thead>
                      <tr>
                        <th>Chiến lược</th>
                        <th className="num">KL/đợt</th>
                        <th className="num">Phủ sổ</th>
                        <th className="num">Hồi sổ</th>
                        <th className="num">IS (bps)</th>
                        <th className="num">Phí+Thuế</th>
                        <th className="num">Rủi ro TG</th>
                        <th className="num">Mục tiêu AC</th>
                        <th className="num">Tổng tiền (VND)</th>
                        <th className="num">So với 1 lệnh</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => {
                        const sav = r.savingVsSingleBps;
                        return (
                          <tr key={r.slices} className={r.isOptimal ? 'slice-opt-tr' : ''}>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <strong>{r.slices === 1 ? '1 lệnh gộp' : `Chia ${r.slices} đợt`}</strong>
                              {r.isOptimal && (
                                <span className="slice-optimal-badge" style={{ marginLeft: 6 }}>
                                  K* Tối ưu
                                </span>
                              )}
                            </td>
                            <td className="num">{Math.round(Number(r.qtyPerSlice ?? 0)).toLocaleString('en-US')} cp</td>
                            <td className="num">{fmtNum(r.coveragePct, 0)}%</td>
                            <td className="num">{((r.replenishmentFactor ?? 1) * 100).toFixed(0)}%</td>
                            <td className="num">{fmtNum(r.estIsBps, 2)}</td>
                            <td className="num">{fmtNum(r.feeTaxBps, 2)}</td>
                            <td className="num" style={{ color: '#fbbf24' }}>{fmtNum(r.timingRiskBps, 2)}</td>
                            <td className="num">
                              <strong>{fmtNum(r.objectiveBps ?? r.totalBps, 2)}</strong>
                            </td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              {r.totalVnd != null ? `${fmtVnd(r.totalVnd)} đ` : '—'}
                            </td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              {r.slices === 1 || sav === null || sav === undefined ? (
                                <span style={{ color: '#787b86' }}>Gốc (0.00)</span>
                              ) : (
                                <span style={{ color: sav >= 0 ? '#34d399' : '#f87171', fontWeight: 700 }}>
                                  {sav >= 0 ? `Giảm ${sav.toFixed(2)}` : `+${Math.abs(sav).toFixed(2)}`} bps
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {cmp.assumptionNote && (
                  <div className="small-caption" style={{ marginBottom: 0 }}>
                    <strong>Giả định minh bạch:</strong> {cmp.assumptionNote}
                  </div>
                )}
              </div>
            );
          })()}

          {(() => {
            const activeTwap = twapOverride || estimate?.twapReplay;
            const twapRows: any[] = activeTwap?.rows || [];
            if (!twapRows.length) return null;
            const traceRow =
              twapRows.find((r) => r.slices === selectedTwapTraceSlices) ||
              twapRows.find((r) => r.slices === 4) ||
              twapRows[0];
            const traceList: any[] = traceRow?.sliceTrace || [];
            const xCats = twapRows.map((r) => (r.slices === 1 ? '1 lệnh' : `${r.slices} đợt`));

            return (
              <div className="card-panel" id="twap-replay-simulator-card" style={{ marginTop: 14 }}>
                <div className="h2h-header-row" style={{ marginBottom: 8 }}>
                  <div>
                    <div className="narrative-head" style={{ marginBottom: 4 }}>
                      <span className="narrative-badge">
                        <Clock size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                        Mô phỏng chia đợt tuần tự trên sổ lệnh lịch sử
                      </span>
                      <h4 className="narrative-title">
                        Kiểm chứng chia đợt TWAP trên sổ lệnh thật (t₀, t₀+Δt, t₀+2Δt…)
                      </h4>
                    </div>
                    <p className="small-caption" style={{ margin: 0 }}>
                      Khác với bảng lý tưởng phía trên (giả định sổ tự hồi 100%), mô phỏng thực tế bước
                      tuần tự qua từng mốc sổ lệnh thật trong phiên {session}, chuyển tiếp phần chưa khớp sang đợt kế tiếp.
                    </p>
                  </div>
                  <div className="tv-seg-group" role="group" aria-label="Khoảng cách bước thời gian TWAP Δt">
                    {([15, 30, 60] as const).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        disabled={twapLoading}
                        className={`tv-seg-btn ${twapIntervalS === sec ? 'active' : ''}`}
                        onClick={() => handleTwapIntervalChange(sec)}
                      >
                        Δt = {sec}s
                      </button>
                    ))}
                  </div>
                </div>

                <div className="callout info" style={{ marginTop: 6, marginBottom: 10 }}>
                  <span>
                    <strong>Kết luận Replay ({twapIntervalS}s/đợt · ρ={(execRho * 100).toFixed(0)}%):</strong>{' '}
                    {activeTwap.summaryVerdict}
                  </span>
                </div>

                {twapErr && <div className="callout error">{twapErr}</div>}

                <div className={twapLoading ? 'is-loading-panel' : undefined}>
                  <PlotlyChart
                    data={[
                      {
                        type: 'bar',
                        x: xCats,
                        y: twapRows.map((r) => r.idealizedIsBps ?? 0),
                        name: 'IS Lý tưởng (Cận dưới hồi 100%)',
                        marker: { color: 'rgba(56, 189, 248, 0.35)', line: { color: '#38bdf8', width: 1 } },
                      },
                      {
                        type: 'bar',
                        x: xCats,
                        y: twapRows.map((r) => r.sequentialIsBps ?? 0),
                        name: `IS Thực tế TWAP (Sổ thật Δt=${twapIntervalS}s)`,
                        marker: { color: '#fbbf24' },
                      },
                      {
                        type: 'scatter',
                        mode: 'lines+markers',
                        x: xCats,
                        y: twapRows.map((r) => r.replenishmentGapBps ?? 0),
                        name: 'Chênh lệch hồi sổ (Δ bps)',
                        yaxis: 'y2',
                        line: { color: '#f87171', width: 2.2 },
                        marker: { size: 7, color: '#f87171' },
                      },
                    ]}
                    height={275}
                    title={`So sánh Cận dưới Lý tưởng vs Khớp tuần tự Sổ lịch sử · ${sym} (${fmtVnd(notional)} đ)`}
                    layout={{
                      barmode: 'group',
                      yaxis: { title: 'Implementation Shortfall (bps)' },
                      yaxis2: {
                        title: 'Chênh lệch Δ bps',
                        overlaying: 'y',
                        side: 'right',
                        gridcolor: 'rgba(0,0,0,0)',
                      },
                      margin: { l: 54, r: 54, t: 74, b: 42 },
                    }}
                    alt="So sánh IS lý tưởng giả định hồi sổ 100% và IS khớp tuần tự qua sổ lệnh lịch sử thực tế."
                  />

                  <div className="table-wrap" style={{ marginTop: 10 }}>
                    <table className="neo-table compact">
                      <thead>
                        <tr>
                          <th>Chiến lược TWAP</th>
                          <th className="num">KL/đợt</th>
                          <th className="num">IS Lý tưởng</th>
                          <th className="num">IS Tuần tự thật</th>
                          <th className="num">Chênh lệch hồi sổ Δ</th>
                          <th className="num">Khớp thực tế</th>
                          <th className="num">Chưa khớp</th>
                          <th className="num">Thời gian</th>
                        </tr>
                      </thead>
                      <tbody>
                        {twapRows.map((r) => {
                          const isBestSeq = r.slices === activeTwap.bestSequentialSlices;
                          const gap = r.replenishmentGapBps;
                          return (
                            <tr key={r.slices} className={isBestSeq ? 'slice-opt-tr' : ''}>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <strong>{r.slices === 1 ? '1 lệnh gộp' : `TWAP ${r.slices} đợt`}</strong>
                                {isBestSeq && (
                                  <span className="slice-optimal-badge" style={{ marginLeft: 6 }}>
                                    Tối ưu thực tế
                                  </span>
                                )}
                              </td>
                              <td className="num">{Math.round(Number(r.qtyPerSlice ?? 0)).toLocaleString('en-US')} cp</td>
                              <td className="num">{fmtNum(r.idealizedIsBps, 2)} bps</td>
                              <td className="num">
                                <strong>{fmtNum(r.sequentialIsBps, 2)} bps</strong>
                              </td>
                              <td
                                className="num"
                                style={{
                                  color: gap == null ? '#8b99b0' : gap > 0 ? '#f87171' : '#34d399',
                                  fontWeight: 700,
                                }}
                              >
                                {gap != null ? `${gap >= 0 ? '+' : ''}${gap.toFixed(2)} bps` : '—'}
                              </td>
                              <td className="num">{(Number(r.filledFrac ?? 0) * 100).toFixed(1)}%</td>
                              <td className="num">{Math.round(Number(r.unfilledShares ?? 0)).toLocaleString('en-US')} cp</td>
                              <td className="num">{Math.round(Number(r.execTimeS ?? 0))}s</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div style={{ marginTop: 12 }}>
                    <div className="h2h-header-row" style={{ marginBottom: 6 }}>
                      <span className="field-label" style={{ margin: 0 }}>
                        Chi tiết khớp từng đợt trên sổ lệnh lịch sử
                      </span>
                      <div className="tv-seg-group" role="group" aria-label="Chọn số đợt xem vết khớp">
                        {([2, 4, 8, 12] as const).map((k) => (
                          <button
                            key={k}
                            type="button"
                            className={`tv-seg-btn ${selectedTwapTraceSlices === k ? 'active' : ''}`}
                            onClick={() => setSelectedTwapTraceSlices(k)}
                          >
                            {k} đợt
                          </button>
                        ))}
                      </div>
                    </div>

                    {traceList.length > 0 && (
                      <div className="table-wrap table-scroll" style={{ maxHeight: 230 }}>
                        <table className="neo-table compact">
                          <thead>
                            <tr>
                              <th>Đợt</th>
                              <th>Mục tiêu tᵢ</th>
                              <th>Mốc sổ khớp</th>
                              <th className="num">Mid(tᵢ)</th>
                              <th className="num">KL cần + dồn</th>
                              <th className="num">Khớp sổ 3M</th>
                              <th className="num">Khớp dòng KL</th>
                              <th className="num">Dồn dư</th>
                              <th className="num">Chi phí vs lúc đặt</th>
                            </tr>
                          </thead>
                          <tbody>
                            {traceList.map((t: any) => (
                              <tr key={t.sliceIndex}>
                                <td className="mono">#{t.sliceIndex}</td>
                                <td className="mono">{fmtVnHms(new Date(t.targetTsMs).toISOString())}</td>
                                <td className="mono">{fmtVnHms(t.matchedTs)}</td>
                                <td className="num">{Math.round(Number(t.midAtSlice)).toLocaleString('en-US')} đ</td>
                                <td className="num">{Math.round(Number(t.effectiveQty)).toLocaleString('en-US')} cp</td>
                                <td className="num">{Math.round(Number(t.filledVisible)).toLocaleString('en-US')} cp</td>
                                <td className="num">{Math.round(Number(t.filledFlow)).toLocaleString('en-US')} cp</td>
                                <td className="num" style={{ color: t.carryOutQty > 0 ? '#fbbf24' : '#8b99b0' }}>
                                  {Math.round(Number(t.carryOutQty)).toLocaleString('en-US')} cp
                                </td>
                                <td
                                  className="num"
                                  style={{
                                    color:
                                      t.sliceIsVsArrBps == null
                                        ? '#8b99b0'
                                        : t.sliceIsVsArrBps > 0
                                          ? '#f87171'
                                          : '#34d399',
                                  }}
                                >
                                  {t.sliceIsVsArrBps != null ? `${t.sliceIsVsArrBps.toFixed(2)} bps` : '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          <TwapBatchBenchmarkPanel
            dataset={dataset}
            session={session}
            sessions={sessions}
            sessionCapabilities={sessionCapabilities}
            hasBookSnapshots={
              sessionReadiness?.hasBookSnapshots ??
              (sessionCapabilities.find((c) => c.date === session)?.hasBookSnapshots ?? true)
            }
            allSymbols={settings?.allSymbols?.length ? settings.allSymbols : symbols}
            side={side}
            notional={notional}
            intervalS={twapIntervalS}
            rho={execRho}
            feeRate={execFeeRate}
            replenishmentRate={execRepRate}
            riskAversion={execRiskLambda}
            onSelectSession={onSelectSession}
          />

          {estimate?.slicingComparison?.rows?.length > 0 && (() => {
            const cmp = estimate.slicingComparison;
            const rows: any[] = cmp.rows;
            const singleRow = rows.find((r) => r.slices === 1) || rows[0];
            const bestRow =
              rows.find((r) => r.isOptimal || r.slices === cmp.optimalSlices) ||
              rows.reduce(
                (best, cur) =>
                  Number(cur.objectiveBps ?? cur.totalBps ?? Infinity) <
                  Number(best.objectiveBps ?? best.totalBps ?? Infinity)
                    ? cur
                    : best,
                rows[0],
              );
            const totalOrderVnd = Number(estimate.qty || 0) * Number(estimate.mid || 0);
            const savBps = Number(singleRow.totalBps ?? 0) - Number(bestRow.totalBps ?? 0);
            const savVnd = (savBps / 1e4) * totalOrderVnd;
            const symAlerts = (sessionAlerts || []).filter((a: any) => a.symbol === sym);
            const rareAlerts = symAlerts.filter((a: any) => a.priority === 'P1' || a.priority === 'P2');
            const latestAlert = symAlerts.length
              ? symAlerts.reduce((lat: any, cur: any) => (cur.ts_ms > lat.ts_ms ? cur : lat), symAlerts[0])
              : null;
            const covPct = Number(estimate.ladder?.coverage ?? 0) * 100;
            const inBook = covPct >= 99.5;
            const refTsIso = bookSource === 'live' && estimate?.liveTs ? estimate.liveTs : selectedTs?.ts;
            const timeStr = refTsIso ? fmtVnHms(refTsIso) : '—';

            const downloadPlaybookMd = () => {
              const md = [
                `# NeoScope Execution Playbook · ${sym} (${bookSource === 'live' ? 'LIVE SSE' : session})`,
                '',
                `- **Chế độ dữ liệu**: ${dataset} (chỉ đọc · mô phỏng học thuật, không đặt lệnh thật)`,
                `- **Thời điểm tham chiếu**: ${timeStr} UTC+7`,
                `- **Hướng & Quy mô**: ${side === -1 ? 'BÁN (quét bid)' : 'MUA (quét ask)'} · ${estimate.qty.toLocaleString('en-US')} cp (~${fmtVnd(totalOrderVnd)} đ)`,
                `- **Giá mid lúc đến**: ${Math.round(estimate.mid).toLocaleString('en-US')} đ · Đáp ứng sổ 3 mức: ${covPct.toFixed(0)}% (${inBook ? 'Trong sổ (tất định)' : 'Vượt sổ (có phần dư rủi ro)'})`,
                `- **Tham số Almgren-Chriss & Ma sát**: phí CTCK=${(execFeeRate * 100).toFixed(2)}%, ρ=${(execRho * 100).toFixed(0)}%, hồi sổ=${(execRepRate * 100).toFixed(0)}%, ngại rủi ro λ=${execRiskLambda.toFixed(2)}`,
                '',
                '## 1. Chiến lược chia đợt tối ưu (K*)',
                `- **Khuyến nghị Frontier K***: ${bestRow.slices === 1 ? '1 lệnh gộp' : `Chia ${bestRow.slices} đợt`} (${Math.round(Number(bestRow.qtyPerSlice ?? 0)).toLocaleString('en-US')} cp/đợt)`,
                `- **Tổng chi phí all-in (IS + phí + thuế)**: ${fmtNum(bestRow.totalBps, 2)} bps (~${fmtVnd(bestRow.totalVnd)} đ) · **Hàm mục tiêu (gồm rủi ro TG)**: ${fmtNum(bestRow.objectiveBps ?? bestRow.totalBps, 2)} bps`,
                `- **Tiết kiệm all-in so với đi 1 lệnh gộp**: ${savBps >= 0 ? `${savBps.toFixed(2)} bps (~${fmtVnd(savVnd)} đ)` : `${savBps.toFixed(2)} bps`}`,
                hasFold && estimate.full
                  ? `- **IS kỳ vọng (full) & Khoảng dự báo 90%**: ${estimate.full.e_is_bps.toFixed(2)} bps · [${estimate.full.lo_bps.toFixed(1)}, ${estimate.full.hi_bps.toFixed(1)}] bps`
                  : '- **Chế độ dự phòng**: Chưa có tham số walk-forward — dùng chi phí quét sổ 3 mức tất định.',
                '',
                '## 2. Bảng so sánh Biên tối ưu (1 / 2 / 4 / 8 / 12 đợt)',
                '| Chiến lược | KL/đợt | Phủ sổ (%) | Hồi sổ (%) | IS (bps) | Phí+Thuế (bps) | Rủi ro TG (bps) | Mục tiêu AC (bps) | Tổng (VND) | Tối ưu |',
                '|---|---:|---:|---:|---:|---:|---:|---:|---:|---|',
                ...rows.map(
                  (r) =>
                    `| ${r.slices === 1 ? '1 lệnh gộp' : `Chia ${r.slices} đợt`} | ${Math.round(Number(r.qtyPerSlice ?? 0)).toLocaleString('en-US')} | ${fmtNum(r.coveragePct, 0)}% | ${((r.replenishmentFactor ?? 1) * 100).toFixed(0)}% | ${fmtNum(r.estIsBps, 2)} | ${fmtNum(r.feeTaxBps, 2)} | ${fmtNum(r.timingRiskBps, 2)} | ${fmtNum(r.objectiveBps ?? r.totalBps, 2)} | ${r.totalVnd != null ? fmtVnd(r.totalVnd) : '—'} | ${r.isOptimal ? 'K*' : ''} |`,
                ),
                '',
                '## 2b. Kiểm chứng Replay Tuần tự trên Sổ Lệnh Lịch Sử (TWAP Replay)',
                ...(twapOverride || estimate?.twapReplay
                  ? [
                      `- **Chế độ**: bước Δt=${twapIntervalS}s qua snapshot thật · Tối ưu thực tế: **${(twapOverride || estimate.twapReplay).bestSequentialSlices} đợt**`,
                      `- **Kết luận**: ${(twapOverride || estimate.twapReplay).summaryVerdict}`,
                      '| Chiến lược | IS Lý tưởng (bps) | IS Tuần tự thật (bps) | Chênh lệch hồi sổ (bps) | Tỷ lệ khớp (%) |',
                      '|---|---:|---:|---:|---:|',
                      ...(twapOverride || estimate.twapReplay).rows.map(
                        (r: any) =>
                          `| ${r.slices === 1 ? '1 lệnh gộp' : `TWAP ${r.slices} đợt`} | ${fmtNum(r.idealizedIsBps, 2)} | ${fmtNum(r.sequentialIsBps, 2)} | ${fmtNum(r.replenishmentGapBps, 2)} | ${(Number(r.filledFrac ?? 0) * 100).toFixed(1)}% |`,
                      ),
                    ]
                  : ['- Chưa có dữ liệu TWAP Replay.']),
                '',
                '## 3. Tín hiệu cảnh báo vi cấu trúc trong phiên',
                symAlerts.length > 0
                  ? `- Phát hiện **${symAlerts.length}** cảnh báo trên ${sym} trong phiên ${session} (${rareAlerts.length} ca P1/P2). Gần nhất: **${latestAlert.type}** lúc ${fmtVnHms(latestAlert.ts)} UTC+7 (z=${fmtNum(latestAlert.z, 2)}).`
                  : `- Chưa ghi nhận cảnh báo bất thường nào trên ${sym} trong phiên ${session}.`,
                '',
                '---',
                '*Tuyên bố giới hạn: Tài liệu tổng hợp tự động phục vụ nghiên cứu học thuật & thực hành phân tích vi cấu trúc. Không cấu thành khuyến nghị đầu tư; hệ thống chỉ đọc dữ liệu, không kết nối đặt lệnh thật.*',
                '',
              ].join('\n');
              const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `neoscope_playbook_${sym}_${session}.md`;
              a.click();
              URL.revokeObjectURL(url);
            };

            const downloadSlicingCsv = () => {
              downloadCsv(
                `neoscope_slicing_${sym}_${session}.csv`,
                ['symbol', 'session', 'side', 'slices', 'qty_per_slice', 'coverage_pct', 'replenishment_factor', 'est_is_bps', 'fee_tax_bps', 'timing_risk_bps', 'total_bps', 'objective_bps', 'total_vnd', 'saving_vs_single_bps', 'is_optimal'],
                rows.map((r) => [
                  sym,
                  session,
                  side === -1 ? 'SELL' : 'BUY',
                  r.slices,
                  Math.round(Number(r.qtyPerSlice ?? 0)),
                  r.coveragePct,
                  r.replenishmentFactor ?? 1,
                  r.estIsBps,
                  r.feeTaxBps,
                  r.timingRiskBps ?? 0,
                  r.totalBps,
                  r.objectiveBps ?? r.totalBps,
                  r.totalVnd,
                  r.savingVsSingleBps,
                  Boolean(r.isOptimal),
                ]),
              );
            };

            return (
              <div className="card-panel" id="execution-playbook-card" style={{ marginTop: 14 }}>
                <div className="h2h-header-row" style={{ marginBottom: 10 }}>
                  <div>
                    <div className="narrative-head" style={{ marginBottom: 4 }}>
                      <span className="narrative-badge">Tổng hợp kịch bản thực thi</span>
                      <h4 className="narrative-title">
                        Kế hoạch thực thi đề xuất cho {sym} · {side === -1 ? 'BÁN' : 'MUA'} {fmtVnd(notional)} đ
                      </h4>
                    </div>
                    <p className="small-caption" style={{ margin: 0 }}>
                      Tổng hợp phương án chia đợt tối ưu, mức rủi ro dự báo và tín hiệu cảnh báo trong phiên {session}.
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      id="download-playbook-md-btn"
                      className="btn btn-primary"
                      onClick={downloadPlaybookMd}
                    >
                      <FileText size={14} /> Tải kịch bản (.md)
                    </button>
                    <button
                      type="button"
                      id="download-slicing-csv-btn"
                      className="btn"
                      onClick={downloadSlicingCsv}
                    >
                      <Download size={14} /> Xuất bảng chia đợt (.csv)
                    </button>
                  </div>
                </div>

                <div className="playbook-grid">
                  <div className="playbook-box">
                    <div className="playbook-label">Phương án tối ưu chi phí</div>
                    <div className="playbook-val">
                      {bestRow.slices === 1 ? '1 lệnh gộp' : `Chia ${bestRow.slices} đợt`}
                    </div>
                    <div className="playbook-sub">
                      {Math.round(Number(bestRow.qtyPerSlice ?? 0)).toLocaleString('en-US')} cp/đợt · Tổng{' '}
                      <strong className="mono">{fmtNum(bestRow.totalBps, 2)} bps</strong>
                    </div>
                  </div>
                  <div className="playbook-box">
                    <div className="playbook-label">Tiết kiệm so với 1 lệnh gộp</div>
                    <div className="playbook-val" style={{ color: savBps > 0.05 ? '#34d399' : '#e8f0fc' }}>
                      {savBps > 0 ? `${savBps.toFixed(2)} bps` : '0.00 bps'}
                    </div>
                    <div className="playbook-sub">
                      Ước tính giảm ~<strong className="mono">{fmtVnd(Math.max(0, savVnd))} đ</strong> chi phí tác động
                    </div>
                  </div>
                  <div className="playbook-box">
                    <div className="playbook-label">Chế độ sổ &amp; Rủi ro 90%</div>
                    <div className="playbook-val">{inBook ? 'Trong sổ' : 'Vượt sổ'}</div>
                    <div className="playbook-sub">
                      Phủ {covPct.toFixed(0)}% sổ 3 mức ·{' '}
                      {hasFold && estimate.full
                        ? `Khoảng [${estimate.full.lo_bps.toFixed(1)}, ${estimate.full.hi_bps.toFixed(1)}] bps`
                        : 'Quét tức thời'}
                    </div>
                  </div>
                  <div className="playbook-box">
                    <div className="playbook-label">Cảnh báo phiên ({sym})</div>
                    <div className="playbook-val" style={{ color: rareAlerts.length > 0 ? '#fbbf24' : '#34d399' }}>
                      {symAlerts.length} tín hiệu
                    </div>
                    <div className="playbook-sub">
                      {latestAlert
                        ? `${rareAlerts.length} P1/P2 · gần nhất ${latestAlert.type} (${fmtVnHms(latestAlert.ts)})`
                        : 'Không có bất thường vi cấu trúc trong phiên'}
                    </div>
                  </div>
                </div>

                <div className="small-caption" style={{ marginTop: 10, marginBottom: 0 }}>
                  <strong>Lưu ý sử dụng có trách nhiệm:</strong> Playbook chỉ tổng hợp kịch bản tham khảo học thuật từ sổ lệnh quan sát và giả định chia đợt đều. Hệ thống không tự động gửi lệnh và không thay thế quyết định giao dịch.
                </div>
              </div>
            );
          })()}

          {symbols.length >= 2 && (
            <div className="card-panel" id="head-to-head-card" style={{ marginTop: 14 }}>
              <div className="h2h-header-row">
                <div>
                  <div className="narrative-head" style={{ marginBottom: 4 }}>
                    <span className="narrative-badge">Đối chứng thanh khoản trực tiếp</span>
                    <h4 className="narrative-title">
                      So sánh thực thi 2 mã cạnh nhau: {sym} vs {compareSym || '—'}
                    </h4>
                  </div>
                  <div className="small-caption" style={{ margin: 0 }}>
                    Cùng chiều{' '}
                    <strong style={{ color: side === -1 ? '#f87171' : '#34d399' }}>
                      {side === -1 ? 'BÁN' : 'MUA'}
                    </strong>{' '}
                    · Quy mô <strong>{fmtVnd(notional)} đ</strong> · Khớp cùng thời điểm{' '}
                    <span className="mono">{selectedTs ? fmtVnHms(selectedTs.ts) : '—'} UTC+7</span>
                  </div>
                </div>
                <div className="h2h-picker">
                  <label className="field-label" htmlFor="exec-compare-sym">
                    Chọn mã đối chứng
                  </label>
                  <select
                    id="exec-compare-sym"
                    className="select-input"
                    value={compareSym}
                    onChange={(e) => setCompareSym(e.target.value)}
                  >
                    {symbols
                      .filter((s) => s !== sym)
                      .map((s) => {
                        const isThin = (settings?.watchlist?.thin || []).includes(s);
                        return (
                          <option key={s} value={s}>
                            {s} ({isThin ? 'Midcap mỏng' : 'VN30 lớn'})
                          </option>
                        );
                      })}
                  </select>
                </div>
              </div>

              {compareErr && <div className="callout warning">{compareErr}</div>}

              {compareEstimate && (() => {
                const largeSet = new Set<string>(settings?.watchlist?.large || []);
                const grp1 = largeSet.has(sym) ? 'VN30 lớn' : 'Midcap mỏng';
                const grp2 = largeSet.has(compareSym) ? 'VN30 lớn' : 'Midcap mỏng';
                const is1 =
                  hasFold && estimate.full?.e_is_bps != null
                    ? Number(estimate.full.e_is_bps)
                    : Number(estimate.ladder?.cost_vis_bps ?? 0);
                const cmpFold =
                  compareEstimate.hasFoldModel !== false && Boolean(compareEstimate.full);
                const is2 =
                  cmpFold && compareEstimate.full?.e_is_bps != null
                    ? Number(compareEstimate.full.e_is_bps)
                    : Number(compareEstimate.ladder?.cost_vis_bps ?? 0);
                const cov1 = Number(estimate.ladder?.coverage ?? 0) * 100;
                const cov2 = Number(compareEstimate.ladder?.coverage ?? 0) * 100;
                const vis1 = Number(estimate.ladder?.cost_vis_bps ?? 0);
                const vis2 = Number(compareEstimate.ladder?.cost_vis_bps ?? 0);
                const fee1 = Number(estimate.costs?.fee_bps ?? 0) + Number(estimate.costs?.tax_bps ?? 0);
                const fee2 =
                  Number(compareEstimate.costs?.fee_bps ?? 0) +
                  Number(compareEstimate.costs?.tax_bps ?? 0);
                const allIn1 = is1 + fee1;
                const allIn2 = is2 + fee2;
                const val1 = (allIn1 / 1e4) * (estimate.qty * estimate.mid);
                const val2 = (allIn2 / 1e4) * (compareEstimate.qty * compareEstimate.mid);
                const slice4_1 = estimate.slicingComparison?.rows?.find((r: any) => r.slices === 4);
                const slice4_2 = compareEstimate.slicingComparison?.rows?.find(
                  (r: any) => r.slices === 4,
                );
                const diffIs = is2 - is1;
                const diffCov = cov2 - cov1;
                const diffAllIn = allIn2 - allIn1;
                const diffVal = val2 - val1;

                return (
                  <div className={compareLoading ? 'is-loading-panel' : undefined}>
                    <div className="table-wrap">
                      <table className="neo-table compact">
                        <thead>
                          <tr>
                            <th>Chỉ tiêu thực thi</th>
                            <th className="num">
                              <span className="h2h-sym-badge primary">{sym}</span>
                            </th>
                            <th className="num">
                              <span className="h2h-sym-badge compare">{compareSym}</span>
                            </th>
                            <th className="num">Chênh lệch ({compareSym} − {sym})</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td>Nhóm thanh khoản</td>
                            <td className="num">{grp1}</td>
                            <td className="num">{grp2}</td>
                            <td className="num" style={{ color: '#94a3b8' }}>
                              {grp1 === grp2 ? 'Cùng nhóm' : 'Chéo nhóm'}
                            </td>
                          </tr>
                          <tr>
                            <td>Giá mid · Khối lượng lệnh</td>
                            <td className="num">
                              {Math.round(estimate.mid).toLocaleString('en-US')} đ ·{' '}
                              {estimate.qty.toLocaleString('en-US')} cp
                            </td>
                            <td className="num">
                              {Math.round(compareEstimate.mid).toLocaleString('en-US')} đ ·{' '}
                              {compareEstimate.qty.toLocaleString('en-US')} cp
                            </td>
                            <td className="num" style={{ color: '#94a3b8' }}>
                              Cùng ~{fmtVnd(notional)} đ
                            </td>
                          </tr>
                          <tr>
                            <td>Đáp ứng trong sổ 3 mức</td>
                            <td className="num">
                              <strong>{cov1.toFixed(0)}%</strong>
                            </td>
                            <td className="num">
                              <strong>{cov2.toFixed(0)}%</strong>
                            </td>
                            <td
                              className="num"
                              style={{ color: diffCov >= 0 ? '#34d399' : '#f87171', fontWeight: 700 }}
                            >
                              {diffCov >= 0 ? '+' : ''}
                              {diffCov.toFixed(0)} điểm %
                            </td>
                          </tr>
                          <tr>
                            <td>Chi phí quét sổ tất định</td>
                            <td className="num">{vis1.toFixed(2)} bps</td>
                            <td className="num">{vis2.toFixed(2)} bps</td>
                            <td className="num">
                              {vis2 - vis1 >= 0 ? '+' : ''}
                              {(vis2 - vis1).toFixed(2)} bps
                            </td>
                          </tr>
                          <tr>
                            <td>{hasFold && cmpFold ? 'IS kỳ vọng (full)' : 'Chi phí tác động'}</td>
                            <td className="num">
                              <strong>{is1.toFixed(2)} bps</strong>
                            </td>
                            <td className="num">
                              <strong>{is2.toFixed(2)} bps</strong>
                            </td>
                            <td
                              className="num"
                              style={{ color: diffIs > 0 ? '#f87171' : '#34d399', fontWeight: 700 }}
                            >
                              {diffIs >= 0 ? '+' : ''}
                              {diffIs.toFixed(2)} bps
                            </td>
                          </tr>
                          <tr>
                            <td>Tổng tất cả (IS + Phí + Thuế)</td>
                            <td className="num">
                              <strong>{allIn1.toFixed(2)} bps</strong> ({(val1 / 1e6).toFixed(2)} tr đ)
                            </td>
                            <td className="num">
                              <strong>{allIn2.toFixed(2)} bps</strong> ({(val2 / 1e6).toFixed(2)} tr đ)
                            </td>
                            <td
                              className="num"
                              style={{ color: diffAllIn > 0 ? '#f87171' : '#34d399', fontWeight: 700 }}
                            >
                              {diffAllIn >= 0 ? '+' : ''}
                              {diffAllIn.toFixed(2)} bps ({diffVal >= 0 ? '+' : ''}
                              {(diffVal / 1e6).toFixed(2)} tr đ)
                            </td>
                          </tr>
                          <tr>
                            <td>Phương án chia 4 đợt (tổng bps)</td>
                            <td className="num">
                              {slice4_1?.totalBps != null ? `${slice4_1.totalBps.toFixed(2)} bps` : '—'}
                            </td>
                            <td className="num">
                              {slice4_2?.totalBps != null ? `${slice4_2.totalBps.toFixed(2)} bps` : '—'}
                            </td>
                            <td className="num" style={{ color: '#34d399' }}>
                              {slice4_1?.savingVsSingleBps != null &&
                              slice4_2?.savingVsSingleBps != null
                                ? `Tiết kiệm ${slice4_1.savingVsSingleBps.toFixed(1)} vs ${slice4_2.savingVsSingleBps.toFixed(1)} bps`
                                : '—'}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {h2hCurveData.length > 0 && (
                      <div style={{ marginTop: 12 }}>
                        <PlotlyChart
                          data={h2hCurveData}
                          height={280}
                          title={`Đường cong chi phí thực thi (50 triệu → 5 tỷ VND): ${sym} vs ${compareSym}`}
                          layout={{
                            xaxis: { title: 'Quy mô lệnh' },
                            yaxis: { title: 'IS kỳ vọng (bps)' },
                            legend: { orientation: 'h', y: 1.14 },
                          }}
                          alt={`So sánh đường cong chi phí thực thi giữa ${sym} và ${compareSym}.`}
                        />
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          )}

          <SessionComparisonPanel
            dataset={dataset}
            sessionA={session}
            sessions={sessions}
            sessionCapabilities={sessionCapabilities}
            symbol={sym}
            side={side}
            notional={notional}
            targetTsMsA={selectedTs?.ts_ms}
            feeRate={execFeeRate}
            participationRate={execRho}
            replenishmentRate={execRepRate}
            riskAversion={execRiskLambda}
            onSelectSession={onSelectSession}
          />

          {hasFold && (
            <>
              <div style={{ marginTop: 14 }}>
                <PlotlyChart
                  data={waterfallData}
                  height={330}
                  title="Phân rã chi phí thực thi kỳ vọng (Implementation Shortfall)"
                  layout={{
                    yaxis: { title: 'bps so với mid lúc đến' },
                  }}
                  alt="Phân rã các thành phần chi phí thành implementation shortfall kỳ vọng."
                />
              </div>

              <div style={{ marginTop: 16 }}>
                <h4 style={{ margin: '8px 0', color: '#f0f3fa' }}>
                  So sánh với benchmark (cùng thông tin tại thời điểm đặt)
                </h4>
                <div className="table-wrap">
                  <table className="neo-table">
                    <thead>
                      <tr>
                        <th>Mô hình</th>
                        <th className="num">E[IS] bps</th>
                      </tr>
                    </thead>
                    <tbody>
                      {estimate.benchmarks.map((b: any, i: number) => (
                        <tr key={i}>
                          <td>{b.model}</td>
                          <td className="num">{Number(b.e_is_bps).toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          <details className="expander" style={{ marginTop: 14 }}>
            <summary>Minh bạch tham số &amp; giả định tại thời điểm đặt</summary>
            <div className="expander-body">
              <pre className="json-box">{JSON.stringify(estimate.transparency, null, 2)}</pre>
              <div className="small-caption">
                Giả định công bố: tiếp cận toàn bộ KL hiển thị (không mô phỏng hàng đợi); sổ tương
                lai không phản hồi lệnh của ta (không own-impact) → với lệnh rất lớn, ước tính là
                cận dưới. Xem docs/limitations.md.
              </div>
            </div>
          </details>

          <div style={{ marginTop: 16 }}>
            <h4 style={{ margin: '8px 0 10px 0', color: '#f0f3fa' }}>
              Buồng thử: tự kiểm chứng ước tính bằng khớp lệnh mô phỏng
            </h4>
            <button
              type="button"
              className="btn btn-primary"
              onClick={runSimulator}
              disabled={simLoading}
            >
              <Play size={15} />
              {simLoading ? 'Đang mô phỏng…' : 'Khớp lệnh này trong buồng thử (paper simulator)'}
            </button>

            {simErr && (
              <div className="callout error" style={{ marginTop: 12 }}>
                {simErr}
              </div>
            )}

            {simResult && !simResult.ok && (
              <div className="callout error" style={{ marginTop: 12 }}>
                Mô phỏng không khả thi: {JSON.stringify(simResult.flags)}
              </div>
            )}

            {simResult && simResult.ok && (
              <div style={{ marginTop: 12 }}>
                <div className="metric-grid">
                  <div className="metric-card">
                    <div className="m-label">IS thực hiện (mô phỏng)</div>
                    <div className="m-val">{simResult.realized_is_bps.toFixed(1)} bps</div>
                  </div>
                  {hasFold && (
                    <div className="metric-card">
                      <div className="m-label">Dự báo full</div>
                      <div className="m-val">{estimate.full.e_is_bps.toFixed(1)} bps</div>
                      <div className="m-delta">
                        sai số{' '}
                        {(estimate.full.e_is_bps - simResult.realized_is_bps) >= 0 ? '+' : ''}
                        {(estimate.full.e_is_bps - simResult.realized_is_bps).toFixed(1)} bps
                      </div>
                    </div>
                  )}
                  <div className="metric-card">
                    <div className="m-label">Khớp thực tế</div>
                    <div className="m-val">{(simResult.filled_frac * 100).toFixed(0)}%</div>
                    <div className="m-delta">
                      {simResult.n_steps} nhịp tham gia, {Math.round(simResult.exec_time_s)}s
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="m-label">VWAP thực hiện</div>
                    <div className="m-val">
                      {Math.round(simResult.vwap_exec).toLocaleString('en-US')} đ
                    </div>
                  </div>
                </div>
                {hasFold && (() => {
                  const inside =
                    estimate.full.lo_bps <= simResult.realized_is_bps &&
                    simResult.realized_is_bps <= estimate.full.hi_bps;
                  return (
                    <div className={`callout ${inside ? 'success' : 'warning'}`}>
                      {inside
                        ? `Thực hiện nằm TRONG khoảng dự báo 90% [${estimate.full.lo_bps.toFixed(1)}, ${estimate.full.hi_bps.toFixed(1)}] bps.`
                        : `Thực hiện nằm NGOÀI khoảng dự báo 90% — đuôi rủi ro là có thật; độ phủ tổng thể xem tab Kiểm chứng (không phải lúc nào cũng phủ).`}
                    </div>
                  );
                })()}
                <div className="small-caption">
                  Một lệnh đơn lẻ không chứng minh được mô hình — bằng chứng đầy đủ là{' '}
                  {(estimate.nOos ?? 0).toLocaleString('en-US')} lệnh test ngoài mẫu ở tab Kiểm
                  chứng. Mô phỏng không phát sinh lệnh thật.
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
