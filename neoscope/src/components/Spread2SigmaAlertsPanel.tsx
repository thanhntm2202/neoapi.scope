import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CandlestickChart, Download } from 'lucide-react';
import { PlotlyChart } from './PlotlyChart';
import { KpiGrid } from './ThemeParts';
import { C_ACCENT, C_BAD, C_GOOD, C_LARGE, downloadCsv, fmtNum, fmtVnHms } from '../lib/format';

interface Spread2SigmaAlertsPanelProps {
  dataset: string;
  session: string;
  symbols: string[];
  onSimulateAtAlert?: (symbol: string, tsMs: number) => void;
}

export const Spread2SigmaAlertsPanel: React.FC<Spread2SigmaAlertsPanelProps> = ({
  dataset,
  session,
  symbols,
  onSimulateAtAlert,
}) => {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [err, setErr] = useState<string>('');
  const [symFilter, setSymFilter] = useState<string>('ALL');
  const symbolsKey = useMemo(() => symbols.join(','), [symbols]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    setLoading(true);
    setErr('');
    const params = new URLSearchParams({ session, sigma: '2' });
    if (dataset) params.set('dataset', dataset);
    if (symbolsKey) params.set('symbols', symbolsKey);
    fetch(`/api/alerts/spread-2sigma?${params.toString()}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Không tính được cảnh báo Spread +2σ');
        return d;
      })
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e) => {
        if (!cancelled) setErr(e?.message || 'Lỗi tải cảnh báo Spread +2σ');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dataset, session, symbolsKey]);

  const baselines: any[] = useMemo(() => data?.baselines || [], [data]);
  const allAlerts: any[] = useMemo(() => data?.alerts || [], [data]);
  const filteredAlerts = useMemo(
    () => (symFilter === 'ALL' ? allAlerts : allAlerts.filter((a) => a.symbol === symFilter)),
    [allAlerts, symFilter],
  );

  const maxZSession = useMemo(() => {
    let best: { symbol: string; z: number } | null = null;
    for (const b of baselines) {
      if (typeof b.maxZ === 'number' && Number.isFinite(b.maxZ)) {
        if (!best || b.maxZ > best.z) best = { symbol: b.symbol, z: b.maxZ };
      }
    }
    return best;
  }, [baselines]);

  const comparisonChart = useMemo(() => {
    if (!baselines.length) return [];
    const ordered = [...baselines].sort((a, b) => (b.maxSpreadBps ?? 0) - (a.maxSpreadBps ?? 0));
    const xs = ordered.map((b) => b.symbol);
    return [
      {
        type: 'bar',
        name: 'TB 10 phiên (μ)',
        x: xs,
        y: ordered.map((b) => b.meanSpreadBps ?? 0),
        marker: { color: C_LARGE },
      },
      {
        type: 'bar',
        name: 'Ngưỡng +2σ (μ + 2σ)',
        x: xs,
        y: ordered.map((b) => b.threshold2SigmaBps ?? 0),
        marker: { color: '#fbbf24' },
      },
      {
        type: 'bar',
        name: `Spread đỉnh ${data?.targetSession || session} (đỏ = vượt +2σ)`,
        x: xs,
        y: ordered.map((b) => b.maxSpreadBps ?? 0),
        marker: {
          color: ordered.map((b) => (b.status === 'ALERT' ? C_BAD : C_GOOD)),
        },
      },
    ];
  }, [baselines, data?.targetSession, session]);

  const windowSessions: string[] = data?.windowSessions || [];
  const windowLabel =
    windowSessions.length > 0
      ? `${windowSessions.length} phiên gần nhất (${windowSessions[0]} → ${windowSessions[windowSessions.length - 1]})`
      : '10 phiên gần nhất';

  return (
    <div className="card-panel" id="spread-2sigma-card" style={{ marginTop: 20 }}>
      <div className="h2h-header-row" style={{ marginBottom: 10 }}>
        <div>
          <div className="narrative-head" style={{ marginBottom: 4 }}>
            <span className="narrative-badge">
              <AlertTriangle size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
              <span>
                Quy tắc thống kê 10 phiên · Ngưỡng{' '}
                <span style={{ textTransform: 'none' }}>+2σ</span>
              </span>
            </span>
            <h4 className="narrative-title">
              Cảnh báo chênh lệch mua–bán giãn rộng bất thường (&gt; 2 độ lệch chuẩn)
            </h4>
          </div>
          <p className="small-caption" style={{ margin: 0 }}>
            Tính mức trung bình (μ) và biên dao động chuẩn (σ) của chênh lệch mua–bán trên{' '}
            <strong>{windowLabel}</strong> trong giờ khớp lệnh liên tục, phát hiện các nhịp giãn rộng bất thường tại phiên <strong>{data?.targetSession || session}</strong>.
          </p>
        </div>

        {allAlerts.length > 0 && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              downloadCsv(
                `neoscope_spread_2sigma_${data?.targetSession || session}.csv`,
                [
                  'severity',
                  'session_date',
                  'ts_peak',
                  'symbol',
                  'bid1',
                  'ask1',
                  'spread_bps',
                  'mean_10d_bps',
                  'std_10d_bps',
                  'threshold_2sigma_bps',
                  'excess_bps',
                  'z_score',
                  'tick_count',
                  'duration_s',
                ],
                filteredAlerts.map((a) => [
                  a.severity,
                  a.session_date,
                  a.ts,
                  a.symbol,
                  a.bid1 ?? '',
                  a.ask1 ?? '',
                  fmtNum(a.spreadBps, 2),
                  fmtNum(a.mean10dBps, 2),
                  fmtNum(a.std10dBps, 2),
                  fmtNum(a.threshold2SigmaBps, 2),
                  fmtNum(a.excessBps, 2),
                  fmtNum(a.zScore, 2),
                  a.tickCount,
                  a.durationS,
                ]),
              )
            }
          >
            <Download size={14} /> Xuất CSV cảnh báo +2σ
          </button>
        )}
      </div>

      {loading && <div className="skeleton-bar" aria-label="Đang tính cảnh báo Spread +2σ" />}
      {err && <div className="callout warning">{err}</div>}

      {!loading && !err && data && (
        <>
          <KpiGrid
            cards={[
              {
                label: 'Sự kiện vượt +2 độ lệch chuẩn',
                value: String(data.totalAlerts ?? 0),
                sub: `${data.criticalCount ?? 0} nghiêm trọng (≥3σ) · ${data.warningCount ?? 0} cảnh báo`,
                color: data.totalAlerts > 0 ? C_BAD : C_GOOD,
              },
              {
                label: 'Mã vượt ngưỡng +2σ',
                value: `${data.alertedSymbolsCount ?? 0}/${baselines.length}`,
                sub: `trong phiên ${data.targetSession}`,
                color: '#fbbf24',
              },
              {
                label: 'Mức đột biến đỉnh phiên',
                value: maxZSession ? `${maxZSession.z.toFixed(2)}σ` : '—',
                sub: maxZSession ? `Mã ${maxZSession.symbol}` : 'Chưa có dữ liệu',
                color: C_ACCENT,
              },
              {
                label: 'Cửa sổ tính ngưỡng',
                value: `${windowSessions.length} phiên`,
                sub: windowSessions.length >= 10 ? 'Đủ chuẩn 10 phiên' : 'Tối đa số phiên hiện có',
                color: C_LARGE,
              },
            ]}
          />

          {comparisonChart.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <PlotlyChart
                data={comparisonChart}
                height={300}
                title={`So sánh Spread đỉnh phiên ${data.targetSession} vs Ngưỡng +2σ (${windowSessions.length} phiên gần nhất)`}
                layout={{
                  barmode: 'group',
                  xaxis: { title: 'Mã cổ phiếu' },
                  yaxis: { title: 'Bid-Ask Spread (bps)' },
                  legend: { orientation: 'h', yanchor: 'bottom', y: 1.02, x: 0 },
                  margin: { l: 54, r: 18, t: 62, b: 44 },
                }}
                alt="Biểu đồ so sánh trung bình spread 10 phiên, ngưỡng +2σ và spread đỉnh trong phiên."
              />
            </div>
          )}

          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="neo-table compact">
              <thead>
                <tr>
                  <th>Mã</th>
                  <th>Nhóm</th>
                  <th className="num">Mẫu ({windowSessions.length} phiên)</th>
                  <th className="num">TB 10 phiên (μ)</th>
                  <th className="num">Độ lệch chuẩn (σ)</th>
                  <th className="num">Ngưỡng +2σ</th>
                  <th className="num">Đỉnh phiên</th>
                  <th className="num">Z đỉnh</th>
                  <th className="num">Số đợt (&gt;+2σ)</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {baselines.map((b) => (
                  <tr key={b.symbol}>
                    <td className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>
                      {b.symbol}
                    </td>
                    <td>{b.group === 'thin' ? 'Midcap mỏng' : 'VN30 lớn'}</td>
                    <td className="num">{Number(b.nSamples10d || 0).toLocaleString('en-US')}</td>
                    <td className="num">{fmtNum(b.meanSpreadBps, 2)} bps</td>
                    <td className="num">{fmtNum(b.stdSpreadBps, 2)} bps</td>
                    <td className="num" style={{ fontWeight: 700, color: '#fbbf24' }}>
                      {fmtNum(b.threshold2SigmaBps, 2)} bps
                    </td>
                    <td className="num">{fmtNum(b.maxSpreadBps, 2)} bps</td>
                    <td className="num" style={{ fontWeight: 700, color: b.status === 'ALERT' ? '#f87171' : '#e2e8f0' }}>
                      {b.maxZ !== null ? `${fmtNum(b.maxZ, 2)}σ` : '—'}
                    </td>
                    <td className="num">{b.episodeCount}</td>
                    <td>
                      <span
                        className={`rank-delta-chip ${
                          b.status === 'ALERT' ? 'down' : b.status === 'NORMAL' ? 'up' : 'flat'
                        }`}
                      >
                        {b.status === 'ALERT'
                          ? 'VƯỢT +2σ'
                          : b.status === 'NORMAL'
                            ? 'Bình thường'
                            : 'Thiếu mẫu'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ marginTop: 14 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                marginBottom: 8,
              }}
            >
              <h5 style={{ margin: 0, color: '#f0f3fa', fontSize: 13.5 }}>
                Chi tiết sự kiện Bid-Ask Spread vượt ngưỡng +2σ trong phiên {data.targetSession}
              </h5>
              {allAlerts.length > 0 && (
                <div className="symbol-chips" role="group" aria-label="Lọc cảnh báo +2σ theo mã">
                  <button
                    type="button"
                    className={`sym-chip ${symFilter === 'ALL' ? 'selected large' : ''}`}
                    onClick={() => setSymFilter('ALL')}
                  >
                    Tất cả ({allAlerts.length})
                  </button>
                  {Array.from(new Set(allAlerts.map((a) => a.symbol))).map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={`sym-chip ${symFilter === s ? 'selected large' : ''}`}
                      onClick={() => setSymFilter(s)}
                    >
                      {s} ({allAlerts.filter((a) => a.symbol === s).length})
                    </button>
                  ))}
                </div>
              )}
            </div>

            {filteredAlerts.length === 0 ? (
              <div className="callout info">
                Không có mã nào vượt ngưỡng Bid-Ask Spread +2σ trong phiên {data.targetSession}.
              </div>
            ) : (
              <div className="table-wrap table-scroll">
                <table className="neo-table compact">
                  <thead>
                    <tr>
                      <th>Mức độ</th>
                      <th>Giờ đỉnh (UTC+7)</th>
                      <th>Mã</th>
                      <th className="num">Bid₁ / Ask₁</th>
                      <th className="num">Spread đỉnh</th>
                      <th className="num">Ngưỡng +2σ</th>
                      <th className="num">Vượt ngưỡng</th>
                      <th className="num">Z-score</th>
                      <th className="num">Thời lượng</th>
                      {onSimulateAtAlert && <th>Hành động</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAlerts.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <span
                            className={`rank-delta-chip ${a.severity === 'CRITICAL' ? 'down' : 'flat'}`}
                            style={
                              a.severity === 'WARNING'
                                ? { background: 'rgba(251, 191, 36, 0.16)', color: '#fbbf24' }
                                : undefined
                            }
                          >
                            {a.severity === 'CRITICAL' ? 'Nghiêm trọng (≥3σ)' : 'Cảnh báo (>2σ)'}
                          </span>
                        </td>
                        <td className="mono">{fmtVnHms(a.ts)}</td>
                        <td className="mono" style={{ fontWeight: 700, color: '#f0f3fa' }}>
                          {a.symbol}
                        </td>
                        <td className="num mono">
                          {a.bid1 && a.ask1
                            ? `${Math.round(a.bid1).toLocaleString('en-US')} / ${Math.round(a.ask1).toLocaleString('en-US')}`
                            : '—'}
                        </td>
                        <td className="num" style={{ fontWeight: 700, color: '#f87171' }}>
                          {fmtNum(a.spreadBps, 2)} bps
                        </td>
                        <td className="num">{fmtNum(a.threshold2SigmaBps, 2)} bps</td>
                        <td className="num">+{fmtNum(a.excessBps, 2)} bps</td>
                        <td className="num" style={{ fontWeight: 700 }}>
                          {fmtNum(a.zScore, 2)}σ
                        </td>
                        <td className="num">
                          {a.tickCount} nhịp ({a.durationS}s)
                        </td>
                        {onSimulateAtAlert && (
                          <td>
                            <button
                              type="button"
                              className="tv-tool-btn"
                              onClick={() => onSimulateAtAlert(a.symbol, a.ts_ms)}
                              aria-label={`Mô phỏng chi phí ${a.symbol} lúc ${fmtVnHms(a.ts)}`}
                            >
                              <CandlestickChart size={12} /> Mô phỏng
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
