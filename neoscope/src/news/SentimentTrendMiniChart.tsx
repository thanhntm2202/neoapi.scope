import React, { useId } from 'react';
import { Minus, TrendingDown, TrendingUp } from 'lucide-react';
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
import type { DailySentimentPoint, SentimentTrend7dSummary } from './newsSentiment';

export interface SentimentTrendMiniChartProps {
  trend: SentimentTrend7dSummary;
  filterQuery?: string;
}

function formatSigned(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value > 0) return `+${value.toFixed(2)}`;
  return value.toFixed(2);
}

interface TooltipPayloadEntry {
  payload?: DailySentimentPoint;
}

const TrendTooltip: React.FC<{ active?: boolean; payload?: TooltipPayloadEntry[] }> = ({
  active,
  payload,
}) => {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const pt = payload[0].payload;
  const scoreColor =
    pt.avgScore === null ? '#94a3b8' : pt.avgScore > 0 ? '#34d399' : pt.avgScore < 0 ? '#f87171' : '#38bdf8';

  return (
    <div className="ns-trend-tooltip">
      <div className="ns-trend-tt-date mono">
        Ngày {pt.label} · {pt.dateKey}
      </div>
      {pt.articleCount > 0 ? (
        <>
          <div className="ns-trend-tt-score mono" style={{ color: scoreColor }}>
            Điểm TB cường độ: {formatSigned(pt.avgScore)}
          </div>
          <div className="ns-trend-tt-meta mono">
            {pt.articleCount} bài · {pt.posCount} tích cực · {pt.neuCount} trung tính · {pt.negCount} tiêu cực
          </div>
        </>
      ) : (
        <div className="ns-trend-tt-meta">Không có tin trong bộ lọc ngày này</div>
      )}
    </div>
  );
};

export const SentimentTrendMiniChart: React.FC<SentimentTrendMiniChartProps> = ({
  trend,
  filterQuery,
}) => {
  const uid = useId().replace(/:/g, '');
  const strokeGradId = `ns-trend-stroke-${uid}`;
  const fillGradId = `ns-trend-fill-${uid}`;

  const [minY, maxY] = trend.domain;
  const zeroOffset =
    maxY <= 0 ? 0 : minY >= 0 ? 1 : Number((maxY / (maxY - minY)).toFixed(4));

  const latestColor =
    trend.latestAvgScore === null
      ? '#94a3b8'
      : trend.latestAvgScore > 0
        ? '#34d399'
        : trend.latestAvgScore < 0
          ? '#f87171'
          : '#38bdf8';

  const shiftIcon =
    trend.shiftDirection === 'improving' ? (
      <TrendingUp size={13} />
    ) : trend.shiftDirection === 'worsening' ? (
      <TrendingDown size={13} />
    ) : (
      <Minus size={13} />
    );

  const shiftClass =
    trend.shiftDirection === 'improving'
      ? 'is-up'
      : trend.shiftDirection === 'worsening'
        ? 'is-down'
        : 'is-flat';

  return (
    <section
      className="ns-trend-card"
      data-testid="news-sentiment-trend-7d"
      aria-label="Biểu đồ xu hướng tâm lý thị trường 7 ngày"
    >
      <div className="ns-trend-summary">
        <div className="ns-trend-kicker">
          <span className="ns-trend-title">Xu hướng tâm lý 7 ngày</span>
          <span className={`ns-trend-shift ${shiftClass}`}>
            {shiftIcon}
            <span>{trend.shiftLabel}</span>
          </span>
        </div>

        <div className="ns-trend-readout">
          <span className="ns-trend-val mono" style={{ color: latestColor }}>
            {formatSigned(trend.latestAvgScore)}
          </span>
          <span className="ns-trend-unit">điểm TB/bài mới nhất</span>
          {trend.shiftDelta !== null && (
            <span className={`ns-trend-delta mono ${shiftClass}`}>
              {formatSigned(trend.shiftDelta)} so với đầu 7N
            </span>
          )}
        </div>

        <div className="ns-trend-meta mono">
          <span>{trend.totalArticles} tin trong 7 ngày</span>
          <span aria-hidden="true">·</span>
          <span>{trend.activeDays}/7 ngày có dữ liệu</span>
          <span aria-hidden="true">·</span>
          <span>TB toàn kỳ {formatSigned(trend.overallAvgScore)}</span>
          {filterQuery?.trim() ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Đang lọc &ldquo;{filterQuery.trim()}&rdquo;</span>
            </>
          ) : null}
        </div>
      </div>

      <div className="ns-trend-chart">
        {trend.totalArticles > 0 ? (
          <ResponsiveContainer width="100%" height={112}>
            <AreaChart data={trend.days} margin={{ top: 8, right: 10, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id={strokeGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset={0} stopColor="#34d399" stopOpacity={1} />
                  <stop offset={zeroOffset} stopColor="#34d399" stopOpacity={1} />
                  <stop offset={zeroOffset} stopColor="#f87171" stopOpacity={1} />
                  <stop offset={1} stopColor="#f87171" stopOpacity={1} />
                </linearGradient>
                <linearGradient id={fillGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset={0} stopColor="#34d399" stopOpacity={0.3} />
                  <stop offset={zeroOffset} stopColor="#34d399" stopOpacity={0.04} />
                  <stop offset={zeroOffset} stopColor="#f87171" stopOpacity={0.04} />
                  <stop offset={1} stopColor="#f87171" stopOpacity={0.32} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="rgba(148, 163, 184, 0.1)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#64748b"
                tick={{ fill: '#94a3b8', fontSize: 10.5 }}
                tickLine={false}
                axisLine={{ stroke: 'rgba(148, 163, 184, 0.2)' }}
              />
              <YAxis
                stroke="#64748b"
                tick={{ fill: '#94a3b8', fontSize: 10.5 }}
                width={36}
                domain={trend.domain}
                tickFormatter={(v: number) => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1))}
                tickLine={false}
                axisLine={false}
              />
              <ReferenceLine
                y={0}
                stroke="rgba(148, 163, 184, 0.42)"
                strokeDasharray="4 4"
                strokeWidth={1}
              />
              <Tooltip content={<TrendTooltip />} />
              <Area
                type="monotone"
                dataKey="avgScore"
                name="Điểm TB ngày"
                stroke={`url(#${strokeGradId})`}
                strokeWidth={2.2}
                fill={`url(#${fillGradId})`}
                connectNulls
                dot={(dotProps) => {
                  const { cx, cy, payload } = dotProps as {
                    cx?: number;
                    cy?: number;
                    payload?: DailySentimentPoint;
                  };
                  if (cx === undefined || cy === undefined || !payload || payload.avgScore === null) {
                    return <g key={`empty-${payload?.dateKey ?? Math.random()}`} />;
                  }
                  const fill =
                    payload.avgScore > 0 ? '#34d399' : payload.avgScore < 0 ? '#f87171' : '#38bdf8';
                  return (
                    <circle
                      key={payload.dateKey}
                      cx={cx}
                      cy={cy}
                      r={3}
                      fill={fill}
                      stroke="#0b1120"
                      strokeWidth={1.2}
                    />
                  );
                }}
                activeDot={{ r: 5, stroke: '#0b1120', strokeWidth: 1.5, fill: '#38bdf8' }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="ns-trend-empty">
            Chưa có bài viết trong 7 ngày khớp bộ lọc hiện tại.
          </div>
        )}
      </div>
    </section>
  );
};
