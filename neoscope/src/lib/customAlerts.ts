export type CustomAlertMetric =
  | 'lhs'
  | 'volatility_bps'
  | 'spread_bps'
  | 'depth_vnd'
  | 'abs_obi'
  | 'foreign_remain_pct';

export type CustomAlertOperator = 'lt' | 'gt';

export type CustomAlertPriority = 'P1' | 'P2' | 'P3';

export interface CustomAlertRule {
  id: string;
  name: string;
  metric: CustomAlertMetric;
  operator: CustomAlertOperator;
  threshold: number;
  symbolFilter: string; // 'ALL' or specific symbol e.g. 'HPG'
  priority: CustomAlertPriority;
  enabled: boolean;
}

export interface CustomAlertSnapLike {
  ts: string;
  ts_ms: number;
  symbol: string;
  mid?: number | null;
  spread_bps?: number | null;
  depth_bid_vnd?: number | null;
  depth_ask_vnd?: number | null;
  obi?: number | null;
  f_remain?: number | null;
  f_room?: number | null;
}

export interface CustomAlertBarLike {
  bar_ts: string;
  bar_ts_ms: number;
  symbol: string;
  lhs?: number | null;
  ret_bps?: number | null;
}

export interface CustomAlertViolation {
  id: string;
  ruleId: string;
  ruleName: string;
  metric: CustomAlertMetric;
  operator: CustomAlertOperator;
  threshold: number;
  observedValue: number;
  deviationText: string;
  symbol: string;
  ts: string;
  ts_ms: number;
  priority: CustomAlertPriority;
  sourceKind: 'BAR_1M' | 'SNAPSHOT_5S';
}

export const CUSTOM_ALERT_METRIC_META: Record<
  CustomAlertMetric,
  { label: string; unit: string; defaultOp: CustomAlertOperator; defaultThreshold: number; source: 'BAR_1M' | 'SNAPSHOT_5S' }
> = {
  lhs: {
    label: 'Chỉ số thanh khoản LHS',
    unit: 'điểm',
    defaultOp: 'lt',
    defaultThreshold: 15,
    source: 'BAR_1M',
  },
  volatility_bps: {
    label: 'Biến động giá 1m (σ)',
    unit: 'bps',
    defaultOp: 'gt',
    defaultThreshold: 50,
    source: 'BAR_1M',
  },
  spread_bps: {
    label: 'Spread chào mua/bán',
    unit: 'bps',
    defaultOp: 'gt',
    defaultThreshold: 25,
    source: 'SNAPSHOT_5S',
  },
  depth_vnd: {
    label: 'Tổng độ sâu 3 mức (tỷ đ)',
    unit: 'tỷ đ',
    defaultOp: 'lt',
    defaultThreshold: 1.0,
    source: 'SNAPSHOT_5S',
  },
  abs_obi: {
    label: 'Mất cân bằng sổ |OBI|',
    unit: '',
    defaultOp: 'gt',
    defaultThreshold: 0.7,
    source: 'SNAPSHOT_5S',
  },
  foreign_remain_pct: {
    label: 'Room ngoại còn lại (%)',
    unit: '%',
    defaultOp: 'lt',
    defaultThreshold: 10,
    source: 'SNAPSHOT_5S',
  },
};

