import React, { useState } from 'react';
import { BarChart3, Download, Play } from 'lucide-react';
import { PlotlyChart } from './PlotlyChart';
import { downloadCsv, fmtNum, fmtVnd } from '../lib/format';

interface TwapBatchBenchmarkPanelProps {
  dataset: string;
  session: string;
  sessions: string[];
  sessionCapabilities: {
    date: string;
    hasBookSnapshots: boolean;
  }[];
  hasBookSnapshots: boolean;
  allSymbols: string[];
  side: 1 | -1;
  notional: number;
  intervalS: 15 | 30 | 60;
  rho: number;
  feeRate: number;
  replenishmentRate: number;
  riskAversion: number;
  onSelectSession?: (session: string) => void;
}

export const TwapBatchBenchmarkPanel: React.FC<TwapBatchBenchmarkPanelProps> = ({
  dataset,
  session,
  sessionCapabilities,
  hasBookSnapshots,
  allSymbols,
  side,
  notional,
  intervalS,
  rho,
  feeRate,
  replenishmentRate,
  riskAversion,
  onSelectSession,
}) => {
  const [sampleCount, setSampleCount] = useState<30 | 36 | 48>(36);
  const [batchResult, setBatchResult] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [showSymbolBreakdown, setShowSymbolBreakdown] = useState<boolean>(false);

  const suggestedBookSession =
    sessionCapabilities.find((c) => c.hasBookSnapshots)?.date || null;

  const runBatchBenchmark = async () => {
    if (!session) return;
    setLoading(true);
    setError('');
    try {
      const r = await fetch('/api/execution/twap-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset,
          session,
          symbols: allSymbols,
          side,
          notionalVnd: notional,
          intervalS,
          sampleCount,
          feeRate,
          participationRate: rho,
          replenishmentRate,
          riskAversion,
          sliceCounts: [1, 2, 4, 8, 12],
        }),
      });
      const d = await r.json();
      if (!r.ok) {
        throw new Error(d.error || 'Không chạy được Batch Benchmark TWAP');
      }
      setBatchResult(d);
    } catch (err: any) {
      setError(err?.message || 'Lỗi chạy Batch TWAP Benchmark');
    } finally {
      setLoading(false);
    }
  };

  const handleExportCsv = () => {
    if (!batchResult) return;
    const combined = [
      ...(batchResult.largeRows || []),
      ...(batchResult.thinRows || []),
      ...(batchResult.overallRows || []),
    ];
    if (!combined.length) return;
    downloadCsv(
      `neoscope_twap_batch_${session}_${side === 1 ? 'buy' : 'sell'}_${Math.round(notional / 1e6)}M.csv`,
      [
        'session_date',
        'group',
        'slices',
        'n_samples',
        'median_idealized_is_bps',
        'median_sequential_is_bps',
        'median_replenishment_gap_bps',
        'p10_gap_bps',
        'p90_gap_bps',
        'median_delta_vs_single_bps',
        'unfilled_rate_pct',
        'mean_unfilled_pct',
        'backfire_rate_pct',
      ],
      combined.map((r: any) => [
        batchResult.sessionDate,
        r.group,
        r.slices,
        r.nSamples,
        r.medianIdealizedIsBps != null ? r.medianIdealizedIsBps.toFixed(2) : '',
        r.medianSequentialIsBps != null ? r.medianSequentialIsBps.toFixed(2) : '',
        r.medianGapBps != null ? r.medianGapBps.toFixed(2) : '',
        r.p10GapBps != null ? r.p10GapBps.toFixed(2) : '',
        r.p90GapBps != null ? r.p90GapBps.toFixed(2) : '',
        r.medianDeltaVsSingleBps != null ? r.medianDeltaVsSingleBps.toFixed(2) : '',
        r.unfilledRatePct.toFixed(2),
        r.meanUnfilledPct.toFixed(2),
        r.backfireRatePct != null ? r.backfireRatePct.toFixed(2) : '',
      ]),
    );
  };

  const largeRows: any[] = batchResult?.largeRows || [];
  const thinRows: any[] = batchResult?.thinRows || [];
  const bySymbol: any[] = batchResult?.bySymbol || [];
  const phaseComparison: any[] = batchResult?.phaseComparison || [];

  const sliceLabels = largeRows.map((r) => (r.slices === 1 ? '1 lệnh' : `${r.slices} đợt`));

  return (
    <div
      className="card-panel"
      id="twap-batch-benchmark-card"
      style={{ marginTop: 14 }}
    >
      <div className="h2h-header-row" style={{ marginBottom: 8 }}>
        <div>
          <div className="narrative-head" style={{ marginBottom: 4 }}>
            <span className="narrative-badge">
              <BarChart3 size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
              Đo kiểm toàn phiên · Thử nghiệm chia nhỏ lệnh (TWAP)
            </span>
            <h4 className="narrative-title">
              Kiểm chứng Toàn Phiên: Khi nào chia nhỏ lệnh trên HOSE bị phản tác dụng?
            </h4>
          </div>
          <p className="small-caption" style={{ margin: 0 }}>
            Lấy mẫu đều <strong>{sampleCount} thời điểm</strong> trong phiên khớp lệnh liên tục (sáng &amp; chiều) cho cả
            nhóm <strong>VN30 lớn</strong> và <strong>Midcap mỏng</strong>, đo mức{' '}
            <strong>chênh lệch hồi sổ</strong> (chi phí chia nhỏ tuần tự trừ lý tưởng: trung vị, mức rủi ro p90, tỷ lệ chưa khớp hết và tỷ lệ chia nhỏ đắt hơn 1 lệnh gộp).
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <label className="field-label" htmlFor="batch-sample-count-select">
              Số điểm mẫu / mã
            </label>
            <select
              id="batch-sample-count-select"
              className="select-input"
              value={sampleCount}
              onChange={(e) => setSampleCount(Number(e.target.value) as 30 | 36 | 48)}
              style={{ minWidth: 110 }}
            >
              <option value={30}>30 điểm</option>
              <option value={36}>36 điểm</option>
              <option value={48}>48 điểm</option>
            </select>
          </div>
          <button
            type="button"
            id="run-twap-batch-btn"
            className="btn btn-primary"
            disabled={loading || !hasBookSnapshots}
            onClick={() => void runBatchBenchmark()}
          >
            <Play size={13} />
            {loading
              ? 'Đang chạy Batch…'
              : `Chạy Batch Benchmark Toàn Phiên (${sampleCount} điểm)`}
          </button>
          {batchResult && (
            <button
              type="button"
              id="export-twap-batch-csv-btn"
              className="btn"
              onClick={handleExportCsv}
            >
              <Download size={13} /> Xuất CSV
            </button>
          )}
        </div>
      </div>

      {!hasBookSnapshots && (
        <div className="callout warning" style={{ marginTop: 8 }}>
          <div>
            Phiên <strong>{session}</strong> ({dataset}) chỉ có nến 1 phút, chưa có dữ liệu sổ lệnh 3 bước để chạy mô phỏng chia nhỏ lệnh toàn phiên.
            {suggestedBookSession && onSelectSession && (
              <button
                type="button"
                className="btn"
                style={{ marginLeft: 10 }}
                onClick={() => onSelectSession(suggestedBookSession)}
              >
                Chuyển tới phiên {suggestedBookSession}
              </button>
            )}
          </div>
        </div>
      )}

      {error && <div className="callout error">{error}</div>}

      {batchResult && (
        <div style={{ marginTop: 10 }}>
          <div className="callout info" style={{ marginBottom: 10 }}>
            <div>
              <strong>
                Kết luận định lượng ({batchResult.totalSamplePointsEvaluated} điểm mẫu ·{' '}
                {batchResult.side === 1 ? 'MUA' : 'BÁN'} {fmtVnd(batchResult.notionalVnd)} đ · Δt=
                {batchResult.intervalS}s · {batchResult.durationMs} ms):
              </strong>{' '}
              {batchResult.conclusion?.headline}
              <ul style={{ margin: '6px 0 0 18px', padding: 0, fontSize: 12.5 }}>
                {(batchResult.conclusion?.whenCounterproductive || []).map(
                  (cond: string, idx: number) => (
                    <li key={idx} style={{ marginBottom: 3 }}>
                      {cond}
                    </li>
                  ),
                )}
              </ul>
            </div>
          </div>

          <div className="grid-2" style={{ marginBottom: 12 }}>
            <div className="probe-stat-box">
              <div className="probe-stat-label">Nhóm VN30 Lớn</div>
              <div style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 4 }}>
                {batchResult.conclusion?.vn30Takeaway}
              </div>
            </div>
            <div className="probe-stat-box">
              <div className="probe-stat-label">Nhóm Midcap Mỏng</div>
              <div style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 4 }}>
                {batchResult.conclusion?.thinTakeaway}
              </div>
            </div>
          </div>

          <PlotlyChart
            data={[
              {
                type: 'bar',
                x: sliceLabels,
                y: largeRows.map((r) => r.medianGapBps ?? 0),
                name: 'VN30 · Trung vị Gap Hồi Sổ (bps)',
                marker: { color: '#38bdf8' },
              },
              {
                type: 'bar',
                x: sliceLabels,
                y: thinRows.map((r) => r.medianGapBps ?? 0),
                name: 'Midcap Mỏng · Trung vị Gap Hồi Sổ (bps)',
                marker: { color: '#fbbf24' },
              },
              {
                type: 'scatter',
                mode: 'lines+markers',
                x: sliceLabels,
                y: largeRows.map((r) => r.p90GapBps ?? 0),
                name: 'VN30 · Mức p90 (đuôi bất lợi)',
                line: { color: '#34d399', width: 2, dash: 'dot' },
                marker: { size: 6 },
              },
              {
                type: 'scatter',
                mode: 'lines+markers',
                x: sliceLabels,
                y: thinRows.map((r) => r.p90GapBps ?? 0),
                name: 'Midcap Mỏng · Mức p90 (đuôi bất lợi)',
                line: { color: '#f87171', width: 2.3 },
                marker: { size: 7 },
              },
            ]}
            height={290}
            title={`Phân phối chênh lệch hồi sổ (Tuần tự − Lý tưởng) trên ${batchResult.totalSamplePointsEvaluated} điểm mẫu`}
            layout={{
              barmode: 'group',
              yaxis: { title: 'Chênh lệch hồi sổ (bps)' },
              margin: { l: 54, r: 24, t: 70, b: 42 },
            }}
            alt="Biểu đồ phân phối trung vị và p90 replenishmentGapBps giữa VN30 lớn và Midcap mỏng."
          />

          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table className="neo-table compact spread-compact" id="twap-batch-distribution-table">
              <thead>
                <tr>
                  <th>Nhóm</th>
                  <th>Số đợt</th>
                  <th className="num">Mẫu</th>
                  <th className="num">IS Lý tưởng</th>
                  <th className="num">IS Tuần tự</th>
                  <th className="num">Gap TV</th>
                  <th className="num">Gap p90</th>
                  <th className="num">vs 1 lệnh</th>
                  <th className="num">Chưa khớp</th>
                  <th className="num">Phản tác dụng</th>
                </tr>
              </thead>
              <tbody>
                {[...largeRows, ...thinRows].map((r: any) => {
                  const gapColor =
                    r.medianGapBps == null
                      ? '#8b99b0'
                      : r.medianGapBps > 0
                        ? '#f87171'
                        : '#34d399';
                  const backfireColor =
                    r.backfireRatePct == null
                      ? '#8b99b0'
                      : r.backfireRatePct >= 50
                        ? '#f87171'
                        : '#34d399';
                  return (
                    <tr key={`${r.group}-${r.slices}`}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span
                          className={`probe-cred-pill ${r.group === 'large' ? 'ok' : 'miss'}`}
                          style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}
                        >
                          {r.group === 'large' ? 'VN30 lớn' : 'Midcap mỏng'}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <strong>{r.label}</strong>
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {r.nSamples}
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {fmtNum(r.medianIdealizedIsBps, 2)} bps
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        <strong>{fmtNum(r.medianSequentialIsBps, 2)} bps</strong>
                      </td>
                      <td
                        className="num"
                        style={{ color: gapColor, fontWeight: 700, whiteSpace: 'nowrap' }}
                      >
                        {r.medianGapBps != null
                          ? `${r.medianGapBps >= 0 ? '+' : ''}${r.medianGapBps.toFixed(2)} bps`
                          : '—'}
                      </td>
                      <td className="num" style={{ color: '#fbbf24', whiteSpace: 'nowrap' }}>
                        {r.p90GapBps != null
                          ? `${r.p90GapBps >= 0 ? '+' : ''}${r.p90GapBps.toFixed(2)} bps`
                          : '—'}
                      </td>
                      <td
                        className="num"
                        style={{
                          whiteSpace: 'nowrap',
                          color:
                            r.medianDeltaVsSingleBps == null
                              ? '#8b99b0'
                              : r.medianDeltaVsSingleBps > 0
                                ? '#f87171'
                                : '#34d399',
                        }}
                      >
                        {r.slices === 1
                          ? '0.00 (gốc)'
                          : r.medianDeltaVsSingleBps != null
                            ? `${r.medianDeltaVsSingleBps >= 0 ? '+' : ''}${r.medianDeltaVsSingleBps.toFixed(2)} bps`
                            : '—'}
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {r.unfilledRatePct.toFixed(1)}%
                      </td>
                      <td
                        className="num"
                        style={{ color: backfireColor, fontWeight: 700, whiteSpace: 'nowrap' }}
                      >
                        {r.backfireRatePct != null ? `${r.backfireRatePct.toFixed(1)}%` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn"
              onClick={() => setShowSymbolBreakdown((v) => !v)}
            >
              {showSymbolBreakdown
                ? 'Ẩn chi tiết theo mã & phiên sáng/chiều'
                : 'Xem chi tiết theo từng mã & phiên sáng/chiều'}
            </button>

            {showSymbolBreakdown && (
              <div className="grid-2" style={{ marginTop: 10 }}>
                <div className="table-wrap">
                  <table className="neo-table compact spread-compact">
                    <thead>
                      <tr>
                        <th>Mã</th>
                        <th>Nhóm</th>
                        <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.2 }}>
                          Tối ưu
                        </th>
                        <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.2 }}>
                          Gap TV (8đ)
                        </th>
                        <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.2 }}>
                          Gap p90 (8đ)
                        </th>
                        <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.2 }}>
                          Chưa khớp
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {bySymbol.map((s) => (
                        <tr key={s.symbol}>
                          <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                            <strong>{s.symbol}</strong>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {s.group === 'large' ? 'VN30' : 'Midcap'}
                          </td>
                          <td className="num" style={{ whiteSpace: 'nowrap' }}>
                            {s.bestMedianSlices === 1 ? '1 lệnh' : `${s.bestMedianSlices} đợt`}
                          </td>
                          <td className="num" style={{ whiteSpace: 'nowrap' }}>
                            {s.medianGap8Bps != null
                              ? `${s.medianGap8Bps >= 0 ? '+' : ''}${s.medianGap8Bps.toFixed(2)}`
                              : '—'}
                          </td>
                          <td className="num" style={{ whiteSpace: 'nowrap' }}>
                            {s.p90Gap8Bps != null
                              ? `${s.p90Gap8Bps >= 0 ? '+' : ''}${s.p90Gap8Bps.toFixed(2)}`
                              : '—'}
                          </td>
                          <td className="num" style={{ whiteSpace: 'nowrap' }}>
                            {s.unfilledRate8Pct.toFixed(1)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="table-wrap">
                  <table className="neo-table compact spread-compact">
                    <thead>
                      <tr>
                        <th>Nhóm · Pha</th>
                        <th className="num">Đợt</th>
                        <th className="num">Mẫu</th>
                        <th className="num">Gap TV</th>
                        <th className="num">Gap p90</th>
                        <th className="num">Phản tác dụng</th>
                      </tr>
                    </thead>
                    <tbody>
                      {phaseComparison
                        .filter((p) => p.slices === 4 || p.slices === 8)
                        .map((p, idx) => (
                          <tr key={idx}>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              {p.group === 'large' ? 'VN30' : 'Midcap'} ·{' '}
                              <span className="mono">{p.sessionPhase}</span>
                            </td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              {p.slices}
                            </td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              {p.nSamples}
                            </td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              {p.medianGapBps != null
                                ? `${p.medianGapBps >= 0 ? '+' : ''}${p.medianGapBps.toFixed(2)}`
                                : '—'}
                            </td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              {p.p90GapBps != null
                                ? `${p.p90GapBps >= 0 ? '+' : ''}${p.p90GapBps.toFixed(2)}`
                                : '—'}
                            </td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              {p.backfireRatePct != null ? `${p.backfireRatePct.toFixed(1)}%` : '—'}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
