import React, { useEffect, useMemo, useState } from 'react';
import { Download, TrendingUp } from 'lucide-react';
import { PlotlyChart } from './PlotlyChart';
import { C_ACCENT, C_BAD, C_GOOD, C_MUTED, downloadCsv, fmtNum } from '../lib/format';

interface LhsHistoryAreaPanelProps {
  dataset: string;
  session: string;
  symbols: string[];
  preferredSymbol?: string;
}

type HistoryMetricMode = 'close' | 'mean';

export const LhsHistoryAreaPanel: React.FC<LhsHistoryAreaPanelProps> = ({
  dataset,
  session,
  symbols,
  preferredSymbol,
}) => {
  const [sym, setSym] = useState<string>(preferredSymbol || symbols[0] || '');
  const [metricMode, setMetricMode] = useState<HistoryMetricMode>('close');
  const [showContext, setShowContext] = useState<boolean>(true);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [err, setErr] = useState<string>('');
  const symbolsKey = useMemo(() => symbols.join(','), [symbols]);

  useEffect(() => {
    if (preferredSymbol && symbols.includes(preferredSymbol)) {
      setSym((prev) => (prev === preferredSymbol ? prev : preferredSymbol));
    }
  }, [preferredSymbol, symbolsKey, symbols]);

  useEffect(() => {
    if (symbols.length && (!sym || !symbols.includes(sym))) {
      setSym(symbols[0]);
    }
  }, [symbolsKey, symbols, sym]);

  useEffect(() => {
    if (!sym) {
      setData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErr('');
    const params = new URLSearchParams({
      symbol: sym,
      limit: '10',
    });
    if (dataset) params.set('dataset', dataset);
    if (symbolsKey) params.set('symbols', symbolsKey);
    fetch(`/api/liquidity/lhs-history?${params.toString()}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Không tải được diễn biến LHS 10 phiên');
        return d;
      })
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e) => {
        if (!cancelled) setErr(e?.message || 'Lỗi tải dữ liệu');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dataset, sym, symbolsKey]);

  const areaTraces = useMemo(() => {
    const series: any[] = data?.series || [];
    if (!series.length) return [];

    const xDates = series.map((p) => p.session);
    const yPrimary = series.map((p) => (metricMode === 'close' ? p.lhsClose : p.lhsMean));
    const traces: any[] = [];

    if (showContext) {
      const hasIqr = series.some((p) => p.lhsP25 !== null && p.lhsP75 !== null);
      if (hasIqr) {
        traces.push({
          type: 'scatter',
          mode: 'lines',
          x: xDates,
          y: series.map((p) => p.lhsP75),
          line: { width: 0, color: 'rgba(56, 189, 248, 0)' },
          showlegend: false,
          hoverinfo: 'skip',
        });
        traces.push({
          type: 'scatter',
          mode: 'lines',
          x: xDates,
          y: series.map((p) => p.lhsP25),
          fill: 'tonexty',
          fillcolor: 'rgba(56, 189, 248, 0.10)',
          line: { width: 0, color: 'rgba(56, 189, 248, 0)' },
          name: 'Biên độ nội phiên (P25–P75)',
          hovertemplate: 'Phiên %{x}<br>P25: %{y:.1f}<extra></extra>',
        });
      }
    }

    traces.push({
      type: 'scatter',
      mode: 'lines+markers',
      x: xDates,
      y: yPrimary,
      fill: 'tozeroy',
      fillcolor: 'rgba(56, 189, 248, 0.18)',
      name: metricMode === 'close' ? `${sym} · LHS cuối phiên` : `${sym} · LHS trung bình phiên`,
      line: { color: '#38bdf8', width: 2.8, shape: 'spline', smoothing: 0.35 },
      marker: {
        size: xDates.map((d) => (d === session ? 11 : 7)),
        symbol: xDates.map((d) => (d === session ? 'diamond' : 'circle')),
        color: xDates.map((d) => (d === session ? '#fbbf24' : '#38bdf8')),
        line: { color: '#070b14', width: 1.5 },
      },
      hovertemplate: `${sym} · Phiên %{x}<br>LHS: %{y:.1f}/100<extra></extra>`,
    });

    if (showContext && series.some((p) => p.watchlistMedian !== null)) {
      traces.push({
        type: 'scatter',
        mode: 'lines',
        x: xDates,
        y: series.map((p) => p.watchlistMedian),
        name: 'Trung vị Watchlist (cuối phiên)',
        line: { color: '#94a3b8', width: 1.8, dash: 'dash' },
        hovertemplate: 'Watchlist %{x}: %{y:.1f}/100<extra></extra>',
      });
    }

    return traces;
  }, [data, sym, session, metricMode, showContext]);

  const summary = data?.summary;
  const trendCls =
    summary?.trendLabel === 'Cải thiện'
      ? 'improving'
      : summary?.trendLabel === 'Suy yếu'
        ? 'weakening'
        : 'neutral';

  const deltaColor =
    summary?.deltaPts != null
      ? summary.deltaPts > 0.5
        ? C_GOOD
        : summary.deltaPts < -0.5
          ? C_BAD
          : '#f0f3fa'
      : '#f0f3fa';

  return (
    <div className="card-panel" id="lhs-10session-area-card">
      <div className="probe-header-row" style={{ marginBottom: 10 }}>
        <div>
          <div className="narrative-head" style={{ marginBottom: 4 }}>
            <span className="narrative-badge">Xu hướng Đa phiên</span>
            <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <TrendingUp size={15} color="#38bdf8" />
              Diễn biến điểm sức khỏe thanh khoản qua {data?.sessionsEvaluated ?? 10} phiên gần nhất
            </h3>
          </div>
          <div className="sec-note" style={{ margin: 0 }}>
            Theo dõi quỹ đạo sức khỏe thanh khoản của từng mã qua tối đa 10 phiên liên tiếp — nhận diện xu hướng cải thiện hoặc suy yếu so với trung vị toàn rổ.
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <label className="field-label" htmlFor="lhs-history-sym-select">
              Mã cổ phiếu
            </label>
            <select
              id="lhs-history-sym-select"
              className="select-input"
              value={sym}
              onChange={(e) => setSym(e.target.value)}
              style={{ minWidth: 96 }}
            >
              {symbols.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <span className="field-label">Kiểu thống kê</span>
            <div className="tv-seg-group" role="group" aria-label="Chọn chỉ số LHS lịch sử">
              <button
                type="button"
                className={`tv-seg-btn ${metricMode === 'close' ? 'active' : ''}`}
                aria-pressed={metricMode === 'close'}
                onClick={() => setMetricMode('close')}
              >
                LHS cuối phiên
              </button>
              <button
                type="button"
                className={`tv-seg-btn ${metricMode === 'mean' ? 'active' : ''}`}
                aria-pressed={metricMode === 'mean'}
                onClick={() => setMetricMode('mean')}
              >
                LHS trung bình
              </button>
            </div>
          </div>
          <div>
            <span className="field-label">Lớp tham chiếu</span>
            <button
              type="button"
              className={`tv-seg-btn ${showContext ? 'active' : ''}`}
              aria-pressed={showContext}
              onClick={() => setShowContext((v) => !v)}
              style={{ border: '1px solid var(--border)', borderRadius: 6, height: 32 }}
            >
              {showContext ? 'Ẩn P25–P75 & Rổ' : 'Hiện P25–P75 & Rổ'}
            </button>
          </div>
        </div>
      </div>

      {loading && <div className="skeleton-bar" aria-label="Đang tải diễn biến LHS 10 phiên" />}
      {err && <div className="callout warning">{err}</div>}

      {!loading && !err && data && data.validSessions === 0 && (
        <div className="callout info">
          Chưa có dữ liệu sức khỏe thanh khoản hợp lệ cho mã {sym} trong các phiên đã tổng hợp gần đây.
        </div>
      )}

      {!loading && !err && data && data.validSessions > 0 && (
        <>
          <div className="metric-grid" style={{ marginBottom: 12 }}>
            <div className="metric-card">
              <div className="m-label">LHS phiên mới nhất ({summary?.latestSession || '—'})</div>
              <div className="m-val" style={{ color: C_ACCENT }}>
                {summary?.latestLhs != null ? `${Number(summary.latestLhs).toFixed(1)}/100` : '—'}
              </div>
              <div className="m-delta">
                Phiên đầu cửa sổ: {summary?.firstLhs != null ? `${Number(summary.firstLhs).toFixed(1)}` : '—'}
              </div>
            </div>

            <div className="metric-card">
              <div className="m-label">Biến động {data.validSessions} phiên</div>
              <div className="m-val" style={{ color: deltaColor }}>
                {summary?.deltaPts != null
                  ? `${summary.deltaPts >= 0 ? '+' : ''}${Number(summary.deltaPts).toFixed(1)} điểm`
                  : '—'}
              </div>
              <div className="m-delta">
                Xu hướng (độ dốc):{' '}
                {summary?.slopePerSession != null
                  ? `${summary.slopePerSession >= 0 ? '+' : ''}${Number(summary.slopePerSession).toFixed(2)} đ/phiên`
                  : '—'}
              </div>
            </div>

            <div className="metric-card">
              <div className="m-label">Trung bình {data.validSessions} phiên</div>
              <div className="m-val">
                {summary?.avgCloseLhs != null ? `${Number(summary.avgCloseLhs).toFixed(1)}/100` : '—'}
              </div>
              <div className="m-delta">
                Đáy {summary?.weakestSession ? `${summary.weakestSession.lhs.toFixed(1)} (${summary.weakestSession.session.slice(5)})` : '—'} · Đỉnh{' '}
                {summary?.bestSession ? `${summary.bestSession.lhs.toFixed(1)} (${summary.bestSession.session.slice(5)})` : '—'}
              </div>
            </div>

            <div className="metric-card">
              <div className="m-label">Xu hướng thanh khoản</div>
              <div className="m-val" style={{ fontSize: 16 }}>
                <span className={`lhs-trend-pill ${trendCls}`}>{summary?.trendLabel || 'Ổn định'}</span>
              </div>
              <div className="m-delta">
                {summary?.driverComponent
                  ? `Động lực chính: ${summary.driverComponent.label} (${summary.driverComponent.deltaPctPts >= 0 ? '+' : ''}${summary.driverComponent.deltaPctPts.toFixed(1)}%)`
                  : 'Chuỗi phiên đơn'}
              </div>
            </div>
          </div>

          <PlotlyChart
            data={areaTraces}
            height={320}
            crosshair
            title={`${sym} · Quỹ đạo LHS qua ${data.sessionsEvaluated} phiên gần nhất (Điểm vàng = phiên đang xem ${session})`}
            layout={{
              xaxis: {
                type: 'category',
                title: 'Phiên giao dịch (YYYY-MM-DD)',
                range: [-0.35, Math.max((data.series?.length || 1) - 0.65, 0.5)],
              },
              yaxis: { range: [0, 102], title: 'Điểm LHS (0–100)' },
              legend: { orientation: 'h', yanchor: 'bottom', y: 1.02, x: 0 },
              margin: { l: 54, r: 52, t: 70, b: 56 },
            }}
            alt={`Biểu đồ miền diễn biến điểm sức khỏe thanh khoản LHS của ${sym} qua ${data.sessionsEvaluated} phiên gần nhất.`}
          />

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              marginTop: 8,
            }}
          >
            <div className="small-caption" style={{ margin: 0, color: C_MUTED }}>
              Vùng tô xanh = miền điểm LHS theo phiên · Vùng mờ P25–P75 = dao động nội phiên · Nét đứt = trung vị rổ quan sát.
            </div>
            <button
              type="button"
              className="btn"
              onClick={() =>
                downloadCsv(
                  `neoscope_lhs_history_${sym}_${data.sessionsEvaluated}s.csv`,
                  [
                    'symbol',
                    'session',
                    'lhs_close',
                    'lhs_mean',
                    'lhs_p25',
                    'lhs_median',
                    'lhs_p75',
                    'watchlist_median',
                    'delta_vs_watchlist',
                    'bars_count',
                  ],
                  (data.series || []).map((p: any) => [
                    sym,
                    p.session,
                    p.lhsClose != null ? Number(p.lhsClose).toFixed(2) : '',
                    p.lhsMean != null ? Number(p.lhsMean).toFixed(2) : '',
                    p.lhsP25 != null ? Number(p.lhsP25).toFixed(2) : '',
                    p.lhsMedian != null ? Number(p.lhsMedian).toFixed(2) : '',
                    p.lhsP75 != null ? Number(p.lhsP75).toFixed(2) : '',
                    p.watchlistMedian != null ? Number(p.watchlistMedian).toFixed(2) : '',
                    p.deltaVsWatchlist != null ? Number(p.deltaVsWatchlist).toFixed(2) : '',
                    p.barsCount,
                  ]),
                )
              }
            >
              <Download size={14} /> Xuất chuỗi LHS 10 phiên (.csv)
            </button>
          </div>
        </>
      )}
    </div>
  );
};
