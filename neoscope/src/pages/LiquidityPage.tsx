import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Layers,
  Pause,
  Play,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { computeWeightedLhs, LhsWeights } from '../../server/liquidityMath';
import { PlotlyChart } from '../components/PlotlyChart';
import { ForeignNetFlowPanel } from '../components/ForeignNetFlowPanel';
import { LhsHistoryAreaPanel } from '../components/LhsHistoryAreaPanel';
import { PriceTierHeatmapPanel } from '../components/PriceTierHeatmapPanel';
import { SectionHeading } from '../components/ThemeParts';
import {
  C_ACCENT,
  C_BAD,
  C_GOOD,
  C_GRID,
  C_LARGE,
  C_MUTED,
  C_TEXT,
  C_THIN,
  downloadCsv,
  fmtNum,
  fmtShares,
  fmtVnd,
  fmtVnHm,
  toVnIsoLocal,
} from '../lib/format';
import { buildIntradayHeatmapMatrix, HeatmapMetric, SortDir, sortWatchlist, WatchlistSortKey } from '../lib/tradingview';
import { classifySpreadCostTier, computeThreeLevelSpreads } from '../lib/spreadLevels';
import { roomRiskBand, RoomRiskBand } from '../lib/foreignFlow';
import {
  mergePortfolioWeights,
  resolveSecondaryComparisonSymbol,
} from '../lib/effectStateGuards';
import type { ClientRealtimeState } from '../hooks/useRealtimeStream';

interface LiquidityPageProps {
  dataset?: string;
  session?: string;
  provider?: string;
  settings?: any;
  sessionData: any;
  symbols: string[];
  results: any;
  realtimeSnapshot?: ClientRealtimeState | null;
  liveOverlayEnabled?: boolean;
  preferredSym?: string | null;
  onConsumePreferredSym?: () => void;
}

const COMP_KEYS = ['tightness', 'depth', 'immediacy', 'stability', 'balance'] as const;
const COMP_LABELS = ['Độ chặt<br>spread', 'Độ sâu', 'Tức thời<br>(ILLIQ)', 'Ổn định<br>spread', 'Cân bằng<br>OBI'];
const RADAR_LABELS = ['Độ chặt spread', 'Độ sâu', 'Tức thời (ILLIQ)', 'Ổn định spread', 'Cân bằng OBI'];

const WEIGHT_FIELDS: { key: keyof LhsWeights; label: string; hint: string }[] = [
  { key: 'tightness', label: 'Độ chặt spread', hint: 'Chênh lệch giá mua/bán tốt nhất' },
  { key: 'depth', label: 'Độ sâu 3 mức', hint: 'Khối lượng chào sẵn trên sổ lệnh' },
  { key: 'immediacy', label: 'Tức thời (ILLIQ)', hint: 'Mức trượt giá trên đồng khối lượng' },
  { key: 'stability', label: 'Ổn định spread', hint: 'Ít giãn rộng đột ngột qua thời gian' },
  { key: 'balance', label: 'Cân bằng OBI', hint: 'Cân xứng giữa lực mua và lực bán' },
];

const WEIGHT_PRESETS: { id: string; label: string; weights: LhsWeights }[] = [
  {
    id: 'default',
    label: 'Mặc định (1 : 1)',
    weights: { tightness: 1, depth: 1, immediacy: 1, stability: 1, balance: 1 },
  },
  {
    id: 'scalp',
    label: 'Lướt sóng nhanh',
    weights: { tightness: 3, depth: 1, immediacy: 1, stability: 1, balance: 2.5 },
  },
  {
    id: 'block',
    label: 'Đi lệnh lớn (Block)',
    weights: { tightness: 1, depth: 3, immediacy: 2.5, stability: 1, balance: 0.5 },
  },
  {
    id: 'defensive',
    label: 'Phòng thủ ổn định',
    weights: { tightness: 1, depth: 1.5, immediacy: 1, stability: 3, balance: 1 },
  },
];

