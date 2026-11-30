import { CUSTOM_ALERT_METRIC_META, type CustomAlertViolation } from './customAlerts';
import { fmtAlertType, fmtNum, fmtVnd, fmtVnHms } from './format';

export interface DeepAlertCardData {
  id: string;
  sourceKind: 'STATISTICAL' | 'CUSTOM' | 'LIVE';
  priority: 'P1' | 'P2' | 'P3';
  symbol: string;
  sessionDate: string;
  ts: string;
  tsMs: number;
  timeLabel: string;
  title: string;
  eventText: string;
  evidenceText: string;
  actionLabel: string;
}

export function formatBucketWindow(bucket: number | null | undefined, bucketMinutes = 15): string {
  if (bucket === null || bucket === undefined || !Number.isFinite(bucket) || bucket < 0) {
    return 'khung giờ trong phiên';
  }
  const startMin = Math.round(bucket) * bucketMinutes;
  const endMin = startMin + bucketMinutes;
  const fmt = (totalMin: number) => {
    const h = Math.floor((totalMin / 60) % 24);
    const m = totalMin % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };
  return `${fmt(startMin)}–${fmt(endMin)}`;
}

function formatTailPercentileBadge(pct: number | null | undefined, direction?: string): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return 'p99';
  const tail = direction === 'low' ? 1 - pct : pct;
  if (tail >= 0.999) return 'p99.9';
  if (tail >= 0.995) return 'p99.5';
  if (tail >= 0.99) return 'p99';
  return `p${(tail * 100).toFixed(1)}`;
}

export function buildStatisticalAlertCard(alert: {
  session_date: string;
  symbol: string;
  ts: string;
  ts_ms: number;
  type: string;
  priority?: string;
  direction?: string;
  signed_value?: number | null;
  value?: number | null;
  mu?: number | null;
  sigma?: number | null;
  z?: number | null;
  pct?: number | null;
  bucket?: number | null;
  n_train?: number | null;
}): DeepAlertCardData {
  const val = alert.signed_value ?? alert.value ?? null;
  const prio = (alert.priority === 'P1' || alert.priority === 'P2' ? alert.priority : 'P3') as 'P1' | 'P2' | 'P3';
  const windowStr = formatBucketWindow(alert.bucket);
  const pBadge = formatTailPercentileBadge(alert.pct, alert.direction);
  const zStr = alert.z !== null && alert.z !== undefined && Number.isFinite(alert.z)
    ? `Z-score = ${fmtNum(alert.z, 2)}`
    : `phân vị ${fmtNum(alert.pct, 3)}`;

  let eventText = `${fmtAlertType(alert.type)} biến động bất thường`;
  if (alert.type === 'OBI_EXTREME') {
    const dirPhrase = val !== null && val < 0 ? 'giảm đột biến xuống' : 'tăng đột biến lên';
    eventText = `OBI ${dirPhrase} ${val !== null ? fmtNum(val, 2) : '—'}`;
  } else if (alert.type === 'SPREAD_WIDEN') {
    eventText = `Spread giãn rộng đột biến lên ${val !== null ? `${fmtNum(val, 1)} bps` : '—'}`;
  } else if (alert.type === 'DEPTH_EVAPORATION') {
    eventText = `Độ sâu sổ lệnh bốc hơi xuống ${val !== null ? `${fmtVnd(val)} đ` : '—'}`;
  } else if (alert.type === 'TRADE_BURST') {
    eventText = `Khối lượng khớp 5s bùng nổ lên ${val !== null ? `${Math.round(val).toLocaleString('en-US')} cp` : '—'}`;
  } else if (alert.type === 'FOREIGN_BURST') {
    const dirPhrase = val !== null && val < 0 ? 'bán ròng đột biến' : 'mua ròng đột biến';
    eventText = `Dòng tiền khối ngoại ${dirPhrase} ${val !== null ? `${fmtVnd(val)} đ` : ''}`.trim();
  }

  const baselineInfo =
    alert.mu !== null && alert.mu !== undefined && Number.isFinite(alert.mu)
      ? ` · nền μ = ${Math.abs(alert.mu) >= 1e6 ? fmtVnd(alert.mu) : fmtNum(alert.mu, 2)}${alert.n_train ? ` (${alert.n_train} mẫu phiên trước)` : ''}`
      : '';

  const evidenceText = `Vượt ngưỡng ${pBadge} của khung giờ ${windowStr} (${zStr}${baselineInfo})`;

  return {
    id: `stat_${alert.session_date}_${alert.symbol}_${alert.type}_${alert.ts_ms}`,
    sourceKind: 'STATISTICAL',
    priority: prio,
    symbol: alert.symbol,
    sessionDate: alert.session_date,
    ts: alert.ts,
    tsMs: alert.ts_ms,
    timeLabel: fmtVnHms(alert.ts),
    title: `${alert.symbol} · ${fmtAlertType(alert.type)}`,
    eventText,
    evidenceText,
    actionLabel: 'Mô phỏng khớp lệnh ngay lúc này',
  };
}

export function buildCustomViolationCard(
  v: CustomAlertViolation,
  sessionDate: string,
): DeepAlertCardData {
  const meta = CUSTOM_ALERT_METRIC_META[v.metric];
  const dec = v.metric === 'abs_obi' || v.metric === 'depth_vnd' ? 2 : 1;
  const valStr = `${fmtNum(v.observedValue, dec)}${meta?.unit ? ` ${meta.unit}` : ''}`;
  const thresholdStr = `${v.operator === 'lt' ? '<' : '>'} ${v.threshold}${meta?.unit ? ` ${meta.unit}` : ''}`;

  let eventText = `${meta?.label || v.metric} chạm mức ${valStr} (${thresholdStr})`;
  if (v.metric === 'lhs') {
    eventText = `LHS sụt giảm xuống ${valStr} (ngưỡng cảnh báo ${thresholdStr})`;
  } else if (v.metric === 'abs_obi') {
    eventText = `Mất cân bằng sổ lệnh |OBI| tăng lên ${valStr} (${thresholdStr})`;
  } else if (v.metric === 'spread_bps') {
    eventText = `Spread giãn rộng lên ${valStr} (${thresholdStr})`;
  } else if (v.metric === 'depth_vnd') {
    eventText = `Tổng độ sâu 3 mức giảm xuống ${valStr} (${thresholdStr})`;
  } else if (v.metric === 'foreign_remain_pct') {
    eventText = `Room ngoại còn lại thu hẹp xuống ${valStr} (${thresholdStr})`;
  } else if (v.metric === 'volatility_bps') {
    eventText = `Biến động giá 1m (σ) vọt lên ${valStr} (${thresholdStr})`;
  }

  const evidenceText = `Kích hoạt quy tắc "${v.ruleName}" lúc ${fmtVnHms(v.ts)} (${v.deviationText} · nguồn ${v.sourceKind})`;

  return {
    id: `custom_${v.id}`,
    sourceKind: 'CUSTOM',
    priority: v.priority,
    symbol: v.symbol,
    sessionDate,
    ts: v.ts,
    tsMs: v.ts_ms,
    timeLabel: fmtVnHms(v.ts),
    title: `${v.symbol} · ${v.ruleName}`,
    eventText,
    evidenceText,
    actionLabel: 'Mô phỏng khớp lệnh ngay lúc này',
  };
}
