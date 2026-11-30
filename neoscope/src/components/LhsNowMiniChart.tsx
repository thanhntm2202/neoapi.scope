import React, { useId } from 'react';
import { Activity } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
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
  background: '#0b1120',
  border: '1px solid rgba(56, 189, 248, 0.35)',
  borderRadius: 7,
  padding: '6px 10px',
  fontSize: 11.5,
  color: '#f8fafc',
  boxShadow: '0 10px 26px rgba(2, 6, 23, 0.72)',
};

export const LhsNowMiniChart: React.FC<LhsNowMiniChartProps> = ({ model }) => {
  const gradId = useId().replace(/:/g, '');
  const fillGradId = `lhs-area-${gradId}`;
  const delta = model.delta5m;
  const isWeak = delta !== null && delta < -0.05;
  const strokeColor = isWeak ? C_BAD : C_GOOD;
  const deltaText =
    delta === null || !Number.isFinite(delta)
      ? '—'
      : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)}`;
  const sourceBadge =
    model.source === 'LIVE_SSE'
      ? 'Trực tiếp · 5 phút'
      : model.source === 'BARS_5M'
        ? 'Nến 1 phút · 5 phút'
        : 'Đang chờ dữ liệu';

  return (
    <section
      className="lhs-mini-card"
      id="lhs-now-5m-chart-card"
      aria-label="Biến động sức khỏe thanh khoản trung vị trong 5 phút gần nhất"
    >
      <div className="lhs-mini-summary">
        <div className="lhs-mini-head">
          <span className="narrative-badge" style={{ marginBottom: 0 }}>
            <Activity size={11} style={{ marginRight: 4, verticalAlign: '-1px' }} />
            {sourceBadge}
          </span>
          <span className="lhs-mini-count mono">{model.points.length} mẫu</span>
        </div>

        <h4 className="lhs-mini-title">Sức khỏe thanh khoản trung vị (5 phút)</h4>

        <div className="lhs-mini-readout">
          <span className="lhs-mini-val mono" style={{ color: strokeColor }}>
            {model.latest !== null ? `${model.latest.toFixed(1)}` : '—'}
            <span className="lhs-mini-unit">/100</span>
          </span>
          <span
            className="lhs-mini-delta mono"
            style={{
              color: isWeak ? '#fca5a5' : '#6ee7b7',
              background: isWeak ? 'rgba(248, 113, 113, 0.14)' : 'rgba(52, 211, 153, 0.14)',
              borderColor: isWeak ? 'rgba(248, 113, 113, 0.34)' : 'rgba(52, 211, 153, 0.34)',
            }}
          >
            {deltaText} điểm (5p)
          </span>
        </div>

        <div className="lhs-mini-meta mono">
          <span>
            Biên độ:{' '}
            <strong style={{ color: '#f8fafc' }}>
              {model.min !== null && model.max !== null
                ? `${model.min.toFixed(1)}–${model.max.toFixed(1)}`
                : '—'}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            TB:{' '}
            <strong style={{ color: '#f8fafc' }}>
              {model.mean !== null ? model.mean.toFixed(1) : '—'}
            </strong>
          </span>
        </div>
      </div>

      <div className="lhs-mini-chart-wrap" data-testid="recharts-lhs-now-5m">
        {model.points.length > 0 ? (
          <ResponsiveContainer width="100%" height={116}>
            <AreaChart
              data={model.points}
              margin={{ top: 8, right: 12, left: 0, bottom: 2 }}
            >
              <defs>
                <linearGradient id={fillGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={strokeColor} stopOpacity={0.35} />
                  <stop offset="95%" stopColor={strokeColor} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="rgba(148, 163, 184, 0.10)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#8b99b0"
                tick={{ fill: '#94a3b8', fontSize: 10.5 }}
                minTickGap={34}
                tickLine={false}
              />
              <YAxis
                stroke="#8b99b0"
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
                labelFormatter={(lbl) => `Lúc ${lbl} (UTC+7)`}
              />
              {model.mean !== null && (
                <ReferenceLine
                  y={model.mean}
                  stroke="#64748b"
                  strokeDasharray="4 4"
                  strokeWidth={1}
                />
              )}
              <Area
                type="monotone"
                dataKey="lhs"
                name="LHS trung vị"
                stroke={strokeColor}
                strokeWidth={2.2}
                fill={`url(#${fillGradId})`}
                dot={model.points.length <= 6 ? { r: 2.5, fill: strokeColor } : false}
                activeDot={{ r: 4.5, stroke: '#0b1120', strokeWidth: 1.5, fill: strokeColor }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div
            className="small-caption"
            style={{ margin: 0, color: C_MUTED, textAlign: 'center', paddingTop: 40 }}
          >
            Đang thu thập biến động thanh khoản trung vị trong 5 phút gần nhất…
          </div>
        )}
      </div>
    </section>
  );
};