export const LiquidityPage: React.FC<LiquidityPageProps> = ({
  dataset = '',
  session = '',
  provider = 'SYNTHETIC',
  settings,
  sessionData,
  symbols,
  results,
  realtimeSnapshot,
  liveOverlayEnabled = true,
  preferredSym,
  onConsumePreferredSym,
}) => {
  const dayBars = useMemo(() => sessionData?.barsLhs || [], [sessionData]);
  const validBars = useMemo(
    () => dayBars.filter((b: any) => b.lhs !== null && Number.isFinite(b.lhs)),
    [dayBars],
  );

  const times = useMemo(() => {
    const map = new Map<number, string>();
    for (const b of validBars) {
      map.set(b.bar_ts_ms, b.bar_ts);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([ms, iso]) => ({ ms, iso }));
  }, [validBars]);

  const [timeIdx, setTimeIdx] = useState<number>(Math.max(times.length - 1, 0));
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [heatmapMetric, setHeatmapMetric] = useState<HeatmapMetric>('lhs');
  const [wlSortKey, setWlSortKey] = useState<WatchlistSortKey>('spreadL1Bps');
  const [wlSortDir, setWlSortDir] = useState<SortDir>('asc');
  const [wlCsvSaved, setWlCsvSaved] = useState<boolean>(false);
  const [weights, setWeights] = useState<LhsWeights>({
    tightness: 1,
    depth: 1,
    immediacy: 1,
    stability: 1,
    balance: 1,
  });

  useEffect(() => {
    setIsPlaying(false);
    setTimeIdx(Math.max(times.length - 1, 0));
  }, [session, dataset, times.length]);

  useEffect(() => {
    if (!isPlaying || times.length <= 1) return;
    const id = window.setInterval(() => {
      setTimeIdx((prev) => {
        if (prev >= times.length - 1) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 750);
    return () => window.clearInterval(id);
  }, [isPlaying, times.length]);

  const selectedTime = times[Math.min(timeIdx, Math.max(times.length - 1, 0))];
  const atT = useMemo(() => {
    if (!selectedTime) return [];
    return validBars
      .filter((b: any) => b.bar_ts_ms === selectedTime.ms)
      .sort((a: any, b: any) => b.lhs - a.lhs);
  }, [validBars, selectedTime]);

  const symbolsKey = useMemo(() => symbols.join(','), [symbols]);
  const symOptions: string[] = useMemo(() => atT.map((r: any) => String(r.symbol)), [atT]);
  const [selectedSym, setSelectedSym] = useState<string>('');
  const [radarSym, setRadarSym] = useState<string>('');
  const [symA, setSymA] = useState<string>('');
  const [symB, setSymB] = useState<string>('');
  const [foreignHistory, setForeignHistory] = useState<any>(null);
  const [foreignHistoryLoading, setForeignHistoryLoading] = useState<boolean>(false);
  const [foreignHistoryErr, setForeignHistoryErr] = useState<string>('');
  const [foreignTapeRows, setForeignTapeRows] = useState<any[]>([]);
  const [foreignTapeLoading, setForeignTapeLoading] = useState<boolean>(false);
  const consumePreferredSymRef = useRef(onConsumePreferredSym);
  consumePreferredSymRef.current = onConsumePreferredSym;

  useEffect(() => {
    if (preferredSym && symOptions.includes(preferredSym)) {
      setSelectedSym((prev) => (prev === preferredSym ? prev : preferredSym));
      setRadarSym((prev) => (prev === preferredSym ? prev : preferredSym));
      setSymA((prev) => (prev === preferredSym ? prev : preferredSym));
      consumePreferredSymRef.current?.();
    }
  }, [preferredSym, symOptions]);

  useEffect(() => {
    if (!symOptions.length) return;
    if (!selectedSym || !symOptions.includes(selectedSym)) setSelectedSym(symOptions[0]);
    if (!radarSym || !symOptions.includes(radarSym)) setRadarSym(symOptions[0]);
    const nextA = symA && symOptions.includes(symA) ? symA : symOptions[0];
    if (nextA !== symA) setSymA(nextA);
    const nextB = resolveSecondaryComparisonSymbol(symOptions, nextA, symB);
    if (nextB && nextB !== symB) {
      setSymB(nextB);
    }
  }, [symOptions, selectedSym, radarSym, symA, symB]);

  useEffect(() => {
    const activeSym = radarSym || selectedSym || symbols[0] || '';
    if (!activeSym) return;
    const ctrl = new AbortController();
    setForeignHistoryLoading(true);
    setForeignHistoryErr('');
    const p = new URLSearchParams({ symbol: activeSym, limit: '10' });
    if (dataset) p.set('dataset', dataset);
    if (symbolsKey) p.set('symbols', symbolsKey);
    fetch(`/api/foreign/history?${p.toString()}`, { signal: ctrl.signal })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Không tải được lịch sử room ngoại 10 phiên.');
        return d;
      })
      .then((d) => setForeignHistory(d))
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          setForeignHistoryErr(err?.message || 'Lỗi tải chuỗi 10 phiên room ngoại.');
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setForeignHistoryLoading(false);
      });
    return () => ctrl.abort();
  }, [dataset, radarSym, selectedSym, symbolsKey]);

  useEffect(() => {
    const activeSym = radarSym || selectedSym || symbols[0] || '';
    if (!session || !activeSym) {
      setForeignTapeRows([]);
      return;
    }
    const ctrl = new AbortController();
    setForeignTapeLoading(true);
    const qs = dataset ? `?dataset=${encodeURIComponent(dataset)}` : '';
    fetch(`/api/tape/${encodeURIComponent(session)}/${encodeURIComponent(activeSym)}${qs}`, {
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json() : { rows: [] }))
      .then((d) => setForeignTapeRows(d.rows || []))
      .catch((err) => {
        if (err?.name !== 'AbortError') setForeignTapeRows([]);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setForeignTapeLoading(false);
      });
    return () => ctrl.abort();
  }, [dataset, session, radarSym, selectedSym, symbolsKey]);

  const pickedRow = useMemo(() => {
    return atT.find((r: any) => r.symbol === selectedSym) || atT[0];
  }, [atT, selectedSym]);

  // Charts
  const rankingData = useMemo(() => {
    const sorted = [...atT].sort((a: any, b: any) => a.lhs - b.lhs);
    return [
      {
        type: 'bar',
        orientation: 'h',
        x: sorted.map((d: any) => d.lhs),
        y: sorted.map((d: any) => d.symbol),
        marker: {
          color: sorted.map((d: any) => (d.group === 'thin' ? C_THIN : C_LARGE)),
        },
        text: sorted.map((d: any) => Number(d.lhs).toFixed(1)),
        textposition: 'outside',
        cliponaxis: false,
        hovertemplate: '%{y}: LHS %{x:.1f}/100<extra></extra>',
      },
    ];
  }, [atT]);

  const gaugeData = useMemo(() => {
    if (!pickedRow) return [];
    const color = pickedRow.group === 'thin' ? C_THIN : C_LARGE;
    return [
      {
        type: 'indicator',
        mode: 'gauge+number',
        value: pickedRow.lhs,
        number: { font: { size: 28, color: '#f1f6ff' }, suffix: '/100' },
        title: { text: `LHS · ${pickedRow.symbol}`, font: { size: 13, color: C_TEXT } },
        gauge: {
          axis: { range: [0, 100], tickfont: { size: 10, color: C_MUTED }, tickcolor: C_GRID },
          bar: { color, thickness: 0.28 },
          bgcolor: 'rgba(17,26,46,0.5)',
          bordercolor: C_GRID,
          borderwidth: 1,
          steps: [
            { range: [0, 33], color: 'rgba(248,113,113,0.10)' },
            { range: [33, 66], color: 'rgba(251,191,36,0.10)' },
            { range: [66, 100], color: 'rgba(52,211,153,0.10)' },
          ],
        },
      },
    ];
  }, [pickedRow]);

  const breakdownData = useMemo(() => {
    if (!pickedRow) return [];
    const vals = COMP_KEYS.map((c) => 100 * Number(pickedRow[`r_${c}`] ?? 0));
    return [
      {
        type: 'bar',
        x: COMP_LABELS,
        y: vals,
        marker: { color: C_ACCENT },
        text: vals.map((v) => v.toFixed(0)),
        textposition: 'outside',
        hovertemplate: '%{x}: hạng percentile %{y:.0f}%<extra></extra>',
      },
    ];
  }, [pickedRow]);

  const radarData = useMemo(() => {
    const rows: any[] = [];
    for (const s of Array.from(new Set([symA, symB]))) {
      const r = atT.find((x: any) => x.symbol === s);
      if (r) rows.push(r);
    }
    if (rows.length < 2) return [];
    return rows.map((row) => {
      const vals = COMP_KEYS.map((c) => 100 * Number(row[`r_${c}`] ?? 0));
      const color = row.group === 'thin' ? C_THIN : C_LARGE;
      return {
        type: 'scatterpolar',
        r: [...vals, vals[0]],
        theta: [...RADAR_LABELS, RADAR_LABELS[0]],
        name: row.symbol,
        line: { color, width: 2.2 },
        fillcolor: color,
        fill: 'toself',
        opacity: 0.2,
        hovertemplate: `${row.symbol} %{theta}: %{r:.0f}%<extra></extra>`,
      };
    });
  }, [atT, symA, symB]);

  const timeseriesData = useMemo(() => {
    return symbols.map((sym) => {
      const g = validBars
        .filter((b: any) => b.symbol === sym)
        .sort((a: any, b: any) => a.bar_ts_ms - b.bar_ts_ms);
      const grp = g[0]?.group || 'large';
      return {
        type: 'scatter',
        mode: 'lines',
        name: sym,
        x: g.map((r: any) => toVnIsoLocal(r.bar_ts)),
        y: g.map((r: any) => r.lhs),
        line: {
          color: grp === 'thin' ? C_THIN : C_LARGE,
          width: 1.6,
          dash: grp === 'thin' ? 'dot' : 'solid',
        },
        hovertemplate: `${sym} %{x|%H:%M} LHS %{y:.1f}<extra></extra>`,
      };
    });
  }, [validBars, symbols]);

  const distData = useMemo(() => {
    return ['large', 'thin']
      .map((grp) => {
        const g = validBars.filter((b: any) => b.group === grp);
        if (!g.length) return null;
        return {
          type: 'histogram',
          x: g.map((r: any) => r.lhs),
          name: `${grp === 'large' ? 'Nhóm VN30 lớn' : 'Nhóm Midcap mỏng'} (${g.length.toLocaleString('en-US')} nến)`,
          marker: { color: grp === 'thin' ? C_THIN : C_LARGE },
          opacity: 0.6,
          nbinsx: 30,
          hovertemplate: 'LHS %{x:.0f}: %{y} nến 1 phút<extra></extra>',
        };
      })
      .filter(Boolean) as any[];
  }, [validBars]);

  const heatmapMatrix = useMemo(
    () => buildIntradayHeatmapMatrix(dayBars, symbols, heatmapMetric),
    [dayBars, symbols, heatmapMetric],
  );

  const heatmapData = useMemo(() => {
    if (!heatmapMatrix.xLabels.length || !heatmapMatrix.ySymbols.length) return [];
    const colorscale =
      heatmapMetric === 'lhs'
        ? [
            [0, '#450a0a'],
            [0.25, '#991b1b'],
            [0.5, '#b45309'],
            [0.75, '#0284c7'],
            [1, '#10b981'],
          ]
        : heatmapMetric === 'spread_bps'
          ? [
              [0, '#064e3b'],
              [0.32, '#0c2d48'],
              [0.64, '#d97706'],
              [1, '#dc2626'],
            ]
          : [
              [0, '#070b14'],
              [0.28, '#0f294a'],
              [0.58, '#0284c7'],
              [0.82, '#10b981'],
              [1, '#f59e0b'],
            ];

    const unit = heatmapMetric === 'lhs' ? 'điểm' : heatmapMetric === 'spread_bps' ? 'bps' : 'tỷ đ';
    const textMatrix = heatmapMatrix.z.map((row) =>
      row.map((val) => {
        if (val === null || val === undefined || !Number.isFinite(val)) return '';
        if (heatmapMetric === 'lhs') return `${Math.round(val)}`;
        if (heatmapMetric === 'spread_bps') return val >= 10 ? val.toFixed(0) : val.toFixed(1);
        return val >= 10 ? val.toFixed(0) : val.toFixed(1);
      }),
    );

    return [
      {
        type: 'heatmap',
        x: heatmapMatrix.xLabels,
        y: heatmapMatrix.ySymbols,
        z: heatmapMatrix.z,
        text: textMatrix,
        texttemplate: '%{text}',
        textfont: {
          family: 'JetBrains Mono, monospace',
          size: 10.5,
          color: '#f8fafc',
        },
        zmin: heatmapMetric === 'lhs' ? 0 : undefined,
        zmax: heatmapMetric === 'lhs' ? 100 : undefined,
        colorscale,
        xgap: 3,
        ygap: 3,
        hoverongaps: false,
        hovertemplate: `%{y} · %{x} UTC+7<br>Giá trị: <b>%{z:.2f} ${unit}</b><extra></extra>`,
        colorbar: {
          title: { text: unit, font: { size: 11, color: '#94a3b8' } },
          tickfont: { size: 10, color: '#94a3b8' },
          thickness: 12,
          outlinewidth: 0,
        },
      },
    ];
  }, [heatmapMatrix, heatmapMetric]);

  const heatmapSummary = useMemo(() => {
    if (!heatmapMatrix.xLabels.length || !heatmapMatrix.ySymbols.length) return null;
    let best: { sym: string; slot: string; val: number } | null = null;
    let worst: { sym: string; slot: string; val: number } | null = null;
    let sum = 0;
    let count = 0;
    heatmapMatrix.ySymbols.forEach((sym, rIdx) => {
      heatmapMatrix.xLabels.forEach((slot, cIdx) => {
        const val = heatmapMatrix.z[rIdx]?.[cIdx];
        if (val === null || val === undefined || !Number.isFinite(val)) return;
        sum += val;
        count += 1;
        // For spread_bps, lower is better; for lhs / depth, higher is better
        const isHigherBetter = heatmapMetric !== 'spread_bps';
        if (
          !best ||
          (isHigherBetter ? val > best.val : val < best.val)
        ) {
          best = { sym, slot, val };
        }
        if (
          !worst ||
          (isHigherBetter ? val < worst.val : val > worst.val)
        ) {
          worst = { sym, slot, val };
        }
      });
    });
    if (!count || !best || !worst) return null;
    return {
      best: best as { sym: string; slot: string; val: number },
      worst: worst as { sym: string; slot: string; val: number },
      mean: sum / count,
    };
  }, [heatmapMatrix, heatmapMetric]);

  const sens: any[] = results?.lhs_sensitivity || [];
  const meanRho = sens.length
    ? sens.reduce((a, b) => a + Number(b.mean_spearman), 0) / sens.length
    : null;
  const minRho = sens.length
    ? Math.min(...sens.map((b) => Number(b.min_spearman)))
    : null;

  const weightedSandbox = useMemo(() => computeWeightedLhs(atT, weights), [atT, weights]);
  const activePresetId = useMemo(() => {
    const found = WEIGHT_PRESETS.find((p) =>
      WEIGHT_FIELDS.every((f) => Math.abs(p.weights[f.key] - weights[f.key]) < 1e-6),
    );
    return found ? found.id : 'custom';
  }, [weights]);

  const spreadWatchlistSummary = useMemo(() => {
    const rawList: any[] = sessionData?.watchlist || [];
    const symSet = new Set(symbols);
    const filtered = symbols.length ? rawList.filter((w) => symSet.has(w.symbol)) : rawList;
    const latestTickMap = liveOverlayEnabled ? realtimeSnapshot?.latestTickBySymbol || {} : {};

    const enriched = filtered.map((w) => {
      const sym = String(w.symbol);
      const tick = latestTickMap[sym];
      const computed =
        w.spreadL1Bps !== undefined && w.spreadL1Bps !== null
          ? null
          : tick
            ? computeThreeLevelSpreads({
                bid1: tick.bid1,
                bid2: tick.bid2,
                bid3: tick.bid3,
                ask1: tick.ask1,
                ask2: tick.ask2,
                ask3: tick.ask3,
                mid: tick.mid ?? w.midLast,
              })
            : null;
      const spreadL1Bps = w.spreadL1Bps ?? computed?.spreadL1Bps ?? w.spreadBps ?? null;
      const spreadL2Bps = w.spreadL2Bps ?? computed?.spreadL2Bps ?? null;
      const spreadL3Bps = w.spreadL3Bps ?? computed?.spreadL3Bps ?? null;
      const spreadStepBps =
        w.spreadStepBps ??
        computed?.spreadStepBps ??
        (spreadL1Bps != null && spreadL3Bps != null ? spreadL3Bps - spreadL1Bps : null);
      const tier = classifySpreadCostTier({ spreadL1Bps, spreadL3Bps, spreadStepBps });
      const lhsArr: number[] = Array.isArray(w.lhsSeries) ? w.lhsSeries : [];
      const lhsLast = lhsArr.length ? lhsArr[lhsArr.length - 1] : null;
      return {
        ...w,
        symbol: sym,
        spreadL1Bps,
        spreadL2Bps,
        spreadL3Bps,
        spreadStepBps,
        tier,
        lhsLast,
      };
    });

    const sorted = sortWatchlist(enriched, wlSortKey, wlSortDir);
    const med = (vals: (number | null | undefined)[]) => {
      const clean = vals
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);
      if (!clean.length) return null;
      const mid = Math.floor(clean.length / 2);
      return clean.length % 2 === 0 ? (clean[mid - 1] + clean[mid]) / 2 : clean[mid];
    };
    const withBookCount = sorted.filter(
      (r) => typeof r.spreadL1Bps === 'number' && Number.isFinite(r.spreadL1Bps),
    ).length;

    return {
      rows: sorted,
      totalCount: sorted.length,
      withBookCount,
      medL1Bps: med(sorted.map((r) => r.spreadL1Bps)),
      medL3Bps: med(sorted.map((r) => r.spreadL3Bps)),
      medStepBps: med(sorted.map((r) => r.spreadStepBps)),
    };
  }, [sessionData?.watchlist, symbols, liveOverlayEnabled, realtimeSnapshot?.latestTickBySymbol, wlSortKey, wlSortDir]);

  const toggleWlSort = (key: WatchlistSortKey) => {
    if (wlSortKey === key) {
      setWlSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setWlSortKey(key);
      setWlSortDir(key === 'lhs' || key === 'depthBidB' || key === 'midLast' ? 'desc' : 'asc');
    }
  };

  const renderWlSortIcon = (key: WatchlistSortKey) => {
    if (wlSortKey !== key) return <ArrowUpDown size={11} style={{ opacity: 0.45 }} />;
    return wlSortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />;
  };

  // Intraday U-Shape & Liquidity Beta Commonality
  const [profileData, setProfileData] = useState<{
    sessionsAnalyzed: number;
    uShape: any[];
    liquidityBeta: any[];
  } | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [uShapeMetric, setUShapeMetric] = useState<'spread' | 'depth' | 'volume'>('spread');

  useEffect(() => {
    if (!symbolsKey) return;
    let cancelled = false;
    setProfileLoading(true);
    const params = new URLSearchParams();
    if (dataset) params.set('dataset', dataset);
    params.set('symbols', symbolsKey);
    fetch(`/api/liquidity/profile?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setProfileData(d);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dataset, symbolsKey]);

  const uShapeChartData = useMemo(() => {
    const pts: any[] = profileData?.uShape || [];
    if (!pts.length) return [];
    const xs = pts.map((p) => p.slot);
    if (uShapeMetric === 'spread') {
      return [
        {
          type: 'scatter',
          mode: 'lines+markers',
          name: 'Quoted Spread · Toàn bộ (bps)',
          x: xs,
          y: pts.map((p) => p.allQuotedSpreadBps),
          line: { color: C_ACCENT, width: 2.2 },
        },
        {
          type: 'scatter',
          mode: 'lines+markers',
          name: 'Effective Spread · 2|P_last−Mid| (bps)',
          x: xs,
          y: pts.map((p) => p.allEffectiveSpreadBps),
          line: { color: '#34d399', width: 2, dash: 'dot' },
        },
        {
          type: 'scatter',
          mode: 'lines',
          name: 'Quoted Spread · VN30 lớn',
          x: xs,
          y: pts.map((p) => p.largeQuotedSpreadBps),
          line: { color: C_LARGE, width: 1.7 },
        },
        {
          type: 'scatter',
          mode: 'lines',
          name: 'Quoted Spread · Midcap mỏng',
          x: xs,
          y: pts.map((p) => p.thinQuotedSpreadBps),
          line: { color: C_THIN, width: 1.7, dash: 'dash' },
        },
      ];
    }
    if (uShapeMetric === 'depth') {
      return [
        {
          type: 'scatter',
          mode: 'lines+markers',
          name: 'Độ sâu TB · VN30 lớn (tỷ đ)',
          x: xs,
          y: pts.map((p) => p.largeDepthB),
          line: { color: C_LARGE, width: 2.2 },
        },
        {
          type: 'scatter',
          mode: 'lines+markers',
          name: 'Độ sâu TB · Midcap mỏng (tỷ đ)',
          x: xs,
          y: pts.map((p) => p.thinDepthB),
          line: { color: C_THIN, width: 2.2, dash: 'dash' },
        },
        {
          type: 'scatter',
          mode: 'lines',
          name: 'Toàn watchlist (tỷ đ)',
          x: xs,
          y: pts.map((p) => p.allDepthB),
          line: { color: '#94a3b8', width: 1.5, dash: 'dot' },
        },
      ];
    }
    return [
      {
        type: 'bar',
        name: 'Tỷ trọng KL · VN30 lớn (%)',
        x: xs,
        y: pts.map((p) => p.largeVolSharePct),
        marker: { color: C_LARGE, opacity: 0.8 },
      },
      {
        type: 'bar',
        name: 'Tỷ trọng KL · Midcap mỏng (%)',
        x: xs,
        y: pts.map((p) => p.thinVolSharePct),
        marker: { color: C_THIN, opacity: 0.8 },
      },
    ];
  }, [profileData, uShapeMetric]);

  const betaChartData = useMemo(() => {
    const rows: any[] = profileData?.liquidityBeta || [];
    if (!rows.length) return [];
    const sorted = [...rows].sort((a, b) => (a.depthBeta ?? 0) - (b.depthBeta ?? 0));
    return [
      {
        type: 'bar',
        orientation: 'h',
        x: sorted.map((r) => r.depthBeta ?? 0),
        y: sorted.map((r) => r.symbol),
        marker: {
          color: sorted.map((r) => (r.group === 'thin' ? C_THIN : C_LARGE)),
        },
        text: sorted.map((r) => (r.depthBeta != null ? Number(r.depthBeta).toFixed(2) : '—')),
        textposition: 'outside',
        hovertemplate: '%{y}: β_depth=%{x:.2f}<extra></extra>',
      },
    ];
  }, [profileData]);

  // Portfolio Liquidity & Exit Stress Check
  const [portTotalVnd, setPortTotalVnd] = useState<number>(2_000_000_000);
  const [portSide, setPortSide] = useState<1 | -1>(-1);
  const [portWeights, setPortWeights] = useState<Record<string, number>>({});
  const [portStress, setPortStress] = useState<any>(null);
  const [portLoading, setPortLoading] = useState(false);

  useEffect(() => {
    if (!symbols.length) return;
    setPortWeights((prev) => mergePortfolioWeights(prev, symbols));
  }, [symbolsKey, symbols]);

  const applyPortPreset = (kind: 'equal' | 'large_heavy' | 'thin_heavy') => {
    const largeSet = new Set<string>(settings?.watchlist?.large || []);
    const next: Record<string, number> = {};
    for (const s of symbols) {
      if (kind === 'equal') next[s] = 100 / Math.max(symbols.length, 1);
      else if (kind === 'large_heavy') next[s] = largeSet.has(s) ? 20 : 5;
      else next[s] = largeSet.has(s) ? 5 : 20;
    }
    setPortWeights(next);
  };

  const runPortfolioStress = useCallback(async () => {
    if (!symbols.length || !session) return;
    const holdings = symbols.map((s) => ({
      symbol: s,
      weightPct: Number(portWeights[s] ?? 0),
    }));
    const totalW = holdings.reduce((acc, h) => acc + h.weightPct, 0);
    if (totalW <= 0) return;
    setPortLoading(true);
    try {
      const res = await fetch('/api/portfolio/stress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset,
          session,
          totalVnd: portTotalVnd,
          side: portSide,
          holdings,
        }),
      });
      if (res.ok) {
        const d = await res.json();
        setPortStress(d);
      }
    } finally {
      setPortLoading(false);
    }
  }, [dataset, session, symbols, portTotalVnd, portSide, portWeights]);

  const portContextKey = `${dataset}|${session}|${symbolsKey}`;
  const lastPortContextRef = useRef<string>('');
  const lastAutoStressKeyRef = useRef<string>('');
  useEffect(() => {
    if (lastPortContextRef.current && lastPortContextRef.current !== portContextKey) {
      setPortStress(null);
      lastAutoStressKeyRef.current = '';
    }
    lastPortContextRef.current = portContextKey;
  }, [portContextKey]);

  const portWeightsKey = useMemo(
    () => symbols.map((s) => `${s}:${portWeights[s] ?? ''}`).join(','),
    [symbols, portWeights],
  );
  const autoStressKey = `${portContextKey}|${portTotalVnd}|${portSide}|${portWeightsKey}`;

  useEffect(() => {
    if (
      symbols.length &&
      session &&
      Object.keys(portWeights).length > 0 &&
      !portStress &&
      lastAutoStressKeyRef.current !== autoStressKey
    ) {
      lastAutoStressKeyRef.current = autoStressKey;
      void runPortfolioStress();
    }
  }, [symbols.length, session, portWeights, portStress, autoStressKey, runPortfolioStress]);

  if (!dayBars.length) {
    return (
      <div className="neon-page-stack">
        <div className="callout warning">Chưa có dữ liệu thanh khoản cho phiên này — vui lòng chọn phiên khác hoặc làm mới dữ liệu.</div>
      </div>
    );
  }
  if (!validBars.length) {
    return (
      <div className="neon-page-stack">
        <div className="callout warning">
          Phiên này chưa đủ dữ liệu liên tục để tính chỉ số thanh khoản (cần tối thiểu 5 nến 1 phút).
        </div>
      </div>
    );
  }

  return (
    <div className="neon-page-stack">
      <header className="neon-page-header">
        <h2 className="page-subheader">Thanh khoản · Mã này khỏe đến đâu, so với nhóm?</h2>
        <p className="page-caption">
          LHS = 100 × trung bình có trọng số của <strong>hạng percentile chéo mã</strong> trên 5 cấu
          phần (độ chặt, độ sâu, tức thời, ổn định, cân bằng) — cửa sổ trượt 15 phút. Điểm 80 là điểm
          tổng hợp tương đối, không phải percentile của LHS hay xác suất khỏe hơn 80% mã.
        </p>
      </header>

      <div className="card-panel">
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
          <span className="field-label" style={{ margin: 0 }}>
            Thời điểm đánh giá (UTC+7)
          </span>
          <div className="tv-replay-bar">
            <button
              type="button"
              className="tv-replay-btn"
              aria-label="Lùi một bar"
              disabled={timeIdx <= 0}
              onClick={() => {
                setIsPlaying(false);
                setTimeIdx((i) => Math.max(0, i - 1));
              }}
            >
              <ChevronLeft size={13} /> -1
            </button>
            <button
              type="button"
              className={`tv-replay-btn ${isPlaying ? 'playing' : ''}`}
              aria-label={isPlaying ? 'Tạm dừng phát LHS' : 'Phát diễn biến LHS trong phiên'}
              onClick={() => {
                if (!isPlaying && timeIdx >= times.length - 1) setTimeIdx(0);
                setIsPlaying((p) => !p);
              }}
            >
              {isPlaying ? <Pause size={12} /> : <Play size={12} />}
              {isPlaying ? 'Tạm dừng' : 'Phát'}
            </button>
            <button
              type="button"
              className="tv-replay-btn"
              aria-label="Tiến một bar"
              disabled={timeIdx >= times.length - 1}
              onClick={() => {
                setIsPlaying(false);
                setTimeIdx((i) => Math.min(times.length - 1, i + 1));
              }}
            >
              +1 <ChevronRight size={13} />
            </button>
            <span className="mono" style={{ fontSize: 12.5, color: '#38bdf8', fontWeight: 700, marginLeft: 4 }}>
              {selectedTime ? fmtVnHm(selectedTime.iso) : '—'} ({timeIdx + 1}/{times.length})
            </span>
          </div>
        </div>
        <input
          type="range"
          className="range-slider"
          min={0}
          max={Math.max(times.length - 1, 0)}
          value={Math.min(timeIdx, Math.max(times.length - 1, 0))}
          onChange={(e) => {
            setIsPlaying(false);
            setTimeIdx(Number(e.target.value));
          }}
        />
      </div>

      <div className="grid-2-weighted">
        <div className="card-panel" style={{ margin: 0 }}>
          <PlotlyChart
            data={rankingData}
            height={360}
            title="Xếp hạng sức khỏe thanh khoản tại thời điểm chọn"
            layout={{
              xaxis: { range: [0, 118], title: 'Liquidity Health Score (0–100)' },
              margin: { l: 58, r: 32, t: 52, b: 44 },
            }}
            alt="Xếp hạng điểm sức khỏe thanh khoản giữa các mã tại thời điểm đã chọn."
          />
        </div>
        <div className="card-panel" style={{ margin: 0 }}>
          <div style={{ maxWidth: 260, marginBottom: 8 }}>
            <label className="field-label">Soi cấu phần mã</label>
            <select
              className="select-input"
              value={selectedSym}
              onChange={(e) => setSelectedSym(e.target.value)}
            >
              {symOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div className="grid-2" style={{ alignItems: 'center' }}>
            <PlotlyChart
              data={gaugeData}
              height={250}
              layout={{ margin: { l: 36, r: 36, t: 46, b: 16 } }}
              alt={`Đồng hồ LHS của ${selectedSym} tại thời điểm đã chọn.`}
            />
            <PlotlyChart
              data={breakdownData}
              height={330}
              title={`Cấu phần LHS của ${pickedRow?.symbol || ''}`}
              layout={{
                yaxis: { range: [0, 112], title: 'Hạng percentile (%)' },
                margin: { l: 48, r: 16, t: 52, b: 78 },
              }}
              alt="Năm cấu phần percentile giải thích điểm LHS của mã đã chọn."
            />
          </div>
        </div>
      </div>

      {spreadWatchlistSummary.rows.length > 0 && (
        <div className="card-panel neon-dual-glow" id="liquidity-spread-watchlist">
          <div className="probe-header-row" style={{ marginBottom: 8 }}>
            <div>
              <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Layers size={15} color="#38bdf8" />
                Bảng so sánh Chênh lệch 3 bước giá (B1 / B2 / B3) &amp; Chi phí kỳ vọng
              </h3>
              <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
                Chênh lệch chào mua/bán tại 3 mức giá tốt nhất ((Askᵢ − Bidᵢ) / Mid × 10,000 bps) và độ giãn L3 − L1 giúp ước lượng chi phí trượt giá khi lệnh ăn sâu qua nhiều tầng sổ.
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className={`probe-cred-pill ${spreadWatchlistSummary.withBookCount > 0 ? 'ok' : 'miss'}`}>
                Sổ L1–L3: {spreadWatchlistSummary.withBookCount}/{spreadWatchlistSummary.totalCount} mã
              </span>
              {spreadWatchlistSummary.medL1Bps !== null && (
                <span className="sandbox-rho-badge">
                  Trung vị L1 → L3:{' '}
                  <strong>
                    {spreadWatchlistSummary.medL1Bps.toFixed(1)} →{' '}
                    {spreadWatchlistSummary.medL3Bps !== null
                      ? spreadWatchlistSummary.medL3Bps.toFixed(1)
                      : '—'}{' '}
                    bps
                  </strong>
                  {spreadWatchlistSummary.medStepBps !== null && (
                    <span style={{ color: '#fbbf24' }}>
                      (+{spreadWatchlistSummary.medStepBps.toFixed(1)})
                    </span>
                  )}
                </span>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  downloadCsv(
                    `neoscope_spread_levels_${session || 'live'}.csv`,
                    [
                      'Mã',
                      'Nhóm',
                      'Mid (đ)',
                      'Spread L1 (bps)',
                      'Spread L2 (bps)',
                      'Spread L3 (bps)',
                      'Giãn L3-L1 (bps)',
                      'Depth Bid 3L (tỷ đ)',
                      'OBI',
                      'LHS',
                      'Chi phí kỳ vọng',
                    ],
                    spreadWatchlistSummary.rows.map((r: any) => [
                      r.symbol,
                      r.groupLabel || (r.group === 'thin' ? 'Midcap mỏng' : 'VN30 lớn'),
                      r.midLast != null ? Math.round(r.midLast) : '',
                      r.spreadL1Bps != null ? r.spreadL1Bps.toFixed(2) : '',
                      r.spreadL2Bps != null ? r.spreadL2Bps.toFixed(2) : '',
                      r.spreadL3Bps != null ? r.spreadL3Bps.toFixed(2) : '',
                      r.spreadStepBps != null ? r.spreadStepBps.toFixed(2) : '',
                      r.depthBidB != null ? r.depthBidB.toFixed(2) : '',
                      r.obi != null ? r.obi.toFixed(2) : '',
                      r.lhsLast != null ? r.lhsLast.toFixed(1) : '',
                      r.tier.label,
                    ]),
                  );
                  setWlCsvSaved(true);
                  window.setTimeout(() => setWlCsvSaved(false), 1800);
                }}
              >
                <Download size={13} /> Xuất CSV
              </button>
              {wlCsvSaved && (
                <span className="inline-feedback-text" role="status">
                  Đã xuất spread_levels.csv
                </span>
              )}
            </div>
          </div>

          {spreadWatchlistSummary.withBookCount === 0 && (
            <div className="callout info" style={{ marginBottom: 10 }}>
              <span>
                Ngoài giờ khớp lệnh (09:00–15:00) hoặc khi chỉ nhận poll REST OHLC/Summary, dữ liệu 3 mức Bid/Ask (L1–L3) chưa có trên sổ nên Spread L1/L2/L3 giữ trung thực bằng <code>—</code>.
              </span>
            </div>
          )}

          <div className="table-wrap">
            <table className="neo-table compact spread-compact">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      className={`sort-th-btn ${wlSortKey === 'symbol' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('symbol')}
                    >
                      Mã {renderWlSortIcon('symbol')}
                    </button>
                  </th>
                  <th>Nhóm</th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${wlSortKey === 'midLast' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('midLast')}
                    >
                      {renderWlSortIcon('midLast')} Mid (đ)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      title="Spread mức giá 1 (bps)"
                      className={`sort-th-btn num-align ${wlSortKey === 'spreadL1Bps' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('spreadL1Bps')}
                    >
                      {renderWlSortIcon('spreadL1Bps')} L1 (bps)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      title="Spread mức giá 2 (bps)"
                      className={`sort-th-btn num-align ${wlSortKey === 'spreadL2Bps' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('spreadL2Bps')}
                    >
                      {renderWlSortIcon('spreadL2Bps')} L2 (bps)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      title="Spread mức giá 3 (bps)"
                      className={`sort-th-btn num-align ${wlSortKey === 'spreadL3Bps' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('spreadL3Bps')}
                    >
                      {renderWlSortIcon('spreadL3Bps')} L3 (bps)
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      title="Độ giãn chênh lệch Spread L3 − L1 (bps)"
                      className={`sort-th-btn num-align ${wlSortKey === 'spreadStepBps' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('spreadStepBps')}
                    >
                      {renderWlSortIcon('spreadStepBps')} Giãn L3−L1
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      title="Độ sâu Bid 3 mức (tỷ đồng)"
                      className={`sort-th-btn num-align ${wlSortKey === 'depthBidB' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('depthBidB')}
                    >
                      {renderWlSortIcon('depthBidB')} Sâu Bid 3L
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${wlSortKey === 'obi' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('obi')}
                    >
                      {renderWlSortIcon('obi')} OBI
                    </button>
                  </th>
                  <th className="num">
                    <button
                      type="button"
                      className={`sort-th-btn num-align ${wlSortKey === 'lhs' ? 'active' : ''}`}
                      onClick={() => toggleWlSort('lhs')}
                    >
                      {renderWlSortIcon('lhs')} LHS
                    </button>
                  </th>
                  <th>Chi phí kỳ vọng</th>
                </tr>
              </thead>
              <tbody>
                {spreadWatchlistSummary.rows.map((r: any) => {
                  const isFocused = r.symbol === selectedSym;
                  const pillCls =
                    r.tier.tone === 'good'
                      ? 'sufficient'
                      : r.tier.tone === 'warn'
                        ? 'low'
                        : r.tier.tone === 'bad'
                          ? 'critical'
                          : 'nodata';
                  return (
                    <tr
                      key={r.symbol}
                      className={`clickable-row ${isFocused ? 'active-tape-row' : ''}`}
                      onClick={() => {
                        setSelectedSym(r.symbol);
                        setRadarSym(r.symbol);
                        setSymA(r.symbol);
                      }}
                    >
                      <td className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>
                        {r.symbol}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {r.group === 'thin' ? 'Midcap mỏng' : 'VN30 lớn'}
                      </td>
                      <td className="num">
                        {r.midLast != null ? Math.round(r.midLast).toLocaleString('en-US') : '—'}
                      </td>
                      <td className="num" style={{ fontWeight: 700, color: '#34d399' }}>
                        {fmtNum(r.spreadL1Bps, 1)}
                      </td>
                      <td className="num" style={{ color: '#e2e8f0' }}>
                        {fmtNum(r.spreadL2Bps, 1)}
                      </td>
                      <td className="num" style={{ fontWeight: 700, color: '#fbbf24' }}>
                        {fmtNum(r.spreadL3Bps, 1)}
                      </td>
                      <td
                        className="num"
                        style={{
                          color:
                            r.spreadStepBps == null
                              ? C_MUTED
                              : r.spreadStepBps > 25
                                ? C_BAD
                                : '#7dd3fc',
                        }}
                      >
                        {r.spreadStepBps != null ? `+${r.spreadStepBps.toFixed(1)}` : '—'}
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {r.depthBidB != null ? `${r.depthBidB.toFixed(2)} tỷ` : '—'}
                      </td>
                      <td className="num">{fmtNum(r.obi, 2)}</td>
                      <td className="num" style={{ fontWeight: 700, color: '#38bdf8' }}>
                        {r.lhsLast != null ? Number(r.lhsLast).toFixed(1) : '—'}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span className={`room-risk-pill ${pillCls}`}>{r.tier.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card-panel neon-dual-glow">
        <SectionHeading
          title="Biểu đồ Radar · So sánh cấu trúc thanh khoản giữa hai mã"
          note="Cùng một điểm LHS có thể đến từ hình dáng rất khác nhau — biểu đồ radar cho thấy mã nào khỏe ở mặt nào, yếu ở mặt nào."
        />
        <div className="grid-2" style={{ maxWidth: 520, margin: '10px 0 10px' }}>
          <div>
            <label className="field-label">Mã A</label>
            <select className="select-input" value={symA} onChange={(e) => setSymA(e.target.value)}>
              {symOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label">Mã B</label>
            <select className="select-input" value={symB} onChange={(e) => setSymB(e.target.value)}>
              {symOptions
                .filter((x) => x !== symA)
                .map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
            </select>
          </div>
        </div>
        {radarData.length >= 2 ? (
          <PlotlyChart
            data={radarData}
            height={410}
            layout={{
              margin: { l: 76, r: 76, t: 54, b: 42 },
              legend: { orientation: 'h', yanchor: 'bottom', y: 1.04, x: 0 },
              polar: {
                bgcolor: 'rgba(0,0,0,0)',
                radialaxis: {
                  range: [0, 100],
                  gridcolor: C_GRID,
                  tickfont: { size: 9.5, color: C_MUTED },
                  tickvals: [25, 50, 75, 100],
                },
                angularaxis: { gridcolor: C_GRID, tickfont: { size: 10.5, color: C_TEXT } },
              },
              showlegend: true,
            }}
            alt="Radar so sánh năm cấu phần LHS của hai mã đã chọn."
          />
        ) : (
          <div className="callout info">Chọn hai mã khác nhau để so radar.</div>
        )}
      </div>

      <div className="card-panel">
        <SectionHeading
          title="Diễn biến LHS trong phiên"
          note="Cửa sổ trượt 15 phút; nét liền = nhóm thanh khoản cao, nét chấm = nhóm midcap mỏng."
        />
        <div style={{ marginTop: 10 }}>
          <PlotlyChart
            data={timeseriesData}
            height={405}
            crosshair
            layout={{
              margin: { l: 44, r: 48, t: 18, b: 114 },
              legend: { orientation: 'h', yanchor: 'top', y: -0.24, x: 0 },
              yaxis: { side: 'right', range: [0, 100], title: 'LHS' },
              xaxis: { title: 'Giờ phiên (UTC+7)' },
            }}
            alt="Diễn biến điểm LHS trong ngày của các mã được chọn."
          />
        </div>
      </div>

      <LhsHistoryAreaPanel
        dataset={dataset}
        session={session}
        symbols={symbols}
        preferredSymbol={selectedSym}
      />

      {heatmapData.length > 0 && (
        <div id="liquidity-15m-heatmap-card" className="card-panel neon-dual-glow heatmap-neon-shell">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              marginBottom: 10,
            }}
          >
            <div>
              <h3 className="sec-title" style={{ margin: 0 }}>
                Bản đồ nhiệt thanh khoản 15′ (Mã × Khung giờ trong phiên)
              </h3>
              <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
                Hiển thị giá trị trực tiếp trong từng ô: nhận diện tức thì thời điểm hụt độ sâu sổ hoặc giãn chênh lệch mua–bán.
              </div>
            </div>
            <div className="tv-seg-group" role="group" aria-label="Chỉ số bản đồ nhiệt thanh khoản">
              <button
                type="button"
                className={`tv-seg-btn ${heatmapMetric === 'lhs' ? 'active' : ''}`}
                onClick={() => setHeatmapMetric('lhs')}
              >
                Điểm LHS (0–100)
              </button>
              <button
                type="button"
                className={`tv-seg-btn ${heatmapMetric === 'spread_bps' ? 'active' : ''}`}
                onClick={() => setHeatmapMetric('spread_bps')}
              >
                Chênh lệch (bps)
              </button>
              <button
                type="button"
                className={`tv-seg-btn ${heatmapMetric === 'depth_bid_vnd' ? 'active' : ''}`}
                onClick={() => setHeatmapMetric('depth_bid_vnd')}
              >
                Độ sâu Mua (tỷ đ)
              </button>
            </div>
          </div>

          {heatmapSummary && (
            <div className="heatmap-summary-strip" style={{ marginBottom: 10 }}>
              <div className="heatmap-summary-pill">
                <span>Ô thanh khoản tốt nhất</span>
                <strong className="mono" style={{ color: '#34d399' }}>
                  {heatmapSummary.best.sym} ({heatmapSummary.best.slot}) ·{' '}
                  {heatmapMetric === 'lhs'
                    ? `${Math.round(heatmapSummary.best.val)} điểm`
                    : `${heatmapSummary.best.val.toFixed(1)} ${heatmapMetric === 'spread_bps' ? 'bps' : 'tỷ'}`}
                </strong>
              </div>
              <div className="heatmap-summary-pill">
                <span>Ô căng thẳng / mỏng nhất</span>
                <strong className="mono" style={{ color: '#f87171' }}>
                  {heatmapSummary.worst.sym} ({heatmapSummary.worst.slot}) ·{' '}
                  {heatmapMetric === 'lhs'
                    ? `${Math.round(heatmapSummary.worst.val)} điểm`
                    : `${heatmapSummary.worst.val.toFixed(1)} ${heatmapMetric === 'spread_bps' ? 'bps' : 'tỷ'}`}
                </strong>
              </div>
              <div className="heatmap-summary-pill">
                <span>Trung bình toàn ma trận</span>
                <strong className="mono" style={{ color: '#38bdf8' }}>
                  {heatmapMetric === 'lhs'
                    ? `${heatmapSummary.mean.toFixed(1)} / 100`
                    : `${heatmapSummary.mean.toFixed(2)} ${heatmapMetric === 'spread_bps' ? 'bps' : 'tỷ đ'}`}
                </strong>
              </div>
            </div>
          )}

          <div className="heatmap-matrix-frame">
            <PlotlyChart
              data={heatmapData}
              height={Math.max(280, heatmapMatrix.ySymbols.length * 36 + 96)}
              layout={{
                xaxis: { type: 'category', title: 'Khung 15 phút (UTC+7)' },
                yaxis: { type: 'category', automargin: true },
                margin: { l: 58, r: 72, t: 18, b: 46 },
              }}
              alt="Bản đồ nhiệt thanh khoản nội phiên theo mã cổ phiếu và khung giờ 15 phút."
            />
          </div>
        </div>
      )}

      <PriceTierHeatmapPanel
        dataset={dataset}
        session={session}
        symbols={symbols}
        preferredSymbol={selectedSym}
        liveTicksBySymbol={realtimeSnapshot?.ticksBySymbol}
        liveOverlayEnabled={liveOverlayEnabled}
      />

      <div className="card-panel">
        <SectionHeading
          title="Phân phối LHS trong phiên"
          note="Hai nhóm thanh khoản tách bạch đến đâu trong cùng một phiên — khoảng cách giữa hai phân phối chính là 'phí' rủi ro thanh khoản của nhóm midcap mỏng."
        />
        <div style={{ marginTop: 10 }}>
          <PlotlyChart
            data={distData}
            height={335}
            layout={{
              barmode: 'overlay',
              margin: { l: 52, r: 24, t: 18, b: 92 },
              legend: { orientation: 'h', yanchor: 'top', y: -0.24, x: 0 },
              xaxis: { title: 'LHS (0–100)', range: [0, 100] },
              yaxis: { title: 'Số nến 1 phút' },
            }}
            alt="Phân phối điểm LHS của từng nhóm thanh khoản trong phiên."
          />
        </div>
      </div>

      {sens.length > 0 && (
        <div className="card-panel">
          <SectionHeading title="Độ nhạy trọng số (kiểm tra robustness)" />
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table className="neo-table">
              <thead>
                <tr>
                  <th>Trọng số bị nhân đôi</th>
                  <th className="num">Spearman TB với LHS gốc</th>
                  <th className="num">Spearman nhỏ nhất</th>
                </tr>
              </thead>
              <tbody>
                {sens.map((r, i) => (
                  <tr key={i}>
                    <td>{r.perturbed_weight}</td>
                    <td className="num">{Number(r.mean_spearman).toFixed(4)}</td>
                    <td className="num">{Number(r.min_spearman).toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {meanRho !== null && minRho !== null && (
            <div className="small-caption" style={{ marginBottom: 0 }}>
              Khi nhân đôi từng trọng số, Spearman trung bình theo cấu hình hiện tại là{' '}
              {meanRho.toFixed(3)}; giá trị thấp nhất theo thời điểm là {minRho.toFixed(3)}. Đây
              chỉ là độ nhạy thứ hạng với lựa chọn trọng số, không chứng minh LHS đo đúng thanh
              khoản. Giá trị xây dựng so với ILLIQ tương lai xem tab Kiểm chứng.
            </div>
          )}
        </div>
      )}

      {weightedSandbox.items.length > 0 && (
        <div className="card-panel" aria-label="Phòng thí nghiệm trọng số LHS">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              marginBottom: 8,
            }}
          >
            <div>
              <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <SlidersHorizontal size={15} color="#38bdf8" />
                Thử nghiệm thay đổi trọng số LHS (lúc{' '}
                {selectedTime ? fmtVnHm(selectedTime.iso) : '—'})
              </h3>
              <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
                Điều chỉnh trọng số 5 cấu phần theo khẩu vị giao dịch (lướt sóng, đi lệnh lớn, phòng thủ) để kiểm tra độ nhạy thứ hạng trực tiếp.
              </div>
            </div>
            <div className="sandbox-rho-badge" aria-live="polite">
              Spearman ρ vs mặc định:{' '}
              <strong>
                {weightedSandbox.spearmanVsBaseline !== null
                  ? weightedSandbox.spearmanVsBaseline.toFixed(3)
                  : '—'}
              </strong>
            </div>
          </div>

          <div className="tv-seg-group" role="group" aria-label="Cấu hình trọng số mẫu" style={{ marginBottom: 12 }}>
            {WEIGHT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`tv-seg-btn ${activePresetId === p.id ? 'active' : ''}`}
                aria-pressed={activePresetId === p.id}
                onClick={() => setWeights({ ...p.weights })}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="sandbox-layout" style={{ alignItems: 'start' }}>
            <div className="sandbox-sliders-col">
              {WEIGHT_FIELDS.map((f) => (
                <div key={f.key} className="sandbox-slider-row">
                  <div className="sandbox-slider-top">
                    <label htmlFor={`lhs-w-${f.key}`}>{f.label}</label>
                    <span className="mono" style={{ color: '#38bdf8', fontWeight: 700 }}>
                      ×{weights[f.key].toFixed(1)}
                    </span>
                  </div>
                  <input
                    id={`lhs-w-${f.key}`}
                    type="range"
                    className="range-slider"
                    min={0}
                    max={3}
                    step={0.5}
                    value={weights[f.key]}
                    onChange={(e) =>
                      setWeights((prev) => ({ ...prev, [f.key]: Number(e.target.value) }))
                    }
                  />
                  <div className="small-caption" style={{ margin: '1px 0 0 0', fontSize: 11 }}>
                    {f.hint}
                  </div>
                </div>
              ))}
            </div>

            <div className="table-wrap">
              <table className="neo-table compact">
                <thead>
                  <tr>
                    <th className="num">Mới</th>
                    <th className="num">Gốc</th>
                    <th className="num">Δ</th>
                    <th>Mã</th>
                    <th>Nhóm</th>
                    <th className="num">LHS gốc</th>
                    <th className="num">LHS mới</th>
                  </tr>
                </thead>
                <tbody>
                  {weightedSandbox.items.map((item) => (
                    <tr key={item.symbol}>
                      <td className="num" style={{ fontWeight: 700 }}>#{item.customRank}</td>
                      <td className="num">#{item.baselineRank}</td>
                      <td className="num">
                        <span
                          className={`rank-delta-chip ${
                            item.rankDelta > 0 ? 'up' : item.rankDelta < 0 ? 'down' : 'flat'
                          }`}
                        >
                          {item.rankDelta > 0
                            ? `▲ +${item.rankDelta}`
                            : item.rankDelta < 0
                              ? `▼ ${item.rankDelta}`
                              : '—'}
                        </span>
                      </td>
                      <td className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>
                        {item.symbol}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {item.group === 'thin' ? 'Midcap mỏng' : 'VN30 lớn'}
                      </td>
                      <td className="num">{item.baselineLhs.toFixed(1)}</td>
                      <td className="num" style={{ fontWeight: 700, color: '#38bdf8' }}>
                        {item.customLhs.toFixed(1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Intraday U-Shape 15m Profile & Effective vs Quoted Spread */}
      <div className="card-panel" id="intraday-ushape-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 8,
          }}
        >
          <div>
            <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Activity size={15} color="#38bdf8" />
              Nhịp thanh khoản chữ U trong ngày (15′) &amp; Chênh lệch niêm yết vs thực khớp
            </h3>
            <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
              Tổng hợp trên {profileData?.sessionsAnalyzed ?? 0} phiên (giờ HOSE UTC+7): chứng minh spread thường giãn khi mở/đóng cửa và vì sao cần chuẩn hóa cảnh báo theo khung giờ.
            </div>
          </div>
          <div className="tv-seg-group" role="group" aria-label="Chỉ số đồ thị chữ U">
            <button
              type="button"
              className={`tv-seg-btn ${uShapeMetric === 'spread' ? 'active' : ''}`}
              onClick={() => setUShapeMetric('spread')}
            >
              Quoted vs Effective Spread
            </button>
            <button
              type="button"
              className={`tv-seg-btn ${uShapeMetric === 'depth' ? 'active' : ''}`}
              onClick={() => setUShapeMetric('depth')}
            >
              Độ sâu 3 mức
            </button>
            <button
              type="button"
              className={`tv-seg-btn ${uShapeMetric === 'volume' ? 'active' : ''}`}
              onClick={() => setUShapeMetric('volume')}
            >
              Tỷ trọng KL (%)
            </button>
          </div>
        </div>

        {profileLoading && <div className="skeleton-bar" aria-label="Đang tính hồ sơ nội ngày" />}

        {uShapeChartData.length > 0 && (
          <PlotlyChart
            data={uShapeChartData}
            height={340}
            title={
              uShapeMetric === 'spread'
                ? 'Hồ sơ 15 phút: Effective Spread (2|P_last−Mid|) vs Quoted Spread (bps)'
                : uShapeMetric === 'depth'
                  ? 'Hồ sơ 15 phút: Độ sâu hiển thị 3 mức trung vị (tỷ VND)'
                  : 'Hồ sơ 15 phút: Phân bổ tỷ trọng khối lượng giao dịch theo khung giờ (%)'
            }
            layout={{
              barmode: uShapeMetric === 'volume' ? 'group' : undefined,
              xaxis: { type: 'category', title: 'Khung 15 phút (UTC+7)' },
              yaxis: {
                title: uShapeMetric === 'spread' ? 'bps' : uShapeMetric === 'depth' ? 'tỷ VND' : '% khối lượng',
                rangemode: 'tozero',
              },
              legend: { orientation: 'h', yanchor: 'bottom', y: 1.03, x: 0 },
              margin: { l: 54, r: 22, t: 72, b: 44 },
            }}
            alt="Biểu đồ hồ sơ thanh khoản hình chữ U theo khung giờ 15 phút."
          />
        )}
      </div>

      {/* Liquidity Beta Commonality */}
      {profileData && Array.isArray(profileData.liquidityBeta) && profileData.liquidityBeta.length > 0 && (
        <div className="card-panel" id="liquidity-beta-card">
          <h3 className="sec-title" style={{ marginTop: 0 }}>
            Liquidity Beta · Độ nhạy thanh khoản hệ thống (Commonality, Chordia et al. 2000)
          </h3>
          <p className="sec-note" style={{ marginTop: 2 }}>
            Hồi quy Δln(Depth_i,t) và ΔSpread_i,t theo biến động trung vị toàn watchlist. Mã có β &gt; 1 dễ hụt độ sâu đồng loạt khi thị trường chung căng thẳng.
          </p>
          <div className="grid-2-weighted" style={{ alignItems: 'start' }}>
            <PlotlyChart
              data={betaChartData}
              height={320}
              title="Hệ số β độ sâu theo mã (cao = nhạy rủi ro hệ thống)"
              layout={{
                xaxis: {
                  title: 'Liquidity Depth β',
                  range: [
                    0,
                    Math.max(
                      1.05,
                      ...((profileData?.liquidityBeta || []).map((r: any) => Number(r.depthBeta ?? 0))),
                    ) * 1.18,
                  ],
                },
                margin: { l: 56, r: 44, t: 48, b: 44 },
              }}
              alt="Biểu đồ thanh ngang hệ số Liquidity Beta của từng mã."
            />
            <div className="table-wrap">
              <table className="neo-table compact">
                <thead>
                  <tr>
                    <th>Mã</th>
                    <th>Nhóm</th>
                    <th className="num">Depth β</th>
                    <th className="num">R² Depth</th>
                    <th className="num">Spread β</th>
                    <th>Nhận định hệ thống</th>
                  </tr>
                </thead>
                <tbody>
                  {profileData.liquidityBeta.map((r: any) => (
                    <tr key={r.symbol}>
                      <td className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>{r.symbol}</td>
                      <td>{r.group === 'thin' ? 'Midcap mỏng' : 'VN30 lớn'}</td>
                      <td className="num"><strong>{fmtNum(r.depthBeta, 2)}</strong></td>
                      <td className="num">{r.depthR2 != null ? `${(r.depthR2 * 100).toFixed(1)}%` : '—'}</td>
                      <td className="num">{fmtNum(r.spreadBeta, 2)}</td>
                      <td style={{ fontSize: 12 }}>{r.regimeNote}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Portfolio Liquidity & Exit Stress Check */}
      <div className="card-panel neon-bear-glow" id="portfolio-stress-card">
        <div className="probe-header-row">
          <div>
            <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ShieldAlert size={15} color="#fbbf24" />
              Kiểm tra sức chịu đựng thanh khoản &amp; chi phí thoát danh mục
            </h3>
            <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
              Mô phỏng chi phí thoát đồng thời toàn danh mục ở kịch bản bình thường vs căng thẳng (độ sâu giảm 50%, spread giãn ×2).
            </div>
          </div>
          <button
            type="button"
            id="run-portfolio-stress-btn"
            className="btn btn-primary"
            onClick={runPortfolioStress}
            disabled={portLoading || !session}
          >
            {portLoading ? 'Đang tính Stress…' : 'Cập nhật Stress Danh Mục'}
          </button>
        </div>

        <div className="grid-3" style={{ marginTop: 10, marginBottom: 10 }}>
          <div>
            <label className="field-label" htmlFor="port-total-select">Tổng giá trị danh mục (VND)</label>
            <select
              id="port-total-select"
              className="select-input"
              value={portTotalVnd}
              onChange={(e) => setPortTotalVnd(Number(e.target.value))}
            >
              <option value={500_000_000}>500 triệu đ</option>
              <option value={1_000_000_000}>1 tỷ đ</option>
              <option value={2_000_000_000}>2 tỷ đ</option>
              <option value={5_000_000_000}>5 tỷ đ</option>
              <option value={10_000_000_000}>10 tỷ đ</option>
            </select>
          </div>
          <div>
            <span className="field-label">Chiều giao dịch tái cơ cấu</span>
            <div className="radio-group">
              <button
                type="button"
                className={`radio-pill sell ${portSide === -1 ? 'active' : ''}`}
                onClick={() => setPortSide(-1)}
              >
                THOÁT BÁN
              </button>
              <button
                type="button"
                className={`radio-pill buy ${portSide === 1 ? 'active' : ''}`}
                onClick={() => setPortSide(1)}
              >
                GIẢI NGÂN MUA
              </button>
            </div>
          </div>
          <div>
            <span className="field-label">Tỷ trọng nhanh</span>
            <div className="tv-seg-group">
              <button type="button" className="tv-seg-btn" onClick={() => applyPortPreset('equal')}>
                Chia đều
              </button>
              <button type="button" className="tv-seg-btn" onClick={() => applyPortPreset('large_heavy')}>
                Ưu tiên VN30
              </button>
              <button type="button" className="tv-seg-btn" onClick={() => applyPortPreset('thin_heavy')}>
                Nặng Midcap
              </button>
            </div>
          </div>
        </div>

        <div className="portfolio-weights-grid">
          {symbols.map((s) => (
            <div key={s} className="portfolio-weight-chip">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <strong className="mono" style={{ color: '#f0f3fa' }}>{s}</strong>
                <span className="mono" style={{ color: '#38bdf8' }}>{Number(portWeights[s] ?? 0).toFixed(0)}%</span>
              </div>
              <input
                type="range"
                className="range-slider"
                min={0}
                max={60}
                step={5}
                value={Number(portWeights[s] ?? 0)}
                onChange={(e) =>
                  setPortWeights((prev) => ({ ...prev, [s]: Number(e.target.value) }))
                }
              />
            </div>
          ))}
        </div>

        {portStress && (
          <div style={{ marginTop: 12 }}>
            <div className="metric-grid">
              <div className="metric-card" data-neon="bull">
                <div className="m-label">LHS danh mục (gia quyền)</div>
                <div className="m-val">
                  {portStress.weightedLhs != null ? `${Number(portStress.weightedLhs).toFixed(1)}/100` : '—'}
                </div>
              </div>
              <div className="metric-card">
                <div className="m-label">Phủ sổ bình thường → Stress</div>
                <div className="m-val">
                  {Number(portStress.normalCoveragePct).toFixed(0)}% →{' '}
                  <span style={{ color: '#fbbf24' }}>{Number(portStress.stressedCoveragePct).toFixed(0)}%</span>
                </div>
              </div>
              <div className="metric-card" data-neon="bull">
                <div className="m-label">Tổng chi phí bình thường</div>
                <div className="m-val">{fmtVnd(portStress.normalTotalVnd)} đ</div>
                <div className="m-delta">{Number(portStress.normalTotalBps).toFixed(1)} bps (gồm phí/thuế)</div>
              </div>
              <div className="metric-card" data-neon="bear">
                <div className="m-label">Tổng chi phí Stress (×2 Spread, ½ Depth)</div>
                <div className="m-val" style={{ color: '#f87171' }}>{fmtVnd(portStress.stressedTotalVnd)} đ</div>
                <div className="m-delta">
                  +{fmtVnd(portStress.stressDeltaVnd)} đ ({Number(portStress.stressedTotalBps).toFixed(1)} bps)
                </div>
              </div>
            </div>

            {portStress.concentrationWarning && (
              <div className="callout warning" style={{ marginTop: 10 }}>
                <span>{portStress.concentrationWarning}</span>
              </div>
            )}

            <div className="table-wrap" style={{ marginTop: 10 }}>
              <table className="neo-table compact">
                <thead>
                  <tr>
                    <th>Mã</th>
                    <th>Nhóm</th>
                    <th className="num">Tỷ trọng</th>
                    <th className="num">Phân bổ (VND)</th>
                    <th className="num">Phủ sổ BT → Stress</th>
                    <th className="num">Chi phí BT (bps)</th>
                    <th className="num">Chi phí Stress (bps)</th>
                    <th className="num">Đóng góp rủi ro Stress</th>
                  </tr>
                </thead>
                <tbody>
                  {(portStress.rows || []).map((r: any) => (
                    <tr key={r.symbol}>
                      <td className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>{r.symbol}</td>
                      <td>{r.group === 'thin' ? 'Midcap mỏng' : 'VN30 lớn'}</td>
                      <td className="num">{Number(r.weightPct).toFixed(1)}%</td>
                      <td className="num">{fmtVnd(r.allocVnd)}</td>
                      <td className="num">
                        {Number(r.normalCoveragePct).toFixed(0)}% → {Number(r.stressedCoveragePct).toFixed(0)}%
                      </td>
                      <td className="num">{fmtNum(r.normalTotalBps, 2)}</td>
                      <td className="num" style={{ color: '#f87171', fontWeight: 700 }}>
                        {fmtNum(r.stressedTotalBps, 2)}
                      </td>
                      <td className="num">{Number(r.stressedCostSharePct).toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <div className="small-caption" style={{ margin: 0, maxWidth: 740 }}>
                {portStress.disclaimer}
              </div>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  downloadCsv(
                    `neoscope_portfolio_stress_${session}.csv`,
                    ['symbol', 'group', 'weight_pct', 'alloc_vnd', 'normal_cov_pct', 'stress_cov_pct', 'normal_total_bps', 'stress_total_bps', 'stress_cost_vnd', 'stress_share_pct'],
                    (portStress.rows || []).map((r: any) => [
                      r.symbol,
                      r.group,
                      r.weightPct.toFixed(2),
                      Math.round(r.allocVnd),
                      r.normalCoveragePct.toFixed(1),
                      r.stressedCoveragePct.toFixed(1),
                      r.normalTotalBps ?? '',
                      r.stressedTotalBps ?? '',
                      r.stressedCostVnd ?? '',
                      r.stressedCostSharePct.toFixed(1),
                    ]),
                  )
                }
              >
                <Download size={14} /> Xuất báo cáo Stress (.csv)
              </button>
            </div>
          </div>
        )}
      </div>

      {(() => {
        const wl: any[] = sessionData?.watchlist || [];
        if (!wl.length) return null;
        const bandLabels: Record<RoomRiskBand, { label: string; cls: string }> = {
          CRITICAL: { label: 'Kịch trần (<5%)', cls: 'critical' },
          LOW: { label: 'Sắp đầy (<10%)', cls: 'low' },
          WATCH: { label: 'Theo dõi (<20%)', cls: 'watch' },
          SUFFICIENT: { label: 'Thông thoáng', cls: 'sufficient' },
          NO_DATA: { label: 'Chưa có room', cls: 'nodata' },
        };
        const leaderboardMap = new Map<string, any>(
          ((foreignHistory?.leaderboard || []) as any[]).map((row) => [String(row.symbol), row]),
        );

        const enriched = [...wl]
          .map((w) => {
            const pct =
              w.foreignRemainPct !== null && w.foreignRemainPct !== undefined && Number.isFinite(w.foreignRemainPct)
                ? Number(w.foreignRemainPct)
                : null;
            const lb = leaderboardMap.get(String(w.symbol));
            const remainVal =
              lb?.remainValueVnd ??
              (w.foreignRemainValueVnd != null && Number.isFinite(w.foreignRemainValueVnd)
                ? Number(w.foreignRemainValueVnd)
                : null);
            return {
              ...w,
              remainPctNum: pct,
              remainValueVnd: remainVal,
              band: roomRiskBand(pct),
              roomDelta10sPctPts: lb?.roomDelta10sPctPts ?? null,
              cumNetVnd10s: lb?.cumNetVnd10s ?? null,
              foreignFlowSource: w.foreignFlowSource ?? lb?.flowSource ?? (w.foreignNetVal != null ? 'CONFIRMED' : 'MISSING'),
              foreignNetRawUninferred: Boolean(
                w.foreignNetVal != null && (w.foreignNetRawUninferred || provider === 'SSI'),
              ),
              consecutiveBuyStreak: lb?.consecutiveBuyStreak ?? 0,
              consecutiveSellStreak: lb?.consecutiveSellStreak ?? 0,
            };
          })
          .sort((a, b) => (a.remainPctNum ?? 999) - (b.remainPctNum ?? 999));

        const withRoom = enriched.filter((w) => w.remainPctNum !== null);
        const criticalOrLow = enriched.filter((w) => w.band === 'CRITICAL' || w.band === 'LOW');
        const medRemainPct =
          withRoom.length > 0
            ? [...withRoom].sort((a, b) => a.remainPctNum! - b.remainPctNum!)[Math.floor(withRoom.length / 2)].remainPctNum!
            : null;
        const activeRadarSym = radarSym || selectedSym || enriched[0]?.symbol || '';
        const histSeries: any[] = foreignHistory?.series || [];
        const histSummary = foreignHistory?.summary || null;
        const activeWatch = enriched.find((w) => w.symbol === activeRadarSym) || enriched[0];

        const trajDates = histSeries.map((pt) => String(pt.session).slice(5));
        const trajPcts = histSeries.map((pt) => pt.remainPct);
        const trajNets = histSeries.map((pt) =>
          pt.foreignNetVnd !== null && Number.isFinite(pt.foreignNetVnd) ? pt.foreignNetVnd / 1e9 : null,
        );
        const hasTrajFlow = trajNets.some((v) => v !== null);
        const rightPad = Math.max(trajDates.length - 0.65, 0.5);

        const streakLabel =
          (histSummary?.consecutiveBuyStreak ?? 0) > 0
            ? `+${histSummary.consecutiveBuyStreak}p mua ròng`
            : (histSummary?.consecutiveSellStreak ?? 0) > 0
              ? `-${histSummary.consecutiveSellStreak}p bán ròng`
              : 'Trung tính';

        const streakColor =
          (histSummary?.consecutiveBuyStreak ?? 0) > 0
            ? C_GOOD
            : (histSummary?.consecutiveSellStreak ?? 0) > 0
              ? C_BAD
              : C_TEXT;

        const activeRadarOrSelected = activeRadarSym || '';
        const liveForeignRows =
          liveOverlayEnabled && realtimeSnapshot && activeRadarOrSelected
            ? realtimeSnapshot.ticksBySymbol?.[activeRadarOrSelected] || []
            : [];
        const effectiveForeignTapeRows =
          liveForeignRows.length > 0 ? liveForeignRows : foreignTapeRows;

        return (
          <>
            <ForeignNetFlowPanel
              symbol={activeRadarSym}
              provider={provider}
              tapeRows={effectiveForeignTapeRows}
              tapeLoading={foreignTapeLoading && liveForeignRows.length === 0}
              foreignHistory={foreignHistory}
              historyLoading={foreignHistoryLoading}
              symbols={enriched.map((w) => String(w.symbol))}
              onChangeSymbol={(sym) => setRadarSym(sym)}
            />
            <div className="card-panel neon-dual-glow" id="foreign-room-radar-card">
            <div className="h2h-header-row" style={{ marginBottom: 8 }}>
              <div>
                <div className="narrative-head" style={{ marginBottom: 4 }}>
                  <span className="narrative-badge">Giám sát dư địa khối ngoại 10 phiên</span>
                  <h4 className="narrative-title">
                    Theo dõi Room ngoại &amp; Chuỗi mua/bán ròng ({provider})
                  </h4>
                </div>
                <p className="small-caption" style={{ margin: 0 }}>
                  Theo dõi tỷ lệ room ngoại còn lại kèm giá trị quy đổi VND, biến động 10 phiên gần nhất và phân tầng cảnh báo{' '}
                  <strong>&lt;5% (Cạn room)</strong> · <strong>&lt;10% (Thấp)</strong> · <strong>&lt;20% (Theo dõi)</strong>.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className={`probe-cred-pill ${withRoom.length > 0 ? 'ok' : 'miss'}`}>
                  Room: {withRoom.length > 0 ? 'Xác nhận' : 'Thiếu'}
                </span>
                {(() => {
                  const hasConfirmedTraj =
                    histSeries.some((pt) => pt.flowSource === 'CONFIRMED') ||
                    enriched.some((w) => w.foreignFlowSource === 'CONFIRMED');
                  const hasAnyFlow = hasTrajFlow || enriched.some((w) => w.foreignNetVal != null);
                  const isRawSsi = Boolean(sessionData?.foreignNetMeta?.rawUninferred || provider === 'SSI');
                  const flowBadgeCls = !hasAnyFlow
                    ? 'miss'
                    : isRawSsi
                      ? 'warn'
                      : hasConfirmedTraj
                        ? 'ok'
                        : 'warn';
                  const flowBadgeText = !hasAnyFlow
                    ? 'Flow: Thiếu'
                    : isRawSsi
                      ? 'Flow: Thô · Chưa suy diễn'
                      : hasConfirmedTraj
                        ? 'Flow: Buy−Sell'
                        : 'Flow: ΔRoom×Mid';
                  return <span className={`probe-cred-pill ${flowBadgeCls}`}>{flowBadgeText}</span>;
                })()}
                <label className="small-caption" htmlFor="foreign-radar-sym-select" style={{ margin: 0 }}>
                  Quỹ đạo 10p:
                </label>
                <select
                  id="foreign-radar-sym-select"
                  className="neo-select"
                  value={activeRadarSym}
                  onChange={(e) => setRadarSym(e.target.value)}
                  style={{ width: 110 }}
                >
                  {enriched.map((w) => (
                    <option key={w.symbol} value={w.symbol}>
                      {w.symbol}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="callout info" style={{ marginBottom: 12 }}>
              <Activity size={16} style={{ flexShrink: 0 }} />
              <span>
                Đang ở chế độ <strong>{provider}</strong>:{' '}
                {provider === 'SSI'
                  ? 'đã mở khóa hiển thị minh bạch giá trị foreignNetVal kèm cờ Dữ liệu thô · chưa suy diễn semantics (RAW_UNINFERRED), đối chiếu cùng % room còn lại trên tối đa 10 phiên.'
                  : 'đồng bộ cả quỹ đạo % room còn lại và d_f_net_val (từ trường ngoại trực tiếp hoặc suy diễn chuẩn −Δf_remain × Mid kèm chuỗi mua/bán ròng liên tiếp) trên tối đa 10 phiên.'}
              </span>
            </div>

            <div className="metric-grid" style={{ marginBottom: 12 }}>
              <div className="metric-card">
                <div className="m-label">Room còn lại ({activeRadarSym})</div>
                <div className="m-val">
                  {fmtShares(activeWatch?.foreignRemain ?? histSummary?.latestRemainShares)}
                </div>
                <div className="m-delta">
                  Sức chứa:{' '}
                  {activeWatch?.remainValueVnd != null
                    ? `${fmtVnd(activeWatch.remainValueVnd)} đ`
                    : histSummary?.latestRemainValueVnd != null
                      ? `${fmtVnd(histSummary.latestRemainValueVnd)} đ`
                      : '—'}
                </div>
              </div>
              <div
                className="metric-card"
                data-neon={
                  histSummary?.avgDailyRoomDecayPctPts == null
                    ? undefined
                    : histSummary.avgDailyRoomDecayPctPts > 0.2
                      ? 'bear'
                      : 'bull'
                }
              >
                <div className="m-label">Tốc độ dùng Room ({foreignHistory?.sessionsEvaluated || 10}p)</div>
                <div
                  className="m-val"
                  style={{
                    color:
                      histSummary?.avgDailyRoomDecayPctPts == null
                        ? C_TEXT
                        : histSummary.avgDailyRoomDecayPctPts > 0.2
                          ? C_BAD
                          : C_GOOD,
                  }}
                >
                  {histSummary?.avgDailyRoomDecayPctPts != null
                    ? `${histSummary.avgDailyRoomDecayPctPts >= 0 ? '−' : '+'}${Math.abs(histSummary.avgDailyRoomDecayPctPts).toFixed(2)} đpt/p`
                    : '—'}
                </div>
                <div className="m-delta">
                  {histSummary?.estSessionsToCritical5Pct != null
                    ? `Chạm 5%: ~${histSummary.estSessionsToCritical5Pct.toFixed(1)}p · 0%: ~${histSummary.estSessionsToZero?.toFixed(1) ?? '—'}p`
                    : `Δ ${foreignHistory?.sessionsEvaluated || 10}p: ${histSummary?.roomDelta10sPctPts != null ? `${histSummary.roomDelta10sPctPts >= 0 ? '+' : ''}${histSummary.roomDelta10sPctPts.toFixed(2)} đpt` : '—'}`}
                </div>
              </div>
              <div
                className="metric-card"
                data-neon={
                  (histSummary?.consecutiveBuyStreak ?? 0) > 0
                    ? 'bull'
                    : (histSummary?.consecutiveSellStreak ?? 0) > 0
                      ? 'bear'
                      : undefined
                }
              >
                <div className="m-label">MA10 Ròng &amp; Chuỗi ({activeRadarSym})</div>
                <div className="m-val" style={{ fontSize: 15.5, color: streakColor }}>
                  {histSummary?.netFlowMa10Vnd != null
                    ? `${histSummary.netFlowMa10Vnd >= 0 ? '+' : ''}${fmtVnd(histSummary.netFlowMa10Vnd)} đ`
                    : streakLabel}
                </div>
                <div className="m-delta">
                  {histSummary?.cumNetVnd10s != null
                    ? `${streakLabel} · Tổng 10p: ${histSummary.cumNetVnd10s >= 0 ? '+' : ''}${fmtVnd(histSummary.cumNetVnd10s)} đ`
                    : 'Chưa có flow'}
                </div>
              </div>
              <div className="metric-card" data-neon={criticalOrLow.length > 0 ? 'bear' : 'bull'}>
                <div className="m-label">Mã cảnh báo cạn room (&lt;10%)</div>
                <div className="m-val" style={{ color: criticalOrLow.length > 0 ? '#fbbf24' : '#34d399' }}>
                  {criticalOrLow.length}
                </div>
                <div className="m-delta">
                  Trung vị rổ: {medRemainPct !== null ? `${medRemainPct.toFixed(1)}%` : '—'} ·{' '}
                  {criticalOrLow.length > 0
                    ? criticalOrLow.map((x) => x.symbol).join(', ')
                    : 'Ổn định'}
                </div>
              </div>
            </div>

            {foreignHistoryErr && (
              <div className="callout error" style={{ marginBottom: 10 }}>
                {foreignHistoryErr}
              </div>
            )}

            <div className="split-2" style={{ marginBottom: 12 }}>
              <div>
                {withRoom.length > 0 && (
                  <PlotlyChart
                    data={[
                      {
                        type: 'bar',
                        x: withRoom.map((w) => w.symbol),
                        y: withRoom.map((w) => w.remainPctNum),
                        name: '% Room ngoại còn lại',
                        marker: {
                          color: withRoom.map((w) =>
                            w.band === 'CRITICAL'
                              ? C_BAD
                              : w.band === 'LOW'
                                ? '#fbbf24'
                                : w.band === 'WATCH'
                                  ? '#38bdf8'
                                  : C_GOOD,
                          ),
                        },
                        hovertemplate: '%{x}: %{y:.2f}% room còn lại<extra></extra>',
                      },
                    ]}
                    height={255}
                    title="Tỷ lệ % Room ngoại còn lại theo mã (Ngưỡng 5% / 10% / 20%)"
                    layout={{
                      yaxis: { title: '% Room còn lại', rangemode: 'tozero' },
                      shapes: [
                        { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 5, y1: 5, line: { color: C_BAD, width: 1.2, dash: 'dash' } },
                        { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 10, y1: 10, line: { color: '#fbbf24', width: 1.2, dash: 'dot' } },
                        { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 20, y1: 20, line: { color: '#38bdf8', width: 1.1, dash: 'dot' } },
                      ],
                      margin: { l: 48, r: 22, t: 54, b: 38 },
                    }}
                    alt="Biểu đồ cột phần trăm room ngoại còn lại của từng cổ phiếu kèm ngưỡng cảnh báo 5%, 10% và 20%."
                  />
                )}
              </div>
              <div style={{ position: 'relative' }}>
                {foreignHistoryLoading && !histSeries.length ? (
                  <div className="skeleton-bar" aria-label="Đang tải quỹ đạo room ngoại 10 phiên" style={{ height: 255 }} />
                ) : histSeries.length > 0 && trajPcts.some((v) => v !== null) ? (
                  <PlotlyChart
                    data={[
                      ...(hasTrajFlow
                        ? [
                            {
                              type: 'bar',
                              x: trajDates,
                              y: trajNets,
                              name: 'Mua/bán ròng (tỷ đ)',
                              marker: {
                                color: trajNets.map((v) =>
                                  (v ?? 0) >= 0 ? 'rgba(52, 211, 153, 0.34)' : 'rgba(248, 113, 113, 0.34)',
                                ),
                              },
                              yaxis: 'y2',
                              hovertemplate: '%{x}: %{y:+.2f} tỷ đ<extra></extra>',
                            },
                            {
                              type: 'scatter',
                              mode: 'lines',
                              x: trajDates,
                              y: histSeries.map((pt) =>
                                pt.netFlowMa10Vnd !== null && Number.isFinite(pt.netFlowMa10Vnd)
                                  ? pt.netFlowMa10Vnd / 1e9
                                  : null,
                              ),
                              name: 'MA10 ròng (tỷ đ)',
                              line: { color: '#fbbf24', width: 2, dash: 'dot' },
                              yaxis: 'y2',
                              hovertemplate: '%{x} MA10: %{y:+.2f} tỷ đ<extra></extra>',
                            },
                          ]
                        : []),
                      {
                        type: 'scatter',
                        mode: 'lines+markers',
                        x: trajDates,
                        y: trajPcts,
                        name: '% Room còn lại',
                        fill: 'tozeroy',
                        fillcolor: 'rgba(56, 189, 248, 0.14)',
                        line: { color: '#38bdf8', width: 2.3 },
                        marker: { size: 6, color: '#38bdf8' },
                        hovertemplate: '%{x}: %{y:.2f}% room còn lại<extra></extra>',
                      },
                    ]}
                    height={255}
                    title={`Quỹ đạo % Room ngoại & MA10 ${histSeries.length} phiên · ${activeRadarSym}`}
                    layout={{
                      xaxis: { type: 'category', range: [-0.35, rightPad] },
                      yaxis: { title: '% Room còn lại', range: [0, 108] },
                      ...(hasTrajFlow
                        ? {
                            yaxis2: {
                              title: 'Ròng (tỷ đ)',
                              overlaying: 'y',
                              side: 'right',
                              showgrid: false,
                              zeroline: true,
                              zerolinecolor: C_GRID,
                            },
                          }
                        : {}),
                      legend: { orientation: 'h', y: 1.18, x: 0 },
                      shapes: [
                        { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 5, y1: 5, line: { color: C_BAD, width: 1.1, dash: 'dash' } },
                        { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 10, y1: 10, line: { color: '#fbbf24', width: 1.1, dash: 'dot' } },
                      ],
                      margin: { l: 48, r: 58, t: 74, b: 38 },
                    }}
                    alt={`Biểu đồ quỹ đạo phần trăm room ngoại của ${activeRadarSym} qua ${histSeries.length} phiên gần nhất.`}
                  />
                ) : (
                  <div className="callout info" style={{ height: 255, alignItems: 'center' }}>
                    <span>Chưa có chuỗi dữ liệu room ngoại nhiều phiên cho mã {activeRadarSym}.</span>
                  </div>
                )}
              </div>
            </div>

            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table className="neo-table compact">
                <thead>
                  <tr>
                    <th>Mã</th>
                    <th>Nhóm</th>
                    <th className="num">Room còn / Tổng</th>
                    <th className="num">Sức chứa (VND)</th>
                    <th className="num">% Còn lại</th>
                    <th className="num">Δ 10p</th>
                    <th>Cảnh báo</th>
                    <th className="num">Chuỗi NN</th>
                    <th className="num">Ròng phiên</th>
                  </tr>
                </thead>
                <tbody>
                  {enriched.map((w) => {
                    const b = bandLabels[w.band as RoomRiskBand];
                    const isFocused = w.symbol === activeRadarSym;
                    const rowStreak =
                      w.consecutiveBuyStreak > 0
                        ? `+${w.consecutiveBuyStreak}p mua`
                        : w.consecutiveSellStreak > 0
                          ? `-${w.consecutiveSellStreak}p bán`
                          : '—';
                    return (
                      <tr key={w.symbol} style={isFocused ? { background: 'rgba(56, 189, 248, 0.08)' } : undefined}>
                        <td>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '2px 8px', fontSize: 12, fontWeight: 700 }}
                            onClick={() => setRadarSym(w.symbol)}
                            aria-label={`Xem quỹ đạo room ngoại 10 phiên của ${w.symbol}`}
                          >
                            {w.symbol}
                          </button>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{w.group === 'thin' ? 'Midcap' : 'VN30'}</td>
                        <td className="num" style={{ whiteSpace: 'nowrap' }}>
                          {fmtShares(w.foreignRemain)}{' '}
                          <span style={{ color: C_MUTED, fontSize: 11 }}>/ {fmtShares(w.foreignRoom)}</span>
                        </td>
                        <td className="num" style={{ whiteSpace: 'nowrap' }}>
                          {w.remainValueVnd != null && Number.isFinite(w.remainValueVnd)
                            ? `${fmtVnd(w.remainValueVnd)} đ`
                            : '—'}
                        </td>
                        <td className="num">
                          {w.remainPctNum !== null ? `${w.remainPctNum.toFixed(2)}%` : '—'}
                        </td>
                        <td
                          className="num"
                          style={{
                            whiteSpace: 'nowrap',
                            color:
                              w.roomDelta10sPctPts == null
                                ? C_MUTED
                                : w.roomDelta10sPctPts >= 0
                                  ? C_GOOD
                                  : C_BAD,
                          }}
                        >
                          {w.roomDelta10sPctPts != null
                            ? `${w.roomDelta10sPctPts >= 0 ? '+' : ''}${w.roomDelta10sPctPts.toFixed(2)} đpt`
                            : '—'}
                        </td>
                        <td>
                          <span className={`room-risk-pill ${b.cls}`}>{b.label}</span>
                        </td>
                        <td
                          className="num"
                          style={{
                            whiteSpace: 'nowrap',
                            color:
                              w.consecutiveBuyStreak > 0
                                ? C_GOOD
                                : w.consecutiveSellStreak > 0
                                  ? C_BAD
                                  : C_MUTED,
                            fontWeight: w.consecutiveBuyStreak > 0 || w.consecutiveSellStreak > 0 ? 700 : 400,
                          }}
                        >
                          {rowStreak}
                        </td>
                        <td className="num" style={{ whiteSpace: 'nowrap' }}>
                          {w.foreignNetVal != null && Number.isFinite(w.foreignNetVal) ? (
                            <>
                              <span>{`${w.foreignNetVal >= 0 ? '+' : ''}${fmtVnd(w.foreignNetVal)} đ`}</span>
                              <span
                                style={{
                                  marginLeft: 6,
                                  fontSize: 10,
                                  color: w.foreignNetRawUninferred || w.foreignFlowSource === 'DERIVED_ROOM' ? '#fbbf24' : '#34d399',
                                  opacity: 0.92,
                                }}
                                title={
                                  w.foreignNetRawUninferred
                                    ? 'Dữ liệu thô SSI chưa qua suy diễn semantics mua/bán'
                                    : w.foreignFlowSource === 'DERIVED_ROOM'
                                      ? 'Nội suy từ biến động room (−Δf_remain × Mid)'
                                      : 'Xác nhận từ cặp counter Buy−Sell'
                                }
                              >
                                {w.foreignNetRawUninferred
                                  ? 'Thô · Chưa suy diễn'
                                  : w.foreignFlowSource === 'DERIVED_ROOM'
                                    ? 'ΔRoom'
                                    : 'Buy−Sell'}
                              </span>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          </>
        );
      })()}
    </div>
  );
};
