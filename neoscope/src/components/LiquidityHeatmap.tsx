import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, Layers } from 'lucide-react';
import {
  buildLiquidityHeatmap2D,
  type BivariateCell,
  type FlowColorMode,
  type LiquidityHeatmapBarInput,
  type LiquidityHeatmapWatchlistInput,
} from '../lib/liquidityHeatmapMath';
import { fmtNum } from '../lib/format';

interface LiquidityHeatmapProps {
  symbols: string[];
  watchlist: LiquidityHeatmapWatchlistInput[];
  barsLhs: LiquidityHeatmapBarInput[];
  loading?: boolean;
  activeSymbol?: string;
  onSelectSymbol?: (symbol: string) => void;
}

const COLOR_MODES: { id: FlowColorMode; label: string }[] = [
  { id: 'directional', label: 'Chiều dòng tiền (+/−)' },
  { id: 'magnitude', label: 'Cường độ GTGD/phút' },
];

interface HoverTip {
  cell: BivariateCell;
  x: number;
  y: number;
}

function getSaturatedTierStyle(cell: BivariateCell, colorMode: FlowColorMode): {
  bg: string;
  border: string;
  volBar: string;
} {
  const normLight = Math.max(0, Math.min(1, (cell.lightnessPct - 20) / 29));
  const normSat = Math.max(0, Math.min(1, (cell.saturationPct - 18) / 76));

  if (colorMode === 'directional') {
    if (cell.hueDeg === 168) {
      // Deep saturated emerald tiers (#064e3b -> #059669 -> #34d399)
      const topA = (0.48 + normLight * 0.44).toFixed(2);
      const midA = (0.28 + normSat * 0.34).toFixed(2);
      return {
        bg: `linear-gradient(160deg, rgba(5, 150, 105, ${topA}) 0%, rgba(16, 185, 129, ${midA}) 46%, rgba(7, 11, 20, 0.96) 100%)`,
        border: cell.isHighVol ? 'rgba(251, 191, 36, 0.85)' : `rgba(52, 211, 153, ${(0.38 + normLight * 0.44).toFixed(2)})`,
        volBar: cell.isHighVol ? '#fbbf24' : '#34d399',
      };
    }
    if (cell.hueDeg === 4) {
      // Deep saturated crimson-coral tiers (#7f1d1d -> #dc2626 -> #f87171)
      const topA = (0.5 + normLight * 0.44).toFixed(2);
      const midA = (0.3 + normSat * 0.34).toFixed(2);
      return {
        bg: `linear-gradient(160deg, rgba(185, 28, 28, ${topA}) 0%, rgba(239, 68, 68, ${midA}) 46%, rgba(7, 11, 20, 0.96) 100%)`,
        border: cell.isHighVol ? 'rgba(251, 191, 36, 0.85)' : `rgba(248, 113, 113, ${(0.4 + normLight * 0.44).toFixed(2)})`,
        volBar: cell.isHighVol ? '#fbbf24' : '#f87171',
      };
    }
  }

  // Magnitude / Balanced saturated tier scale using cell hue & boosted saturation
  const boostedSat = Math.min(96, cell.saturationPct + 24);
  const topL = Math.min(52, cell.lightnessPct + 14);
  const midL = Math.max(18, cell.lightnessPct - 2);
  return {
    bg: `linear-gradient(160deg, hsla(${cell.hueDeg}, ${boostedSat}%, ${topL}%, 0.88) 0%, hsla(${cell.hueDeg}, ${boostedSat}%, ${midL}%, 0.56) 50%, rgba(7, 11, 20, 0.96) 100%)`,
    border: cell.isHighVol
      ? 'rgba(251, 191, 36, 0.85)'
      : `hsla(${cell.hueDeg}, ${boostedSat}%, 58%, ${(0.38 + normLight * 0.42).toFixed(2)})`,
    volBar: cell.isHighVol ? '#fbbf24' : `hsl(${cell.hueDeg} ${boostedSat}% 60%)`,
  };
}

