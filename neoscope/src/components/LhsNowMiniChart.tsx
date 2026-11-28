import React from 'react';
import { Activity } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { C_BAD, C_GOOD, C_MUTED } from '../lib/format';
import type { Lhs5mChartModel } from '../lib/lhsHistory';

interface LhsNowMiniChartProps {
  model: Lhs5mChartModel;
}

const MINI_TOOLTIP_STYLE: React.CSSProperties = {
  background: '#131722',
  border: '1px solid #363a45',
  borderRadius: 6,
  padding: '6px 9px',
  fontSize: 11.5,
  color: '#f0f3fa',
  boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
};

export const LhsNowMiniChart: React.FC<LhsNowMiniChartProps> = ({ model }) => {
  const delta = model.delta5m;
  const strokeColor = delta !== null && delta < -0.05 ? C_BAD : C_GOOD;
  const deltaText =
    delta === null || !Number.isFinite(delta)
      ? '—'
      : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)}`;
  const sourceBadge =
    model.source === 'LIVE_SSE'
      ? 'Live SSE · 5 phút'
      : model.source === 'BARS_5M'
        ? 'Bar 1p · 5 phút'
        : 'Đang chờ dữ liệu';

  return (
    <section
      className="lhs-mini-card"
      id="lhs-now-5m-chart-card"
      aria-label="Biến động LHS trung vị trong 5 phút gần nhất"
    >
      <div className="lhs-mini-summary">
        <div className="lhs-mini-head">
          <span className="narrative-badge" style={{ marginBottom: 0 }}>
            <Activity size={11} style={{ marginRight: 4, verticalAlign: '-1px' }} />
            {sourceBadge}
          </span>
          <span className="lhs-mini-count mono">{model.points.length} mẫu</span>
        </div>

        <h4 className="lhs-mini-title">Biến động LHS trung vị (5m)</h4>

        <div className="lhs-mini-readout">
          <span className="lhs-mini-val mono" style={{ color: strokeColor }}>
            {model.latest !== null ? `${model.latest.toFixed(1)}` : '—'}
            <span className="lhs-mini-unit">/100</span>
          </span>
          <span
            className="lhs-mini-delta mono"
            style={{
              color: delta !== null && delta < -0.05 ? '#ff8a80' : '#4dd0c1',
              background:
                delta !== null && delta < -0.05
                  ? 'rgba(239, 83, 80, 0.14)'
                  : 'rgba(38, 166, 154, 0.14)',
              borderColor:
                delta !== null && delta < -0.05
                  ? 'rgba(239, 83, 80, 0.32)'
                  : 'rgba(38, 166, 154, 0.32)',
            }}
          >
            {deltaText} đ (5m)
          </span>
        </div>

        <div className="lhs-mini-meta mono">
          <span>
            Biên độ:{' '}
            <strong style={{ color: '#e8f0fc' }}>
              {model.min !== null && model.max !== null
                ? `${model.min.toFixed(1)}–${model.max.toFixed(1)}`
                : '—'}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            TB:{' '}
            <strong style={{ color: '#e8f0fc' }}>
              {model.mean !== null ? model.mean.toFixed(1) : '—'}
            </strong>
          </span>
        </div>
      </div>

      <div className="lhs-mini-chart-wrap" data-testid="recharts-lhs-now-5m">
        {model.points.length > 0 ? (
          <ResponsiveContainer width="100%" height={116}>
            <LineChart
              data={model.points}
              margin={{ top: 8, right: 12, left: 0, bottom: 2 }}
            >
              <CartesianGrid stroke="#252936" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 10.5 }}
                minTickGap={34}
                tickLine={false}
              />
              <YAxis
                stroke="#787b86"
                tick={{ fill: '#94a3b8', fontSize: 10.5 }}
                width={38}
                domain={model.domain}
                tickFormatter={(v: number) => v.toFixed(1)}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                contentStyle={MINI_TOOLTIP_STYLE}
                formatter={(value) => [`${Number(value).toFixed(2)} / 100`, 'LHS trung vị']}
                labelFormatter={(lbl) => `Lúc ${lbl} UTC+7`}
              />
              {model.mean !== null && (
                <ReferenceLine
                  y={model.mean}
                  stroke="#64748b"
                  strokeDasharray="4 4"
                  strokeWidth={1}
                />
              )}
              <Line
                type="monotone"
                dataKey="lhs"
                name="lhsNow"
                stroke={strokeColor}
                strokeWidth={2.2}
                dot={model.points.length <= 6 ? { r: 2.5, fill: strokeColor } : false}
                activeDot={{ r: 4.5, stroke: '#131722', strokeWidth: 1.5, fill: strokeColor }}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div
            className="small-caption"
            style={{ margin: 0, color: C_MUTED, textAlign: 'center', paddingTop: 40 }}
          >
            Đang thu thập chuỗi biến động LHS trung vị 5 phút gần nhất…
          </div>
        )}
      </div>
    </section>
  );
};
