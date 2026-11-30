import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Flame, Grid, LayoutGrid } from 'lucide-react';
import { PlotlyChart } from './PlotlyChart';
import { C_BAD, C_GOOD, C_LARGE, C_THIN, fmtNum } from '../lib/format';
import {
  buildOverviewHeatmapMatrix,
  buildWatchlistHeatmapCells,
  type HeatmapBarInput,
  type HeatmapWatchlistInput,
  type OverviewHeatmapMetric,
  type WatchlistHeatmapCell,
} from '../lib/overviewHeatmap';

interface WatchlistHeatmapProps {
  symbols: string[];
  watchlist: HeatmapWatchlistInput[];
  barsLhs: HeatmapBarInput[];
  loading?: boolean;
  activeSymbol?: string;
  onSelectSymbol?: (symbol: string) => void;
}

type HeatmapViewMode = 'tiles' | 'matrix';

const METRIC_OPTIONS: { id: OverviewHeatmapMetric; label: string }[] = [
  { id: 'flow', label: 'Mật độ dòng tiền' },
  { id: 'intensity', label: 'Cường độ giao dịch' },
  { id: 'anomaly', label: 'Bất thường thanh khoản' },
];

function getTileVisualStyle(
  cell: WatchlistHeatmapCell,
  metric: OverviewHeatmapMetric,
): {
  bg: string;
  border: string;
  glow: string;
  accentBar: string;
  barColor: string;
  barPct: number;
  tone: 'bull' | 'bear' | 'neutral';
  tierLabel: string;
} {
  if (metric === 'flow') {
    const ratio = Math.max(-100, Math.min(100, cell.flowRatioPct));
    const barPct = Math.min(100, Math.max(12, cell.turnoverSharePct * 2.6));
    if (ratio >= 24) {
      return {
        bg: 'linear-gradient(155deg, rgba(6, 95, 70, 0.94) 0%, rgba(16, 185, 129, 0.36) 46%, rgba(7, 11, 20, 0.97) 100%)',
        border: cell.isAnomalous ? 'rgba(251, 191, 36, 0.85)' : 'rgba(52, 211, 153, 0.72)',
        glow: '0 10px 26px -10px rgba(52, 211, 153, 0.45)',
        accentBar: 'linear-gradient(90deg, #059669, #34d399, #a7f3d0)',
        barColor: '#34d399',
        barPct,
        tone: 'bull',
        tierLabel: 'Tầng 1 · Hút dòng tiền mạnh',
      };
    }
    if (ratio >= 6) {
      return {
        bg: 'linear-gradient(155deg, rgba(6, 78, 59, 0.88) 0%, rgba(5, 150, 105, 0.28) 48%, rgba(7, 11, 20, 0.97) 100%)',
        border: cell.isAnomalous ? 'rgba(251, 191, 36, 0.8)' : 'rgba(52, 211, 153, 0.52)',
        glow: '0 8px 22px -10px rgba(52, 211, 153, 0.34)',
        accentBar: 'linear-gradient(90deg, #047857, #34d399)',
        barColor: C_GOOD,
        barPct,
        tone: 'bull',
        tierLabel: 'Tầng 2 · Dòng tiền dương',
      };
    }
    if (ratio <= -22) {
      return {
        bg: 'linear-gradient(155deg, rgba(127, 29, 29, 0.95) 0%, rgba(239, 68, 68, 0.38) 46%, rgba(7, 11, 20, 0.97) 100%)',
        border: cell.isAnomalous ? 'rgba(251, 191, 36, 0.85)' : 'rgba(248, 113, 113, 0.76)',
        glow: '0 10px 26px -10px rgba(248, 113, 113, 0.46)',
        accentBar: 'linear-gradient(90deg, #dc2626, #f87171, #fecaca)',
        barColor: '#f87171',
        barPct,
        tone: 'bear',
        tierLabel: 'Tầng 5 · Áp lực bán mạnh',
      };
    }
    if (ratio <= -6) {
      return {
        bg: 'linear-gradient(155deg, rgba(110, 26, 32, 0.88) 0%, rgba(220, 38, 38, 0.28) 48%, rgba(7, 11, 20, 0.97) 100%)',
        border: cell.isAnomalous ? 'rgba(251, 191, 36, 0.8)' : 'rgba(248, 113, 113, 0.54)',
        glow: '0 8px 22px -10px rgba(248, 113, 113, 0.34)',
        accentBar: 'linear-gradient(90deg, #b91c1c, #f87171)',
        barColor: C_BAD,
        barPct,
        tone: 'bear',
        tierLabel: 'Tầng 4 · Rút ròng nhẹ',
      };
    }
    return {
      bg: 'linear-gradient(155deg, rgba(12, 74, 110, 0.84) 0%, rgba(2, 132, 199, 0.24) 48%, rgba(7, 11, 20, 0.97) 100%)',
      border: cell.isAnomalous ? 'rgba(251, 191, 36, 0.76)' : 'rgba(56, 189, 248, 0.42)',
      glow: '0 8px 20px -12px rgba(56, 189, 248, 0.32)',
      accentBar: 'linear-gradient(90deg, #0369a1, #38bdf8)',
      barColor: C_LARGE,
      barPct,
      tone: 'neutral',
      tierLabel: 'Tầng 3 · Cân bằng cung cầu',
    };
  }

  if (metric === 'intensity') {
    const r = cell.intensityRatio;
    const barPct = Math.min(100, Math.max(12, (r / 3.2) * 100));
    if (r >= 2.4) {
      return {
        bg: 'linear-gradient(155deg, rgba(153, 27, 27, 0.94) 0%, rgba(248, 113, 113, 0.38) 46%, rgba(7, 11, 20, 0.97) 100%)',
        border: 'rgba(248, 113, 113, 0.78)',
        glow: '0 10px 26px -10px rgba(248, 113, 113, 0.46)',
        accentBar: 'linear-gradient(90deg, #ea580c, #f87171)',
        barColor: C_BAD,
        barPct,
        tone: 'bear',
        tierLabel: 'Đột biến cực đại (≥2.4×)',
      };
    }
    if (r >= 1.8) {
      return {
        bg: 'linear-gradient(155deg, rgba(146, 64, 14, 0.92) 0%, rgba(245, 158, 11, 0.34) 46%, rgba(7, 11, 20, 0.97) 100%)',
        border: 'rgba(251, 191, 36, 0.72)',
        glow: '0 10px 24px -10px rgba(251, 191, 36, 0.38)',
        accentBar: 'linear-gradient(90deg, #d97706, #fbbf24)',
        barColor: C_THIN,
        barPct,
        tone: 'bear',
        tierLabel: 'Cường độ cao (1.8–2.4×)',
      };
    }
    if (r >= 1.3) {
      return {
        bg: 'linear-gradient(155deg, rgba(6, 95, 70, 0.9) 0%, rgba(52, 211, 153, 0.32) 48%, rgba(7, 11, 20, 0.97) 100%)',
        border: 'rgba(52, 211, 153, 0.62)',
        glow: '0 8px 22px -10px rgba(52, 211, 153, 0.36)',
        accentBar: 'linear-gradient(90deg, #059669, #34d399)',
        barColor: C_GOOD,
        barPct,
        tone: 'bull',
        tierLabel: 'Sôi động khỏe (1.3–1.8×)',
      };
    }
    return {
      bg: 'linear-gradient(155deg, rgba(15, 42, 74, 0.85) 0%, rgba(30, 64, 115, 0.25) 50%, rgba(7, 11, 20, 0.97) 100%)',
      border: 'rgba(56, 189, 248, 0.32)',
      glow: '0 6px 18px -12px rgba(56, 189, 248, 0.24)',
      accentBar: 'linear-gradient(90deg, #0284c7, #38bdf8)',
      barColor: '#38bdf8',
      barPct,
      tone: 'neutral',
      tierLabel: 'Nhịp ổn định (<1.3×)',
    };
  }

  // anomaly metric
  const sc = cell.anomalyScore;
  const barPct = Math.min(100, Math.max(10, sc));
  if (sc >= 65 || cell.rareAlertCount >= 2) {
    return {
      bg: 'linear-gradient(155deg, rgba(127, 29, 29, 0.95) 0%, rgba(248, 113, 113, 0.4) 46%, rgba(7, 11, 20, 0.97) 100%)',
      border: 'rgba(248, 113, 113, 0.8)',
      glow: '0 10px 26px -10px rgba(248, 113, 113, 0.48)',
      accentBar: 'linear-gradient(90deg, #dc2626, #f87171)',
      barColor: C_BAD,
      barPct,
      tone: 'bear',
      tierLabel: 'Cảnh báo thanh khoản cao',
    };
  }
  if (sc >= 40 || cell.isAnomalous) {
    return {
      bg: 'linear-gradient(155deg, rgba(146, 64, 14, 0.9) 0%, rgba(251, 191, 36, 0.32) 48%, rgba(7, 11, 20, 0.97) 100%)',
      border: 'rgba(251, 191, 36, 0.72)',
      glow: '0 10px 24px -10px rgba(251, 191, 36, 0.38)',
      accentBar: 'linear-gradient(90deg, #d97706, #fbbf24)',
      barColor: C_THIN,
      barPct,
      tone: 'bear',
      tierLabel: 'Biến động cần lưu ý',
    };
  }
  if (sc >= 20) {
    return {
      bg: 'linear-gradient(155deg, rgba(12, 74, 110, 0.85) 0%, rgba(56, 189, 248, 0.26) 48%, rgba(7, 11, 20, 0.97) 100%)',
      border: 'rgba(56, 189, 248, 0.5)',
      glow: '0 8px 20px -10px rgba(56, 189, 248, 0.3)',
      accentBar: 'linear-gradient(90deg, #0284c7, #38bdf8)',
      barColor: '#38bdf8',
      barPct,
      tone: 'neutral',
      tierLabel: 'Dao động nhẹ',
    };
  }
  return {
    bg: 'linear-gradient(155deg, rgba(6, 78, 59, 0.9) 0%, rgba(52, 211, 153, 0.3) 48%, rgba(7, 11, 20, 0.97) 100%)',
    border: 'rgba(52, 211, 153, 0.52)',
    glow: '0 8px 20px -10px rgba(52, 211, 153, 0.32)',
    accentBar: 'linear-gradient(90deg, #059669, #34d399)',
    barColor: C_GOOD,
    barPct,
    tone: 'bull',
    tierLabel: 'Thanh khoản lành mạnh',
  };
}