export const DEFAULT_CUSTOM_ALERT_RULES: CustomAlertRule[] = [
  {
    id: 'preset-lhs-low',
    name: 'LHS sụt dưới ngưỡng 15 điểm',
    metric: 'lhs',
    operator: 'lt',
    threshold: 15,
    symbolFilter: 'ALL',
    priority: 'P1',
    enabled: true,
  },
  {
    id: 'preset-vol-spike',
    name: 'Biến động |ret| / σ vượt 50 bps',
    metric: 'volatility_bps',
    operator: 'gt',
    threshold: 50,
    symbolFilter: 'ALL',
    priority: 'P1',
    enabled: true,
  },
  {
    id: 'preset-spread-wide',
    name: 'Spread giãn vượt 25 bps',
    metric: 'spread_bps',
    operator: 'gt',
    threshold: 25,
    symbolFilter: 'ALL',
    priority: 'P2',
    enabled: true,
  },
];

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function formatDeviationText(
  metric: CustomAlertMetric,
  operator: CustomAlertOperator,
  observed: number,
  threshold: number,
): string {
  const unit = CUSTOM_ALERT_METRIC_META[metric].unit;
  const diff = operator === 'lt' ? threshold - observed : observed - threshold;
  const sign = operator === 'lt' ? 'thấp hơn' : 'vượt';
  const dec = metric === 'abs_obi' || metric === 'depth_vnd' ? 2 : 1;
  return `${sign} ${Math.abs(diff).toFixed(dec)}${unit ? ` ${unit}` : ''}`;
}

function matchesRule(value: number, op: CustomAlertOperator, threshold: number): boolean {
  return op === 'lt' ? value < threshold : value > threshold;
}

/**
 * Evaluates user-defined manual alert rules against curated 1m bars (LHS, rolling 5m σ / |ret|)
 * and 5s snapshots (spread, depth, |OBI|, foreign room %), deduplicating consecutive triggers
 * per (rule, symbol) with a configurable cooldown window.
 */
