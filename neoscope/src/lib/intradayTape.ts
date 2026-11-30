import { fmtAlertType, toVnIsoLocal } from './format';

export interface IntradayTapeRow {
  ts: string;
  ts_ms?: number;
  mid?: number | null;
  last_price?: number | null;
  depth_bid_vnd?: number | null;
  depth_ask_vnd?: number | null;
  spread_bps?: number | null;
  obi?: number | null;
  ref?: number | null;
}

export interface IntradayAlertMarker {
  x: string;
  y: number;
  color: string;
  alert: {
    session_date?: string;
    symbol?: string;
    priority?: string;
    type?: string;
    z?: number;
  };
}

export interface IntradayTapeSummary {
  sessionOpenMid: number | null;
  sessionCloseMid: number | null;
  sessionHighMid: number | null;
  sessionLowMid: number | null;
  refPrice: number | null;
  changePct: number | null;
  avgSpreadBps: number | null;
  maxDepthB: number | null;
  tickCount: number;
}

export interface IntradayTapeViewModel {
  summary: IntradayTapeSummary;
  traces: any[];
  lunchBreakShapes: any[];
  depthAbsRangeB: number;
}

export function buildIntradayTapeViewModel(params: {
  rows: IntradayTapeRow[];
  alertMarkers: IntradayAlertMarker[];
  showTrades: boolean;
  showAlertMarkers: boolean;
  showSpreadPane: boolean;
  showRefLine?: boolean;
}): IntradayTapeViewModel {
  const {
    rows,
    alertMarkers,
    showTrades,
    showAlertMarkers,
    showSpreadPane,
    showRefLine = true,
  } = params;

  if (!rows.length) {
    return {
      summary: {
        sessionOpenMid: null,
        sessionCloseMid: null,
        sessionHighMid: null,
        sessionLowMid: null,
        refPrice: null,
        changePct: null,
        avgSpreadBps: null,
        maxDepthB: null,
        tickCount: 0,
      },
      traces: [],
      lunchBreakShapes: [],
      depthAbsRangeB: 1,
    };
  }

  let openMid: number | null = null;
  let closeMid: number | null = null;
  let highMid: number | null = null;
  let lowMid: number | null = null;
  let refPrice: number | null = null;
  let spreadSum = 0;
  let spreadCount = 0;
  let maxDepthVnd = 0;

  // Split segments across >10 min gaps (HOSE 11:30-13:00 break)
  const segments: IntradayTapeRow[][] = [[]];
  const lunchBreakShapes: any[] = [];
  const priceXs: (string | null)[] = [];
  const priceMids: (number | null)[] = [];

  const hasValidMid = rows.some((r) => r.mid != null && Number.isFinite(r.mid));

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (i > 0) {
      const prevMs = rows[i - 1].ts_ms ?? Date.parse(rows[i - 1].ts);
      const curMs = r.ts_ms ?? Date.parse(r.ts);
      if (Number.isFinite(prevMs) && Number.isFinite(curMs) && curMs - prevMs > 600_000) {
        const gapStart = toVnIsoLocal(rows[i - 1].ts);
        const gapEnd = toVnIsoLocal(r.ts);
        priceXs.push(toVnIsoLocal(new Date(prevMs + 1000).toISOString()));
        priceMids.push(null);
        segments.push([]);
        lunchBreakShapes.push({
          type: 'rect',
          xref: 'x',
          yref: 'paper',
          x0: gapStart,
          x1: gapEnd,
          y0: 0,
          y1: 1,
          fillcolor: 'rgba(148, 163, 184, 0.05)',
          line: { width: 0 },
          layer: 'below',
        });
      }
    }

    const px = hasValidMid ? (r.mid ?? null) : (r.last_price ?? null);
    priceXs.push(toVnIsoLocal(r.ts));
    priceMids.push(px);
    segments[segments.length - 1].push(r);

    if (px != null && Number.isFinite(px)) {
      if (openMid === null) openMid = px;
      closeMid = px;
      if (highMid === null || px > highMid) highMid = px;
      if (lowMid === null || px < lowMid) lowMid = px;
    }
    if (refPrice === null && r.ref != null && Number.isFinite(r.ref) && r.ref > 0) {
      refPrice = r.ref;
    }
    if (r.spread_bps != null && Number.isFinite(r.spread_bps)) {
      spreadSum += r.spread_bps;
      spreadCount += 1;
    }
    if (r.depth_bid_vnd != null && Number.isFinite(r.depth_bid_vnd)) {
      maxDepthVnd = Math.max(maxDepthVnd, r.depth_bid_vnd);
    }
    if (r.depth_ask_vnd != null && Number.isFinite(r.depth_ask_vnd)) {
      maxDepthVnd = Math.max(maxDepthVnd, r.depth_ask_vnd);
    }
  }

  const baseForPct = refPrice ?? openMid;
  const changePct =
    baseForPct != null && baseForPct > 0 && closeMid != null
      ? ((closeMid - baseForPct) / baseForPct) * 100
      : null;

  const maxDepthB = maxDepthVnd > 0 ? maxDepthVnd / 1e9 : null;
  const depthAbsRangeB = maxDepthB !== null ? Math.max(0.25, maxDepthB * 1.15) : 1;

  const depthYAxis = showSpreadPane ? 'y3' : 'y2';
  const traces: any[] = [];

  // Reference (or opening mid/last) baseline across visible window
  const baselineVal = refPrice ?? openMid;
  const baselineLabel = refPrice !== null ? 'Tham chiếu' : 'Mở phiên';
  if (showRefLine && baselineVal !== null && priceXs.length >= 2) {
    traces.push({
      x: [priceXs[0], priceXs[priceXs.length - 1]],
      y: [baselineVal, baselineVal],
      name: baselineLabel,
      type: 'scatter',
      mode: 'lines',
      line: { color: 'rgba(148, 163, 184, 0.5)', width: 1.1, dash: 'dash' },
      hovertemplate: `${baselineLabel}: %{y:,.0f} đ<extra></extra>`,
      xaxis: 'x',
      yaxis: 'y',
    });
  }

  // Primary Price Line (Mid when L1-L3 book available, else REST match/OHLC price)
  traces.push({
    x: priceXs,
    y: priceMids,
    name: hasValidMid ? 'Giá Mid' : 'Giá khớp / OHLC (REST)',
    type: 'scatter',
    mode: 'lines',
    connectgaps: false,
    line: { color: '#38bdf8', width: 2.1 },
    hovertemplate: `${hasValidMid ? 'Mid' : 'Giá'}: %{y:,.0f} đ<extra></extra>`,
    xaxis: 'x',
    yaxis: 'y',
  });

  if (showTrades) {
    const lpRows = rows.filter((r) => r.last_price !== null && r.last_price !== undefined && Number.isFinite(r.last_price));
    traces.push({
      x: lpRows.map((r) => toVnIsoLocal(r.ts)),
      y: lpRows.map((r) => r.last_price),
      name: 'Giá khớp',
      type: 'scatter',
      mode: 'markers',
      marker: {
        size: 4,
        color: '#f8fafc',
        opacity: 0.65,
        line: { color: '#0f172a', width: 0.5 },
      },
      hovertemplate: 'Khớp: %{y:,.0f} đ<extra></extra>',
      xaxis: 'x',
      yaxis: 'y',
    });
  }

  if (showAlertMarkers && alertMarkers.length > 0) {
    traces.push({
      x: alertMarkers.map((m) => m.x),
      y: alertMarkers.map((m) => m.y),
      customdata: alertMarkers.map((m) => m.alert),
      text: alertMarkers.map(
        (m) => `${m.alert.priority || 'P3'} · ${fmtAlertType(m.alert.type)} (z=${Number(m.alert.z ?? 0).toFixed(2)})`,
      ),
      name: `Cảnh báo (${alertMarkers.length})`,
      type: 'scatter',
      mode: 'markers',
      marker: {
        size: 10,
        symbol: 'diamond',
        color: alertMarkers.map((m) => m.color),
        line: { color: '#f8fafc', width: 1.2 },
      },
      hovertemplate: '%{text}<br>%{x}<br><i>Nhấp để mở chi tiết</i><extra></extra>',
      xaxis: 'x',
      yaxis: 'y',
    });
  }

  if (showSpreadPane) {
    segments.forEach((seg, segIdx) => {
      if (!seg.length) return;
      traces.push({
        x: seg.map((r) => toVnIsoLocal(r.ts)),
        y: seg.map((r) => r.spread_bps ?? null),
        name: 'Spread (bps)',
        legendgroup: 'spread',
        showlegend: segIdx === 0,
        type: 'scatter',
        mode: 'lines',
        line: { color: '#fbbf24', width: 1.5, shape: 'hv' },
        fillcolor: 'rgba(251, 191, 36, 0.15)',
        fill: 'tozeroy',
        hovertemplate: 'Spread: %{y:.2f} bps<extra></extra>',
        xaxis: 'x',
        yaxis: 'y2',
      });
    });
  }

  // Mirrored Bid (+ tỷ đ) / Ask (- tỷ đ) Order Book Depth — zero muddy fill overlap
  segments.forEach((seg, segIdx) => {
    if (!seg.length) return;
    const segX = seg.map((r) => toVnIsoLocal(r.ts));
    const bidB = seg.map((r) =>
      r.depth_bid_vnd != null && Number.isFinite(r.depth_bid_vnd) ? r.depth_bid_vnd / 1e9 : null,
    );
    const askRawB = seg.map((r) =>
      r.depth_ask_vnd != null && Number.isFinite(r.depth_ask_vnd) ? r.depth_ask_vnd / 1e9 : null,
    );
    const askNegB = askRawB.map((v) => (v !== null ? -v : null));

    traces.push(
      {
        x: segX,
        y: bidB,
        name: 'Depth Bid (+tỷ đ)',
        legendgroup: 'depth-bid',
        showlegend: segIdx === 0,
        type: 'scatter',
        mode: 'lines',
        line: { color: '#34d399', width: 1.5 },
        fillcolor: 'rgba(52, 211, 153, 0.22)',
        fill: 'tozeroy',
        hovertemplate: 'Bid 3 mức: %{y:.2f} tỷ đ<extra></extra>',
        xaxis: 'x',
        yaxis: depthYAxis,
      },
      {
        x: segX,
        y: askNegB,
        customdata: askRawB,
        name: 'Depth Ask (−tỷ đ)',
        legendgroup: 'depth-ask',
        showlegend: segIdx === 0,
        type: 'scatter',
        mode: 'lines',
        line: { color: '#f87171', width: 1.5 },
        fillcolor: 'rgba(248, 113, 113, 0.22)',
        fill: 'tozeroy',
        hovertemplate: 'Ask 3 mức: %{customdata:.2f} tỷ đ<extra></extra>',
        xaxis: 'x',
        yaxis: depthYAxis,
      },
    );
  });

  return {
    summary: {
      sessionOpenMid: openMid,
      sessionCloseMid: closeMid,
      sessionHighMid: highMid,
      sessionLowMid: lowMid,
      refPrice,
      changePct,
      avgSpreadBps: spreadCount > 0 ? spreadSum / spreadCount : null,
      maxDepthB,
      tickCount: rows.length,
    },
    traces,
    lunchBreakShapes,
    depthAbsRangeB,
  };
}
