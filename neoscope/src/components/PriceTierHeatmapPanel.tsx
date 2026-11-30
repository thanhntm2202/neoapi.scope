import React, { useEffect, useMemo, useState } from 'react';
import { Download, Layers } from 'lucide-react';
import { PlotlyChart } from './PlotlyChart';
import { C_BAD, C_GOOD, C_MUTED, C_TEXT, downloadCsv, fmtNum } from '../lib/format';
import { buildPriceTierLiquidityHeatmap } from '../../server/priceTierHeatmapMath';
import type { RealtimeTickRow } from '../../server/realtimeEngine';
import type { SnapRow } from '../server/types';

interface PriceTierHeatmapPanelProps {
  dataset: string;
  session: string;
  symbols: string[];
  preferredSymbol?: string;
  liveTicksBySymbol?: Record<string, RealtimeTickRow[]>;
  liveOverlayEnabled?: boolean;
}

type TierMetricMode = 'total' | 'net' | 'trade';

export const PriceTierHeatmapPanel: React.FC<PriceTierHeatmapPanelProps> = ({
  dataset,
  session,
  symbols,
  preferredSymbol,
  liveTicksBySymbol,
  liveOverlayEnabled = false,
}) => {
  const [sym, setSym] = useState<string>(preferredSymbol || symbols[0] || '');
  const [bins, setBins] = useState<number>(16);
  const [metric, setMetric] = useState<TierMetricMode>('total');
  const [diskData, setDiskData] = useState<any>(null);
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

  const liveResult = useMemo(() => {
    if (!liveOverlayEnabled || !sym || !liveTicksBySymbol) return null;
    const rawTicks = liveTicksBySymbol[sym] || [];
    if (!rawTicks.length) return null;
    const snaps: SnapRow[] = [];
    for (const t of rawTicks) {
      const hasBook =
        (t.bid1 !== null && t.bid1 > 0 && t.bidvol1 !== null && t.bidvol1 > 0) ||
        (t.ask1 !== null && t.ask1 > 0 && t.askvol1 !== null && t.askvol1 > 0);
      const hasTrade =
        t.last_price !== null && t.last_price > 0 && t.d_vol !== null && t.d_vol > 0;
      if (!hasBook && !hasTrade) continue;
      snaps.push({
        ts: t.ts,
        ts_ms: t.ts_ms,
        seq: t.seq,
        symbol: t.symbol,
        session_date: session || t.ts.slice(0, 10),
        session: t.session || 'LIVE',
        group: 'large',
        bucket: 0,
        mid: t.mid,
        spread_bps: t.spread_bps,
        depth_bid_vnd: t.depth_bid_vnd,
        depth_ask_vnd: t.depth_ask_vnd,
        obi: t.obi,
        microprice: t.microprice,
        hhi_bid: null,
        hhi_ask: null,
        d_vol: t.d_vol,
        d_val: t.d_val,
        d_f_net_val: t.d_f_net_val,
        bid1: t.bid1,
        bid2: t.bid2,
        bid3: t.bid3,
        ask1: t.ask1,
        ask2: t.ask2,
        ask3: t.ask3,
        bidvol1: t.bidvol1,
        bidvol2: t.bidvol2,
        bidvol3: t.bidvol3,
        askvol1: t.askvol1,
        askvol2: t.askvol2,
        askvol3: t.askvol3,
        last_price: t.last_price,
        cum_vol: t.cum_vol,
        cum_val: null,
        f_remain: t.f_remain,
        f_room: t.f_room,
        flags: null,
        n_flags: 0,
        ref: t.ref,
        ceiling: null,
        floor: null,
      });
    }
    if (!snaps.length) return null;
    const computed = buildPriceTierLiquidityHeatmap({
      symbol: sym,
      session: session || 'LIVE',
      snaps,
      bins,
    });
    const hasQuantities =
      computed.snapCount > 0 &&
      computed.tiers.some((tier) => tier.avgTotalQty > 0 || tier.tradeQty > 0);
    return hasQuantities ? computed : null;
  }, [liveOverlayEnabled, sym, liveTicksBySymbol, session, bins]);

  useEffect(() => {
    if (!session || !sym) {
      setDiskData(null);
      return;
    }
    if (liveResult) {
      setLoading(false);
      setErr('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErr('');
    const params = new URLSearchParams({
      session,
      symbol: sym,
      bins: String(bins),
    });
    if (dataset) params.set('dataset', dataset);
    fetch(`/api/liquidity/price-tiers?${params.toString()}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Không tải được bản đồ nhiệt khoảng giá');
        return d;
      })
      .then((d) => {
        if (!cancelled) setDiskData(d);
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
  }, [dataset, session, sym, bins, liveResult]);

  const data = liveResult || diskData;
  const hasBookData = Boolean(data?.tiers?.some((t: any) => t.avgTotalQty > 0));
  const hasTradeData = Boolean(data?.tiers?.some((t: any) => t.tradeQty > 0));
  const effectiveMetric: TierMetricMode = !hasBookData && hasTradeData ? 'trade' : metric;
  const displaySession = liveResult
    ? (liveTicksBySymbol?.[sym]?.[liveTicksBySymbol[sym].length - 1]?.ts.slice(0, 10) || session)
    : session;

  const heatmapPlot = useMemo(() => {
    if (!data || !data.xSlots?.length || !data.yTierLabels?.length) return [];
    const zMatrix =
      effectiveMetric === 'total'
        ? data.zTotalQty
        : effectiveMetric === 'net'
          ? data.zNetBidAskQty
          : data.zTradeQty;

    const colorscale =
      effectiveMetric === 'total'
        ? [
            [0, '#070b14'],
            [0.24, '#0c2344'],
            [0.52, '#0284c7'],
            [0.78, '#10b981'],
            [1, '#fbbf24'],
          ]
        : effectiveMetric === 'net'
          ? [
              [0, '#dc2626'],
              [0.32, '#7f1d1d'],
              [0.5, '#0b1222'],
              [0.68, '#0f766e'],
              [1, '#34d399'],
            ]
          : [
              [0, '#070b14'],
              [0.32, '#1e3a8a'],
              [0.65, '#38bdf8'],
              [1, '#fbbf24'],
            ];

    let zmin: number | undefined = undefined;
    let zmax: number | undefined = undefined;
    if (effectiveMetric === 'net') {
      let maxAbs = 0;
      for (const row of zMatrix as (number | null)[][]) {
        for (const v of row) {
          if (typeof v === 'number' && Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
        }
      }
      if (maxAbs > 0) {
        zmin = -maxAbs;
        zmax = maxAbs;
      }
    }

    const metricLabel =
      effectiveMetric === 'total'
        ? 'Tổng KL chờ (Bid+Ask)'
        : effectiveMetric === 'net'
          ? 'Chênh lệch ròng (Bid−Ask)'
          : 'KL khớp (CP)';

    return [
      {
        type: 'heatmap',
        x: data.xSlots,
        y: data.yTierLabels,
        z: zMatrix,
        zmin,
        zmax,
        colorscale,
        xgap: 2.5,
        ygap: 2.5,
        hoverongaps: false,
        hovertemplate: `Khoảng giá %{y}<br>Khung %{x} UTC+7<br>${metricLabel}: <b>%{z:,.0f} CP</b><extra></extra>`,
        colorbar: {
          title: { text: 'CP', font: { size: 11, color: C_MUTED } },
          tickfont: { size: 10, color: C_MUTED },
          thickness: 12,
          outlinewidth: 0,
        },
      },
    ];
  }, [data, effectiveMetric]);

  const profilePlot = useMemo(() => {
    const tiers: any[] = data?.tiers || [];
    if (!tiers.length) return [];
    if (!hasBookData && hasTradeData) {
      return [
        {
          type: 'bar',
          orientation: 'h',
          name: 'Khối lượng khớp (CP)',
          y: tiers.map((t) => t.label),
          x: tiers.map((t) => Math.round(t.tradeQty)),
          marker: {
            color: 'rgba(56, 189, 248, 0.78)',
            line: { color: '#38bdf8', width: 1 },
          },
          hovertemplate: '%{y}<br>KL khớp: %{x:,.0f} CP<extra></extra>',
        },
      ];
    }
    return [
      {
        type: 'bar',
        orientation: 'h',
        name: 'Chờ mua (Bid · Hỗ trợ)',
        y: tiers.map((t) => t.label),
        x: tiers.map((t) => Math.round(t.avgBidQty)),
        marker: {
          color: 'rgba(52, 211, 153, 0.78)',
          line: { color: C_GOOD, width: 1 },
        },
        hovertemplate: '%{y}<br>Bid TB: %{x:,.0f} CP<extra></extra>',
      },
      {
        type: 'bar',
        orientation: 'h',
        name: 'Chờ bán (Ask · Kháng cự)',
        y: tiers.map((t) => t.label),
        x: tiers.map((t) => -Math.round(t.avgAskQty)),
        marker: {
          color: 'rgba(248, 113, 113, 0.78)',
          line: { color: C_BAD, width: 1 },
        },
        hovertemplate: '%{y}<br>Ask TB: %{customdata:,.0f} CP<extra></extra>',
        customdata: tiers.map((t) => Math.round(t.avgAskQty)),
      },
    ];
  }, [data, hasBookData, hasTradeData]);

  const heatmapShapes = useMemo(() => {
    if (!data?.supportZone && !data?.resistanceZone) return [];
    const shapes: any[] = [];
    if (data.supportZone) {
      shapes.push({
        type: 'line',
        xref: 'paper',
        yref: 'y',
        x0: 0,
        x1: 1,
        y0: data.supportZone.label,
        y1: data.supportZone.label,
        line: { color: '#34d399', width: 2, dash: 'dot' },
      });
    }
    if (data.resistanceZone) {
      shapes.push({
        type: 'line',
        xref: 'paper',
        yref: 'y',
        x0: 0,
        x1: 1,
        y0: data.resistanceZone.label,
        y1: data.resistanceZone.label,
        line: { color: '#f87171', width: 2, dash: 'dot' },
      });
    }
    return shapes;
  }, [data]);

  const heatmapAnnotations = useMemo(() => {
    const ann: any[] = [];
    if (data?.supportZone) {
      ann.push({
        xref: 'paper',
        yref: 'y',
        x: 0.99,
        y: data.supportZone.label,
        xanchor: 'right',
        yanchor: 'bottom',
        text: 'Hỗ trợ Bid',
        showarrow: false,
        font: { size: 10, color: '#6ee7b7', family: 'JetBrains Mono, monospace' },
        bgcolor: 'rgba(7, 11, 20, 0.86)',
        bordercolor: 'rgba(52, 211, 153, 0.6)',
        borderpad: 3,
      });
    }
    if (data?.resistanceZone) {
      ann.push({
        xref: 'paper',
        yref: 'y',
        x: 0.99,
        y: data.resistanceZone.label,
        xanchor: 'right',
        yanchor: 'top',
        text: 'Kháng cự Ask',
        showarrow: false,
        font: { size: 10, color: '#fca5a5', family: 'JetBrains Mono, monospace' },
        bgcolor: 'rgba(7, 11, 20, 0.86)',
        bordercolor: 'rgba(248, 113, 113, 0.6)',
        borderpad: 3,
      });
    }
    return ann;
  }, [data]);

  return (
    <div className="card-panel neon-dual-glow" id="price-tier-heatmap-card">
      <div className="probe-header-row" style={{ marginBottom: 10 }}>
        <div>
          <div className="narrative-head" style={{ marginBottom: 4 }}>
            <span className="narrative-badge">
              {liveResult
                ? hasBookData
                  ? 'Trực tiếp · Sổ lệnh & Khớp'
                  : 'Trực tiếp · Phân bổ KL khớp theo giá'
                : 'Sổ lệnh 3 bước giá (Mua/Bán)'}
            </span>
            <h3 className="sec-title" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Layers size={15} color="#38bdf8" />
              Phân bổ thanh khoản theo từng vùng giá
            </h3>
          </div>
          <div className="sec-note" style={{ margin: '2px 0 0 0' }}>
            Sử dụng dữ liệu sổ lệnh 3 mức mua/bán (Bid1–3 / Ask1–3) để trực quan hóa vùng Hỗ trợ, Kháng cự vi cấu trúc và nhận diện nhanh vùng giá tiềm năng.
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <label className="field-label" htmlFor="pt-sym-select">
              Mã cổ phiếu
            </label>
            <select
              id="pt-sym-select"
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
            <span className="field-label">Số khoảng giá</span>
            <div className="tv-seg-group" role="group" aria-label="Số khoảng giá bản đồ nhiệt">
              {[12, 16, 20].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`tv-seg-btn ${bins === n ? 'active' : ''}`}
                  aria-pressed={bins === n}
                  onClick={() => setBins(n)}
                >
                  {n} mức
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="field-label">Lớp dữ liệu</span>
            <div className="tv-seg-group" role="group" aria-label="Chế độ mật độ khoảng giá">
              <button
                type="button"
                className={`tv-seg-btn ${effectiveMetric === 'total' ? 'active' : ''}`}
                aria-pressed={effectiveMetric === 'total'}
                disabled={!hasBookData && hasTradeData}
                onClick={() => setMetric('total')}
              >
                Tổng sổ (Bid+Ask)
              </button>
              <button
                type="button"
                className={`tv-seg-btn ${effectiveMetric === 'net' ? 'active' : ''}`}
                aria-pressed={effectiveMetric === 'net'}
                disabled={!hasBookData && hasTradeData}
                onClick={() => setMetric('net')}
              >
                Hỗ trợ / Kháng cự (Bid−Ask)
              </button>
              <button
                type="button"
                className={`tv-seg-btn ${effectiveMetric === 'trade' ? 'active' : ''}`}
                aria-pressed={effectiveMetric === 'trade'}
                onClick={() => setMetric('trade')}
              >
                KL khớp
              </button>
            </div>
          </div>
        </div>
      </div>

      {loading && <div className="skeleton-bar" aria-label="Đang tính bản đồ nhiệt khoảng giá" />}
      {err && <div className="callout warning">{err}</div>}

      {!loading && !err && data && data.snapCount === 0 && (
        <div className="callout info">
          Chưa có dữ liệu sổ lệnh cho mã {sym} trong phiên {session}.
        </div>
      )}

      {!loading && !err && data && data.snapCount > 0 && (
        <>
          <div className="metric-grid" style={{ marginBottom: 12 }}>
            <div className="metric-card" data-neon="bull">
              <div className="m-label">Hỗ trợ gần nhất (Vùng chờ mua dày)</div>
              <div className="m-val" style={{ color: '#34d399', fontSize: 17 }}>
                {data.supportZone ? `${data.supportZone.label} đ` : '—'}
              </div>
              <div className="m-delta">
                {data.supportZone
                  ? `Mua TB ${Math.round(data.supportZone.avgBidQty).toLocaleString('en-US')} CP · Độ phủ ${data.supportZone.densityScore.toFixed(0)}/100`
                  : 'Chưa xác định'}
              </div>
            </div>
            <div className="metric-card">
              <div className="m-label">Vùng tập trung thanh khoản nhất (POC)</div>
              <div className="m-val" style={{ color: '#38bdf8', fontSize: 17 }}>
                {data.pocTier ? `${data.pocTier.label} đ` : '—'}
              </div>
              <div className="m-delta">
                {data.pocTier
                  ? `Sổ TB ${Math.round(data.pocTier.avgTotalQty).toLocaleString('en-US')} CP · Khớp ${Math.round(data.pocTier.tradeQty).toLocaleString('en-US')} CP`
                  : 'Chưa xác định'}
              </div>
            </div>
            <div className="metric-card" data-neon="bear">
              <div className="m-label">Kháng cự gần nhất (Vùng chờ bán dày)</div>
              <div className="m-val" style={{ color: '#f87171', fontSize: 17 }}>
                {data.resistanceZone ? `${data.resistanceZone.label} đ` : '—'}
              </div>
              <div className="m-delta">
                {data.resistanceZone
                  ? `Bán TB ${Math.round(data.resistanceZone.avgAskQty).toLocaleString('en-US')} CP · Độ phủ ${data.resistanceZone.densityScore.toFixed(0)}/100`
                  : 'Chưa xác định'}
              </div>
            </div>
          </div>

          {((data.topSupportTiers?.length ?? 0) > 0 || (data.topResistanceTiers?.length ?? 0) > 0) && (
            <div className="zone-pills-strip" aria-label="Vùng giá tiềm năng từ sổ lệnh 3 mức">
              {Array.isArray(data.topSupportTiers) && data.topSupportTiers.length > 0 && (
                <div className="zone-pills-group">
                  <span className="zone-pills-label">Vùng hỗ trợ tiềm năng (Bid):</span>
                  {data.topSupportTiers.slice(0, 3).map((t: any, idx: number) => (
                    <span key={`sup-${t.index}`} className="zone-chip support">
                      #{idx + 1} {t.label} đ · {Math.round(t.avgBidQty).toLocaleString('en-US')} CP
                    </span>
                  ))}
                </div>
              )}
              {Array.isArray(data.topResistanceTiers) && data.topResistanceTiers.length > 0 && (
                <div className="zone-pills-group">
                  <span className="zone-pills-label">Vùng kháng cự tiềm năng (Ask):</span>
                  {data.topResistanceTiers.slice(0, 3).map((t: any, idx: number) => (
                    <span key={`res-${t.index}`} className="zone-chip resistance">
                      #{idx + 1} {t.label} đ · {Math.round(t.avgAskQty).toLocaleString('en-US')} CP
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="grid-2-weighted" style={{ alignItems: 'start' }}>
            <PlotlyChart
              data={heatmapPlot}
              height={Math.max(360, bins * 22 + 96)}
              title={`${sym} · Mật độ thanh khoản theo khoảng giá × khung 15′ (UTC+7)`}
              layout={{
                xaxis: { type: 'category', title: 'Khung 15 phút (UTC+7)' },
                yaxis: { type: 'category', automargin: true, title: 'Khoảng giá (VND)' },
                shapes: heatmapShapes,
                annotations: heatmapAnnotations,
                margin: { l: 108, r: 64, t: 48, b: 48 },
              }}
              alt={`Bản đồ nhiệt mật độ thanh khoản theo khoảng giá và khung giờ của ${sym}.`}
            />
            <PlotlyChart
              data={profilePlot}
              height={Math.max(360, bins * 22 + 96)}
              title={
                !hasBookData && hasTradeData
                  ? `Hồ sơ KL khớp theo khoảng giá · ${sym}`
                  : `Hồ sơ Bid (Hỗ trợ) vs Ask (Kháng cự) · ${sym}`
              }
              layout={{
                barmode: 'relative',
                xaxis: {
                  title: !hasBookData && hasTradeData ? 'KL khớp (CP)' : '← Ask TB (CP) | Bid TB (CP) →',
                  zeroline: true,
                  zerolinecolor: C_TEXT,
                },
                yaxis: { type: 'category', automargin: true, showticklabels: true },
                legend: { orientation: 'h', yanchor: 'bottom', y: 1.02, x: 0 },
                margin: { l: 102, r: 16, t: 62, b: 48 },
              }}
              alt={`Biểu đồ hồ sơ khối lượng theo từng khoảng giá của ${sym}.`}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              marginTop: 10,
            }}
          >
            <div className="small-caption" style={{ margin: 0 }}>
              {!hasBookData && hasTradeData
                ? `Nguồn trực tiếp chưa có sổ lệnh 3 bước nên đang hiển thị phân bổ khối lượng khớp thực tế · Tính từ ${data.snapCount.toLocaleString('en-US')} bước sổ lệnh phiên ${displaySession}.`
                : `Đường chấm xanh ngọc = vùng hỗ trợ mua lớn nhất · Đường chấm đỏ cam = vùng kháng cự bán lớn nhất · Tính từ ${data.snapCount.toLocaleString('en-US')} bước sổ lệnh phiên ${displaySession}.`}
            </div>
            <button
              type="button"
              className="btn"
              onClick={() =>
                downloadCsv(
                  `neoscope_price_tiers_${sym}_${session}.csv`,
                  [
                    'symbol',
                    'session',
                    'price_low',
                    'price_high',
                    'role',
                    'avg_bid_qty',
                    'avg_ask_qty',
                    'avg_total_qty',
                    'net_bid_ask_qty',
                    'trade_qty',
                    'density_score',
                  ],
                  (data.tiers || []).map((t: any) => [
                    sym,
                    session,
                    Math.round(t.low),
                    Math.round(t.high),
                    t.zoneRole,
                    Math.round(t.avgBidQty),
                    Math.round(t.avgAskQty),
                    Math.round(t.avgTotalQty),
                    Math.round(t.netBidAskQty),
                    Math.round(t.tradeQty),
                    fmtNum(t.densityScore, 1),
                  ]),
                )
              }
            >
              <Download size={14} /> Xuất bảng khoảng giá (.csv)
            </button>
          </div>
        </>
      )}
    </div>
  );
};