export function evaluateCustomAlertRules(params: {
  rules: CustomAlertRule[];
  snaps: CustomAlertSnapLike[];
  bars: CustomAlertBarLike[];
  symbols?: string[];
  cooldownMs?: number;
  maxViolations?: number;
}): CustomAlertViolation[] {
  const {
    rules,
    snaps,
    bars,
    symbols,
    cooldownMs = 120_000,
    maxViolations = 250,
  } = params;

  const activeRules = rules.filter((r) => r.enabled && Number.isFinite(r.threshold));
  if (!activeRules.length) return [];

  const allowedSyms =
    symbols && symbols.length > 0 ? new Set(symbols.map((s) => s.toUpperCase())) : null;

  const violations: CustomAlertViolation[] = [];
  const lastFired = new Map<string, number>();

  // Pre-compute rolling 5-bar std dev (bps) per symbol for volatility_bps metric
  const barsBySym = new Map<string, CustomAlertBarLike[]>();
  for (const b of bars) {
    const sym = String(b.symbol || '').toUpperCase();
    if (!sym || (allowedSyms && !allowedSyms.has(sym))) continue;
    const arr = barsBySym.get(sym) || [];
    arr.push(b);
    barsBySym.set(sym, arr);
  }
  for (const arr of barsBySym.values()) {
    arr.sort((a, b) => a.bar_ts_ms - b.bar_ts_ms);
  }

  const barRules = activeRules.filter(
    (r) => r.metric === 'lhs' || r.metric === 'volatility_bps',
  );

  if (barRules.length > 0) {
    for (const [sym, symBars] of barsBySym.entries()) {
      for (let i = 0; i < symBars.length; i++) {
        const b = symBars[i];

        let volBps: number | null = null;
        if (i >= 2) {
          const win = symBars
            .slice(Math.max(0, i - 14), i + 1)
            .map((x) => x.ret_bps)
            .filter(isFiniteNum);
          if (win.length >= 3) {
            const mean = win.reduce((s, v) => s + v, 0) / win.length;
            const sd = Math.sqrt(
              win.reduce((s, v) => s + (v - mean) ** 2, 0) / (win.length - 1),
            );
            // Fallback to abs return when bar jump dominates
            const curAbs = isFiniteNum(b.ret_bps) ? Math.abs(b.ret_bps) : 0;
            volBps = Math.max(sd, curAbs);
          } else if (isFiniteNum(b.ret_bps)) {
            volBps = Math.abs(b.ret_bps);
          }
        } else if (isFiniteNum(b.ret_bps)) {
          volBps = Math.abs(b.ret_bps);
        }

        for (const rule of barRules) {
          if (rule.symbolFilter !== 'ALL' && rule.symbolFilter.toUpperCase() !== sym) continue;
          const observed =
            rule.metric === 'lhs' ? (isFiniteNum(b.lhs) ? b.lhs : null) : volBps;
          if (observed === null) continue;
          if (!matchesRule(observed, rule.operator, rule.threshold)) continue;

          const dedupKey = `${rule.id}|${sym}`;
          const prevTs = lastFired.get(dedupKey);
          if (prevTs !== undefined && b.bar_ts_ms - prevTs < cooldownMs) continue;
          lastFired.set(dedupKey, b.bar_ts_ms);

          violations.push({
            id: `${rule.id}_${sym}_${b.bar_ts_ms}`,
            ruleId: rule.id,
            ruleName: rule.name,
            metric: rule.metric,
            operator: rule.operator,
            threshold: rule.threshold,
            observedValue: observed,
            deviationText: formatDeviationText(rule.metric, rule.operator, observed, rule.threshold),
            symbol: sym,
            ts: b.bar_ts,
            ts_ms: b.bar_ts_ms,
            priority: rule.priority,
            sourceKind: 'BAR_1M',
          });
        }
      }
    }
  }

  const snapRules = activeRules.filter(
    (r) =>
      r.metric === 'spread_bps' ||
      r.metric === 'depth_vnd' ||
      r.metric === 'abs_obi' ||
      r.metric === 'foreign_remain_pct',
  );

  if (snapRules.length > 0 && snaps.length > 0) {
    const sortedSnaps = [...snaps].sort((a, b) => a.ts_ms - b.ts_ms);
    for (const s of sortedSnaps) {
      const sym = String(s.symbol || '').toUpperCase();
      if (!sym || (allowedSyms && !allowedSyms.has(sym))) continue;

      for (const rule of snapRules) {
        if (rule.symbolFilter !== 'ALL' && rule.symbolFilter.toUpperCase() !== sym) continue;
        let observed: number | null = null;
        if (rule.metric === 'spread_bps') {
          observed = isFiniteNum(s.spread_bps) ? s.spread_bps : null;
        } else if (rule.metric === 'depth_vnd') {
          if (isFiniteNum(s.depth_bid_vnd) && isFiniteNum(s.depth_ask_vnd)) {
            observed = (s.depth_bid_vnd + s.depth_ask_vnd) / 1e9;
          }
        } else if (rule.metric === 'abs_obi') {
          observed = isFiniteNum(s.obi) ? Math.abs(s.obi) : null;
        } else if (rule.metric === 'foreign_remain_pct') {
          if (isFiniteNum(s.f_remain) && isFiniteNum(s.f_room) && s.f_room > 0) {
            observed = (s.f_remain / s.f_room) * 100;
          }
        }

        if (observed === null) continue;
        if (!matchesRule(observed, rule.operator, rule.threshold)) continue;

        const dedupKey = `${rule.id}|${sym}`;
        const prevTs = lastFired.get(dedupKey);
        if (prevTs !== undefined && s.ts_ms - prevTs < cooldownMs) continue;
        lastFired.set(dedupKey, s.ts_ms);

        violations.push({
          id: `${rule.id}_${sym}_${s.ts_ms}`,
          ruleId: rule.id,
          ruleName: rule.name,
          metric: rule.metric,
          operator: rule.operator,
          threshold: rule.threshold,
          observedValue: observed,
          deviationText: formatDeviationText(rule.metric, rule.operator, observed, rule.threshold),
          symbol: sym,
          ts: s.ts,
          ts_ms: s.ts_ms,
          priority: rule.priority,
          sourceKind: 'SNAPSHOT_5S',
        });
      }
    }
  }

  const prioRank: Record<CustomAlertPriority, number> = { P1: 0, P2: 1, P3: 2 };
  violations.sort((a, b) => prioRank[a.priority] - prioRank[b.priority] || b.ts_ms - a.ts_ms);
  return violations.slice(0, maxViolations);
}
