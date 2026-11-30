import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, CalendarRange, TrendingUp } from 'lucide-react';
import { PlotlyChart } from './PlotlyChart';
import { fmtNum, fmtVnd } from '../lib/format';

interface SessionCapabilityItem {
  date: string;
  name: string;
  hasBookSnapshots: boolean;
  hasRawReplay: boolean;
  isMerged: boolean;
  isRecovered: boolean;
}

interface SessionComparisonPanelProps {
  dataset: string;
  sessionA: string;
  sessions: string[];
  sessionCapabilities?: SessionCapabilityItem[];
  symbol: string;
  side: 1 | -1;
  notional: number;
  targetTsMsA?: number;
  feeRate: number;
  participationRate: number;
  replenishmentRate: number;
  riskAversion: number;
  onSelectSession?: (session: string) => void;
}

type IntradayCompareMetric = 'vol1mBps' | 'spreadBps' | 'depthTotalB' | 'valuePerMinB';

const METRIC_TABS: { id: IntradayCompareMetric; label: string; unit: string }[] = [
  { id: 'vol1mBps', label: 'Biến động 1m σ', unit: 'bps' },
  { id: 'spreadBps', label: 'Spread TB', unit: 'bps' },
  { id: 'depthTotalB', label: 'Độ sâu 3 mức', unit: 'tỷ đ' },
  { id: 'valuePerMinB', label: 'Thanh khoản GT/p', unit: 'tỷ đ/p' },
];