interface TooltipState {
  cell: WatchlistHeatmapCell;
  tone: 'bull' | 'bear' | 'neutral';
  tierLabel: string;
  x: number;
  y: number;
}

export const WatchlistHeatmap: React.FC<WatchlistHeatmapProps> = ({
  symbols,
  watchlist,
  barsLhs,
  loading = false,
  activeSymbol,
  onSelectSymbol,
}) => {
  const [metric, setMetric] = useState<OverviewHeatmapMetric>('flow');
  const [viewMode, setViewMode] = useState<HeatmapViewMode>('tiles');
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const cells = useMemo(
    () =>
      buildWatchlistHeatmapCells({
        symbols,
        watchlist,
        barsLhs,
        sortBy: metric,
      }),
    [symbols, watchlist, barsLhs, metric],
  );

  const summaryStats = useMemo(() => {
    if (!cells.length) return null;
    const totalTurnover = cells.reduce((acc, c) => acc + c.turnoverB, 0);
    const topFlow = [...cells].sort((a, b) => Math.abs(b.signedFlowB) - Math.abs(a.signedFlowB))[0];
    const peakIntensity = [...cells].sort((a, b) => b.intensityRatio - a.intensityRatio)[0];
    return {
      totalTurnover,
      topFlow,
      peakIntensity,
    };
  }, [cells]);

  const anomalousCells = useMemo(
    () => cells.filter((c) => c.isAnomalous).sort((a, b) => b.anomalyScore - a.anomalyScore),
    [cells],
  );

  const matrix = useMemo(
    () =>
      buildOverviewHeatmapMatrix({
        symbols: cells.map((c) => c.symbol),
        barsLhs,
        metric,
        watchlist,
      }),
    [cells, barsLhs, metric, watchlist],
  );

  const matrixTraceData = useMemo(() => {
    if (!matrix.xLabels.length || !matrix.ySymbols.length) return [];
    const colorscale =
      metric === 'flow'
        ? [
            [0, '#070b14'],
            [0.24, '#0c4a6e'],
            [0.54, '#059669'],
            [0.82, '#34d399'],
            [1, '#a7f3d0'],
          ]
        : metric === 'intensity'
          ? [
              [0, '#070b14'],
              [0.3, '#065f46'],
              [0.6, '#34d399'],
              [0.82, '#fbbf24'],
              [1, '#f87171'],
            ]
          : [
              [0, '#064e3b'],
              [0.35, '#0c4a6e'],
              [0.64, '#d97706'],
              [0.85, '#dc2626'],
              [1, '#f87171'],
            ];

    const displayText = matrix.z.map((row) =>
      row.map((val) => {
        if (val === null || val === undefined || !Number.isFinite(val)) return '';
        if (metric === 'intensity') return `${val.toFixed(1)}×`;
        if (metric === 'anomaly') return `${Math.round(val)}`;
        return val >= 1 ? val.toFixed(1) : val.toFixed(2);
      }),
    );

    return [
      {
        type: 'heatmap',
        x: matrix.xLabels,
        y: matrix.ySymbols,
        z: matrix.z,
        text: displayText,
        texttemplate: '%{text}',
        textfont: {
          family: 'JetBrains Mono, monospace',
          size: 10,
          color: '#f8fafc',
        },
        customdata: matrix.customText,
        hovertemplate: '%{customdata}<extra></extra>',
        colorscale,
        zmin: metric === 'intensity' || metric === 'anomaly' ? 0.5 : undefined,
        xgap: 3,
        ygap: 3,
        hoverongaps: false,
        colorbar: {
          title: { text: matrix.unit, font: { size: 11, color: '#94a3b8' } },
          tickfont: { size: 10, color: '#94a3b8' },
          thickness: 12,
          outlinewidth: 0,
        },
      },
    ];
  }, [matrix, metric]);

  const placeTooltip = (
    el: HTMLElement,
    cell: WatchlistHeatmapCell,
    tone: 'bull' | 'bear' | 'neutral',
    tierLabel: string,
    clientX?: number,
    clientY?: number,
  ) => {
    const rect = el.getBoundingClientRect();
    const tipW = 296;
    const tipH = 264;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const anchorX = clientX ?? rect.right;
    const anchorY = clientY ?? rect.top;
    const x =
      anchorX + 16 + tipW <= vw - 12
        ? Math.max(12, anchorX + 16)
        : Math.max(12, anchorX - tipW - 16);
    const y =
      anchorY + 14 + tipH <= vh - 12
        ? Math.max(12, anchorY + 14)
        : Math.max(12, anchorY - tipH - 12);
    setTooltip({ cell, tone, tierLabel, x, y });
  };

  const hasSessionPayload = watchlist.length > 0 || barsLhs.length > 0;

  if (!symbols.length && !hasSessionPayload) return null;

  if (loading && !hasSessionPayload) {
    return (
      <section
        id="overview-liquidity-heatmap"
        className="card-panel heatmap-section heatmap-neon-shell"
        aria-label="Đang nạp Bản đồ nhiệt dòng tiền"
      >
        <div className="heatmap-header-row">
          <div>
            <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Flame size={15} color="#34d399" />
              Bản đồ nhiệt mật độ cao · Dòng tiền &amp; Thanh khoản
            </h3>
            <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
              Đang tổng hợp phân tầng thanh khoản và tác động trượt giá theo phiên…
            </div>
          </div>
        </div>
        <div className="skeleton-bar" style={{ height: 140 }} />
      </section>
    );
  }

  if (!hasSessionPayload || !cells.length) return null;

  return (
    <section
      id="overview-liquidity-heatmap"
      className="card-panel heatmap-section heatmap-neon-shell"
      aria-label="Bản đồ nhiệt mật độ dòng tiền và cường độ giao dịch"
    >
      <div className="heatmap-header-row">
        <div>
          <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Flame size={15} color="#34d399" />
            Bản đồ nhiệt mật độ cao · Dòng tiền &amp; Phân tầng Thanh khoản ({cells.length} mã)
          </h3>
          <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
            Lưới Neon phân tầng theo chiều dòng tiền, % đột biến khối lượng và mức độ tác động thanh khoản — rê chuột lên từng ô để xem chi tiết.
          </div>
        </div>

        <div className="heatmap-controls-wrap">
          <div className="tv-seg-group" role="group" aria-label="Chỉ số bản đồ nhiệt">
            {METRIC_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`tv-seg-btn ${metric === opt.id ? 'active' : ''}`}
                aria-pressed={metric === opt.id}
                onClick={() => setMetric(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="tv-seg-group" role="group" aria-label="Chế độ xem bản đồ nhiệt">
            <button
              type="button"
              className={`tv-seg-btn ${viewMode === 'tiles' ? 'active' : ''}`}
              aria-pressed={viewMode === 'tiles'}
              onClick={() => setViewMode('tiles')}
            >
              <LayoutGrid size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              Lưới Neon
            </button>
            <button
              type="button"
              className={`tv-seg-btn ${viewMode === 'matrix' ? 'active' : ''}`}
              aria-pressed={viewMode === 'matrix'}
              onClick={() => setViewMode('matrix')}
            >
              <Grid size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              Ma trận 15′
            </button>
          </div>
        </div>
      </div>

      {summaryStats && (
        <div className="heatmap-summary-strip">
          <div className="heatmap-summary-pill">
            <span>Tổng giá trị khớp rổ</span>
            <strong className="mono">{summaryStats.totalTurnover.toFixed(1)} tỷ đ</strong>
          </div>
          {summaryStats.topFlow && (
            <div className="heatmap-summary-pill">
              <span>Dòng tiền định hướng mạnh nhất</span>
              <strong
                className="mono"
                style={{ color: summaryStats.topFlow.signedFlowB >= 0 ? '#34d399' : '#f87171' }}
              >
                {summaryStats.topFlow.symbol} ({summaryStats.topFlow.signedFlowB >= 0 ? '+' : ''}
                {summaryStats.topFlow.signedFlowB.toFixed(1)} tỷ)
              </strong>
            </div>
          )}
          {summaryStats.peakIntensity && (
            <div className="heatmap-summary-pill">
              <span>Nhịp sôi động đỉnh</span>
              <strong className="mono" style={{ color: '#34d399' }}>
                {summaryStats.peakIntensity.symbol} ×{summaryStats.peakIntensity.intensityRatio.toFixed(2)}
                {summaryStats.peakIntensity.peakSlot ? ` (${summaryStats.peakIntensity.peakSlot})` : ''}
              </strong>
            </div>
          )}
        </div>
      )}

      {anomalousCells.length > 0 && (
        <div className="heatmap-anomaly-strip" role="region" aria-label="Các mã có biến động thanh khoản bất thường">
          <span className="heatmap-anomaly-label">
            <AlertTriangle size={13} color="#fbbf24" />
            Biến động bất thường ({anomalousCells.length}):
          </span>
          <div className="heatmap-anomaly-chips">
            {anomalousCells.map((c) => (
              <button
                key={c.symbol}
                type="button"
                className={`heatmap-anomaly-chip ${activeSymbol === c.symbol ? 'active' : ''}`}
                onClick={() => onSelectSymbol?.(c.symbol)}
                title={c.anomalyReasons.join(' · ') || 'Biến động thanh khoản bất thường'}
              >
                <strong>{c.symbol}</strong>
                <span>{c.anomalyBadge || `Điểm ${c.anomalyScore}`}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {viewMode === 'tiles' ? (
        <>
          <div className="heatmap-tile-grid">
            {cells.map((c) => {
              const vis = getTileVisualStyle(c, metric);
              const isSelected = activeSymbol === c.symbol;
              const signedStr =
                c.signedFlowB >= 0
                  ? `+${c.signedFlowB.toFixed(1)}`
                  : c.signedFlowB.toFixed(1);
              const primaryPctStr =
                metric === 'flow'
                  ? `${c.flowRatioPct >= 0 ? '+' : ''}${c.flowRatioPct.toFixed(0)}%`
                  : metric === 'intensity'
                    ? `${c.intensityDeltaPct >= 0 ? '+' : ''}${c.intensityDeltaPct.toFixed(0)}%`
                    : `${c.anomalyScore}đ`;
              const pctColor =
                metric === 'flow'
                  ? c.flowRatioPct >= 6
                    ? '#6ee7b7'
                    : c.flowRatioPct <= -6
                      ? '#fca5a5'
                      : '#7dd3fc'
                  : metric === 'intensity'
                    ? c.intensityRatio >= 1.8
                      ? '#fca5a5'
                      : '#6ee7b7'
                    : c.anomalyScore >= 40
                      ? '#fca5a5'
                      : '#6ee7b7';

              return (
                <button
                  key={c.symbol}
                  type="button"
                  className={`heatmap-tile heatmap-tile-3d ${isSelected ? 'selected' : ''} ${c.isAnomalous ? 'anomalous' : ''}`}
                  style={{
                    background: vis.bg,
                    borderColor: isSelected ? '#f8fafc' : vis.border,
                    boxShadow: isSelected
                      ? '0 0 0 1.5px #f8fafc, 0 12px 28px -8px rgba(52, 211, 153, 0.45)'
                      : vis.glow,
                  }}
                  onMouseEnter={(e) => placeTooltip(e.currentTarget, c, vis.tone, vis.tierLabel, e.clientX, e.clientY)}
                  onMouseMove={(e) => placeTooltip(e.currentTarget, c, vis.tone, vis.tierLabel, e.clientX, e.clientY)}
                  onMouseLeave={() => setTooltip(null)}
                  onFocus={(e) => placeTooltip(e.currentTarget, c, vis.tone, vis.tierLabel)}
                  onBlur={() => setTooltip(null)}
                  onClick={() => onSelectSymbol?.(c.symbol)}
                  aria-label={`Mã ${c.symbol}, GTGD ${c.turnoverB.toFixed(1)} tỷ đồng, dòng tiền ${c.flowRatioPct >= 0 ? '+' : ''}${c.flowRatioPct.toFixed(0)}%, tác động trượt giá ${c.estimatedImpactBps !== null ? `${c.estimatedImpactBps.toFixed(1)} bps` : 'chưa có'}`}
                >
                  <span
                    className="heatmap-tile-neon-bar"
                    style={{ background: vis.accentBar }}
                    aria-hidden="true"
                  />

                  <div className="heatmap-tile-top">
                    <div className="heatmap-tile-sym-wrap">
                      <span className="heatmap-tile-sym">{c.symbol}</span>
                      <span className={`heatmap-group-tag ${c.group}`}>
                        {c.group === 'large' ? 'VN30' : 'Mid'}
                      </span>
                    </div>
                    <span className="heatmap-pct-badge" style={{ color: pctColor }}>
                      {primaryPctStr}
                    </span>
                  </div>

                  {metric === 'flow' && (
                    <div className="heatmap-tile-body">
                      <div className="heatmap-main-val">
                        {c.turnoverB.toFixed(1)} <span className="heatmap-unit">tỷ đ</span>
                      </div>
                      <div className="heatmap-sub-grid">
                        <span>
                          Ròng:{' '}
                          <strong
                            style={{
                              color:
                                c.signedFlowB > 0.05
                                  ? '#6ee7b7'
                                  : c.signedFlowB < -0.05
                                    ? '#fca5a5'
                                    : '#e2e8f0',
                            }}
                          >
                            {signedStr} tỷ
                          </strong>
                        </span>
                        <span>
                          Tác động:{' '}
                          <strong>
                            {c.estimatedImpactBps !== null ? `${c.estimatedImpactBps.toFixed(1)}bp` : '—'}
                          </strong>
                        </span>
                      </div>
                    </div>
                  )}

                  {metric === 'intensity' && (
                    <div className="heatmap-tile-body">
                      <div className="heatmap-main-val">
                        ×{c.intensityRatio.toFixed(2)}{' '}
                        <span className="heatmap-unit">
                          {c.peakSlot ? `(${c.peakSlot})` : 'trung vị'}
                        </span>
                      </div>
                      <div className="heatmap-sub-grid">
                        <span>
                          GTGD: <strong>{c.turnoverB.toFixed(1)}t</strong>
                        </span>
                        <span>
                          KL: <strong>{c.cumVolM !== null ? `${c.cumVolM.toFixed(1)}M` : '—'}</strong>
                        </span>
                      </div>
                    </div>
                  )}

                  {metric === 'anomaly' && (
                    <div className="heatmap-tile-body">
                      <div className="heatmap-main-val">
                        {c.anomalyScore} <span className="heatmap-unit">/ 100 điểm</span>
                      </div>
                      <div className="heatmap-sub-grid">
                        <span>
                          Spread: <strong>{c.spreadBps !== null ? `${c.spreadBps.toFixed(1)}bp` : '—'}</strong>
                        </span>
                        <span>
                          LHS: <strong>{c.lhsLatest !== null ? c.lhsLatest.toFixed(0) : '—'}</strong>
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="heatmap-tile-foot">
                    <div className="heatmap-intensity-track">
                      <div
                        className="heatmap-intensity-fill"
                        style={{
                          width: `${vis.barPct.toFixed(1)}%`,
                          background: vis.barColor,
                          boxShadow: `0 0 8px ${vis.barColor}`,
                        }}
                      />
                    </div>
                    <div className="heatmap-foot-meta">
                      <span>{c.turnoverSharePct.toFixed(1)}% rổ</span>
                      <span>
                        {c.anomalyBadge ? c.anomalyBadge : `Spread ${c.spreadBps !== null ? `${c.spreadBps.toFixed(1)}bp` : '—'}`}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="heatmap-legend-bar">
            {metric === 'flow' ? (
              <div className="heatmap-legend-scale">
                <span className="legend-dot" style={{ background: '#34d399', boxShadow: '0 0 6px #34d399' }} /> Hút dòng tiền mạnh
                <span className="legend-dot" style={{ background: '#059669', marginLeft: 8 }} /> Dương ổn định
                <span className="legend-dot" style={{ background: '#0284c7', marginLeft: 8 }} /> Cân bằng
                <span className="legend-dot" style={{ background: '#b91c1c', marginLeft: 8 }} /> Rút ròng nhẹ
                <span className="legend-dot" style={{ background: '#f87171', boxShadow: '0 0 6px #f87171', marginLeft: 8 }} /> Áp lực bán mạnh
              </div>
            ) : metric === 'intensity' ? (
              <div className="heatmap-legend-scale">
                <span className="legend-dot" style={{ background: '#0284c7' }} /> Ổn định (&lt;1.3×)
                <span className="legend-dot" style={{ background: '#34d399', marginLeft: 10 }} /> Sôi động (1.3–1.8×)
                <span className="legend-dot" style={{ background: '#fbbf24', marginLeft: 10 }} /> Cao (1.8–2.4×)
                <span className="legend-dot" style={{ background: '#f87171', marginLeft: 10 }} /> Đột biến (≥2.4×)
              </div>
            ) : (
              <div className="heatmap-legend-scale">
                <span className="legend-dot" style={{ background: '#34d399' }} /> Lành mạnh (&lt;20)
                <span className="legend-dot" style={{ background: '#0284c7', marginLeft: 10 }} /> Dao động nhẹ (20–39)
                <span className="legend-dot" style={{ background: '#fbbf24', marginLeft: 10 }} /> Bất thường (40–64)
                <span className="legend-dot" style={{ background: '#f87171', marginLeft: 10 }} /> Cảnh báo cao (≥65)
              </div>
            )}
            <span className="heatmap-legend-hint">Rê chuột xem Giá trị · % Biến động · Tác động thanh khoản</span>
          </div>
        </>
      ) : matrixTraceData.length > 0 ? (
        <div className="heatmap-matrix-frame" style={{ marginTop: 8 }}>
          <PlotlyChart
            data={matrixTraceData}
            height={Math.max(270, matrix.ySymbols.length * 36 + 92)}
            onClickPoint={(pt) => {
              if (pt.y && onSelectSymbol) {
                onSelectSymbol(String(pt.y));
              }
            }}
            layout={{
              xaxis: { type: 'category', title: 'Khung 15 phút (UTC+7)' },
              yaxis: { type: 'category', automargin: true },
              margin: { l: 58, r: 74, t: 18, b: 44 },
            }}
            alt="Ma trận bản đồ nhiệt mật độ dòng tiền và cường độ giao dịch 15 phút theo từng mã."
          />
        </div>
      ) : (
        <div className="callout info" style={{ marginTop: 10 }}>
          Chưa đủ dữ liệu nến 1 phút để dựng ma trận 15 phút cho phiên này.
        </div>
      )}

      {tooltip &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`neon-floating-tooltip ${tooltip.tone}`}
            role="tooltip"
            style={{ left: tooltip.x, top: tooltip.y }}
          >
            <div className="neon-tip-head">
              <span className="neon-tip-sym">
                {tooltip.cell.symbol} · {tooltip.cell.groupLabel}
              </span>
              <span className="neon-tip-badge">{tooltip.tierLabel}</span>
            </div>
            <div className="neon-tip-rows">
              <div className="neon-tip-row">
                <span>Giá trị GTGD (Value)</span>
                <strong>
                  {tooltip.cell.turnoverB.toFixed(2)} tỷ đ ({tooltip.cell.turnoverSharePct.toFixed(1)}% rổ)
                </strong>
              </div>
              <div className="neon-tip-row">
                <span>Khối lượng phiên</span>
                <strong>{tooltip.cell.cumVolM !== null ? `${tooltip.cell.cumVolM.toFixed(2)}M cp` : '—'}</strong>
              </div>
              <div className="neon-tip-row">
                <span>Biến động dòng tiền (% Change)</span>
                <strong
                  style={{
                    color: tooltip.cell.flowRatioPct >= 0 ? '#34d399' : '#f87171',
                  }}
                >
                  {tooltip.cell.flowRatioPct >= 0 ? '+' : ''}
                  {tooltip.cell.flowRatioPct.toFixed(1)}% ({tooltip.cell.signedFlowB >= 0 ? '+' : ''}
                  {tooltip.cell.signedFlowB.toFixed(2)} tỷ)
                </strong>
              </div>
              <div className="neon-tip-row">
                <span>Đột biến KL vs trung vị</span>
                <strong style={{ color: tooltip.cell.intensityDeltaPct >= 80 ? '#fbbf24' : '#34d399' }}>
                  {tooltip.cell.intensityDeltaPct >= 0 ? '+' : ''}
                  {tooltip.cell.intensityDeltaPct.toFixed(0)}% (×{tooltip.cell.intensityRatio.toFixed(2)})
                </strong>
              </div>
            </div>

            <div className="neon-tip-impact-box">
              <div className="neon-tip-row">
                <span>Tác động trượt giá (500tr)</span>
                <strong
                  style={{
                    color:
                      tooltip.cell.estimatedImpactBps !== null && tooltip.cell.estimatedImpactBps > 25
                        ? '#f87171'
                        : '#34d399',
                  }}
                >
                  {tooltip.cell.estimatedImpactBps !== null
                    ? `${tooltip.cell.estimatedImpactBps.toFixed(1)} bps`
                    : '—'}
                </strong>
              </div>
              <div className="neon-tip-row">
                <span>Spread / Độ sâu Bid / OBI</span>
                <strong>
                  {tooltip.cell.spreadBps !== null ? `${tooltip.cell.spreadBps.toFixed(1)}bp` : '—'} ·{' '}
                  {tooltip.cell.depthBidB !== null ? `${tooltip.cell.depthBidB.toFixed(1)}t` : '—'} ·{' '}
                  {tooltip.cell.obi !== null ? fmtNum(tooltip.cell.obi, 2) : '—'}
                </strong>
              </div>
              <div className="neon-tip-row">
                <span>Đánh giá tác động</span>
                <strong style={{ color: '#e2e8f0' }}>{tooltip.cell.liquidityImpactLabel}</strong>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
};

export const Heatmap = WatchlistHeatmap;
