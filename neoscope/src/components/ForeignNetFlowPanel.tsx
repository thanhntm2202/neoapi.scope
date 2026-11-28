import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Gauge, ShieldAlert, TrendingDown, TrendingUp } from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildForeignNetFlowChartPoints,
  computeRoomExhaustionAlert,
  evaluateRoomExhaustionVsHistory,
  summarizeForeignFlow,
} from '../lib/foreignFlow';
import { C_BAD, C_GOOD, C_MUTED, fmtNum, fmtShares, fmtVnd } from '../lib/format';

interface ForeignNetFlowPanelProps {
  symbol: string;
  provider: string;
  tapeRows: any[];
  tapeLoading: boolean;
  foreignHistory: any;
  historyLoading: boolean;
  symbols: string[];
  onChangeSymbol: (sym: string) => void;
}

const CHART_TOOLTIP_STYLE: React.CSSProperties = {
  background: '#131722',
  border: '1px solid #363a45',
  borderRadius: 6,
  padding: '8px 11px',
  fontSize: 12,
  color: '#f0f3fa',
  boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
};

export const ForeignNetFlowPanel: React.FC<ForeignNetFlowPanelProps> = ({
  symbol,
  provider,
  tapeRows,
  tapeLoading,
  foreignHistory,
  historyLoading,
  symbols,
  onChangeSymbol,
}) => {
  const [chartMode, setChartMode] = useState<'intraday' | 'history10'>('intraday');

  const histSeries: any[] = foreignHistory?.series || [];
  const histSummary = foreignHistory?.summary || null;

  const flowSummary = useMemo(
    () => summarizeForeignFlow(tapeRows, provider),
    [tapeRows, provider],
  );

  const exhaustion = useMemo(() => {
    const roomSeriesWithMs = flowSummary.roomSeries.map((r) => ({
      tsMs: Date.parse(r.ts),
      remain: r.remain,
      total: r.total,
      remainPct: r.remainPct,
    }));
    return computeRoomExhaustionAlert({
      roomSeries: roomSeriesWithMs,
      avgDailyRoomDecayPctPts: histSummary?.avgDailyRoomDecayPctPts ?? null,
    });
  }, [flowSummary.roomSeries, histSummary?.avgDailyRoomDecayPctPts]);

  const exhaustionCmp = useMemo(
    () =>
      evaluateRoomExhaustionVsHistory({
        exhaustion,
        histRemainPcts: histSeries.map((pt) => pt.remainPct),
        avgDailyRoomDecayPctPts: histSummary?.avgDailyRoomDecayPctPts ?? null,
      }),
    [exhaustion, histSeries, histSummary?.avgDailyRoomDecayPctPts],
  );

  const chartPoints = useMemo(
    () =>
      buildForeignNetFlowChartPoints({
        summary: flowSummary,
        ma10DailyNetVnd: histSummary?.netFlowMa10Vnd ?? null,
        histSeries,
        maxIntradayPoints: 64,
      }),
    [flowSummary, histSummary?.netFlowMa10Vnd, histSeries],
  );

  const ma10DailyB =
    histSummary?.netFlowMa10Vnd != null && Number.isFinite(histSummary.netFlowMa10Vnd)
      ? histSummary.netFlowMa10Vnd / 1e9
      : null;

  const hasIntradayFlow = chartPoints.intradayPoints.some((p) => p.cumNetBillions !== null);
  const hasHistoryFlow = chartPoints.historyPoints.some((p) => p.sessionNetBillions !== null);
  const effectiveMode =
    chartMode === 'intraday' && chartPoints.intradayPoints.length > 0
      ? 'intraday'
      : chartPoints.historyPoints.length > 0
        ? 'history10'
        : 'intraday';

  const roomAxisMeta = useMemo(() => {
    const vals: number[] = [];
    if (effectiveMode === 'intraday') {
      for (const p of chartPoints.intradayPoints) {
        if (p.remainPct != null && Number.isFinite(p.remainPct)) vals.push(p.remainPct);
        if (p.histAvgRemainPct != null && Number.isFinite(p.histAvgRemainPct)) vals.push(p.histAvgRemainPct);
      }
    } else {
      for (const p of chartPoints.historyPoints) {
        if (p.remainPct != null && Number.isFinite(p.remainPct)) vals.push(p.remainPct);
      }
    }
    if (vals.length === 0) {
      return { domain: [0, 100] as [number, number], decimals: 1 };
    }
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min;
    const decimals = span < 0.08 ? 3 : span < 1.2 ? 2 : 1;
    const pad = Math.max(span * 0.18, span < 0.02 ? 0.005 : 0.04);
    const lo = Math.max(0, min - pad);
    const hi = Math.min(100, max + pad);
    return {
      domain: [lo, hi > lo ? hi : Math.min(100, lo + 0.02)] as [number, number],
      decimals,
    };
  }, [effectiveMode, chartPoints]);

  const alertCls =
    exhaustionCmp.severity === 'CRITICAL'
      ? 'critical'
      : exhaustionCmp.severity === 'WARNING'
        ? 'warning'
        : exhaustionCmp.severity === 'WATCH'
          ? 'watch'
          : 'stable';

  return (
    <div className="card-panel" id="foreign-net-flow-recharts-card" style={{ marginTop: 18 }}>
      <div className="fnf-header-row">
        <div>
          <div className="fnf-kicker-row">
            <span>Dòng tiền Ngoại &amp; Cảnh báo Cạn Room</span>
            <span aria-hidden="true">·</span>
            <span>Recharts Dual-Axis</span>
            <span aria-hidden="true">·</span>
            <span>{provider}</span>
            <span aria-hidden="true">·</span>
            <span
              style={{
                color:
                  provider === 'SSI' && flowSummary.contractAudit.flowState !== 'MISSING'
                    ? '#fbbf24'
                    : flowSummary.contractAudit.flowState === 'CONFIRMED'
                      ? '#4dd0c1'
                      : flowSummary.contractAudit.flowState === 'DERIVED_ROOM'
                        ? '#fbbf24'
                        : '#94a3b8',
              }}
            >
              {flowSummary.contractAudit.flowState === 'MISSING'
                ? 'Chưa có Flow'
                : provider === 'SSI'
                  ? 'Dữ liệu thô · chưa suy diễn semantics'
                  : flowSummary.contractAudit.flowState === 'CONFIRMED'
                    ? 'Buy−Sell xác nhận'
                    : 'Nội suy ΔRoom×Mid'}
            </span>
          </div>
          <h3 className="sec-title" style={{ margin: '2px 0 0 0' }}>
            Foreign Net Flow vs. Trung bình 10 phiên (MA10) &amp; Vận tốc Cạn Room ({symbol})
          </h3>
          <p className="sec-note" style={{ margin: '3px 0 0 0' }}>
            Đối chiếu dòng tiền ngoại ròng theo thời gian thực với đường MA10 lịch sử và phát hiện sớm khi tốc độ rút room vượt ngưỡng bình quân 10 phiên.
          </p>
        </div>

        <div className="fnf-controls-row">
          <div className="tv-seg-group" role="group" aria-label="Chế độ biểu đồ dòng tiền ngoại">
            <button
              type="button"
              id="fnf-mode-intraday-btn"
              className={`tv-seg-btn ${effectiveMode === 'intraday' ? 'active' : ''}`}
              aria-pressed={effectiveMode === 'intraday'}
              onClick={() => setChartMode('intraday')}
            >
              Thời gian thực (Phiên)
            </button>
            <button
              type="button"
              id="fnf-mode-history10-btn"
              className={`tv-seg-btn ${effectiveMode === 'history10' ? 'active' : ''}`}
              aria-pressed={effectiveMode === 'history10'}
              onClick={() => setChartMode('history10')}
            >
              Chuỗi 10 phiên vs MA10
            </button>
          </div>
          <select
            id="fnf-symbol-select"
            aria-label="Chọn mã xem Foreign Net Flow"
            className="tv-select-compact"
            value={symbol}
            onChange={(e) => onChangeSymbol(e.target.value)}
          >
            {symbols.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Room Exhaustion Indicator & Visual Alert */}
      <div
        className={`room-exhaust-card ${alertCls}`}
        id="liquidity-room-exhaustion-card"
        role="status"
        style={{ marginTop: 12, marginBottom: 12 }}
      >
        <div className="room-exhaust-top">
          <span className="room-exhaust-title">
            {exhaustionCmp.severity === 'CRITICAL' || exhaustionCmp.exceedsHistoricalSpeed ? (
              <AlertTriangle size={15} color={alertCls === 'critical' ? '#ff8a80' : '#fbbf24'} />
            ) : exhaustionCmp.severity === 'WATCH' ? (
              <Gauge size={15} color="#38bdf8" />
            ) : (
              <CheckCircle2 size={15} color="#4dd0c1" />
            )}
            <span>Room Exhaustion Indicator · {exhaustionCmp.alertTitle}</span>
          </span>
          <span
            className={`room-risk-pill ${
              alertCls === 'critical'
                ? 'critical'
                : alertCls === 'warning'
                  ? 'low'
                  : alertCls === 'watch'
                    ? 'watch'
                    : 'sufficient'
            }`}
          >
            {exhaustionCmp.exceedsHistoricalSpeed
              ? `VƯỢT TỐC ĐỘ TB 10P${exhaustionCmp.speedRatio ? ` (×${exhaustionCmp.speedRatio.toFixed(1)})` : ''}`
              : exhaustionCmp.severity}
          </span>
        </div>

        <div className="small-caption" style={{ margin: 0, color: '#d1d4dc' }}>
          {exhaustionCmp.alertDetail}
        </div>

        <div className="room-exhaust-metrics">
          <div className="room-exhaust-stat">
            <span>Room hiện tại / TB 10 phiên</span>
            <strong className="mono">
              {exhaustionCmp.currentRemainPct != null ? `${exhaustionCmp.currentRemainPct.toFixed(2)}%` : '—'}{' '}
              <span style={{ color: C_MUTED, fontWeight: 500, fontSize: 11 }}>
                vs {exhaustionCmp.histAvgRemainPct10s != null ? `${exhaustionCmp.histAvgRemainPct10s.toFixed(2)}%` : '—'}
              </span>
            </strong>
          </div>
          <div className="room-exhaust-stat">
            <span>Chênh lệch vs TB 10 phiên</span>
            <strong
              className="mono"
              style={{
                color:
                  exhaustionCmp.roomVsHist10sPctPts == null
                    ? C_MUTED
                    : exhaustionCmp.roomVsHist10sPctPts < 0
                      ? '#ff8a80'
                      : '#4dd0c1',
              }}
            >
              {exhaustionCmp.roomVsHist10sPctPts != null
                ? `${exhaustionCmp.roomVsHist10sPctPts >= 0 ? '+' : ''}${exhaustionCmp.roomVsHist10sPctPts.toFixed(2)} đpt`
                : '—'}
            </strong>
          </div>
          <div className="room-exhaust-stat">
            <span>Vận tốc cạn (Hiện tại / TB 10p)</span>
            <strong
              className="mono"
              style={{
                color: exhaustionCmp.exceedsHistoricalSpeed ? '#fbbf24' : '#f0f3fa',
              }}
            >
              {exhaustionCmp.currentDecayPctPtsPerHr != null
                ? `${exhaustionCmp.currentDecayPctPtsPerHr >= 0 ? '−' : '+'}${Math.abs(exhaustionCmp.currentDecayPctPtsPerHr).toFixed(2)} đpt/h`
                : '—'}{' '}
              <span style={{ color: C_MUTED, fontWeight: 500, fontSize: 11 }}>
                / {exhaustionCmp.histDecayPctPtsPerHr != null ? `${exhaustionCmp.histDecayPctPtsPerHr.toFixed(2)}` : '—'}
              </span>
            </strong>
          </div>
          <div className="room-exhaust-stat">
            <span>Ước tính chạm 5% / 0%</span>
            <strong className="mono">
              {exhaustionCmp.estHoursToCritical5Pct != null || exhaustionCmp.estHoursToZero != null
                ? `${exhaustionCmp.estHoursToCritical5Pct?.toFixed(1) ?? '—'}h / ${exhaustionCmp.estHoursToZero?.toFixed(1) ?? '—'}h`
                : 'Không áp lực'}
            </strong>
          </div>
          <div className="room-exhaust-stat">
            <span>Net Flow phiên / MA10</span>
            <strong
              className="mono"
              style={{
                color:
                  flowSummary.flowSeries.length === 0
                    ? C_MUTED
                    : flowSummary.netFlowWindow >= 0
                      ? C_GOOD
                      : C_BAD,
              }}
            >
              {flowSummary.flowSeries.length > 0
                ? `${flowSummary.netFlowWindow >= 0 ? '+' : ''}${fmtVnd(flowSummary.netFlowWindow)} đ`
                : '—'}{' '}
              {histSummary?.netFlowMa10Vnd != null && (
                <span style={{ color: C_MUTED, fontWeight: 500, fontSize: 11 }}>
                  / {histSummary.netFlowMa10Vnd >= 0 ? '+' : ''}{fmtVnd(histSummary.netFlowMa10Vnd)}
                </span>
              )}
            </strong>
          </div>
        </div>
      </div>

      {flowSummary.contractAudit.flowState === 'DERIVED_ROOM' && (
        <div className="callout info" style={{ marginBottom: 12 }}>
          <ShieldAlert size={16} style={{ flexShrink: 0 }} />
          <span>
            <strong>Nguồn {provider} (Room-Delta Fallback):</strong> Bản ghi hiện tại chỉ mang <code>currentRoom/totalRoom</code> nên dòng tiền ngoại được suy diễn trực tiếp theo biến động room (<code>−Δf_remain × Mid</code>) và đối chiếu đường MA10.
          </span>
        </div>
      )}

      {/* Recharts Dual-Axis Chart */}
      <div className="fnf-chart-surface" data-testid="recharts-foreign-net-flow">
        {(tapeLoading || historyLoading) &&
        chartPoints.intradayPoints.length === 0 &&
        chartPoints.historyPoints.length === 0 ? (
          <div className="skeleton-bar" style={{ height: 300 }} aria-label="Đang tải dữ liệu Foreign Net Flow" />
        ) : effectiveMode === 'intraday' && chartPoints.intradayPoints.length > 0 ? (
          <ResponsiveContainer width="100%" height={315}>
            <ComposedChart
              data={chartPoints.intradayPoints}
              margin={{ top: 18, right: 24, left: 16, bottom: 8 }}
            >
              <CartesianGrid stroke="#2a2e39" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                minTickGap={28}
              />
              <YAxis
                yAxisId="left"
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                width={66}
                tickFormatter={(v: number) =>
                  hasIntradayFlow ? `${v.toFixed(1)}tỷ` : `${v.toFixed(roomAxisMeta.decimals)}%`
                }
                label={{
                  value: hasIntradayFlow ? 'Ròng & MA10 (tỷ đ)' : 'Room (%)',
                  angle: -90,
                  position: 'insideLeft',
                  dx: -8,
                  style: { textAnchor: 'middle', fill: '#94a3b8', fontSize: 11 },
                }}
              />
              <YAxis
                yAxisId="right"
                orientation="right"
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                width={72}
                domain={roomAxisMeta.domain}
                tickFormatter={(v: number) => `${v.toFixed(roomAxisMeta.decimals)}%`}
                label={{
                  value: hasIntradayFlow ? 'Room ngoại (%)' : 'Room TB 10p (%)',
                  angle: 90,
                  position: 'insideRight',
                  dx: 12,
                  style: { textAnchor: 'middle', fill: '#94a3b8', fontSize: 11 },
                }}
              />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                formatter={(value, name) => {
                  const label = String(name ?? '');
                  const n = Number(value);
                  if (!Number.isFinite(n)) return ['—', label];
                  if (label.includes('%')) return [`${n.toFixed(3)}%`, label];
                  if (label.includes('triệu')) return [`${n >= 0 ? '+' : ''}${n.toFixed(1)} triệu đ`, label];
                  return [`${n >= 0 ? '+' : ''}${n.toFixed(2)} tỷ đ`, label];
                }}
                labelFormatter={(lbl) => `Giờ phiên: ${lbl} UTC+7`}
              />
              <Legend wrapperStyle={{ fontSize: 11.5, paddingTop: 8 }} />
              {hasIntradayFlow && (
                <>
                  <ReferenceLine yAxisId="left" y={0} stroke="#475569" strokeWidth={1} />
                  {ma10DailyB !== null && (
                    <ReferenceLine
                      yAxisId="left"
                      y={ma10DailyB}
                      stroke="#f59e0b"
                      strokeDasharray="5 4"
                      strokeWidth={1.8}
                      label={{
                        value: `MA10 phiên (${ma10DailyB >= 0 ? '+' : ''}${ma10DailyB.toFixed(2)} tỷ)`,
                        fill: '#fbbf24',
                        fontSize: 11,
                        position: 'insideTopLeft',
                      }}
                    />
                  )}
                  <Bar
                    yAxisId="left"
                    dataKey="cumNetBillions"
                    name="Lũy kế ròng phiên (tỷ đ)"
                    fill="#26a69a"
                    barSize={8}
                    radius={[2, 2, 0, 0]}
                    isAnimationActive={false}
                  >
                    {chartPoints.intradayPoints.map((pt, idx) => (
                      <Cell
                        key={`fnf-bar-${idx}`}
                        fill={(pt.cumNetBillions ?? 0) >= 0 ? 'rgba(38, 166, 154, 0.78)' : 'rgba(239, 83, 80, 0.78)'}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="ma10Billions"
                    name="Mốc MA10 10 phiên (tỷ đ)"
                    stroke="#f59e0b"
                    strokeDasharray="5 4"
                    strokeWidth={2}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                </>
              )}
              <Line
                yAxisId={hasIntradayFlow ? 'right' : 'left'}
                type="monotone"
                dataKey="remainPct"
                name="% Room ngoại còn lại"
                stroke="#38bdf8"
                strokeWidth={2.3}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="histAvgRemainPct"
                name="% Room TB 10 phiên"
                stroke="#a78bfa"
                strokeDasharray="4 4"
                strokeWidth={1.7}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : chartPoints.historyPoints.length > 0 ? (
          <ResponsiveContainer width="100%" height={315}>
            <ComposedChart
              data={chartPoints.historyPoints}
              margin={{ top: 18, right: 24, left: 16, bottom: 8 }}
            >
              <CartesianGrid stroke="#2a2e39" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
              />
              <YAxis
                yAxisId="left"
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                width={66}
                tickFormatter={(v: number) =>
                  hasHistoryFlow ? `${v.toFixed(1)}tỷ` : `${v.toFixed(2)}đpt`
                }
                label={{
                  value: hasHistoryFlow ? 'Ròng phiên & MA10 (tỷ đ)' : 'Δ Room/phiên (đpt)',
                  angle: -90,
                  position: 'insideLeft',
                  dx: -8,
                  style: { textAnchor: 'middle', fill: '#94a3b8', fontSize: 11 },
                }}
              />
              <YAxis
                yAxisId="right"
                orientation="right"
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                width={72}
                domain={roomAxisMeta.domain}
                tickFormatter={(v: number) => `${v.toFixed(roomAxisMeta.decimals)}%`}
                label={{
                  value: 'Room còn lại (%)',
                  angle: 90,
                  position: 'insideRight',
                  dx: 12,
                  style: { textAnchor: 'middle', fill: '#94a3b8', fontSize: 11 },
                }}
              />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                formatter={(value, name) => {
                  const label = String(name ?? '');
                  const n = Number(value);
                  if (!Number.isFinite(n)) return ['—', label];
                  if (label.includes('%')) return [`${n.toFixed(3)}%`, label];
                  if (label.includes('đpt')) return [`${n >= 0 ? '+' : ''}${n.toFixed(2)} đpt`, label];
                  return [`${n >= 0 ? '+' : ''}${n.toFixed(2)} tỷ đ`, label];
                }}
                labelFormatter={(lbl) => `Phiên: ${lbl}`}
              />
              <Legend wrapperStyle={{ fontSize: 11.5, paddingTop: 8 }} />
              <ReferenceLine yAxisId="left" y={0} stroke="#475569" strokeWidth={1} />
              {hasHistoryFlow ? (
                <>
                  <Bar
                    yAxisId="left"
                    dataKey="sessionNetBillions"
                    name="Mua/bán ròng phiên (tỷ đ)"
                    fill="#26a69a"
                    barSize={22}
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  >
                    {chartPoints.historyPoints.map((pt, idx) => (
                      <Cell
                        key={`fnf-h-${idx}`}
                        fill={(pt.sessionNetBillions ?? 0) >= 0 ? 'rgba(38, 166, 154, 0.8)' : 'rgba(239, 83, 80, 0.8)'}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="ma10Billions"
                    name="MA10 dòng tiền (tỷ đ)"
                    stroke="#f59e0b"
                    strokeWidth={2.4}
                    dot={{ r: 3, fill: '#f59e0b' }}
                    connectNulls
                    isAnimationActive={false}
                  />
                </>
              ) : (
                <>
                  <Bar
                    yAxisId="left"
                    dataKey="dailyRoomDeltaPctPts"
                    name="Δ Room phiên (đpt)"
                    fill="#26a69a"
                    barSize={22}
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  >
                    {chartPoints.historyPoints.map((pt, idx) => (
                      <Cell
                        key={`fnf-rd-${idx}`}
                        fill={(pt.dailyRoomDeltaPctPts ?? 0) >= 0 ? 'rgba(38, 166, 154, 0.78)' : 'rgba(239, 83, 80, 0.78)'}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="roomDeltaMa10PctPts"
                    name="MA10 Δ Room (đpt)"
                    stroke="#f59e0b"
                    strokeWidth={2.2}
                    dot={{ r: 3, fill: '#f59e0b' }}
                    connectNulls
                    isAnimationActive={false}
                  />
                </>
              )}
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="remainPct"
                name="% Room ngoại còn lại"
                stroke="#38bdf8"
                strokeWidth={2.3}
                dot={{ r: 3.5, fill: '#38bdf8' }}
                connectNulls
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <div className="callout info" style={{ margin: 0 }}>
            Chưa có đủ dữ liệu room ngoại hoặc dòng tiền để dựng biểu đồ dual-axis cho {symbol}.
          </div>
        )}
      </div>

      <div className="fnf-footer-meta">
        <span>
          Room hiện hữu: <strong className="mono">{fmtShares(flowSummary.latestRemain)}</strong>{' '}
          ({flowSummary.latestRemainValueVnd != null ? `${fmtVnd(flowSummary.latestRemainValueVnd)} đ` : '—'})
        </span>
        <span aria-hidden="true">·</span>
        <span>
          Chuỗi 10 phiên:{' '}
          <strong className="mono">
            {(histSummary?.consecutiveBuyStreak ?? 0) > 0
              ? `+${histSummary.consecutiveBuyStreak} phiên mua ròng`
              : (histSummary?.consecutiveSellStreak ?? 0) > 0
                ? `${histSummary.consecutiveSellStreak} phiên bán ròng`
                : 'Cân bằng'}
          </strong>
        </span>
        {flowSummary.flowSeries.length > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {flowSummary.netFlowWindow >= 0 ? (
                <TrendingUp size={13} color={C_GOOD} />
              ) : (
                <TrendingDown size={13} color={C_BAD} />
              )}
              Tác động giá: <strong>{flowSummary.impulseStats.regimeVerdict}</strong>{' '}
              ({fmtNum(flowSummary.netParticipationPct, 1)}% GTGD)
            </span>
          </>
        )}
      </div>
    </div>
  );
};
