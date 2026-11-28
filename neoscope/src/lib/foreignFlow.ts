export interface ForeignFlowRow {
  ts?: string | null;
  ts_ms?: number | null;
  f_remain?: number | null;
  f_room?: number | null;
  d_f_net_val?: number | null;
  mid?: number | null;
  last_price?: number | null;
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
  flowState: 'CONFIRMED' | 'DERIVED_ROOM' | 'MISSING';
}

export type RoomExhaustionLevel = 'NO_DATA' | 'EXHAUSTED' | 'CRITICAL' | 'WARNING' | 'WATCH' | 'STABLE' | 'REFILLING';

export interface RoomExhaustionAlert {
  level: RoomExhaustionLevel;
  headline: string;
  explanation: string;
  remainPct: number | null;
  remainShares: number | null;
  decaySpeedSharesPerHr: number | null;
  decaySpeedPctPtsPerHr: number | null;
  recentAccelPctPtsPerHr: number | null;
  trendDirection: 'ACCELERATING' | 'STEADY' | 'DECELERATING' | 'REFILLING' | 'UNKNOWN';
  estHoursToLow10Pct: number | null;
  estHoursToCritical5Pct: number | null;
  estHoursToZero: number | null;
  estSessionsToCritical5Pct: number | null;
  estSessionsToZero: number | null;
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
  exhaustionAlert: RoomExhaustionAlert;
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

const HOSE_TRADING_HOURS_PER_SESSION = 4.5;

export function computeRoomExhaustionAlert(params: {
  roomSeries: { tsMs: number | null; remain: number; total: number; remainPct: number }[];
  avgDailyRoomDecayPctPts?: number | null;
}): RoomExhaustionAlert {
  const { roomSeries, avgDailyRoomDecayPctPts = null } = params;
  if (!roomSeries.length) {
    return {
      level: 'NO_DATA',
      headline: 'Chưa có dữ liệu Room ngoại',
      explanation: 'Không đủ bản ghi foreignRemain / foreignRoom để tính tốc độ tiêu thụ room.',
      remainPct: null,
      remainShares: null,
      decaySpeedSharesPerHr: null,
      decaySpeedPctPtsPerHr: null,
      recentAccelPctPtsPerHr: null,
      trendDirection: 'UNKNOWN',
      estHoursToLow10Pct: null,
      estHoursToCritical5Pct: null,
      estHoursToZero: null,
      estSessionsToCritical5Pct: null,
      estSessionsToZero: null,
    };
  }

  const first = roomSeries[0];
  const latest = roomSeries[roomSeries.length - 1];
  const remainPct = latest.remainPct;
  const remainShares = latest.remain;

  let decaySpeedSharesPerHr: number | null = null;
  let decaySpeedPctPtsPerHr: number | null = null;
  let recentAccelPctPtsPerHr: number | null = null;
  let trendDirection: RoomExhaustionAlert['trendDirection'] = 'UNKNOWN';

  if (first.tsMs !== null && latest.tsMs !== null && latest.tsMs > first.tsMs) {
    const elapsedHrs = (latest.tsMs - first.tsMs) / 3_600_000;
    if (elapsedHrs >= 1 / 60) {
      decaySpeedSharesPerHr = (first.remain - latest.remain) / elapsedHrs;
      decaySpeedPctPtsPerHr = (first.remainPct - latest.remainPct) / elapsedHrs;
    }

    if (roomSeries.length >= 6) {
      const midIdx = Math.floor(roomSeries.length / 2);
      const midPt = roomSeries[midIdx];
      if (midPt.tsMs !== null && midPt.tsMs > first.tsMs && latest.tsMs > midPt.tsMs) {
        const earlyHrs = (midPt.tsMs - first.tsMs) / 3_600_000;
        const lateHrs = (latest.tsMs - midPt.tsMs) / 3_600_000;
        if (earlyHrs >= 1 / 120 && lateHrs >= 1 / 120) {
          const earlyDecay = (first.remainPct - midPt.remainPct) / earlyHrs;
          const lateDecay = (midPt.remainPct - latest.remainPct) / lateHrs;
          recentAccelPctPtsPerHr = lateDecay - earlyDecay;
        }
      }
    }
  }

  // Fallback blend with multi-session daily decay converted to trading hours if intraday is too flat/short
  const effDecayPctPerHr =
    decaySpeedPctPtsPerHr !== null && Math.abs(decaySpeedPctPtsPerHr) > 0.01
      ? decaySpeedPctPtsPerHr
      : avgDailyRoomDecayPctPts !== null && avgDailyRoomDecayPctPts > 0.01
        ? avgDailyRoomDecayPctPts / HOSE_TRADING_HOURS_PER_SESSION
        : decaySpeedPctPtsPerHr;

  if (effDecayPctPerHr !== null) {
    if (effDecayPctPerHr < -0.05) {
      trendDirection = 'REFILLING';
    } else if (recentAccelPctPtsPerHr !== null && effDecayPctPerHr > 0.02) {
      if (recentAccelPctPtsPerHr > 0.15) trendDirection = 'ACCELERATING';
      else if (recentAccelPctPtsPerHr < -0.15) trendDirection = 'DECELERATING';
      else trendDirection = 'STEADY';
    } else if (effDecayPctPerHr >= 0.01) {
      trendDirection = 'STEADY';
    }
  }

  const positiveDecay = effDecayPctPerHr !== null && effDecayPctPerHr > 0.02 ? effDecayPctPerHr : null;
  const estHoursToLow10Pct =
    positiveDecay !== null && remainPct > 10 ? (remainPct - 10) / positiveDecay : null;
  const estHoursToCritical5Pct =
    positiveDecay !== null && remainPct > 5 ? (remainPct - 5) / positiveDecay : null;
  const estHoursToZero = positiveDecay !== null && remainPct > 0 ? remainPct / positiveDecay : null;

  const estSessionsToCritical5Pct =
    estHoursToCritical5Pct !== null ? estHoursToCritical5Pct / HOSE_TRADING_HOURS_PER_SESSION : null;
  const estSessionsToZero =
    estHoursToZero !== null ? estHoursToZero / HOSE_TRADING_HOURS_PER_SESSION : null;

  let level: RoomExhaustionLevel = 'STABLE';
  let headline = 'Dư địa Room ổn định';
  let explanation = `Room còn ${remainPct.toFixed(2)}% (${Math.round(remainShares).toLocaleString('en-US')} cp). Chưa có áp lực cạn room trong ngắn hạn.`;

  if (remainPct <= 0.1 || remainShares <= 100) {
    level = 'EXHAUSTED';
    headline = 'KỊCH TRẦN / CẠN ROOM NGOẠI (0%)';
    explanation = 'Không còn dư địa sở hữu cho NĐT nước ngoài mua ròng thêm trên sàn khớp lệnh.';
  } else if (remainPct < 5 || (estHoursToCritical5Pct !== null && estHoursToCritical5Pct <= 2.5)) {
    level = 'CRITICAL';
    headline =
      remainPct < 5
        ? `CẢNH BÁO ĐỎ: Room dưới ngưỡng tới hạn (${remainPct.toFixed(2)}% < 5%)`
        : `CẢNH BÁO TỐC ĐỘ CẠN ROOM: Chạm 5% trong ~${estHoursToCritical5Pct!.toFixed(1)}h`;
    explanation =
      positiveDecay !== null
        ? `Tốc độ tiêu thụ ${positiveDecay.toFixed(2)} đpt/giờ (${decaySpeedSharesPerHr != null ? `${Math.round(Math.abs(decaySpeedSharesPerHr)).toLocaleString('en-US')} cp/h` : '—'}). Dự kiến chạm 0% sau ~${estHoursToZero?.toFixed(1) ?? '—'}h.`
        : `Tỷ lệ dư địa chỉ còn ${remainPct.toFixed(2)}%, rủi ro từ chối lệnh mua khối ngoại rất cao.`;
  } else if (
    remainPct < 10 ||
    (estHoursToLow10Pct !== null && estHoursToLow10Pct <= 6.0) ||
    (estHoursToCritical5Pct !== null && estHoursToCritical5Pct <= 9.0)
  ) {
    level = 'WARNING';
    headline =
      remainPct < 10
        ? `Room thấp (${remainPct.toFixed(2)}% < 10%) · Cần kiểm tra trước khi mua`
        : `Tốc độ hút room nhanh (~${positiveDecay?.toFixed(2) ?? '0'} đpt/h)`;
    explanation =
      estHoursToCritical5Pct !== null
        ? `Nếu giữ tốc độ tiêu thụ hiện tại, room sẽ chạm ngưỡng Critical 5% sau ~${estHoursToCritical5Pct.toFixed(1)}h (~${estSessionsToCritical5Pct!.toFixed(1)} phiên).`
        : `Room đang ở vùng LOW (<10%), cần rà soát sức chứa trước khi đặt lệnh mua lớn.`;
  } else if (remainPct < 20 || (positiveDecay !== null && positiveDecay >= 0.35)) {
    level = 'WATCH';
    headline = `Theo dõi tiêu thụ room (${remainPct.toFixed(2)}% · ${positiveDecay != null ? `−${positiveDecay.toFixed(2)} đpt/h` : 'biến động nhẹ'})`;
    explanation =
      estSessionsToZero !== null
        ? `Ước tính cạn hoàn toàn (0%) trong ~${estSessionsToZero.toFixed(1)} phiên nếu khối ngoại tiếp tục hút ròng đều.`
        : `Room nằm trong dải Watch (<20%), phù hợp theo dõi tiến độ giải ngân.`;
  } else if (trendDirection === 'REFILLING') {
    level = 'REFILLING';
    headline = `Room đang hở trở lại (+${Math.abs(effDecayPctPerHr ?? 0).toFixed(2)} đpt/h)`;
    explanation = `Khối ngoại bán ròng / nhả room giúp dư địa sở hữu tăng lên ${remainPct.toFixed(2)}%.`;
  }

  return {
    level,
    headline,
    explanation,
    remainPct,
    remainShares,
    decaySpeedSharesPerHr,
    decaySpeedPctPtsPerHr,
    recentAccelPctPtsPerHr,
    trendDirection,
    estHoursToLow10Pct,
    estHoursToCritical5Pct,
    estHoursToZero,
    estSessionsToCritical5Pct,
    estSessionsToZero,
  };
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
      const m =
        r.mid != null && Number.isFinite(Number(r.mid)) && Number(r.mid) > 0
          ? Number(r.mid)
          : r.last_price != null && Number.isFinite(Number(r.last_price)) && Number(r.last_price) > 0
            ? Number(r.last_price)
            : null;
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

  const explicitFlowRows = rows.filter(
    (r) => r.d_f_net_val != null && Number.isFinite(Number(r.d_f_net_val)),
  );

  let runningCum = 0;
  const flowSeries: ForeignRoomSummary['flowSeries'] = [];
  let flowSource: 'CONFIRMED' | 'DERIVED_ROOM' | 'MISSING' = 'MISSING';
  const rowNetsForImpulse: { idx: number; net: number }[] = [];

  if (explicitFlowRows.length > 0) {
    flowSource = 'CONFIRMED';
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.d_f_net_val == null || !Number.isFinite(Number(r.d_f_net_val))) continue;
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
      rowNetsForImpulse.push({ idx: i, net });
    }
  } else {
    // Fallback for SSI/LIVE room-only tick streams: derive net flow from -(f_remain_t - f_remain_{t-1}) * mid_t
    let prevRem: number | null = null;
    let lastValidPx: number | null = null;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const curMid =
        r.mid != null && Number.isFinite(Number(r.mid)) && Number(r.mid) > 0
          ? Number(r.mid)
          : r.last_price != null && Number.isFinite(Number(r.last_price)) && Number(r.last_price) > 0
            ? Number(r.last_price)
            : null;
      if (curMid !== null) lastValidPx = curMid;
      const rem = r.f_remain != null && Number.isFinite(Number(r.f_remain)) ? Number(r.f_remain) : null;
      if (rem !== null && prevRem !== null && lastValidPx !== null && r.ts) {
        const net = -(rem - prevRem) * lastValidPx;
        runningCum += net;
        const dVal =
          r.d_val != null && Number.isFinite(Number(r.d_val)) && Number(r.d_val) > 0
            ? Number(r.d_val)
            : null;
        const spreadBps =
          r.spread_bps != null && Number.isFinite(Number(r.spread_bps))
            ? Number(r.spread_bps)
            : null;
        flowSeries.push({ ts: r.ts, net, cumulativeNet: runningCum, dVal, spreadBps });
        rowNetsForImpulse.push({ idx: i, net });
        flowSource = 'DERIVED_ROOM';
      }
      if (rem !== null) prevRem = rem;
    }
  }

  const netFlowWindow = flowSeries.reduce((sum, r) => sum + r.net, 0);
  const grossFlowWindow = flowSeries.reduce((sum, r) => sum + Math.abs(r.net), 0);
  const totalTurnoverWindowVnd = rows.reduce((sum, r) => {
    const dv = r.d_val != null ? Number(r.d_val) : NaN;
    return Number.isFinite(dv) && dv > 0 ? sum + dv : sum;
  }, 0);

  const netParticipationPct =
    totalTurnoverWindowVnd > 0 && flowSeries.length > 0
      ? (Math.abs(netFlowWindow) / totalTurnoverWindowVnd) * 100
      : null;
  const grossForeignSharePct =
    totalTurnoverWindowVnd > 0 && flowSeries.length > 0
      ? (grossFlowWindow / totalTurnoverWindowVnd) * 100
      : null;

  // Foreign flow vs price return & spread impulse analysis
  const posRets: number[] = [];
  const negRets: number[] = [];
  const posSpreads: number[] = [];
  const negSpreads: number[] = [];
  for (const item of rowNetsForImpulse) {
    if (item.idx <= 0 || item.net === 0) continue;
    const prev = rows[item.idx - 1];
    const cur = rows[item.idx];
    const p0 = prev.mid != null ? Number(prev.mid) : NaN;
    const p1 = cur.mid != null ? Number(cur.mid) : NaN;
    const retBps =
      Number.isFinite(p0) && Number.isFinite(p1) && p0 > 0 ? ((p1 - p0) / p0) * 10_000 : null;
    const sp = cur.spread_bps != null && Number.isFinite(Number(cur.spread_bps))
      ? Number(cur.spread_bps)
      : null;

    if (item.net > 0) {
      if (retBps !== null) posRets.push(retBps);
      if (sp !== null) posSpreads.push(sp);
    } else {
      if (retBps !== null) negRets.push(retBps);
      if (sp !== null) negSpreads.push(sp);
    }
  }

  const posReturnBpsMean = meanArr(posRets);
  const negReturnBpsMean = meanArr(negRets);
  const posSpreadBpsMean = meanArr(posSpreads);
  const negSpreadBpsMean = meanArr(negSpreads);

  let regimeVerdict: ForeignImpulseRegime = 'Trung tính / Ít dữ liệu';
  if (flowSeries.length >= 3) {
    if (netFlowWindow > 0 && posReturnBpsMean !== null) {
      regimeVerdict = posReturnBpsMean >= 0.5 ? 'Dẫn dắt đẩy giá' : 'Đỡ cung ngược chiều';
    } else if (netFlowWindow < 0) {
      regimeVerdict = 'Áp lực xả ròng';
    }
  }

  const exhaustionAlert = computeRoomExhaustionAlert({ roomSeries });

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
    exhaustionAlert,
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
      flowState: flowSource,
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

