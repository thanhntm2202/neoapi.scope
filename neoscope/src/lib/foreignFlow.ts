export interface ForeignFlowRow {
  ts?: string | null;
  ts_ms?: number | null;
  f_remain?: number | null;
  f_room?: number | null;
  d_f_net_val?: number | null;
  mid?: number | null;
  d_val?: number | null;
  spread_bps?: number | null;
}

export type RoomRiskBand = 'NO_DATA' | 'CRITICAL' | 'LOW' | 'WATCH' | 'SUFFICIENT';

export type ForeignImpulseRegime =
  | 'Dẫn dắt đẩy giá'
  | 'Đỡ cung ngược chiều'
  | 'Áp lực xả ròng'
  | 'Trung tính / Ít dữ liệu';

export interface ForeignImpulseStats {
  posReturnBpsMean: number | null;
  negReturnBpsMean: number | null;
  posSpreadBpsMean: number | null;
  negSpreadBpsMean: number | null;
  regimeVerdict: ForeignImpulseRegime;
}

export interface ForeignContractAudit {
  roomState: 'CONFIRMED' | 'MISSING';
  flowState: 'CONFIRMED' | 'LOCKED_SSI' | 'MISSING';
}

export interface ForeignRoomSummary {
  latestRemain: number | null;
  latestRoom: number | null;
  latestRemainValueVnd: number | null;
  remainPct: number | null;
  peakRemainPct: number | null;
  lowRemainPct: number | null;
  consumedPct: number | null;
  changePctPoints: number | null;
  roomBurnRateSharesPerHr: number | null;
  roomBurnRatePctPtsPerHr: number | null;
  estHoursToCritical5Pct: number | null;
  riskBand: RoomRiskBand;
  roomSeries: { ts: string; remain: number; total: number; remainPct: number; remainValueVnd: number | null }[];
  flowSeries: { ts: string; net: number; cumulativeNet: number; dVal: number | null; spreadBps: number | null }[];
  netFlowWindow: number;
  grossFlowWindow: number;
  totalTurnoverWindowVnd: number;
  netParticipationPct: number | null;
  grossForeignSharePct: number | null;
  buyFlowCount: number;
  sellFlowCount: number;
  impulseStats: ForeignImpulseStats;
  contractAudit: ForeignContractAudit;
}

export interface ForeignRoomFeasibility {
  status: 'NOT_APPLICABLE' | 'NO_DATA' | 'OK' | 'TIGHT' | 'EXCEEDS_ROOM';
  orderQtyShares: number;
  fRemainShares: number | null;
  fRoomShares: number | null;
  remainAfterShares: number | null;
  remainAfterPct: number | null;
  shortfallShares: number;
  orderShareOfRemainPct: number | null;
  message: string;
}

export function roomRiskBand(remainPct: number | null): RoomRiskBand {
  if (remainPct === null || !Number.isFinite(remainPct)) return 'NO_DATA';
  if (remainPct < 5) return 'CRITICAL';
  if (remainPct < 10) return 'LOW';
  if (remainPct < 20) return 'WATCH';
  return 'SUFFICIENT';
}

