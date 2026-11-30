import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, GitCompareArrows, RefreshCw } from 'lucide-react';
import { downloadCsv, fmtNum } from '../lib/format';

interface CrossSourceReconciliationPanelProps {
  dataset: string;
  sessions: string[];
  activeSession?: string;
}

const STATUS_BADGE: Record<string, { label: string; pillClass: string; color: string }> = {
  MATCHED: { label: 'Khớp chính xác', pillClass: 'ok', color: '#34d399' },
  PARTIAL_COVERAGE: { label: 'Phủ KL một phần', pillClass: 'miss', color: '#fbbf24' },
  PRICE_DRIFT: { label: 'Chênh giá >25bps', pillClass: 'miss', color: '#f87171' },
  REST_NO_BAR: { label: 'Chưa có dữ liệu cuối ngày', pillClass: 'miss', color: '#8b99b0' },
  INTERNAL_ONLY: { label: 'Đối chiếu nội bộ', pillClass: 'ok', color: '#38bdf8' },
};

const SOURCE_KIND_LABEL: Record<string, string> = {
  CURATED_SNAPSHOTS: 'Sổ lệnh trực tiếp',
  RAW_TRADE_GUARDED: 'Khớp lệnh gốc (đã lọc trễ)',
  CURATED_BARS_ONLY: 'Nến 1 phút',
};