export interface RoomExhaustionComparison {
  severity: 'NO_DATA' | 'CRITICAL' | 'WARNING' | 'WATCH' | 'NORMAL';
  exceedsHistoricalSpeed: boolean;
  currentRemainPct: number | null;
  histAvgRemainPct10s: number | null;
  roomVsHist10sPctPts: number | null;
  currentDecayPctPtsPerHr: number | null;
  histDecayPctPtsPerHr: number | null;
  speedRatio: number | null;
  estHoursToCritical5Pct: number | null;
  estHoursToZero: number | null;
  estSessionsToZero: number | null;
  alertTitle: string;
  alertDetail: string;
}

export function evaluateRoomExhaustionVsHistory(params: {
  exhaustion: RoomExhaustionAlert;
  histRemainPcts: (number | null | undefined)[];
  avgDailyRoomDecayPctPts: number | null | undefined;
}): RoomExhaustionComparison {
  const { exhaustion, histRemainPcts, avgDailyRoomDecayPctPts } = params;
  const validHistPcts = histRemainPcts.filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  const histAvgRemainPct10s =
    validHistPcts.length > 0
      ? validHistPcts.reduce((a, b) => a + b, 0) / validHistPcts.length
      : null;

  const currentRemainPct = exhaustion.remainPct;
  const roomVsHist10sPctPts =
    currentRemainPct !== null && histAvgRemainPct10s !== null
      ? currentRemainPct - histAvgRemainPct10s
      : null;

  const histDecayPctPtsPerHr =
    typeof avgDailyRoomDecayPctPts === 'number' && Number.isFinite(avgDailyRoomDecayPctPts)
      ? avgDailyRoomDecayPctPts / HOSE_TRADING_HOURS_PER_SESSION
      : null;

  const currentDecayPctPtsPerHr = exhaustion.decaySpeedPctPtsPerHr;
  const speedRatio =
    currentDecayPctPtsPerHr !== null &&
    currentDecayPctPtsPerHr > 0.02 &&
    histDecayPctPtsPerHr !== null &&
    histDecayPctPtsPerHr > 0.02
      ? currentDecayPctPtsPerHr / histDecayPctPtsPerHr
      : null;

  const histThresholdPerHr =
    histDecayPctPtsPerHr !== null && histDecayPctPtsPerHr > 0.02
      ? Math.max(0.25, histDecayPctPtsPerHr * 1.25)
      : 0.35;

  const exceedsHistoricalSpeed =
    currentDecayPctPtsPerHr !== null && currentDecayPctPtsPerHr > histThresholdPerHr;

  if (currentRemainPct === null) {
    return {
      severity: 'NO_DATA',
      exceedsHistoricalSpeed: false,
      currentRemainPct: null,
      histAvgRemainPct10s,
      roomVsHist10sPctPts: null,
      currentDecayPctPtsPerHr,
      histDecayPctPtsPerHr,
      speedRatio: null,
      estHoursToCritical5Pct: null,
      estHoursToZero: null,
      estSessionsToZero: null,
      alertTitle: 'Chưa có dữ liệu Room ngoại',
      alertDetail: 'Chưa đủ bản ghi room hợp lệ để tính vận tốc tiêu thụ so với trung bình 10 phiên.',
    };
  }

  let severity: RoomExhaustionComparison['severity'] = 'NORMAL';
  let alertTitle = 'Tốc độ tiêu thụ room trong ngưỡng lịch sử';
  let alertDetail = `Room hiện tại ${currentRemainPct.toFixed(2)}%`;

  if (exhaustion.level === 'EXHAUSTED' || exhaustion.level === 'CRITICAL' || currentRemainPct < 5) {
    severity = 'CRITICAL';
    alertTitle =
      currentRemainPct < 5
        ? `CẢNH BÁO ĐỎ: Room chạm vùng nguy kịch (${currentRemainPct.toFixed(2)}% < 5%)`
        : `CẢNH BÁO TỐC ĐỘ CẠN ROOM: Dự kiến chạm 5% sau ~${exhaustion.estHoursToCritical5Pct?.toFixed(1) ?? '—'}h`;
    alertDetail = exceedsHistoricalSpeed && speedRatio !== null
      ? `Vận tốc rút room −${currentDecayPctPtsPerHr!.toFixed(2)} đpt/h (gấp ×${speedRatio.toFixed(2)} tốc độ TB 10 phiên).`
      : exhaustion.explanation;
  } else if (exceedsHistoricalSpeed || exhaustion.level === 'WARNING' || currentRemainPct < 10) {
    severity = 'WARNING';
    alertTitle = exceedsHistoricalSpeed
      ? `VƯỢT NGƯỠNG TỐC ĐỘ LỊCH SỬ (${speedRatio !== null ? `×${speedRatio.toFixed(2)}` : `${currentDecayPctPtsPerHr!.toFixed(2)} đpt/h`})`
      : `Room ngoại thấp (${currentRemainPct.toFixed(2)}% < 10%)`;
    alertDetail =
      exceedsHistoricalSpeed
        ? `Tốc độ cạn hiện tại −${currentDecayPctPtsPerHr!.toFixed(2)} đpt/h vượt ngưỡng cảnh báo ${histThresholdPerHr.toFixed(2)} đpt/h (TB 10p: ${histDecayPctPtsPerHr !== null ? `${histDecayPctPtsPerHr.toFixed(2)} đpt/h` : '—'}).`
        : exhaustion.explanation;
  } else if (exhaustion.level === 'WATCH' || currentRemainPct < 20) {
    severity = 'WATCH';
    alertTitle = `Theo dõi vùng Watch (${currentRemainPct.toFixed(2)}% < 20%)`;
    alertDetail = exhaustion.explanation;
  } else if (roomVsHist10sPctPts !== null) {
    alertDetail = `Room hiện tại ${currentRemainPct.toFixed(2)}% (${roomVsHist10sPctPts >= 0 ? '+' : ''}${roomVsHist10sPctPts.toFixed(2)} đpt so với TB 10 phiên ${histAvgRemainPct10s!.toFixed(2)}%).`;
  }

  return {
    severity,
    exceedsHistoricalSpeed,
    currentRemainPct,
    histAvgRemainPct10s,
    roomVsHist10sPctPts,
    currentDecayPctPtsPerHr,
    histDecayPctPtsPerHr,
    speedRatio,
    estHoursToCritical5Pct: exhaustion.estHoursToCritical5Pct,
    estHoursToZero: exhaustion.estHoursToZero,
    estSessionsToZero: exhaustion.estSessionsToZero,
    alertTitle,
    alertDetail,
  };
}