export const LiquidityHeatmap: React.FC<LiquidityHeatmapProps> = ({
  symbols,
  watchlist,
  barsLhs,
  loading = false,
  activeSymbol,
  onSelectSymbol,
}) => {
  const [colorMode, setColorMode] = useState<FlowColorMode>('directional');
  const [hoveredCell, setHoveredCell] = useState<BivariateCell | null>(null);
  const [hoverTip, setHoverTip] = useState<HoverTip | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);

  const matrix = useMemo(
    () =>
      buildLiquidityHeatmap2D({
        symbols,
        barsLhs,
        watchlist,
        colorMode,
      }),
    [symbols, barsLhs, watchlist, colorMode],
  );

  // Pick a sensible default inspected cell (hovered -> pinned -> activeSymbol peak -> global peak)
  const inspectedCell = useMemo<BivariateCell | null>(() => {
    if (hoveredCell) return hoveredCell;
    if (pinnedKey) {
      for (const row of matrix.yRows) {
        for (const c of row.cells) {
          if (c && `${c.symbol}|${c.slot}` === pinnedKey) return c;
        }
      }
    }
    let fallback: BivariateCell | null = null;
    for (const row of matrix.yRows) {
      for (const c of row.cells) {
        if (!c) continue;
        if (activeSymbol && c.symbol === activeSymbol) {
          if (!fallback || fallback.symbol !== activeSymbol || c.valuePerMinB > fallback.valuePerMinB) {
            fallback = c;
          }
        } else if (!fallback || (!activeSymbol && c.valuePerMinB > fallback.valuePerMinB)) {
          fallback = c;
        }
      }
    }
    if (!fallback) {
      for (const row of matrix.yRows) {
        for (const c of row.cells) {
          if (c && (!fallback || c.valuePerMinB > fallback.valuePerMinB)) {
            fallback = c;
          }
        }
      }
    }
    return fallback;
  }, [hoveredCell, pinnedKey, matrix, activeSymbol]);

  const highVolCount = useMemo(() => {
    let count = 0;
    for (const row of matrix.yRows) {
      for (const c of row.cells) {
        if (c?.isHighVol) count += 1;
      }
    }
    return count;
  }, [matrix]);

  const placeTip = (el: HTMLElement, cell: BivariateCell, clientX?: number, clientY?: number) => {
    const rect = el.getBoundingClientRect();
    const tipW = 296;
    const tipH = 248;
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
    setHoveredCell(cell);
    setHoverTip({ cell, x, y });
  };

  const hasData = matrix.xSlots.length > 0 && matrix.yRows.length > 0;
  if (!symbols.length && !barsLhs.length) return null;

  if (loading && !hasData) {
    return (
      <section
        id="liquidity-heatmap-2d"
        className="card-panel bivariate-heatmap-card"
        aria-label="Đang nạp Bản đồ nhiệt 2 chiều"
      >
        <div className="bivariate-head-row">
          <div>
            <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Layers size={15} color="#f87171" />
              Ma trận thanh khoản 2D · Tốc độ dòng tiền × Tác động vi mô
            </h3>
            <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
              Đang dựng ma trận mật độ cao 15 phút…
            </div>
          </div>
        </div>
        <div className="skeleton-bar" style={{ height: 150 }} />
      </section>
    );
  }

  if (!hasData) return null;

  const gridTemplateCols = `144px repeat(${matrix.xSlots.length}, minmax(46px, 1fr))`;

  return (
    <section
      id="liquidity-heatmap-2d"
      className="card-panel bivariate-heatmap-card"
      aria-label="Bản đồ nhiệt 2 chiều dòng tiền và biến động vi mô"
    >
      <div className="bivariate-head-row">
        <div>
          <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Layers size={15} color="#f87171" />
            Ma trận thanh khoản 2D · Tốc độ dòng tiền (tỷ đ/p) × Rung lắc giá ({matrix.yRows.length} mã)
          </h3>
          <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
            Lưới <strong>Mã × Khung 15′ (UTC+7)</strong> phân tầng bão hòa sâu: <strong>Xanh ngọc (#34d399)</strong> = dòng mua ròng,{' '}
            <strong>Đỏ neon (#f87171)</strong> = áp lực bán, thanh đáy = mức rung lắc σ. Rê chuột xem giá trị, % biến động và tác động trượt giá.
          </div>
        </div>

        <div className="bivariate-controls">
          {highVolCount > 0 && (
            <span className="bivariate-vol-pill" title="Các ô có biến động vi mô đạt ≥ 65% đỉnh phiên và ≥ 18 bps">
              <Activity size={12} /> {highVolCount} ô rung lắc cao
            </span>
          )}
          <div className="tv-seg-group" role="group" aria-label="Chế độ tô màu bản đồ nhiệt 2 chiều">
            {COLOR_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`tv-seg-btn ${colorMode === m.id ? 'active' : ''}`}
                aria-pressed={colorMode === m.id}
                onClick={() => setColorMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="bivariate-scroll-wrap">
        <div
          className="bivariate-matrix-grid"
          role="grid"
          aria-label="Ma trận 2D cường độ dòng tiền và biến động vi mô theo khung 15 phút"
          style={{ gridTemplateColumns: gridTemplateCols }}
        >
          {/* Header row */}
          <div className="bivariate-corner-cell" role="columnheader">
            <span>Mã · TB/phút</span>
          </div>
          {matrix.xSlots.map((slot) => (
            <div key={slot} className="bivariate-col-head" role="columnheader">
              {slot}
            </div>
          ))}

          {/* Matrix Rows */}
          {matrix.yRows.map((row) => {
            const isSelected = activeSymbol === row.symbol;
            return (
              <React.Fragment key={row.symbol}>
                <button
                  type="button"
                  role="rowheader"
                  className={`bivariate-row-head ${isSelected ? 'selected' : ''}`}
                  onClick={() => onSelectSymbol?.(row.symbol)}
                  title={`${row.symbol} (${row.group === 'large' ? 'VN30' : 'Midcap'}) · TB ${row.avgValuePerMinB.toFixed(2)} tỷ đ/phút · σ=${row.avgMicroVolBps.toFixed(1)} bps`}
                >
                  <span className="bivariate-row-sym-wrap">
                    <span className="bivariate-row-sym">{row.symbol}</span>
                    <span className={`bivariate-row-grp ${row.group}`}>
                      {row.group === 'large' ? 'VN30' : 'Mid'}
                    </span>
                  </span>
                  <span className="bivariate-row-rate mono">
                    {row.avgValuePerMinB.toFixed(2)}t/p
                  </span>
                </button>

                {row.cells.map((cell, colIdx) => {
                  const slot = matrix.xSlots[colIdx];
                  if (!cell) {
                    return (
                      <div
                        key={`${row.symbol}|${slot}`}
                        className="bivariate-cell empty"
                        role="gridcell"
                        aria-label={`${row.symbol} ${slot}: không có giao dịch`}
                      >
                        —
                      </div>
                    );
                  }
                  const cellKey = `${cell.symbol}|${cell.slot}`;
                  const isActiveCell =
                    inspectedCell?.symbol === cell.symbol && inspectedCell?.slot === cell.slot;

                  const volPct = Math.max(
                    12,
                    Math.min(100, Math.round(((cell.saturationPct - 18) / 76) * 100)),
                  );
                  const tierVis = getSaturatedTierStyle(cell, colorMode);

                  return (
                    <button
                      key={cellKey}
                      type="button"
                      role="gridcell"
                      className={`bivariate-cell ${cell.isHighVol ? 'high-vol' : ''} ${isActiveCell ? 'inspected' : ''}`}
                      style={{
                        background: tierVis.bg,
                        borderColor: isActiveCell ? '#f8fafc' : tierVis.border,
                      }}
                      onMouseEnter={(e) => placeTip(e.currentTarget, cell, e.clientX, e.clientY)}
                      onMouseMove={(e) => placeTip(e.currentTarget, cell, e.clientX, e.clientY)}
                      onMouseLeave={() => {
                        setHoveredCell(null);
                        setHoverTip(null);
                      }}
                      onFocus={(e) => placeTip(e.currentTarget, cell)}
                      onBlur={() => {
                        setHoveredCell(null);
                        setHoverTip(null);
                      }}
                      onClick={() => {
                        setPinnedKey(cellKey);
                        onSelectSymbol?.(cell.symbol);
                      }}
                      aria-label={`${cell.symbol} ${cell.slot}: Tốc độ ${cell.valuePerMinB.toFixed(2)} tỷ đ/phút, chênh vs TB ${cell.pctVsRowAvg >= 0 ? '+' : ''}${cell.pctVsRowAvg.toFixed(0)}%, tác động thanh khoản ${cell.estimatedImpactBps.toFixed(1)} bps`}
                    >
                      <span className="bivariate-cell-val mono">
                        {cell.valuePerMinB >= 1
                          ? cell.valuePerMinB.toFixed(1)
                          : cell.valuePerMinB.toFixed(2)}
                      </span>
                      <span
                        className="bivariate-cell-volbar"
                        style={{
                          width: `${volPct}%`,
                          background: tierVis.volBar,
                          boxShadow: `0 0 6px ${tierVis.volBar}`,
                        }}
                        aria-hidden="true"
                      />
                      {cell.isHighVol && <span className="bivariate-cell-vol-dot" aria-hidden="true" />}
                    </button>
                  );
                })}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* Cell Inspector + Bivariate Legend */}
      <div className="bivariate-footer">
        {inspectedCell ? (
          <div className="bivariate-inspector" aria-live="polite">
            <span
              className="bivariate-inspector-swatch"
              style={{ backgroundColor: inspectedCell.hslCss }}
              aria-hidden="true"
            />
            <span className="bivariate-inspector-id mono">
              {inspectedCell.symbol} · {inspectedCell.slot} UTC+7
            </span>
            <span className="bivariate-inspector-kv">
              Giá trị:{' '}
              <strong className="mono">{inspectedCell.valuePerMinB.toFixed(2)} tỷ đ/phút</strong>
            </span>
            <span className="bivariate-inspector-kv">
              So với TB mã:{' '}
              <strong
                className="mono"
                style={{
                  color: inspectedCell.pctVsRowAvg >= 0 ? '#34d399' : '#f87171',
                }}
              >
                {inspectedCell.pctVsRowAvg >= 0 ? '+' : ''}
                {inspectedCell.pctVsRowAvg.toFixed(1)}%
              </strong>
            </span>
            <span className="bivariate-inspector-kv">
              Dòng ròng:{' '}
              <strong
                className="mono"
                style={{
                  color:
                    inspectedCell.signedFlowPerMinB > 0.01
                      ? '#34d399'
                      : inspectedCell.signedFlowPerMinB < -0.01
                        ? '#f87171'
                        : '#e2e8f0',
                }}
              >
                {inspectedCell.signedFlowPerMinB >= 0 ? '+' : ''}
                {inspectedCell.signedFlowPerMinB.toFixed(2)} tỷ/p ({inspectedCell.flowSharePct >= 0 ? '+' : ''}
                {inspectedCell.flowSharePct.toFixed(0)}%)
              </strong>
            </span>
            <span className="bivariate-inspector-kv">
              Tác động trượt giá:{' '}
              <strong
                className="mono"
                style={{
                  color:
                    inspectedCell.liquidityImpactTier === 'severe' ||
                    inspectedCell.liquidityImpactTier === 'elevated'
                      ? '#f87171'
                      : '#34d399',
                }}
              >
                {inspectedCell.estimatedImpactBps.toFixed(1)} bps
              </strong>{' '}
              <span className="bivariate-sat-tag">
                (σ={fmtNum(inspectedCell.microVolBps, 1)}bp · Spread{' '}
                {inspectedCell.meanSpreadBps !== null ? `${fmtNum(inspectedCell.meanSpreadBps, 1)}bp` : '—'})
              </span>
            </span>
          </div>
        ) : null}

        <div className="bivariate-legend-row">
          <div className="bivariate-legend-group">
            <span className="bivariate-legend-title">Thang màu bão hòa (Tốc độ dòng tiền):</span>
            {colorMode === 'directional' ? (
              <span className="bivariate-legend-swatches">
                <span className="bivariate-swatch-chip">
                  <i style={{ background: '#059669', boxShadow: '0 0 6px #34d399' }} /> Dòng vào mạnh (#34d399)
                </span>
                <span className="bivariate-swatch-chip">
                  <i style={{ background: '#0369a1' }} /> Cân bằng
                </span>
                <span className="bivariate-swatch-chip">
                  <i style={{ background: '#dc2626', boxShadow: '0 0 6px #f87171' }} /> Áp lực rút ròng (#f87171)
                </span>
              </span>
            ) : (
              <span className="bivariate-legend-swatches">
                <span className="bivariate-swatch-chip">
                  <i style={{ background: 'hsl(222 86% 36%)' }} /> Thấp
                </span>
                <span className="bivariate-swatch-chip">
                  <i style={{ background: 'hsl(190 90% 44%)' }} /> Trung bình
                </span>
                <span className="bivariate-swatch-chip">
                  <i style={{ background: 'hsl(158 92% 46%)' }} /> Cao
                </span>
                <span className="bivariate-swatch-chip">
                  <i style={{ background: 'hsl(38 96% 54%)' }} /> Đột biến
                </span>
              </span>
            )}
          </div>

          <div className="bivariate-legend-group">
            <span className="bivariate-legend-title">Thanh đáy &amp; Độ đậm (Rung lắc σ):</span>
            <span className="bivariate-legend-swatches">
              <span className="bivariate-swatch-chip">
                <i style={{ background: 'hsl(168 22% 40%)' }} /> Êm (18%)
              </span>
              <span className="bivariate-swatch-chip">
                <i style={{ background: 'hsl(168 60% 44%)' }} /> Vừa (55%)
              </span>
              <span className="bivariate-swatch-chip">
                <i style={{ background: 'hsl(168 94% 48%)' }} /> Rung lắc mạnh (94%)
              </span>
              <span className="bivariate-swatch-chip">
                <span className="bivariate-legend-dot-demo" /> Chấm vàng = biến động cao
              </span>
            </span>
          </div>
        </div>
      </div>

      {hoverTip &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`neon-floating-tooltip ${
              hoverTip.cell.signedFlowPerMinB > 0.01
                ? ''
                : hoverTip.cell.signedFlowPerMinB < -0.01
                  ? 'bear'
                  : 'neutral'
            }`}
            role="tooltip"
            style={{ left: hoverTip.x, top: hoverTip.y }}
          >
            <div className="neon-tip-head">
              <span className="neon-tip-sym">
                {hoverTip.cell.symbol} · {hoverTip.cell.slot} UTC+7
              </span>
              <span className="neon-tip-badge">
                {hoverTip.cell.barCount} nến 1′
              </span>
            </div>

            <div className="neon-tip-rows">
              <div className="neon-tip-row">
                <span>Giá trị / phút (Value)</span>
                <strong>{hoverTip.cell.valuePerMinB.toFixed(2)} tỷ đ/phút</strong>
              </div>
              <div className="neon-tip-row">
                <span>Biến động vs TB mã (% Change)</span>
                <strong style={{ color: hoverTip.cell.pctVsRowAvg >= 0 ? '#34d399' : '#f87171' }}>
                  {hoverTip.cell.pctVsRowAvg >= 0 ? '+' : ''}
                  {hoverTip.cell.pctVsRowAvg.toFixed(1)}%
                </strong>
              </div>
              <div className="neon-tip-row">
                <span>Chiều dòng tiền ròng</span>
                <strong style={{ color: hoverTip.cell.flowSharePct >= 0 ? '#34d399' : '#f87171' }}>
                  {hoverTip.cell.flowSharePct >= 0 ? '+' : ''}
                  {hoverTip.cell.flowSharePct.toFixed(0)}% ({hoverTip.cell.signedFlowPerMinB >= 0 ? '+' : ''}
                  {hoverTip.cell.signedFlowPerMinB.toFixed(2)} tỷ/p)
                </strong>
              </div>
            </div>

            <div className="neon-tip-impact-box">
              <div className="neon-tip-row">
                <span>Tác động thanh khoản</span>
                <strong
                  style={{
                    color:
                      hoverTip.cell.liquidityImpactTier === 'severe' ||
                      hoverTip.cell.liquidityImpactTier === 'elevated'
                        ? '#f87171'
                        : '#34d399',
                  }}
                >
                  {hoverTip.cell.estimatedImpactBps.toFixed(1)} bps
                </strong>
              </div>
              <div className="neon-tip-row">
                <span>Spread TB / Rung lắc σ</span>
                <strong>
                  {hoverTip.cell.meanSpreadBps !== null ? `${fmtNum(hoverTip.cell.meanSpreadBps, 1)}bp` : '—'} ·{' '}
                  {fmtNum(hoverTip.cell.microVolBps, 1)}bp
                </strong>
              </div>
              <div className="neon-tip-row">
                <span>Trạng thái sổ lệnh</span>
                <strong style={{ color: '#e2e8f0' }}>{hoverTip.cell.liquidityImpactText}</strong>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
};
