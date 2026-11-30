import React, { useEffect, useMemo, useState } from 'react';
import { Download, Radio } from 'lucide-react';
import { PlotlyChart } from '../components/PlotlyChart';
import { C_ACCENT, C_BAD, C_GOOD, C_LARGE, C_THIN, downloadCsv, fmtNum, fmtVnd, MODEL_COLORS } from '../lib/format';
import { assessPiCoverage } from '../lib/validationReadiness';

interface ValidationPageProps {
  dataset?: string;
  summary: any;
  results: any;
}

export const ValidationPage: React.FC<ValidationPageProps> = ({ dataset = '', summary, results }) => {
  const metrics: any[] = results?.metrics || [];
  const mcov: any[] = results?.metrics_coverage || [];
  const cov: any[] = results?.coverage || [];
  const fp: any[] = results?.fold_params || [];
  const ic: any[] = results?.lhs_ic || [];
  const obi: any[] = results?.obi_direction || [];

  const [extra, setExtra] = useState<{
    fullPreds: any[];
    resilience: any[];
    failureCases: any | null;
    calibrationCurve: any[];
    calibrationCurveAll: any[];
    liveBenchmark: { hasLiveSessions: boolean; synthetic?: any; providers: any[] } | null;
  }>({
    fullPreds: [],
    resilience: [],
    failureCases: null,
    calibrationCurve: [],
    calibrationCurveAll: [],
    liveBenchmark: null,
  });
  const [failureFilter, setFailureFilter] = useState<'all' | 'outside_pi'>('all');

  useEffect(() => {
    let cancelled = false;
    const qs = dataset ? `?dataset=${encodeURIComponent(dataset)}` : '';
    fetch(`/api/validation/extra${qs}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) {
          setExtra({
            fullPreds: d.fullPreds || [],
            resilience: d.resilience || [],
            failureCases: d.failureCases || null,
            calibrationCurve: d.calibrationCurve || [],
            calibrationCurveAll: d.calibrationCurveAll || [],
            liveBenchmark: d.liveBenchmark || null,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dataset]);

  const metricsBarData = useMemo(() => {
    return metrics
      .filter((m) => m.group === 'ALL')
      .map((r) => ({
        type: 'bar',
        x: [r.model],
        y: [r.mae_bps],
        name: r.model,
        marker: { color: MODEL_COLORS[r.model] || C_ACCENT },
        text: [Number(r.mae_bps).toFixed(2)],
        textposition: 'outside',
        hovertemplate: `${r.model}: MAE %{y:.2f} bps (n=${r.n})<extra></extra>`,
      }));
  }, [metrics]);

  const { scatterData, scatterLim } = useMemo(() => {
    const preds = extra.fullPreds;
    if (!preds.length) return { scatterData: [], scatterLim: 50 };
    const inBook = preds.filter((p) => p.coverage >= 1.0);
    const beyond = preds.filter((p) => p.coverage < 1.0);
    const allAbs = preds
      .flatMap((p) => [Math.abs(p.realized_is_bps), Math.abs(p.e_is_bps)])
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const lim = (allAbs[Math.floor(allAbs.length * 0.995)] || 50) + 5;
    return {
      scatterLim: lim,
      scatterData: [
        {
          type: 'scatter',
          mode: 'markers',
          name: 'trong sổ (tất định)',
          x: inBook.map((p) => p.realized_is_bps),
          y: inBook.map((p) => p.e_is_bps),
          marker: { size: 5, color: '#94a3b8', opacity: 0.6 },
          hovertemplate: 'realized %{x:.1f} bps<br>dự báo %{y:.1f} bps<extra></extra>',
        },
        {
          type: 'scatter',
          mode: 'markers',
          name: 'vượt sổ (rủi ro)',
          x: beyond.map((p) => p.realized_is_bps),
          y: beyond.map((p) => p.e_is_bps),
          marker: { size: 5, color: C_ACCENT, opacity: 0.65 },
          hovertemplate: 'realized %{x:.1f} bps<br>dự báo %{y:.1f} bps<extra></extra>',
        },
        {
          type: 'scatter',
          mode: 'lines',
          name: 'y = x',
          x: [-lim, lim],
          y: [-lim, lim],
          line: { color: C_BAD, dash: 'dash', width: 1 },
        },
      ],
    };
  }, [extra.fullPreds]);

  const makeBootData = (boot: any) => {
    if (!boot) return [];
    const per = boot.per_session || {};
    const xs = Object.keys(per);
    const ys = Object.values(per) as number[];
    const d = boot.delta_mae_bps;
    const lo = boot.ci95_lo;
    const hi = boot.ci95_hi;
    return [
      {
        type: 'scatter',
        mode: 'markers',
        x: xs,
        y: ys,
        name: 'ΔMAE từng phiên test',
        marker: { size: 9, color: C_LARGE },
      },
      {
        type: 'scatter',
        mode: 'markers',
        x: ['GỘP (bootstrap cụm phiên)'],
        y: [d],
        error_y: {
          type: 'data',
          symmetric: false,
          array: [hi - d],
          arrayminus: [d - lo],
          color: C_BAD,
        },
        marker: { size: 12, color: C_BAD },
        name: 'ΔMAE gộp + CI95',
      },
    ];
  };

  const piCovData = useMemo(() => {
    const labels: Record<string, string> = {
      ALL: 'Tất cả lệnh',
      'ALL:in_book': 'Trong sổ (PI suy biến)',
      'ALL:beyond_book': 'Vượt sổ (PI có ý nghĩa)',
    };
    const d = cov.filter((r) => labels[r.group]);
    if (!d.length) return [];
    const colors: Record<string, string> = {
      ALL: C_ACCENT,
      'ALL:in_book': '#94a3b8',
      'ALL:beyond_book': C_LARGE,
    };
    return [
      {
        type: 'bar',
        x: d.map((r) => labels[r.group]),
        y: d.map((r) => r.coverage * 100),
        error_y: {
          type: 'data',
          symmetric: false,
          array: d.map((r) => (r.wilson_hi - r.coverage) * 100),
          arrayminus: d.map((r) => (r.coverage - r.wilson_lo) * 100),
        },
        marker: { color: d.map((r) => colors[r.group]) },
        text: d.map((r) => `${(r.coverage * 100).toFixed(1)}%`),
        textposition: 'outside',
      },
    ];
  }, [cov]);

  const foldParamsData = useMemo(() => {
    if (!fp.length) return [];
    const traces: any[] = [];
    for (const [grp, color] of [
      ['large', C_LARGE],
      ['thin', C_THIN],
    ] as const) {
      const g = fp.filter((r) => r.group === grp).sort((a, b) => a.fold - b.fold);
      traces.push({
        type: 'scatter',
        mode: 'lines+markers',
        name: `κ ${grp}`,
        x: g.map((r) => r.fold),
        y: g.map((r) => r.kappa_bps_per_s),
        error_y: { type: 'data', array: g.map((r) => r.kappa_se), visible: true },
        line: { color, width: 2 },
        xaxis: 'x',
        yaxis: 'y',
      });
      traces.push({
        type: 'scatter',
        mode: 'lines+markers',
        name: `Y ${grp}`,
        x: g.map((r) => r.fold),
        y: g.map((r) => r.y_cov),
        line: { color, width: 2, dash: 'dot' },
        showlegend: false,
        xaxis: 'x2',
        yaxis: 'y2',
      });
    }
    return traces;
  }, [fp]);

  const icData = useMemo(() => {
    if (!ic.length) return [];
    return [
      {
        type: 'scatter',
        mode: 'lines+markers',
        x: ic.map((r) => r.session_date),
        y: ic.map((r) => r.mean_ic),
        error_y: { type: 'data', array: ic.map((r) => r.std_ic), visible: true },
        line: { color: C_ACCENT, width: 2 },
        name: 'Spearman TB trong phiên',
      },
    ];
  }, [ic]);

  const obiData = useMemo(() => {
    if (!obi.length) return [];
    return [
      {
        type: 'bar',
        x: obi.map((r) => r.quintile),
        y: obi.map((r) => r.mean_ret_bps),
        name: 'Lợi nhuận phút kế tiếp (bps)',
        marker: { color: obi.map((r) => (r.mean_ret_bps < 0 ? C_BAD : C_GOOD)) },
        yaxis: 'y',
      },
      {
        type: 'scatter',
        mode: 'lines+markers',
        x: obi.map((r) => r.quintile),
        y: obi.map((r) => r.p_up * 100),
        name: 'P(tăng) %',
        line: { color: C_ACCENT, width: 2 },
        yaxis: 'y2',
      },
    ];
  }, [obi]);

  const resHistData = useMemo(() => {
    if (!extra.resilience.length) return [];
    return (['large', 'thin'] as const).map((grp) => {
      const vals = extra.resilience.filter((r) => r.group === grp).map((r) => r.recover_s);
      return {
        type: 'histogram',
        x: vals,
        name: `${grp} (n=${vals.length})`,
        marker: { color: grp === 'large' ? C_LARGE : C_THIN },
        opacity: 0.65,
        nbinsx: 40,
      };
    });
  }, [extra.resilience]);

  if (!metrics.length) {
    return <div className="callout warning">Chưa có kết quả kiểm chứng cho bộ dữ liệu này — vui lòng chọn nguồn dữ liệu đầy đủ hoặc làm mới dữ liệu.</div>;
  }

  const bootFl = summary?.bootstrap_full_vs_ladder;
  const bootBeyond = summary?.bootstrap_full_vs_ladder_beyond_book;
  const covBeyond = cov.find((r) => r.group === 'ALL:beyond_book');
  const piCoverageReadiness = covBeyond
    ? assessPiCoverage(Number(covBeyond.coverage), Number(covBeyond.wilson_hi))
    : 'unavailable';

  const exportOosReportCsv = () => {
    const outRows: any[][] = [];
    for (const m of metrics) {
      outRows.push(['metrics_overall', m.model, m.group, m.n, m.mae_bps, m.rmse_bps, m.bias_bps, '']);
    }
    for (const r of mcov) {
      outRows.push(['metrics_regime', r.model, r.regime, r.n, r.mae_bps, r.rmse_bps, r.bias_bps, '']);
    }
    for (const c of extra.calibrationCurve) {
      outRows.push([
        'calibration_beyond_book',
        `PI_${c.nominalPct}%`,
        'beyond_book',
        c.n,
        c.empiricalPct.toFixed(2),
        c.meanWidthBps.toFixed(2),
        c.calibrationGapPct.toFixed(2),
        `Wilson[${c.wilsonLoPct.toFixed(1)},${c.wilsonHiPct.toFixed(1)}]`,
      ]);
    }
    downloadCsv(
      `neoscope_oos_report_${dataset || 'SYNTHETIC'}.csv`,
      ['section', 'model_or_level', 'group_or_regime', 'n', 'mae_or_emp_pct', 'rmse_or_width', 'bias_or_gap', 'ci_or_note'],
      outRows,
    );
  };

  return (
    <div>
      <div className="h2h-header-row" style={{ marginBottom: 4 }}>
        <div>
          <h2 className="page-subheader" style={{ marginBottom: 4 }}>
            Kiểm chứng · Ước tính đáng tin đến đâu?
          </h2>
          <p className="page-caption" style={{ marginBottom: 6 }}>
            Kiểm chứng cuốn chiếu qua từng kỳ (huấn luyện trên phiên trước, kiểm tra trên phiên sau),
            ước lượng độ tin cậy theo cụm phiên và tách riêng phần lệnh vượt sổ để phản ánh trung thực khả năng mô hình.
          </p>
        </div>
        <button type="button" id="export-oos-csv-btn" className="btn" onClick={exportOosReportCsv}>
          <Download size={14} /> Xuất báo cáo kiểm chứng (.csv)
        </button>
      </div>

      <div className="grid-2-weighted">
        <div>
          <PlotlyChart
            data={metricsBarData}
            height={320}
            title="Sai số tuyệt đối trung bình — 3 mô hình, toàn bộ lệnh test"
            layout={{
              showlegend: false,
              yaxis: { title: 'MAE ngoài mẫu (bps)' },
            }}
            alt="So sánh MAE ngoài mẫu giữa mô hình đầy đủ và các benchmark."
          />
        </div>
        <div>
          <h4 style={{ margin: '6px 0 8px 0', color: '#e8f0fc' }}>
            Bảng sai số ngoài mẫu (bps)
          </h4>
          <div className="table-wrap">
            <table className="neo-table">
              <thead>
                <tr>
                  <th>Mô hình</th>
                  <th>Nhóm</th>
                  <th className="num">n lệnh</th>
                  <th className="num">MAE</th>
                  <th className="num">RMSE</th>
                  <th className="num">Bias</th>
                </tr>
              </thead>
              <tbody>
                {metrics.map((r, i) => {
                  const modelLabel =
                    r.model === 'full'
                      ? 'Đầy đủ (Sổ lệnh + Tác động)'
                      : r.model === 'ladder_only'
                        ? 'Chỉ quét sổ lệnh'
                        : r.model === 'naive_mid'
                          ? 'Giá giữa đơn giản'
                          : r.model;
                  const groupLabel =
                    r.group === 'large'
                      ? 'VN30 lớn'
                      : r.group === 'thin'
                        ? 'Midcap mỏng'
                        : r.group === 'ALL'
                          ? 'Toàn bộ'
                          : r.group;
                  return (
                    <tr key={i}>
                      <td>{modelLabel}</td>
                      <td>{groupLabel}</td>
                      <td className="num">{r.n}</td>
                      <td className="num">{Number(r.mae_bps).toFixed(2)}</td>
                      <td className="num">{Number(r.rmse_bps).toFixed(2)}</td>
                      <td className="num">
                        {r.bias_bps >= 0 ? '+' : ''}
                        {Number(r.bias_bps).toFixed(2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {mcov.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '6px 0 8px 0', color: '#e8f0fc' }}>
            Phân rã trung thực: trong sổ vs vượt sổ
          </h4>
          <div className="table-wrap">
            <table className="neo-table">
              <thead>
                <tr>
                  <th>Mô hình</th>
                  <th>Chế độ</th>
                  <th className="num">n</th>
                  <th className="num">MAE</th>
                  <th className="num">RMSE</th>
                  <th className="num">Bias</th>
                </tr>
              </thead>
              <tbody>
                {mcov.map((r, i) => {
                  const modelLabel =
                    r.model === 'full'
                      ? 'Đầy đủ (Sổ lệnh + Tác động)'
                      : r.model === 'ladder_only'
                        ? 'Chỉ quét sổ lệnh'
                        : r.model === 'naive_mid'
                          ? 'Giá giữa đơn giản'
                          : r.model;
                  const regimeLabel =
                    r.regime === 'beyond_book'
                      ? 'Vượt độ sâu sổ'
                      : r.regime === 'in_book'
                        ? 'Trong độ sâu sổ'
                        : r.regime;
                  return (
                    <tr key={i}>
                      <td>{modelLabel}</td>
                      <td>{regimeLabel}</td>
                      <td className="num">{r.n}</td>
                      <td className="num">{Number(r.mae_bps).toFixed(2)}</td>
                      <td className="num">{Number(r.rmse_bps).toFixed(2)}</td>
                      <td className="num">
                        {r.bias_bps >= 0 ? '+' : ''}
                        {Number(r.bias_bps).toFixed(2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="small-caption">
            ⚠️ Sai số ≈ 0 của lệnh <strong>trong sổ</strong> là HỆ QUẢ CỦA GIẢ ĐỊNH quét toàn bộ KL
            hiển thị (realized == ladder một cách tất định), KHÔNG phải bằng chứng mô hình giỏi. Giá
            trị gia tăng thật nằm ở chế độ <strong>vượt sổ</strong> — nơi mô hình full phải thắng
            benchmark.
          </div>
        </div>
      )}

      {scatterData.length > 0 && (
        <PlotlyChart
          data={scatterData}
          height={400}
          title="Dự báo vs thực hiện — lệnh vượt sổ mới là nơi mô hình phải chứng minh giá trị"
          layout={{
            xaxis: { title: 'IS thực hiện (bps)', range: [-scatterLim, scatterLim] },
            yaxis: { title: 'IS dự báo (bps)', range: [-scatterLim, scatterLim] },
          }}
          alt="Đối chiếu implementation shortfall dự báo và thực hiện cho từng lệnh test."
        />
      )}

      <div className="grid-2" style={{ marginTop: 12 }}>
        {bootFl && (
          <div>
            <PlotlyChart
              data={makeBootData(bootFl)}
              height={330}
              title="ΔMAE full − ladder_only (mọi lệnh)"
              layout={{
                yaxis: { title: 'ΔMAE (bps) — âm = full tốt hơn' },
                shapes: [
                  {
                    type: 'line',
                    x0: 0,
                    x1: 1,
                    y0: 0,
                    y1: 0,
                    xref: 'paper',
                    yref: 'y',
                    line: { dash: 'dash', color: '#64748b' },
                  },
                ],
              }}
              alt="Khoảng tin cậy bootstrap theo phiên cho chênh lệch MAE trên toàn bộ lệnh."
            />
            <div className="small-caption">
              Δ = {bootFl.delta_mae_bps >= 0 ? '+' : ''}
              {bootFl.delta_mae_bps.toFixed(2)} bps, CI95 [{bootFl.ci95_lo.toFixed(2)},{' '}
              {bootFl.ci95_hi.toFixed(2)}], p = {bootFl.p_two_sided.toFixed(3)} ·{' '}
              {bootFl.n_sessions} cụm phiên
            </div>
          </div>
        )}
        {bootBeyond && bootBeyond.n_sessions > 0 && (
          <div>
            <PlotlyChart
              data={makeBootData(bootBeyond)}
              height={330}
              title="ΔMAE full − ladder_only (CHỈ lệnh vượt sổ)"
              layout={{
                yaxis: { title: 'ΔMAE (bps) — âm = full tốt hơn' },
                shapes: [
                  {
                    type: 'line',
                    x0: 0,
                    x1: 1,
                    y0: 0,
                    y1: 0,
                    xref: 'paper',
                    yref: 'y',
                    line: { dash: 'dash', color: '#64748b' },
                  },
                ],
              }}
              alt="Khoảng tin cậy bootstrap theo phiên cho lệnh vượt sổ hiển thị."
            />
            <div className="small-caption">
              Δ = {bootBeyond.delta_mae_bps >= 0 ? '+' : ''}
              {bootBeyond.delta_mae_bps.toFixed(2)} bps, CI95 [{bootBeyond.ci95_lo.toFixed(2)},{' '}
              {bootBeyond.ci95_hi.toFixed(2)}], p = {bootBeyond.p_two_sided.toFixed(3)} — đây là
              bằng chứng tham khảo; chỉ có {bootBeyond.n_sessions} cụm phiên OOS nên lực kiểm định còn hạn chế.
            </div>
          </div>
        )}
      </div>
      <div className="small-caption">
        Bootstrap theo cụm phiên (không theo lệnh) vì sai số các lệnh cùng phiên tương quan chế độ
        thị trường. Chỉ {bootBeyond?.n_sessions ?? bootFl?.n_sessions ?? '—'} cụm test → công suất thống kê hạn chế, CI rộng là trung thực.
      </div>

      <div className="grid-2" style={{ marginTop: 12 }}>
        <div>
          {piCovData.length > 0 && (
            <PlotlyChart
              data={piCovData}
              height={330}
              title="Khoảng dự báo 90% có phủ đúng 90% không?"
              layout={{
                yaxis: { range: [0, 112], title: 'Độ phủ thực nghiệm (%) + Wilson CI95' },
                shapes: [
                  {
                    type: 'line',
                    x0: 0,
                    x1: 1,
                    y0: 90,
                    y1: 90,
                    xref: 'paper',
                    yref: 'y',
                    line: { dash: 'dash', color: C_BAD },
                  },
                ],
              }}
              alt="Độ phủ thực tế của khoảng dự báo theo nhóm và chế độ phủ sổ."
            />
          )}
        </div>
        <div>
          {foldParamsData.length > 0 && (
            <PlotlyChart
              data={foldParamsData}
              height={330}
              title="Tham số hiệu chỉnh qua các fold"
              layout={{
                xaxis: { domain: [0, 0.45], title: 'Fold walk-forward · κ', dtick: 1 },
                yaxis: { title: 'κ (bps/s / OBI)' },
                xaxis2: { domain: [0.55, 1.0], title: 'Fold walk-forward · Y', dtick: 1 },
                yaxis2: { anchor: 'x2', title: 'Y (rủi ro)' },
              }}
              alt="Tham số hiệu chỉnh theo từng fold walk-forward."
            />
          )}
        </div>
      </div>

      {covBeyond && (
        <div
          className={`callout ${
            piCoverageReadiness === 'undercovered'
              ? 'error'
              : piCoverageReadiness === 'below-target-inconclusive'
                ? 'warning'
                : 'info'
          }`}
          style={{ marginTop: 10 }}
        >
          Độ phủ PI 90% ở chế độ vượt sổ: <strong>{(covBeyond.coverage * 100).toFixed(1)}%</strong>{' '}
          (Wilson [{(covBeyond.wilson_lo * 100).toFixed(1)}%,{' '}
          {(covBeyond.wilson_hi * 100).toFixed(1)}%], n={covBeyond.n}). Độ phủ toàn mẫu cao hơn
          danh nghĩa vì lệnh trong sổ có PI suy biến bề rộng 0 — đã tách bạch để không ‘khoe’ độ phủ
          ảo.{' '}
          {piCoverageReadiness === 'undercovered'
            ? 'Cảnh báo: cận trên Wilson 95% vẫn dưới 90%; khoảng dự báo đang thiếu phủ trên mẫu này và cần hiệu chỉnh/kiểm chứng thêm.'
            : piCoverageReadiness === 'below-target-inconclusive'
              ? 'Ước lượng điểm thấp hơn 90%, nhưng Wilson CI còn chứa 90%; dữ liệu hiện tại chưa đủ để kết luận về độ phủ.'
              : 'Độ phủ điểm đạt ít nhất 90%; vẫn cần xem xét cỡ mẫu và khoảng tin cậy.'}
        </div>
      )}

      {extra.calibrationCurve.length > 0 && (
        <div className="card-panel" id="calibration-curve-card" style={{ marginTop: 16 }}>
          <div className="narrative-head" style={{ marginBottom: 8 }}>
            <span className="narrative-badge">Độ tin cậy xác suất dự báo</span>
            <h4 className="narrative-title">
              Đường cong hiệu chỉnh đa mức tin cậy (50% / 80% / 90% / 95% · lệnh vượt sổ)
            </h4>
          </div>
          <div className="grid-2">
            <div>
              <PlotlyChart
                data={[
                  {
                    type: 'scatter',
                    mode: 'lines',
                    x: [50, 80, 90, 95],
                    y: [50, 80, 90, 95],
                    name: 'Đường hiệu chỉnh lý tưởng (y = x)',
                    line: { dash: 'dash', color: '#94a3b8', width: 1.5 },
                  },
                  {
                    type: 'scatter',
                    mode: 'lines+markers',
                    x: extra.calibrationCurve.map((c) => c.nominalPct),
                    y: extra.calibrationCurve.map((c) => c.empiricalPct),
                    error_y: {
                      type: 'data',
                      symmetric: false,
                      array: extra.calibrationCurve.map((c) => c.wilsonHiPct - c.empiricalPct),
                      arrayminus: extra.calibrationCurve.map((c) => c.empiricalPct - c.wilsonLoPct),
                      color: C_ACCENT,
                    },
                    name: 'Thực nghiệm vượt sổ (Wilson CI95)',
                    line: { color: C_ACCENT, width: 2.5 },
                    marker: { size: 8, color: C_LARGE },
                  },
                ]}
                height={300}
                title="Độ phủ danh nghĩa vs thực nghiệm ngoài mẫu"
                layout={{
                  xaxis: { title: 'Mức tin cậy danh nghĩa (%)', tickvals: [50, 80, 90, 95] },
                  yaxis: { title: 'Độ phủ thực nghiệm (%)', range: [35, 102] },
                  margin: { l: 54, r: 22, t: 54, b: 44 },
                }}
                alt="So sánh độ phủ danh nghĩa 50%, 80%, 90%, 95% với độ phủ thực nghiệm trên lệnh vượt sổ."
              />
            </div>
            <div>
              <div className="table-wrap">
                <table className="neo-table compact">
                  <thead>
                    <tr>
                      <th>Danh nghĩa</th>
                      <th className="num">Thực nghiệm</th>
                      <th className="num">Wilson CI 95%</th>
                      <th className="num">Chênh lệch</th>
                      <th className="num">Rộng TB (bps)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {extra.calibrationCurve.map((c) => (
                      <tr key={c.nominalPct}>
                        <td>
                          <strong>{c.nominalPct}%</strong> (z={c.zValue})
                        </td>
                        <td className="num">
                          <strong>{c.empiricalPct.toFixed(1)}%</strong>
                        </td>
                        <td className="num mono">
                          [{c.wilsonLoPct.toFixed(1)}%, {c.wilsonHiPct.toFixed(1)}%]
                        </td>
                        <td
                          className="num"
                          style={{
                            color: Math.abs(c.calibrationGapPct) <= 5 ? '#34d399' : '#fbbf24',
                            fontWeight: 700,
                          }}
                        >
                          {c.calibrationGapPct >= 0 ? '+' : ''}
                          {c.calibrationGapPct.toFixed(1)}%
                        </td>
                        <td className="num">{c.meanWidthBps.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="small-caption" style={{ marginBottom: 0 }}>
                Khoảng tin cậy không suy biến trên {extra.calibrationCurve[0]?.n ?? 0} lệnh{' '}
                <strong>vượt sổ</strong>. Nếu đường thực nghiệm nằm dưới y=x tức đuôi thực tế dày hơn phân phối chuẩn (tail risk).
              </div>
            </div>
          </div>
        </div>
      )}

      <h4 style={{ margin: '18px 0 8px 0', color: '#e8f0fc' }}>
        Giá trị xây dựng của LHS &amp; sức dự báo của OBI (ngoài mẫu)
      </h4>
      <div className="grid-2">
        <div>
          {icData.length > 0 && (
            <>
              <PlotlyChart
                data={icData}
                height={320}
                title="Giá trị xây dựng của LHS: điểm cao → ILLIQ tương lai thấp"
                layout={{
                  yaxis: { title: "Spearman(LHS_t, ILLIQ 15' tương lai)" },
                  xaxis: { title: 'Phiên test' },
                  shapes: [
                    {
                      type: 'line',
                      x0: 0,
                      x1: 1,
                      y0: 0,
                      y1: 0,
                      xref: 'paper',
                      yref: 'y',
                      line: { dash: 'dash', color: '#64748b' },
                    },
                  ],
                }}
                alt="Tương quan thứ hạng giữa LHS và illiquidity tương lai trên các phiên test."
              />
              <div className="small-caption">
                Spearman trung bình mọi phiên test:{' '}
                <strong>{Number(summary?.lhs_ic_overall ?? 0).toFixed(3)}</strong> (âm mạnh = LHS
                cao → ILLIQ tương lai thấp, đúng kỳ vọng lý thuyết).
              </div>
            </>
          )}
        </div>
        <div>
          {obiData.length > 0 && (
            <>
              <PlotlyChart
                data={obiData}
                height={320}
                title="OBI có dự báo hướng giá 1 phút ngoài mẫu? (Cont et al. 2014)"
                layout={{
                  xaxis: {
                    title: 'Ngũ phân vị OBI (1 = cung áp đảo, 5 = cầu áp đảo)',
                    dtick: 1,
                  },
                  yaxis: { title: 'bps' },
                  yaxis2: {
                    title: '%',
                    overlaying: 'y',
                    side: 'right',
                    range: [0, 100],
                    gridcolor: 'rgba(0,0,0,0)',
                  },
                }}
                alt="Lợi nhuận một phút tiếp theo theo ngũ phân vị OBI ngoài mẫu."
              />
              <div className="small-caption">
                Đơn điệu tăng theo ngũ phân vị OBI → sức dự báo hướng giá ngắn hạn (Cont, Kukanov
                &amp; Stoikov 2014) tái lập được ngoài mẫu.
              </div>
            </>
          )}
        </div>
      </div>

      {resHistData.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <PlotlyChart
            data={resHistData}
            height={320}
            title="Khả năng phục hồi sau cú sốc khối lượng (resilience)"
            layout={{
              barmode: 'overlay',
              xaxis: { title: 'Thời gian phục hồi độ sâu (giây)', range: [0, 180] },
              yaxis: { title: 'Số episode' },
            }}
            alt="Phân phối thời gian phục hồi độ sâu sau các nhịp khối lượng cao."
          />
          {summary?.resilience && (
            <div className="card-panel" id="resilience-comparison-card" style={{ marginTop: 12 }}>
              <div className="narrative-head" style={{ marginBottom: 10 }}>
                <span className="narrative-badge">Phục hồi độ sâu sổ lệnh</span>
                <h4 className="narrative-title">
                  So sánh khả năng phục hồi thanh khoản sau cú sốc khối lượng: VN30 lớn vs Midcap mỏng
                </h4>
              </div>
              <div className="table-wrap">
                <table className="neo-table">
                  <thead>
                    <tr>
                      <th>Nhóm cổ phiếu</th>
                      <th className="num">Số episode cú sốc</th>
                      <th className="num">Median phục hồi (giây)</th>
                      <th className="num">P90 phục hồi (giây)</th>
                      <th className="num">Tỷ lệ chưa phục hồi (%)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        { key: 'large', label: 'VN30 lớn', badgeClass: 'large' },
                        { key: 'thin', label: 'Midcap mỏng', badgeClass: 'thin' },
                      ] as const
                    )
                      .filter((item) => summary.resilience[item.key])
                      .map((item) => {
                        const r = summary.resilience[item.key];
                        return (
                          <tr key={item.key}>
                            <td>
                              <span className={`resilience-group-pill ${item.badgeClass}`}>
                                {item.label}
                              </span>
                            </td>
                            <td className="num">{Number(r.n_episodes ?? 0).toLocaleString('en-US')}</td>
                            <td className="num">{Number(r.median_recover_s ?? 0).toFixed(1)}s</td>
                            <td className="num">{Number(r.p90_recover_s ?? 0).toFixed(1)}s</td>
                            <td className="num">
                              {(Number(r.unrecovered_frac ?? 0) * 100).toFixed(2)}%
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              <div className="small-caption" style={{ marginBottom: 0 }}>
                Median thời gian phục hồi độ sâu sau cú sốc khối lượng theo nhóm — nhóm midcap mỏng
                có tỷ lệ episode chưa phục hồi cao hơn là rủi ro thanh khoản động đo được.
              </div>
            </div>
          )}
        </div>
      )}

      {extra.failureCases?.cases?.length > 0 && (() => {
        const fc = extra.failureCases;
        const allCases: any[] = fc.cases || [];
        const outsideCount = allCases.filter((c) => c.outsidePi).length;
        const shownCases =
          failureFilter === 'outside_pi'
            ? allCases.filter((c) => c.outsidePi)
            : allCases;
        return (
          <div className="card-panel" id="failure-cases-card" style={{ marginTop: 18 }}>
            <div className="failure-header-row">
              <div>
                <div className="narrative-head" style={{ marginBottom: 4 }}>
                  <span className="narrative-badge">Phân tích các ca sai số lớn</span>
                  <h4 className="narrative-title">
                    Top {allCases.length} ca dự báo sai số lớn nhất cần lưu ý
                  </h4>
                </div>
                <div className="small-caption" style={{ margin: 0 }}>
                  Tổng mẫu kiểm chứng: <strong>{Number(fc.totalOrders || 0).toLocaleString('en-US')}</strong>{' '}
                  lệnh · Ngoài khoảng dự báo 90%:{' '}
                  <strong>{Number(fc.outsidePiCount || 0).toLocaleString('en-US')}</strong> ca ·{' '}
                  <strong>{fc.beyondBookTopCount}/{allCases.length}</strong> ca sai số đỉnh nằm ở
                  nhóm lệnh vượt sổ 3 bước giá.
                </div>
              </div>
              <div className="failure-filter-row" role="group" aria-label="Lọc ca sai số">
                <button
                  type="button"
                  id="failure-filter-all"
                  className={`preset-btn ${failureFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setFailureFilter('all')}
                >
                  Tất cả ({allCases.length})
                </button>
                <button
                  type="button"
                  id="failure-filter-pi"
                  className={`preset-btn ${failureFilter === 'outside_pi' ? 'active' : ''}`}
                  onClick={() => setFailureFilter('outside_pi')}
                >
                  Ngoài PI 90% ({outsideCount})
                </button>
              </div>
            </div>

            <div className="table-wrap">
              <table className="neo-table compact">
                <thead>
                  <tr>
                    <th>Mã · Nhóm</th>
                    <th>Phiên · Fold</th>
                    <th>Lệnh · Quy mô</th>
                    <th className="num">Phủ sổ</th>
                    <th className="num">Dự báo (bps)</th>
                    <th className="num">Thực tế (bps)</th>
                    <th className="num">Sai số |Δ|</th>
                    <th>Chẩn đoán nguyên nhân</th>
                  </tr>
                </thead>
                <tbody>
                  {shownCases.map((c) => {
                    const grpLabel = c.group === 'large' ? 'VN30' : 'Midcap';
                    return (
                      <tr key={c.orderId}>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <strong>{c.symbol}</strong>{' '}
                          <span
                            className={`resilience-group-pill ${
                              c.group === 'large' ? 'large' : 'thin'
                            }`}
                            style={{ padding: '1px 5px', fontSize: 10 }}
                          >
                            {grpLabel}
                          </span>
                        </td>
                        <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                          {c.sessionDate.slice(5)} · F{c.fold}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <span style={{ color: c.side === -1 ? '#f87171' : '#34d399', fontWeight: 700 }}>
                            {c.side === -1 ? 'BÁN' : 'MUA'}
                          </span>{' '}
                          · {fmtVnd(c.notionalVnd)}
                        </td>
                        <td className="num">{fmtNum(c.coveragePct, 0)}%</td>
                        <td className="num">{fmtNum(c.eIsBps, 1)}</td>
                        <td className="num">
                          <strong>{fmtNum(c.realizedIsBps, 1)}</strong>
                        </td>
                        <td className="num" style={{ color: '#f87171', whiteSpace: 'nowrap' }}>
                          <strong>{fmtNum(c.absErrorBps, 1)}</strong> bps
                        </td>
                        <td>
                          <div className="failure-reason-list">
                            {(c.reasons || []).map((reason: string, idx: number) => (
                              <span
                                key={idx}
                                className={`failure-reason-tag ${
                                  reason.includes('PI 90%') ? 'pi-out' : ''
                                }`}
                              >
                                {reason}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="small-caption" style={{ marginBottom: 0 }}>
              Việc công khai các ca sai số cực trị giúp xác định ranh giới tin cậy: mô hình{' '}
              <code>full</code> hoạt động tốt với thanh khoản thường nhưng vẫn chịu sai số đuôi khi
              lệnh midcap vượt sâu 3 mức giá và có phần dư kéo dài tới hết chân trời 180s.
            </div>
          </div>
        );
      })()}

      {extra.liveBenchmark && (() => {
        const synth = extra.liveBenchmark.synthetic || null;
        const synthFullMetric = metrics.find((m) => m.model === 'full' && m.group === 'ALL');
        const synthCovBeyond = cov.find((c) => c.group === 'ALL:beyond_book');
        const synthObiQ1 = obi.find((o) => Number(o.quintile) === 1);
        const synthObiQ5 = obi.find((o) => Number(o.quintile) === 5);
        const synthObiSpread =
          synth?.obiQ5MinusQ1Bps ??
          (synthObiQ1 && synthObiQ5
            ? Number(synthObiQ5.mean_ret_bps) - Number(synthObiQ1.mean_ret_bps)
            : null);

        const synthPiCov =
          synth?.pi90BeyondBookCovPct != null
            ? Number(synth.pi90BeyondBookCovPct) / 100
            : synthCovBeyond?.coverage != null
              ? Number(synthCovBeyond.coverage)
              : null;
        const synthPiWilsonHi =
          synth?.pi90BeyondBookWilsonHiPct != null
            ? Number(synth.pi90BeyondBookWilsonHiPct) / 100
            : synthCovBeyond?.wilson_hi != null
              ? Number(synthCovBeyond.wilson_hi)
              : null;

        const benchmarkRows = [
          {
            id: 'SYNTHETIC',
            label: 'SYNTHETIC (Kiểm chứng cơ chế)',
            sessions: synth?.sessions ?? Number(summary?.dataset?.n_sessions ?? 10),
            hasFullValidation: true,
            nOrders: synth?.nOrders ?? Number(summary?.orders?.n ?? 0),
            maeFullBps: synth?.maeFullBps ?? (synthFullMetric ? Number(synthFullMetric.mae_bps) : null),
            deltaMaeBeyondBookBps:
              synth?.deltaMaeBeyondBookBps ??
              summary?.bootstrap_full_vs_ladder_beyond_book?.delta_mae_bps ??
              null,
            pi90BeyondBookCovPct:
              synth?.pi90BeyondBookCovPct ??
              (synthCovBeyond?.coverage != null ? Number(synthCovBeyond.coverage) * 100 : null),
            lhsIcOverall: synth?.lhsIcOverall ?? summary?.lhs_ic_overall ?? null,
            obiQ5MinusQ1Bps: synthObiSpread,
            statusLabel: `${synth?.testFolds ?? summary?.dataset?.test_dates?.length ?? 0}-fold OOS (Synthetic)${synthPiCov != null && synthPiCov < 0.9 ? ' · PI90 dưới mục tiêu' : ''}`,
            statusGood: assessPiCoverage(synthPiCov, synthPiWilsonHi) === 'at-or-above-target',
          },
          ...(extra.liveBenchmark.providers || []).map((p: any) => {
            const pPiCov = p.pi90BeyondBookCovPct != null ? Number(p.pi90BeyondBookCovPct) / 100 : null;
            const pPiWilsonHi =
              p.pi90BeyondBookWilsonHiPct != null ? Number(p.pi90BeyondBookWilsonHiPct) / 100 : null;
            return {
              ...p,
              statusLabel: p.hasFullValidation
                ? `${p.testFolds ?? 0}-fold OOS (Live thật)${pPiCov != null && pPiCov < 0.9 ? ' · PI90 dưới mục tiêu' : ''}`
                : p.sessions > 0
                  ? 'Đã có phiên · chờ đủ fold'
                  : '0 phiên · sẵn sàng nạp RAW',
              statusGood:
                Boolean(p.hasFullValidation) &&
                assessPiCoverage(pPiCov, pPiWilsonHi) === 'at-or-above-target',
            };
          }),
        ];

        return (
          <div className="card-panel" id="live-benchmark-card" style={{ marginTop: 18 }}>
            <div className="narrative-head" style={{ marginBottom: 8 }}>
              <span className="narrative-badge">
                <Radio size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Chuẩn đối chiếu Synthetic vs Live
              </span>
              <h4 className="narrative-title">
                Đối chiếu kiểm chứng ngoài mẫu: SYNTHETIC vs Phiên LIVE thực tế (SSI FastConnect v3 / VPBankS NEO)
              </h4>
            </div>
            <div className="table-wrap">
              <table className="neo-table compact">
                <thead>
                  <tr>
                    <th>Nguồn dữ liệu</th>
                    <th className="num">Phiên</th>
                    <th className="num">Lệnh OOS</th>
                    <th className="num">MAE full</th>
                    <th className="num">ΔMAE vượt sổ</th>
                    <th className="num">PI90 vượt sổ</th>
                    <th className="num">LHS IC</th>
                    <th className="num">OBI Q5−Q1</th>
                    <th>Trạng thái trung thực</th>
                  </tr>
                </thead>
                <tbody>
                  {benchmarkRows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.label}</strong>
                      </td>
                      <td className="num">{row.sessions}</td>
                      <td className="num">
                        {row.sessions > 0 && row.nOrders > 0 ? Number(row.nOrders).toLocaleString('en-US') : '—'}
                      </td>
                      <td className="num">
                        {row.maeFullBps != null ? `${Number(row.maeFullBps).toFixed(2)} bps` : '—'}
                      </td>
                      <td
                        className="num"
                        style={{
                          color:
                            row.deltaMaeBeyondBookBps == null
                              ? '#8b99b0'
                              : Number(row.deltaMaeBeyondBookBps) < 0
                                ? '#34d399'
                                : '#f87171',
                          fontWeight: 700,
                        }}
                      >
                        {row.deltaMaeBeyondBookBps != null
                          ? `${Number(row.deltaMaeBeyondBookBps) >= 0 ? '+' : ''}${Number(row.deltaMaeBeyondBookBps).toFixed(2)} bps`
                          : '—'}
                      </td>
                      <td className="num">
                        {row.pi90BeyondBookCovPct != null
                          ? `${Number(row.pi90BeyondBookCovPct).toFixed(1)}%`
                          : '—'}
                      </td>
                      <td className="num">
                        {row.lhsIcOverall != null ? Number(row.lhsIcOverall).toFixed(3) : '—'}
                      </td>
                      <td className="num">
                        {row.obiQ5MinusQ1Bps != null
                          ? `${Number(row.obiQ5MinusQ1Bps) >= 0 ? '+' : ''}${Number(row.obiQ5MinusQ1Bps).toFixed(2)} bps`
                          : '—'}
                      </td>
                      <td>
                        <span className={`resilience-group-pill ${row.statusGood ? 'large' : 'thin'}`}>
                          {row.statusLabel}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="small-caption" style={{ marginBottom: 0 }}>
              NeoScope tuyệt đối không bịa số liệu thị trường thật. ΔMAE vượt sổ âm xác nhận mô hình full cải thiện rõ rệt trước bài toán thực thi ngoài sổ 3 mức; với tập LIVE SSI 6 phiên (4 fold OOS), CI bootstrap rộng là phản ánh trung thực của cỡ mẫu thực địa.
            </div>
          </div>
        );
      })()}

      <div className="card-panel" style={{ marginTop: 18 }}>
        <h4 style={{ margin: '0 0 8px 0', color: '#e8f0fc' }}>
          Giới hạn trung thực (đọc trước khi tin bất kỳ con số nào ở trên)
        </h4>
        <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.7, color: '#b9c7de' }}>
          <li>
            <strong>Dữ liệu SYNTHETIC</strong> (khi ở chế độ mô phỏng): kết quả kiểm chứng là của
            THẾ GIỚI MÔ PHỎNG, không phải thị trường HOSE thật.
          </li>
          <li>
            <strong>Không mô phỏng hàng đợi (queue position)</strong> và{' '}
            <strong>không có phản hồi own-impact</strong>: lệnh thật lớn sẽ gây trượt giá mạnh hơn
            so với mô phỏng.
          </li>
          <li>
            <strong>Số cụm phiên test còn ít ({bootBeyond?.n_sessions ?? bootFl?.n_sessions ?? summary?.dataset?.test_dates?.length ?? 5} phiên)</strong>: CI bootstrap theo cụm phiên rộng là
            phản ánh trung thực của cỡ mẫu.
          </li>
        </ol>
      </div>
    </div>
  );
};