export interface ForeignIntradayChartPoint {
  label: string;
  ts: string;
  tickNetMil: number | null;
  cumNetBillions: number | null;
  ma10Billions: number | null;
  remainPct: number | null;
  histAvgRemainPct: number | null;
}

export interface ForeignHistoryChartPoint {
  label: string;
  session: string;
  sessionNetBillions: number | null;
  ma10Billions: number | null;
  remainPct: number | null;
  dailyRoomDeltaPctPts: number | null;
  roomDeltaMa10PctPts: number | null;
}

function toVnHmLabel(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts.slice(11, 16) || ts;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function buildForeignNetFlowChartPoints(params: {
  summary: ForeignRoomSummary;
  ma10DailyNetVnd: number | null | undefined;
  histSeries: {
    session: string;
    remainPct: number | null;
    foreignNetVnd: number | null;
    netFlowMa10Vnd: number | null;
    dailyRoomDeltaPctPts: number | null;
    roomDeltaMa10PctPts: number | null;
  }[];
  maxIntradayPoints?: number;
}): {
  intradayPoints: ForeignIntradayChartPoint[];
  historyPoints: ForeignHistoryChartPoint[];
  histAvgRemainPct: number | null;
} {
  const { summary, ma10DailyNetVnd, histSeries, maxIntradayPoints = 72 } = params;

  const validHistRemains = histSeries
    .map((h) => h.remainPct)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const histAvgRemainPct =
    validHistRemains.length > 0
      ? validHistRemains.reduce((a, b) => a + b, 0) / validHistRemains.length
      : null;

  const ma10Billions =
    typeof ma10DailyNetVnd === 'number' && Number.isFinite(ma10DailyNetVnd)
      ? ma10DailyNetVnd / 1e9
      : null;

  // Build aligned intraday series merging flowSeries (when confirmed) and roomSeries
  const roomByTs = new Map<string, number>();
  for (const r of summary.roomSeries) {
    roomByTs.set(r.ts, r.remainPct);
  }

  const baseSource =
    summary.flowSeries.length > 0
      ? summary.flowSeries.map((f) => ({
          ts: f.ts,
          net: f.net,
          cumNet: f.cumulativeNet,
          remainPct: roomByTs.get(f.ts) ?? null,
        }))
      : summary.roomSeries.map((r) => ({
          ts: r.ts,
          net: null as number | null,
          cumNet: null as number | null,
          remainPct: r.remainPct,
        }));

  // Bucket/downsample to at most maxIntradayPoints while summing net ticks inside each bucket
  const intradayPoints: ForeignIntradayChartPoint[] = [];
  if (baseSource.length > 0) {
    const bucketSize = Math.max(1, Math.ceil(baseSource.length / Math.max(1, maxIntradayPoints)));
    let lastKnownRemain: number | null = null;
    for (let i = 0; i < baseSource.length; i += bucketSize) {
      const slice = baseSource.slice(i, i + bucketSize);
      const tail = slice[slice.length - 1];
      for (const s of slice) {
        if (s.remainPct !== null) lastKnownRemain = s.remainPct;
      }
      const hasNet = slice.some((s) => s.net !== null);
      const bucketNet = hasNet ? slice.reduce((acc, s) => acc + (s.net ?? 0), 0) : null;
      intradayPoints.push({
        label: toVnHmLabel(tail.ts),
        ts: tail.ts,
        tickNetMil: bucketNet !== null ? bucketNet / 1e6 : null,
        cumNetBillions: tail.cumNet !== null ? tail.cumNet / 1e9 : null,
        ma10Billions,
        remainPct: tail.remainPct ?? lastKnownRemain,
        histAvgRemainPct,
      });
    }
  }

  const historyPoints: ForeignHistoryChartPoint[] = histSeries.map((pt) => ({
    label: String(pt.session).slice(5),
    session: pt.session,
    sessionNetBillions:
      pt.foreignNetVnd !== null && Number.isFinite(pt.foreignNetVnd) ? pt.foreignNetVnd / 1e9 : null,
    ma10Billions:
      pt.netFlowMa10Vnd !== null && Number.isFinite(pt.netFlowMa10Vnd) ? pt.netFlowMa10Vnd / 1e9 : null,
    remainPct: pt.remainPct,
    dailyRoomDeltaPctPts: pt.dailyRoomDeltaPctPts,
    roomDeltaMa10PctPts: pt.roomDeltaMa10PctPts,
  }));

  return { intradayPoints, historyPoints, histAvgRemainPct };
}