function parseMs(r: ForeignFlowRow): number | null {
  if (typeof r.ts_ms === 'number' && Number.isFinite(r.ts_ms)) return r.ts_ms;
  if (r.ts) {
    const parsed = Date.parse(r.ts);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function meanArr(xs: number[]): number | null {
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function summarizeForeignFlow(rows: ForeignFlowRow[], provider: string): ForeignRoomSummary {
  let lastValidMid: number | null = null;
  const roomSeries = rows
    .map((r) => {
      const m = r.mid != null && Number.isFinite(Number(r.mid)) && Number(r.mid) > 0 ? Number(r.mid) : null;
      if (m !== null) lastValidMid = m;
      return { r, effMid: m ?? lastValidMid };
    })
    .filter(({ r }) => r.f_remain != null && r.f_room != null && Number(r.f_room) > 0)
    .map(({ r, effMid }) => {
      const remain = Number(r.f_remain);
      const total = Number(r.f_room);
      return {
        ts: r.ts || '',
        tsMs: parseMs(r),
        remain,
        total,
        remainPct: (remain / total) * 100,
        remainValueVnd: effMid !== null ? remain * effMid : null,
      };
    })
    .filter((r) => r.ts && Number.isFinite(r.remain) && Number.isFinite(r.total) && Number.isFinite(r.remainPct));

  const latest = roomSeries.length ? roomSeries[roomSeries.length - 1] : null;
  const first = roomSeries.length ? roomSeries[0] : null;
  const pctValues = roomSeries.map((r) => r.remainPct);
  const remainPct = latest?.remainPct ?? null;

  let roomBurnRateSharesPerHr: number | null = null;
  let roomBurnRatePctPtsPerHr: number | null = null;
  let estHoursToCritical5Pct: number | null = null;
  if (first && latest && first.tsMs !== null && latest.tsMs !== null && latest.tsMs > first.tsMs) {
    const elapsedHrs = (latest.tsMs - first.tsMs) / 3_600_000;
    if (elapsedHrs >= 1 / 60) {
      roomBurnRateSharesPerHr = (first.remain - latest.remain) / elapsedHrs;
      roomBurnRatePctPtsPerHr = (first.remainPct - latest.remainPct) / elapsedHrs;
      if (roomBurnRatePctPtsPerHr > 0.05 && latest.remainPct > 5) {
        estHoursToCritical5Pct = (latest.remainPct - 5) / roomBurnRatePctPtsPerHr;
      }
    }
  }

  const isSsi = provider === 'SSI';
  const flowRows = isSsi
    ? []
    : rows.filter((r) => r.d_f_net_val != null && Number.isFinite(Number(r.d_f_net_val)));

  let runningCum = 0;
  const flowSeries: ForeignRoomSummary['flowSeries'] = [];
  for (const r of flowRows) {
    const ts = r.ts || '';
    const net = Number(r.d_f_net_val);
    if (!ts || !Number.isFinite(net)) continue;
    runningCum += net;
    const dVal =
      r.d_val != null && Number.isFinite(Number(r.d_val)) && Number(r.d_val) > 0
        ? Number(r.d_val)
        : null;
    const spreadBps =
      r.spread_bps != null && Number.isFinite(Number(r.spread_bps))
        ? Number(r.spread_bps)
        : null;
    flowSeries.push({ ts, net, cumulativeNet: runningCum, dVal, spreadBps });
  }

  const netFlowWindow = flowSeries.reduce((sum, r) => sum + r.net, 0);
  const grossFlowWindow = flowSeries.reduce((sum, r) => sum + Math.abs(r.net), 0);
  const totalTurnoverWindowVnd = rows.reduce((sum, r) => {
    const dv = r.d_val != null ? Number(r.d_val) : NaN;
    return Number.isFinite(dv) && dv > 0 ? sum + dv : sum;
  }, 0);

  const netParticipationPct =
    !isSsi && totalTurnoverWindowVnd > 0 && flowSeries.length > 0
      ? (Math.abs(netFlowWindow) / totalTurnoverWindowVnd) * 100
      : null;
  const grossForeignSharePct =
    !isSsi && totalTurnoverWindowVnd > 0 && flowSeries.length > 0
      ? (grossFlowWindow / totalTurnoverWindowVnd) * 100
      : null;

  // Foreign flow vs price return & spread impulse analysis
  const posRets: number[] = [];
  const negRets: number[] = [];
  const posSpreads: number[] = [];
  const negSpreads: number[] = [];
  if (!isSsi) {
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const cur = rows[i];
      const net = cur.d_f_net_val != null ? Number(cur.d_f_net_val) : NaN;
      if (!Number.isFinite(net) || net === 0) continue;

      const p0 = prev.mid != null ? Number(prev.mid) : NaN;
      const p1 = cur.mid != null ? Number(cur.mid) : NaN;
      const retBps =
        Number.isFinite(p0) && Number.isFinite(p1) && p0 > 0 ? ((p1 - p0) / p0) * 10_000 : null;
      const sp = cur.spread_bps != null && Number.isFinite(Number(cur.spread_bps))
        ? Number(cur.spread_bps)
        : null;

      if (net > 0) {
        if (retBps !== null) posRets.push(retBps);
        if (sp !== null) posSpreads.push(sp);
      } else {
        if (retBps !== null) negRets.push(retBps);
        if (sp !== null) negSpreads.push(sp);
      }
    }
  }

  const posReturnBpsMean = meanArr(posRets);
  const negReturnBpsMean = meanArr(negRets);
  const posSpreadBpsMean = meanArr(posSpreads);
  const negSpreadBpsMean = meanArr(negSpreads);

  let regimeVerdict: ForeignImpulseRegime = 'Trung tính / Ít dữ liệu';
  if (!isSsi && flowSeries.length >= 3) {
    if (netFlowWindow > 0 && posReturnBpsMean !== null) {
      regimeVerdict = posReturnBpsMean >= 0.5 ? 'Dẫn dắt đẩy giá' : 'Đỡ cung ngược chiều';
    } else if (netFlowWindow < 0) {
      regimeVerdict = 'Áp lực xả ròng';
    }
  }

  return {
    latestRemain: latest?.remain ?? null,
    latestRoom: latest?.total ?? null,
    latestRemainValueVnd: latest?.remainValueVnd ?? null,
    remainPct,
    peakRemainPct: pctValues.length ? Math.max(...pctValues) : null,
    lowRemainPct: pctValues.length ? Math.min(...pctValues) : null,
    consumedPct: latest && latest.total > 0 ? ((latest.total - latest.remain) / latest.total) * 100 : null,
    changePctPoints: latest && first ? latest.remainPct - first.remainPct : null,
    roomBurnRateSharesPerHr,
    roomBurnRatePctPtsPerHr,
    estHoursToCritical5Pct,
    riskBand: roomRiskBand(remainPct),
    roomSeries: roomSeries.map(({ tsMs: _tsMs, ...rest }) => rest),
    flowSeries,
    netFlowWindow,
    grossFlowWindow,
    totalTurnoverWindowVnd,
    netParticipationPct,
    grossForeignSharePct,
    buyFlowCount: flowSeries.filter((r) => r.net > 0).length,
    sellFlowCount: flowSeries.filter((r) => r.net < 0).length,
    impulseStats: {
      posReturnBpsMean,
      negReturnBpsMean,
      posSpreadBpsMean,
      negSpreadBpsMean,
      regimeVerdict,
    },
    contractAudit: {
      roomState: roomSeries.length > 0 ? 'CONFIRMED' : 'MISSING',
      flowState: isSsi ? 'LOCKED_SSI' : flowSeries.length > 0 ? 'CONFIRMED' : 'MISSING',
    },
  };
}

export function checkForeignRoomFeasibility(params: {
  side: 1 | -1;
  orderQtyShares: number;
  fRemainShares: number | null;
  fRoomShares: number | null;
}): ForeignRoomFeasibility {
  const { side, orderQtyShares, fRemainShares, fRoomShares } = params;
  if (side !== 1) {
    return {
      status: 'NOT_APPLICABLE',
      orderQtyShares,
      fRemainShares,
      fRoomShares,
      remainAfterShares: fRemainShares,
      remainAfterPct:
        fRemainShares != null && fRoomShares && fRoomShares > 0
          ? (fRemainShares / fRoomShares) * 100
          : null,
      shortfallShares: 0,
      orderShareOfRemainPct: null,
      message: 'Lệnh bán từ NĐT ngoại không bị giới hạn bởi trần room hiện hữu (sẽ mở thêm room).',
    };
  }
  if (fRemainShares === null || !Number.isFinite(fRemainShares) || fRemainShares < 0) {
    return {
      status: 'NO_DATA',
      orderQtyShares,
      fRemainShares: null,
      fRoomShares,
      remainAfterShares: null,
      remainAfterPct: null,
      shortfallShares: 0,
      orderShareOfRemainPct: null,
      message: 'Chưa có dữ liệu room ngoại tại thời điểm snapshot này.',
    };
  }

  const remainAfterShares = fRemainShares - orderQtyShares;
  const remainAfterPct =
    fRoomShares && fRoomShares > 0 ? (Math.max(0, remainAfterShares) / fRoomShares) * 100 : null;
  const orderShareOfRemainPct =
    fRemainShares > 0 ? (orderQtyShares / fRemainShares) * 100 : orderQtyShares > 0 ? Infinity : 0;

  if (remainAfterShares < 0) {
    const shortfall = Math.abs(Math.round(remainAfterShares));
    return {
      status: 'EXCEEDS_ROOM',
      orderQtyShares,
      fRemainShares,
      fRoomShares,
      remainAfterShares,
      remainAfterPct: 0,
      shortfallShares: shortfall,
      orderShareOfRemainPct,
      message: `Vượt trần Room ngoại: lệnh mua cần ${Math.round(orderQtyShares).toLocaleString('en-US')} cp nhưng room còn ${Math.round(fRemainShares).toLocaleString('en-US')} cp (thiếu ${shortfall.toLocaleString('en-US')} cp).`,
    };
  }

  const isTight =
    (remainAfterPct !== null && remainAfterPct < 10) ||
    (orderShareOfRemainPct !== null && orderShareOfRemainPct > 50);

  if (isTight) {
    return {
      status: 'TIGHT',
      orderQtyShares,
      fRemainShares,
      fRoomShares,
      remainAfterShares,
      remainAfterPct,
      shortfallShares: 0,
      orderShareOfRemainPct,
      message: `Sát ngưỡng cạn Room ngoại: lệnh chiếm ${orderShareOfRemainPct.toFixed(1)}% room còn lại${remainAfterPct !== null ? ` (còn ${remainAfterPct.toFixed(2)}% tổng room sau khớp)` : ''}.`,
    };
  }

  return {
    status: 'OK',
    orderQtyShares,
    fRemainShares,
    fRoomShares,
    remainAfterShares,
    remainAfterPct,
    shortfallShares: 0,
    orderShareOfRemainPct,
    message: `Khả thi cho NĐT ngoại: lệnh chỉ dùng ${orderShareOfRemainPct.toFixed(2)}% room còn lại.`,
  };
}