function fmtDelta(val: number | null, decimals = 2, suffix = ''): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(decimals)}${suffix}`;
}

export const SessionComparisonPanel: React.FC<SessionComparisonPanelProps> = ({
  dataset,
  sessionA,
  sessions,
  sessionCapabilities = [],
  symbol,
  side,
  notional,
  targetTsMsA,
  feeRate,
  participationRate,
  replenishmentRate,
  riskAversion,
  onSelectSession,
}) => {
  const orderedOtherSessions = useMemo(() => {
    const capMap = new Map(sessionCapabilities.map((c) => [c.date, c]));
    return sessions
      .filter((s) => s !== sessionA)
      .sort((a, b) => {
        const bookA = capMap.get(a)?.hasBookSnapshots ? 1 : 0;
        const bookB = capMap.get(b)?.hasBookSnapshots ? 1 : 0;
        if (bookA !== bookB) return bookB - bookA;
        return b.localeCompare(a);
      });
  }, [sessions, sessionA, sessionCapabilities]);

  const [sessionB, setSessionB] = useState<string>(orderedOtherSessions[0] || '');
  const [intradayMetric, setIntradayMetric] = useState<IntradayCompareMetric>('vol1mBps');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [err, setErr] = useState<string>('');

  useEffect(() => {
    if (!orderedOtherSessions.length) {
      setSessionB((prev) => (prev === '' ? prev : ''));
      return;
    }
    if (!sessionB || sessionB === sessionA || !orderedOtherSessions.includes(sessionB)) {
      const next = orderedOtherSessions[0];
      setSessionB((prev) => (prev === next ? prev : next));
    }
  }, [orderedOtherSessions, sessionA, sessionB]);

  useEffect(() => {
    if (!sessionA || !sessionB || sessionA === sessionB || !symbol) {
      setData(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setErr('');
    fetch('/api/execution/compare-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        dataset,
        sessionA,
        sessionB,
        symbol,
        side,
        notional,
        targetTsMsA,
        feeRate,
        participationRate,
        replenishmentRate,
        riskAversion,
      }),
    })
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error || 'Không so sánh được hai phiên giao dịch');
        return json;
      })
      .then((json) => {
        setData(json);
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') {
          setErr(e?.message || 'Lỗi tải dữ liệu so sánh phiên');
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [
    dataset,
    sessionA,
    sessionB,
    symbol,
    side,
    notional,
    targetTsMsA,
    feeRate,
    participationRate,
    replenishmentRate,
    riskAversion,
  ]);

  const costCurveTraces = useMemo(() => {
    const curveA: any[] = data?.sessionA?.execution?.costCurve || [];
    const curveB: any[] = data?.sessionB?.execution?.costCurve || [];
    if (!curveA.length && !curveB.length) return [];
    const refCurve = curveA.length ? curveA : curveB;
    const xLabels = refCurve.map((c: any) => fmtVnd(c.notional));
    const traces: any[] = [];
    if (curveA.length) {
      traces.push({
        x: xLabels,
        y: curveA.map((c: any) => (c.e_is_bps != null ? c.e_is_bps : c.cost_vis_bps)),
        type: 'scatter',
        mode: 'lines+markers',
        name: `Phiên ${sessionA} (Đang xem)`,
        line: { color: '#38bdf8', width: 2.6 },
        marker: { size: 6, color: '#38bdf8' },
        hovertemplate: `Phiên ${sessionA} · %{x}: %{y:.2f} bps<extra></extra>`,
      });
    }
    if (curveB.length) {
      traces.push({
        x: xLabels,
        y: curveB.map((c: any) => (c.e_is_bps != null ? c.e_is_bps : c.cost_vis_bps)),
        type: 'scatter',
        mode: 'lines+markers',
        name: `Phiên ${sessionB} (Đối chiếu)`,
        line: { color: '#fbbf24', width: 2.4, dash: 'dash' },
        marker: { size: 6, color: '#fbbf24', symbol: 'diamond' },
        hovertemplate: `Phiên ${sessionB} · %{x}: %{y:.2f} bps<extra></extra>`,
      });
    }
    return traces;
  }, [data, sessionA, sessionB]);

  const intradayTraces = useMemo(() => {
    const slots: any[] = data?.unifiedSlots15m || [];
    if (!slots.length) return [];
    const x = slots.map((s) => s.slot);
    const keyA = `${intradayMetric}A`;
    const keyB = `${intradayMetric}B`;
    const meta = METRIC_TABS.find((t) => t.id === intradayMetric)!;
    return [
      {
        x,
        y: slots.map((s) => s[keyA]),
        type: 'scatter',
        mode: 'lines+markers',
        name: `${sessionA}`,
        line: { color: '#34d399', width: 2.4 },
        marker: { size: 5, color: '#34d399' },
        connectgaps: false,
        hovertemplate: `${sessionA} %{x}: %{y:.2f} ${meta.unit}<extra></extra>`,
      },
      {
        x,
        y: slots.map((s) => s[keyB]),
        type: 'scatter',
        mode: 'lines+markers',
        name: `${sessionB}`,
        line: { color: '#f87171', width: 2.2, dash: 'dot' },
        marker: { size: 5, color: '#f87171', symbol: 'square' },
        connectgaps: false,
        hovertemplate: `${sessionB} %{x}: %{y:.2f} ${meta.unit}<extra></extra>`,
      },
    ];
  }, [data, intradayMetric, sessionA, sessionB]);

  if (sessions.length < 2) {
    return null;
  }

  const capMap = new Map(sessionCapabilities.map((c) => [c.date, c]));
  const statsA = data?.sessionA?.stats;
  const statsB = data?.sessionB?.stats;
  const execA = data?.sessionA?.execution;
  const execB = data?.sessionB?.execution;

  const volA = statsA?.volatility1mBps ?? null;
  const volB = statsB?.volatility1mBps ?? null;
  const dVol = volA !== null && volB !== null ? volB - volA : null;

  const sprA = statsA?.medianSpreadBps ?? null;
  const sprB = statsB?.medianSpreadBps ?? null;
  const dSpr = sprA !== null && sprB !== null ? sprB - sprA : null;

  const depA = statsA?.medianTotalDepthB ?? null;
  const depB = statsB?.medianTotalDepthB ?? null;
  const dDep = depA !== null && depB !== null ? depB - depA : null;

  const costA = execA?.allInBps ?? null;
  const costB = execB?.allInBps ?? null;
  const dCost = costA !== null && costB !== null ? costB - costA : null;

  const activeMetricMeta = METRIC_TABS.find((t) => t.id === intradayMetric)!;

  return (
    <div className="card-panel session-compare-card" id="session-comparison-card" style={{ marginTop: 14 }}>
      <div className="h2h-header-row" style={{ marginBottom: 10 }}>
        <div>
          <div className="narrative-head" style={{ marginBottom: 4 }}>
            <span className="narrative-badge">
              <CalendarRange size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
              So sánh liên phiên · Biến động &amp; Thanh khoản
            </span>
            <h4 className="narrative-title">
              Đối chiếu hai phiên giao dịch: {sessionA} vs {sessionB || '—'} ({symbol})
            </h4>
          </div>
          <div className="small-caption" style={{ margin: 0 }}>
            Khớp cùng khung giờ <strong className="mono">{data?.targetTimeOfDayLabel || '10:15:00'} UTC+7</strong> ·{' '}
            Hướng <strong style={{ color: side === -1 ? '#f87171' : '#34d399' }}>{side === -1 ? 'BÁN' : 'MUA'}</strong> ·{' '}
            Quy mô <strong className="mono">{fmtVnd(notional)} đ</strong> — thấy rõ phiên nào biến động mạnh, sổ mỏng hay tốn chi phí thực thi hơn.
          </div>
        </div>

        <div className="session-compare-picker-wrap">
          <div className="h2h-picker">
            <label className="field-label" htmlFor="exec-compare-session-b">
              Chọn phiên đối chiếu (Phiên B)
            </label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select
                id="exec-compare-session-b"
                className="select-input"
                value={sessionB}
                onChange={(e) => setSessionB(e.target.value)}
              >
                {orderedOtherSessions.map((s) => {
                  const cap = capMap.get(s);
                  const suffix = cap && !cap.hasBookSnapshots ? ' (Chỉ có nến 1p)' : '';
                  return (
                    <option key={s} value={s}>
                      {s}{suffix}
                    </option>
                  );
                })}
              </select>
              {onSelectSession && sessionB && (
                <button
                  type="button"
                  id="swap-sessions-btn"
                  className="btn"
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  title={`Chuyển ${sessionB} làm phiên chính`}
                  onClick={() => {
                    const prevA = sessionA;
                    onSelectSession(sessionB);
                    setSessionB(prevA);
                  }}
                >
                  <ArrowLeftRight size={13} /> Đảo phiên
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {loading && !data && <div className="skeleton-bar" aria-label="Đang đối chiếu hai phiên giao dịch" />}
      {err && <div className="callout warning">{err}</div>}

      {data && (
        <div className={loading ? 'is-loading-panel' : undefined}>
          <div className="session-delta-grid">
            <div className="session-delta-card">
              <div className="session-delta-label">Biến động giá 1 phút (σ)</div>
              <div className="session-delta-pair mono">
                <span style={{ color: '#38bdf8' }}>{fmtNum(volA, 1)}</span>
                <span className="session-delta-vs">vs</span>
                <span style={{ color: '#fbbf24' }}>{fmtNum(volB, 1)} bps</span>
              </div>
              <div
                className="session-delta-diff mono"
                style={{ color: dVol === null ? '#94a3b8' : dVol > 0 ? '#f87171' : '#34d399' }}
              >
                {dVol !== null ? `${fmtDelta(dVol, 1, ' bps')} (${volA && volA > 0 ? `${fmtDelta((dVol / volA) * 100, 0, '%')}` : '—'})` : 'Chưa đủ dữ liệu'}
              </div>
            </div>

            <div className="session-delta-card">
              <div className="session-delta-label">Chênh lệch mua–bán TB (Spread)</div>
              <div className="session-delta-pair mono">
                <span style={{ color: '#38bdf8' }}>{fmtNum(sprA, 1)}</span>
                <span className="session-delta-vs">vs</span>
                <span style={{ color: '#fbbf24' }}>{fmtNum(sprB, 1)} bps</span>
              </div>
              <div
                className="session-delta-diff mono"
                style={{ color: dSpr === null ? '#94a3b8' : dSpr > 0 ? '#f87171' : '#34d399' }}
              >
                {dSpr !== null ? `${fmtDelta(dSpr, 1, ' bps')} (P90: ${fmtNum(statsA?.p90SpreadBps, 1)} vs ${fmtNum(statsB?.p90SpreadBps, 1)})` : '—'}
              </div>
            </div>

            <div className="session-delta-card">
              <div className="session-delta-label">Độ sâu sổ 3 mức (Bid+Ask)</div>
              <div className="session-delta-pair mono">
                <span style={{ color: '#38bdf8' }}>{fmtNum(depA, 2)}</span>
                <span className="session-delta-vs">vs</span>
                <span style={{ color: '#fbbf24' }}>{fmtNum(depB, 2)} tỷ đ</span>
              </div>
              <div
                className="session-delta-diff mono"
                style={{ color: dDep === null ? '#94a3b8' : dDep >= 0 ? '#34d399' : '#f87171' }}
              >
                {dDep !== null ? `${fmtDelta(dDep, 2, ' tỷ')} (${depA && depA > 0 ? fmtDelta((dDep / depA) * 100, 0, '%') : '—'})` : '—'}
              </div>
            </div>

            <div className="session-delta-card">
              <div className="session-delta-label">Chi phí trọn gói ước tính</div>
              <div className="session-delta-pair mono">
                <span style={{ color: '#38bdf8' }}>{fmtNum(costA, 1)}</span>
                <span className="session-delta-vs">vs</span>
                <span style={{ color: '#fbbf24' }}>{fmtNum(costB, 1)} bps</span>
              </div>
              <div
                className="session-delta-diff mono"
                style={{ color: dCost === null ? '#94a3b8' : dCost > 0 ? '#f87171' : '#34d399' }}
              >
                {dCost !== null
                  ? `${fmtDelta(dCost, 2, ' bps')} (${fmtDelta(((dCost / 1e4) * notional) / 1e6, 2, ' tr đ')})`
                  : !data.sessionB?.hasBook
                    ? `Phiên ${sessionB} thiếu sổ lệnh 3M`
                    : '—'}
              </div>
            </div>
          </div>

          {data.verdict && (
            <div className="callout info" style={{ marginTop: 10 }}>
              <TrendingUp size={15} style={{ flexShrink: 0 }} />
              <span>
                <strong>Nhận xét nhanh:</strong> {data.verdict}
              </span>
            </div>
          )}

          <div className="grid-2" style={{ marginTop: 12, alignItems: 'start' }}>
            <div className="session-chart-box">
              {costCurveTraces.length > 0 ? (
                <PlotlyChart
                  data={costCurveTraces}
                  height={285}
                  title={`Chi phí thực thi: ${sessionA} vs ${sessionB}`}
                  layout={{
                    xaxis: { title: 'Quy mô lệnh' },
                    yaxis: { title: 'IS kỳ vọng (bps)' },
                    legend: { orientation: 'h', y: 1.14 },
                    margin: { l: 52, r: 18, t: 54, b: 42 },
                  }}
                  alt={`So sánh đường cong chi phí thực thi của ${symbol} giữa phiên ${sessionA} và ${sessionB}.`}
                />
              ) : (
                <div className="callout info" style={{ margin: 12 }}>
                  Cần dữ liệu sổ lệnh 3 mức ở ít nhất một phiên để vẽ đường cong chi phí.
                </div>
              )}
            </div>

            <div className="session-chart-box">
              <div className="session-chart-toolbar">
                <span className="field-label" style={{ margin: 0 }}>
                  Diễn biến nội phiên theo khung 15′:
                </span>
                <div className="tv-seg-group" role="group" aria-label="Chọn chỉ số so sánh theo khung 15 phút">
                  {METRIC_TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`tv-seg-btn ${intradayMetric === t.id ? 'active' : ''}`}
                      onClick={() => setIntradayMetric(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
              {intradayTraces.length > 0 ? (
                <PlotlyChart
                  data={intradayTraces}
                  height={252}
                  title={`${activeMetricMeta.label} (${activeMetricMeta.unit}) · ${sessionA} vs ${sessionB}`}
                  layout={{
                    xaxis: { type: 'category', title: 'Khung 15 phút (UTC+7)' },
                    yaxis: { title: activeMetricMeta.unit },
                    legend: { orientation: 'h', y: 1.15 },
                    margin: { l: 52, r: 18, t: 52, b: 42 },
                  }}
                  alt={`So sánh ${activeMetricMeta.label} theo khung 15 phút giữa phiên ${sessionA} và ${sessionB}.`}
                />
              ) : (
                <div className="callout info" style={{ margin: 12 }}>
                  Chưa có chuỗi nến 1 phút cho cả hai phiên.
                </div>
              )}
            </div>
          </div>

          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="neo-table compact">
              <thead>
                <tr>
                  <th>Chỉ tiêu biến động &amp; thanh khoản ({symbol})</th>
                  <th className="num">
                    <span className="h2h-sym-badge primary">Phiên {sessionA}</span>
                  </th>
                  <th className="num">
                    <span className="h2h-sym-badge compare">Phiên {sessionB}</span>
                  </th>
                  <th className="num">Chênh lệch ({sessionB} − {sessionA})</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Biến động 1 phút (σ ret_bps)</td>
                  <td className="num">{fmtNum(volA, 2)} bps</td>
                  <td className="num">{fmtNum(volB, 2)} bps</td>
                  <td className="num" style={{ color: dVol !== null && dVol > 0 ? '#f87171' : '#34d399', fontWeight: 700 }}>
                    {fmtDelta(dVol, 2, ' bps')}
                  </td>
                </tr>
                <tr>
                  <td>Biên độ dao động trong ngày (Cao−Thấp)</td>
                  <td className="num">{fmtNum(statsA?.intradayRangePct, 2)}%</td>
                  <td className="num">{fmtNum(statsB?.intradayRangePct, 2)}%</td>
                  <td className="num">
                    {statsA?.intradayRangePct != null && statsB?.intradayRangePct != null
                      ? fmtDelta(statsB.intradayRangePct - statsA.intradayRangePct, 2, ' điểm %')
                      : '—'}
                  </td>
                </tr>
                <tr>
                  <td>Cú giật giá 1 phút lớn nhất</td>
                  <td className="num">{fmtNum(statsA?.maxSwingBps, 1)} bps</td>
                  <td className="num">{fmtNum(statsB?.maxSwingBps, 1)} bps</td>
                  <td className="num">
                    {statsA?.maxSwingBps != null && statsB?.maxSwingBps != null
                      ? fmtDelta(statsB.maxSwingBps - statsA.maxSwingBps, 1, ' bps')
                      : '—'}
                  </td>
                </tr>
                <tr>
                  <td>Tốc độ dòng tiền TB / Tổng GTGD phiên</td>
                  <td className="num">
                    {fmtNum(statsA?.avgValuePerMinB, 2)} tỷ/p · {fmtNum(statsA?.totalTurnoverB, 1)} tỷ
                  </td>
                  <td className="num">
                    {fmtNum(statsB?.avgValuePerMinB, 2)} tỷ/p · {fmtNum(statsB?.totalTurnoverB, 1)} tỷ
                  </td>
                  <td className="num">
                    {statsA?.avgValuePerMinB != null && statsB?.avgValuePerMinB != null
                      ? fmtDelta(statsB.avgValuePerMinB - statsA.avgValuePerMinB, 2, ' tỷ/p')
                      : '—'}
                  </td>
                </tr>
                <tr>
                  <td>Điểm sức khỏe thanh khoản LHS trung vị</td>
                  <td className="num">{fmtNum(statsA?.medianLhs, 1)} / 100</td>
                  <td className="num">{fmtNum(statsB?.medianLhs, 1)} / 100</td>
                  <td
                    className="num"
                    style={{
                      color:
                        statsA?.medianLhs != null && statsB?.medianLhs != null
                          ? statsB.medianLhs >= statsA.medianLhs
                            ? '#34d399'
                            : '#f87171'
                          : '#94a3b8',
                      fontWeight: 700,
                    }}
                  >
                    {statsA?.medianLhs != null && statsB?.medianLhs != null
                      ? fmtDelta(statsB.medianLhs - statsA.medianLhs, 1, ' điểm')
                      : '—'}
                  </td>
                </tr>
                <tr>
                  <td>Tỷ lệ khớp trong sổ 3 mức (tại {data.targetTimeOfDayLabel})</td>
                  <td className="num">{execA ? `${execA.coveragePct.toFixed(0)}%` : '—'}</td>
                  <td className="num">{execB ? `${execB.coveragePct.toFixed(0)}%` : '—'}</td>
                  <td className="num">
                    {execA && execB ? fmtDelta(execB.coveragePct - execA.coveragePct, 0, ' điểm %') : '—'}
                  </td>
                </tr>
                <tr>
                  <td>IS kỳ vọng · Phương án chia 4 đợt</td>
                  <td className="num">
                    {execA ? `${fmtNum(execA.eIsBps, 2)} bps (4 đợt: ${fmtNum(execA.slice4TotalBps, 2)})` : '—'}
                  </td>
                  <td className="num">
                    {execB ? `${fmtNum(execB.eIsBps, 2)} bps (4 đợt: ${fmtNum(execB.slice4TotalBps, 2)})` : '—'}
                  </td>
                  <td
                    className="num"
                    style={{
                      color:
                        execA?.eIsBps != null && execB?.eIsBps != null
                          ? execB.eIsBps > execA.eIsBps
                            ? '#f87171'
                            : '#34d399'
                          : '#94a3b8',
                      fontWeight: 700,
                    }}
                  >
                    {execA?.eIsBps != null && execB?.eIsBps != null
                      ? fmtDelta(execB.eIsBps - execA.eIsBps, 2, ' bps')
                      : '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