export const CrossSourceReconciliationPanel: React.FC<CrossSourceReconciliationPanelProps> = ({
  dataset,
  sessions,
  activeSession,
}) => {
  const defaultSess =
    (activeSession && sessions.includes(activeSession) ? activeSession : '') ||
    sessions[sessions.length - 1] ||
    '';

  const [reconSession, setReconSession] = useState<string>(defaultSess);
  const [market, setMarket] = useState<'HOSE' | 'HNX' | 'UPCOM'>('HOSE');
  const [report, setReport] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const sessionsKey = useMemo(() => sessions.join(','), [sessions]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  useEffect(() => {
    const curSessions = sessionsRef.current;
    if (!curSessions.length) {
      setReconSession((prev) => (prev === '' ? prev : ''));
      return;
    }
    if (!reconSession || !curSessions.includes(reconSession)) {
      const next =
        (activeSession && curSessions.includes(activeSession) ? activeSession : '') ||
        curSessions[curSessions.length - 1];
      setReconSession((prev) => (prev === next ? prev : next));
    }
  }, [sessionsKey, activeSession, reconSession]);

  const loadReconciliation = useCallback(
    async (forceRest = false) => {
      const curSessions = sessionsRef.current;
      if (!curSessions.length) return;
      if (reconSession && !curSessions.includes(reconSession)) return;
      setLoading(true);
      setError('');
      try {
        const p = new URLSearchParams();
        if (dataset) p.set('dataset', dataset);
        if (reconSession) p.set('session', reconSession);
        p.set('market', market);
        if (forceRest) p.set('forceRest', '1');
        const r = await fetch(`/api/data-quality/reconciliation?${p.toString()}`);
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Không thể chạy đối chiếu WS vs REST');
        setReport(d);
      } catch (err: any) {
        setError(err?.message || 'Lỗi đối chiếu dữ liệu chéo nguồn');
      } finally {
        setLoading(false);
      }
    },
    [dataset, reconSession, market, sessionsKey],
  );

  useEffect(() => {
    void loadReconciliation(false);
  }, [loadReconciliation]);

  const summary = report?.summary;
  const rows: any[] = report?.rows || [];

  const handleExportCsv = () => {
    if (!rows.length) return;
    downloadCsv(
      `neoscope_reconciliation_${(dataset || 'default').toLowerCase()}_${report?.sessionDate || reconSession}.csv`,
      [
        'session_date',
        'symbol',
        'group',
        'ws_source',
        'ws_last_price',
        'ws_mid_close',
        'ws_cum_vol_guarded',
        'ws_bars_vol',
        'rest_trading_date',
        'rest_date_matched',
        'rest_close',
        'rest_volume',
        'delta_price_bps',
        'volume_coverage_pct',
        'ws_bars_coverage_pct',
        'duplicates_dropped',
        'late_arrival_guarded',
        'status',
      ],
      rows.map((r) => [
        report?.sessionDate || reconSession,
        r.symbol,
        r.group,
        r.wsSourceKind,
        r.wsLastPrice ?? '',
        r.wsMidClose ?? '',
        r.wsCumVol ?? '',
        r.wsBarsVol ?? '',
        r.restTradingDate ?? '',
        r.restDateMatched ? 'true' : 'false',
        r.restClose ?? '',
        r.restVolume ?? '',
        r.deltaPriceBps != null ? r.deltaPriceBps.toFixed(2) : '',
        r.volumeCoveragePct != null ? r.volumeCoveragePct.toFixed(2) : '',
        r.wsBarsCoveragePct != null ? r.wsBarsCoveragePct.toFixed(2) : '',
        r.duplicatesDropped ?? 0,
        r.lateArrivalCount ?? 0,
        r.status,
      ]),
    );
  };

  return (
    <div className="card-panel" id="cross-source-reconciliation-card" style={{ marginBottom: 16 }}>
      <div className="h2h-header-row" style={{ marginBottom: 10 }}>
        <div>
          <div className="narrative-head" style={{ marginBottom: 4 }}>
            <span className="narrative-badge">
              <GitCompareArrows size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
              Đối chiếu chéo nguồn · Dữ liệu trong ngày vs Tổng hợp cuối ngày
            </span>
            <h4 className="narrative-title">
              Đối chiếu tự động dữ liệu trực tiếp trong ngày với dữ liệu tổng hợp cuối ngày từ SSI
            </h4>
          </div>
          <p className="small-caption" style={{ margin: 0 }}>
            So sánh giá cuối phiên và tổng khối lượng tích lũy từ luồng trực tiếp (đã khử gói lặp &amp; chặn gói đến trễ) với dữ liệu chính thức cuối ngày từ SSI để kiểm chứng độ khớp giá và độ phủ khối lượng.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <label className="field-label" htmlFor="recon-session-select">
              Phiên đối chiếu
            </label>
            <select
              id="recon-session-select"
              className="select-input"
              value={reconSession}
              onChange={(e) => setReconSession(e.target.value)}
              style={{ minWidth: 130 }}
              disabled={!sessions.length}
            >
              {sessions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="recon-market-select">
              Sàn REST
            </label>
            <select
              id="recon-market-select"
              className="select-input"
              value={market}
              onChange={(e) => setMarket(e.target.value as 'HOSE' | 'HNX' | 'UPCOM')}
              style={{ minWidth: 88 }}
            >
              <option value="HOSE">HOSE</option>
              <option value="HNX">HNX</option>
              <option value="UPCOM">UPCOM</option>
            </select>
          </div>
          <button
            type="button"
            id="run-reconciliation-btn"
            className="btn btn-primary"
            disabled={loading || !sessions.length}
            onClick={() => void loadReconciliation(true)}
          >
            <RefreshCw size={13} className={loading ? 'spin-icon' : ''} />
            {loading ? 'Đang đối chiếu…' : 'Đối chiếu lại (WS ↔ REST)'}
          </button>
          <button
            type="button"
            id="export-reconciliation-csv-btn"
            className="btn"
            disabled={!rows.length}
            onClick={handleExportCsv}
          >
            <Download size={13} /> Xuất CSV
          </button>
        </div>
      </div>

      {error && <div className="callout error">{error}</div>}

      {report && summary && (
        <>
          <div
            className={`callout ${
              report.restSource === 'LIVE_SSI_REST' && summary.restMatchedDateCount > 0
                ? 'success'
                : 'info'
            }`}
            style={{ marginBottom: 12 }}
          >
            <div>
              <strong>
                {report.restSource === 'LIVE_SSI_REST'
                  ? 'SSI REST DailyOHLC Live'
                  : 'Kiểm chứng Nội bộ An toàn (Offline / Chưa nạp khóa SSI)'}
              </strong>{' '}
              · Phiên <strong className="mono">{report.sessionDate}</strong> ·{' '}
              <span className="mono" style={{ fontSize: 12 }}>
                {report.checkedAtVn}
              </span>
              <div style={{ marginTop: 4 }}>{summary.narrativeVerdict}</div>
            </div>
          </div>

          <div className="metric-grid" style={{ marginBottom: 12 }}>
            <div className="metric-card">
              <div className="m-label">Trạng thái Đối chiếu</div>
              <div className="m-val">
                {summary.restMatchedDateCount > 0
                  ? `${summary.matchedCount}/${summary.restMatchedDateCount} khớp REST`
                  : `${summary.totalSymbols} mã nội bộ`}
              </div>
              <div className="m-delta">
                {summary.partialCoverageCount > 0
                  ? `${summary.partialCoverageCount} mã phủ KL <95%`
                  : summary.priceDriftCount > 0
                    ? `${summary.priceDriftCount} mã chênh giá >25bps`
                    : report.restSource === 'LIVE_SSI_REST'
                      ? 'REST đã phản hồi'
                      : 'Nạp SSI_API_KEY để khớp REST'}
              </div>
            </div>

            <div className="metric-card">
              <div className="m-label">Trung vị |Δ Price| (bps)</div>
              <div className="m-val">
                {summary.medianAbsDeltaPriceBps != null
                  ? `${fmtNum(summary.medianAbsDeltaPriceBps, 2)} bps`
                  : '— (REST)'}
              </div>
              <div className="m-delta">
                {summary.maxAbsDeltaPriceBps != null
                  ? `Tối đa: ${fmtNum(summary.maxAbsDeltaPriceBps, 2)} bps`
                  : 'So nội bộ last_price ↔ mid_close'}
              </div>
            </div>

            <div className="metric-card">
              <div className="m-label">Trung vị % Độ phủ khối lượng</div>
              <div className="m-val">
                {summary.medianVolumeCoveragePct != null
                  ? `${fmtNum(summary.medianVolumeCoveragePct, 1)}%`
                  : summary.medianWsBarsCoveragePct != null
                    ? `${fmtNum(summary.medianWsBarsCoveragePct, 1)}% (Nến/Phiên)`
                    : '—'}
              </div>
              <div className="m-delta">
                {summary.minVolumeCoveragePct != null
                  ? `Thấp nhất: ${fmtNum(summary.minVolumeCoveragePct, 1)}%`
                  : 'Tỷ lệ khối lượng nến 1 phút / tổng phiên'}
              </div>
            </div>

            <div className="metric-card">
              <div className="m-label">Lọc trùng &amp; Chống gói trễ</div>
              <div className="m-val" style={{ color: '#34d399' }}>
                {Number(summary.totalDuplicatesDropped || 0).toLocaleString('en-US')} bản ghi lặp
              </div>
              <div className="m-delta">
                Đã chặn {Number(summary.totalLateArrivals || 0).toLocaleString('en-US')} gói đến trễ
                {summary.totalRawTradesScanned > 0
                  ? ` · ${summary.totalRawTradesScanned.toLocaleString('en-US')} lượt khớp gốc`
                  : ''}
              </div>
            </div>
          </div>

          <div className="table-wrap">
            <table className="neo-table compact spread-compact" id="cross-source-reconciliation-table">
              <thead>
                <tr>
                  <th>Mã</th>
                  <th>Nguồn WS</th>
                  <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.25 }}>
                    Giá WS (last/mid)
                  </th>
                  <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.25 }}>
                    KL WS (cum_vol)
                  </th>
                  <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.25 }}>
                    REST Close
                  </th>
                  <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.25 }}>
                    REST Vol
                  </th>
                  <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.25 }}>
                    Δ Giá (bps)
                  </th>
                  <th className="num" style={{ whiteSpace: 'normal', lineHeight: 1.25 }}>
                    % KL Phủ
                  </th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const badge = STATUS_BADGE[r.status] || STATUS_BADGE.INTERNAL_ONLY;
                  const deltaClassColor =
                    r.absDeltaPriceBps == null
                      ? '#8b99b0'
                      : r.absDeltaPriceBps <= 25
                        ? '#34d399'
                        : '#f87171';
                  const covColor =
                    r.volumeCoveragePct == null
                      ? '#8b99b0'
                      : r.volumeCoveragePct >= 95 && r.volumeCoveragePct <= 105
                        ? '#34d399'
                        : '#fbbf24';
                  const shortSource =
                    r.wsSourceKind === 'RAW_TRADE_GUARDED'
                      ? 'Khớp gốc'
                      : r.wsSourceKind === 'CURATED_SNAPSHOTS'
                        ? 'Sổ lệnh WS'
                        : 'Nến 1p';
                  return (
                    <tr key={r.symbol}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <strong className="mono">{r.symbol}</strong>{' '}
                        <span className="small-caption" style={{ fontSize: 10.5 }}>
                          {r.group === 'large' ? 'VN30' : 'Thin'}
                        </span>
                      </td>
                      <td
                        style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}
                        title={SOURCE_KIND_LABEL[r.wsSourceKind] || r.wsSourceKind}
                      >
                        {shortSource}
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        <strong>
                          {r.wsEffectivePrice != null
                            ? `${Math.round(r.wsEffectivePrice).toLocaleString('en-US')} đ`
                            : '—'}
                        </strong>
                        {r.wsInternalPriceDiffBps != null && (
                          <div className="small-caption" style={{ margin: 0, fontSize: 10 }}>
                            mid {Math.round(r.wsMidClose).toLocaleString('en-US')} ({r.wsInternalPriceDiffBps >= 0 ? '+' : ''}
                            {r.wsInternalPriceDiffBps.toFixed(1)})
                          </div>
                        )}
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        <strong>
                          {r.wsCumVol != null ? Number(r.wsCumVol).toLocaleString('en-US') : '—'}
                        </strong>
                        <div className="small-caption" style={{ margin: 0, fontSize: 10 }}>
                          Bars: {Number(r.wsBarsVol || 0).toLocaleString('en-US')}
                        </div>
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {r.restClose != null
                          ? `${Math.round(r.restClose).toLocaleString('en-US')} đ`
                          : '—'}
                        {r.restTradingDate && (
                          <div className="small-caption" style={{ margin: 0, fontSize: 10 }}>
                            {r.restTradingDate}
                            {!r.restDateMatched ? ' (lệch ngày)' : ''}
                          </div>
                        )}
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {r.restVolume != null
                          ? Number(r.restVolume).toLocaleString('en-US')
                          : '—'}
                      </td>
                      <td
                        className="num"
                        style={{ color: deltaClassColor, fontWeight: 700, whiteSpace: 'nowrap' }}
                      >
                        {r.deltaPriceBps != null
                          ? `${r.deltaPriceBps >= 0 ? '+' : ''}${r.deltaPriceBps.toFixed(2)}`
                          : r.wsInternalPriceDiffBps != null
                            ? `${r.wsInternalPriceDiffBps >= 0 ? '+' : ''}${r.wsInternalPriceDiffBps.toFixed(1)} (nội bộ)`
                            : '—'}
                      </td>
                      <td
                        className="num"
                        style={{ color: covColor, fontWeight: 700, whiteSpace: 'nowrap' }}
                      >
                        {r.volumeCoveragePct != null
                          ? `${r.volumeCoveragePct.toFixed(1)}%`
                          : r.wsBarsCoveragePct != null
                            ? `${r.wsBarsCoveragePct.toFixed(1)}% (Bars)`
                            : '—'}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span
                          className={`probe-cred-pill ${badge.pillClass}`}
                          title={r.note}
                          style={{ whiteSpace: 'nowrap', fontSize: 10.5 }}
                        >
                          {badge.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
