import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellPlus, CandlestickChart, Download, FileCode2, Mail, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { DeepAlertCard } from '../components/DeepAlertCard';
import { PlotlyChart } from '../components/PlotlyChart';
import { KpiGrid } from '../components/ThemeParts';
import { buildCustomViolationCard, buildStatisticalAlertCard } from '../lib/alertCards';
import {
  CUSTOM_ALERT_METRIC_META,
  DEFAULT_CUSTOM_ALERT_RULES,
  evaluateCustomAlertRules,
  type CustomAlertMetric,
  type CustomAlertOperator,
  type CustomAlertPriority,
  type CustomAlertRule,
  type CustomAlertViolation,
} from '../lib/customAlerts';
import {
  appendUniqueString,
  resolveFocusedAlertDisposition,
  reuseArrayIfEqual,
} from '../lib/effectStateGuards';
import type { ClientRealtimeState } from '../hooks/useRealtimeStream';
import {
  C_ACCENT,
  C_BAD,
  C_LARGE,
  downloadCsv,
  fmtAlertDirection,
  fmtAlertScale,
  fmtAlertType,
  fmtAlertTypeDesc,
  fmtNum,
  fmtVnd,
  fmtVnHms,
  toVnIsoLocal,
} from '../lib/format';

function fmtAlertStat(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (Math.abs(val) >= 1e6) return fmtVnd(val);
  return fmtNum(val, 3);
}

interface AlertsPageProps {
  dataset: string;
  session: string;
  symbols: string[];
  results: any;
  mode: string;
  realtimeSnapshot?: ClientRealtimeState | null;
  liveOverlayEnabled?: boolean;
  focusedAlert?: { session_date: string; symbol: string; ts_ms: number; type?: string } | null;
  onConsumeFocusedAlert?: () => void;
  onSimulateAtAlert?: (symbol: string, tsMs: number, sessionDate?: string) => void;
  onOpenEmailModal?: () => void;
  emailAlertSummary?: { enabled: boolean; watchedCount: number; recipientCount?: number } | null;
}

const PRIO_LABEL: Record<string, string> = {
  P1: 'P1 · Rất hiếm',
  P2: 'P2 · Hiếm',
  P3: 'P3 · Bất thường',
};

const PRIO_RANK: Record<string, number> = { P1: 0, P2: 1, P3: 2 };

export const AlertsPage: React.FC<AlertsPageProps> = ({
  dataset,
  session,
  symbols,
  results,
  mode,
  realtimeSnapshot,
  liveOverlayEnabled = true,
  focusedAlert,
  onConsumeFocusedAlert,
  onSimulateAtAlert,
  onOpenEmailModal,
  emailAlertSummary,
}) => {
  const alerts: any[] = useMemo(() => results?.alerts || [], [results]);
  const alertPr: any[] = useMemo(() => results?.alert_pr || [], [results]);

  const allSessions = useMemo(
    () => Array.from(new Set(alerts.map((a) => a.session_date))).sort(),
    [alerts],
  );
  const allTypes = useMemo(
    () => Array.from(new Set(alerts.map((a) => a.type))).sort(),
    [alerts],
  );
  const allAlertSymbols = useMemo(
    () => Array.from(new Set(alerts.map((a) => a.symbol))).sort(),
    [alerts],
  );
  const allPriorities = useMemo(
    () => ['P1', 'P2', 'P3'].filter((p) => alerts.some((a) => (a.priority || 'P3') === p)),
    [alerts],
  );

  const symbolsKey = useMemo(() => symbols.join(','), [symbols]);
  const consumeFocusedAlertRef = useRef(onConsumeFocusedAlert);
  consumeFocusedAlertRef.current = onConsumeFocusedAlert;

  const [selSessions, setSelSessions] = useState<string[]>([session]);
  const [selTypes, setSelTypes] = useState<string[]>(allTypes);
  const [selSyms, setSelSyms] = useState<string[]>(symbols);
  const [selPriorities, setSelPriorities] = useState<string[]>(allPriorities);

  useEffect(() => {
    const next = allSessions.includes(session) ? [session] : allSessions;
    setSelSessions((prev) => reuseArrayIfEqual(prev, next));
  }, [session, allSessions]);

  useEffect(() => {
    setSelTypes((prev) => reuseArrayIfEqual(prev, allTypes));
  }, [allTypes]);

  useEffect(() => {
    const def = symbols.filter((s) => allAlertSymbols.includes(s));
    const next = def.length ? def : allAlertSymbols;
    setSelSyms((prev) => reuseArrayIfEqual(prev, next));
  }, [symbolsKey, symbols, allAlertSymbols]);

  useEffect(() => {
    setSelPriorities((prev) => reuseArrayIfEqual(prev, allPriorities));
  }, [allPriorities]);

  const filtered = useMemo(() => {
    const ss = new Set(selSessions);
    const st = new Set(selTypes);
    const sy = new Set(selSyms);
    const sp = new Set(selPriorities);
    return alerts.filter(
      (a) =>
        ss.has(a.session_date) &&
        st.has(a.type) &&
        sy.has(a.symbol) &&
        sp.has(a.priority || 'P3'),
    );
  }, [alerts, selSessions, selTypes, selSyms, selPriorities]);

  const sortedForTable = useMemo(() => {
    return [...filtered].sort(
      (a, b) =>
        (PRIO_RANK[a.priority || 'P3'] ?? 2) - (PRIO_RANK[b.priority || 'P3'] ?? 2) ||
        b.ts_ms - a.ts_ms,
    );
  }, [filtered]);

  const sortedForPick = useMemo(() => {
    return [...filtered].sort((a, b) => a.ts_ms - b.ts_ms);
  }, [filtered]);

  const [pickIdx, setPickIdx] = useState<number>(0);
  const skipNextResetRef = useRef<boolean>(false);

  useEffect(() => {
    if (!focusedAlert) return;
    const disposition = resolveFocusedAlertDisposition(focusedAlert, alerts, sortedForPick);
    if (disposition.action === 'match') {
      skipNextResetRef.current = true;
      setPickIdx((prev) => (prev === disposition.matchIdx ? prev : disposition.matchIdx));
      consumeFocusedAlertRef.current?.();
      window.setTimeout(() => {
        document
          .getElementById('alert-evidence-panel')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
      return;
    }
    if (disposition.action === 'missing_consume') {
      consumeFocusedAlertRef.current?.();
      return;
    }
    setSelSessions((prev) => appendUniqueString(prev, focusedAlert.session_date));
    setSelSyms((prev) => appendUniqueString(prev, focusedAlert.symbol));
    if (focusedAlert.type) {
      const targetType = focusedAlert.type;
      setSelTypes((prev) => appendUniqueString(prev, targetType));
    }
    setSelPriorities((prev) => reuseArrayIfEqual(prev, allPriorities));
  }, [focusedAlert, alerts, sortedForPick, allPriorities]);

  useEffect(() => {
    if (skipNextResetRef.current) {
      skipNextResetRef.current = false;
      return;
    }
    setPickIdx((prev) => (prev === 0 ? prev : 0));
  }, [session, dataset, sortedForPick.length]);

  const pickedAlert = sortedForPick[Math.min(pickIdx, Math.max(sortedForPick.length - 1, 0))];
  const [expandedCardIds, setExpandedCardIds] = useState<Record<string, boolean>>({});
  const toggleDeepCard = useCallback((id: string, defaultExpanded = false) => {
    setExpandedCardIds((prev) => {
      const cur = prev[id] ?? defaultExpanded;
      return { ...prev, [id]: !cur };
    });
  }, []);

  const topDeepAlertCards = useMemo(
    () => sortedForTable.slice(0, 6).map((a) => buildStatisticalAlertCard(a)),
    [sortedForTable],
  );
  const pickedAlertCard = useMemo(
    () => (pickedAlert ? buildStatisticalAlertCard(pickedAlert) : null),
    [pickedAlert],
  );

  const [contextRows, setContextRows] = useState<any[]>([]);
  const [truthEvents, setTruthEvents] = useState<any[]>([]);

  // Alert Threshold Lab state (Bloom #6)
  const [labZ, setLabZ] = useState<number>(3.0);
  const [labPct, setLabPct] = useState<number>(0.99);
  const [labPersist, setLabPersist] = useState<number>(3);
  const [labCooldown, setLabCooldown] = useState<number>(60);
  const [labResult, setLabResult] = useState<any>(null);
  const [labLoading, setLabLoading] = useState<boolean>(false);
  const [labErr, setLabErr] = useState<string>('');
  const labReqIdRef = useRef<number>(0);
  const labAbortRef = useRef<AbortController | null>(null);

  const [eventStudyType, setEventStudyType] = useState<string>('ALL');
  const [eventStudy, setEventStudy] = useState<any>(null);
  const [eventStudyLoading, setEventStudyLoading] = useState<boolean>(false);

  // User-defined Custom Alerts state
  const [customRules, setCustomRules] = useState<CustomAlertRule[]>(() => {
    try {
      const saved = window.localStorage.getItem('neoscope_custom_alert_rules_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_CUSTOM_ALERT_RULES;
  });
  const [customEvalSession, setCustomEvalSession] = useState<string>(session);
  const [newRuleMetric, setNewRuleMetric] = useState<CustomAlertMetric>('lhs');
  const [newRuleOp, setNewRuleOp] = useState<CustomAlertOperator>('lt');
  const [newRuleThreshold, setNewRuleThreshold] = useState<string>('10');
  const [newRuleSym, setNewRuleSym] = useState<string>('ALL');
  const [newRulePrio, setNewRulePrio] = useState<CustomAlertPriority>('P1');
  const [newRuleName, setNewRuleName] = useState<string>('');
  const [customViolations, setCustomViolations] = useState<CustomAlertViolation[]>([]);
  const [customEvalLoading, setCustomEvalLoading] = useState<boolean>(false);
  const [customEvalErr, setCustomEvalErr] = useState<string>('');

  useEffect(() => {
    try {
      window.localStorage.setItem('neoscope_custom_alert_rules_v1', JSON.stringify(customRules));
    } catch {
      // ignore storage errors
    }
  }, [customRules]);

  useEffect(() => {
    if (session) setCustomEvalSession(session);
  }, [session]);

  const evaluateCustomRules = useCallback(
    async (rulesToEval: CustomAlertRule[], targetSess: string) => {
      const active = rulesToEval.filter((r) => r.enabled);
      if (!active.length || !targetSess) {
        setCustomViolations([]);
        setCustomEvalErr('');
        return;
      }
      setCustomEvalLoading(true);
      setCustomEvalErr('');
      try {
        const res = await fetch('/api/alerts/custom-eval', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            dataset,
            session: targetSess,
            rules: rulesToEval,
            symbols,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Không đánh giá được cảnh báo tùy chỉnh');
        setCustomViolations(Array.isArray(data.violations) ? data.violations : []);
      } catch (err: any) {
        setCustomEvalErr(err?.message || 'Lỗi đánh giá cảnh báo tùy chỉnh');
        setCustomViolations([]);
      } finally {
        setCustomEvalLoading(false);
      }
    },
    [dataset, symbolsKey],
  );

  useEffect(() => {
    evaluateCustomRules(customRules, customEvalSession || session);
  }, [customRules, customEvalSession, session, evaluateCustomRules]);

  const liveCustomViolations = useMemo(() => {
    if (!liveOverlayEnabled || !realtimeSnapshot) return [] as CustomAlertViolation[];
    const allLiveSnaps = Object.values(realtimeSnapshot.ticksBySymbol || {}).flat();
    return evaluateCustomAlertRules({
      rules: customRules,
      snaps: allLiveSnaps,
      bars: realtimeSnapshot.barsLhs || [],
      symbols,
      maxViolations: 40,
    }).map((v) => ({ ...v, id: `live_${v.id}` }));
  }, [liveOverlayEnabled, realtimeSnapshot, customRules, symbols]);

  const combinedCustomViolations = useMemo(() => {
    if (!liveCustomViolations.length) return customViolations;
    const seen = new Set<string>();
    const out: CustomAlertViolation[] = [];
    for (const v of [...liveCustomViolations, ...customViolations]) {
      const k = `${v.ruleId}|${v.symbol}|${v.ts_ms}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(v);
    }
    return out.sort((a, b) => b.ts_ms - a.ts_ms).slice(0, 80);
  }, [liveCustomViolations, customViolations]);

  const handleMetricSelect = (metric: CustomAlertMetric) => {
    setNewRuleMetric(metric);
    const meta = CUSTOM_ALERT_METRIC_META[metric];
    setNewRuleOp(meta.defaultOp);
    setNewRuleThreshold(String(meta.defaultThreshold));
  };

  const handleAddCustomRule = (e: React.FormEvent) => {
    e.preventDefault();
    const numVal = Number(newRuleThreshold);
    if (!Number.isFinite(numVal)) return;
    const meta = CUSTOM_ALERT_METRIC_META[newRuleMetric];
    const autoName =
      newRuleName.trim() ||
      `${meta.label} ${newRuleOp === 'lt' ? '<' : '>'} ${numVal}${meta.unit ? ` ${meta.unit}` : ''}${newRuleSym !== 'ALL' ? ` (${newRuleSym})` : ''}`;
    const rule: CustomAlertRule = {
      id: `custom-${Date.now()}`,
      name: autoName,
      metric: newRuleMetric,
      operator: newRuleOp,
      threshold: numVal,
      symbolFilter: newRuleSym,
      priority: newRulePrio,
      enabled: true,
    };
    setCustomRules((prev) => [rule, ...prev]);
    setNewRuleName('');
  };

  const addQuickPreset = (preset: Omit<CustomAlertRule, 'id' | 'enabled'>) => {
    setCustomRules((prev) => {
      const exists = prev.some(
        (r) =>
          r.metric === preset.metric &&
          r.operator === preset.operator &&
          r.threshold === preset.threshold &&
          r.symbolFilter === preset.symbolFilter,
      );
      if (exists) {
        return prev.map((r) =>
          r.metric === preset.metric && r.operator === preset.operator && r.threshold === preset.threshold
            ? { ...r, enabled: true }
            : r,
        );
      }
      return [{ ...preset, id: `preset-${Date.now()}`, enabled: true }, ...prev];
    });
  };

  useEffect(() => {
    let cancelled = false;
    setEventStudyLoading(true);
    const params = new URLSearchParams({ type: eventStudyType });
    if (dataset) params.set('dataset', dataset);
    if (symbols.length) params.set('symbols', symbols.join(','));
    fetch(`/api/alerts/event-study?${params.toString()}`)
      .then(async (r) => {
        if (!r.ok) throw new Error('Lỗi Event Study');
        return r.json();
      })
      .then((d) => {
        if (!cancelled) setEventStudy(d);
      })
      .catch(() => {
        if (!cancelled) setEventStudy(null);
      })
      .finally(() => {
        if (!cancelled) setEventStudyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dataset, eventStudyType, symbolsKey]);

  const runThresholdLab = useCallback(
    async (overrides?: { z?: number; pct?: number; persist?: number; cooldown?: number }) => {
      const zThreshold = overrides?.z ?? labZ;
      const pctThreshold = overrides?.pct ?? labPct;
      const persistenceN = overrides?.persist ?? labPersist;
      const cooldownS = overrides?.cooldown ?? labCooldown;
      const reqId = ++labReqIdRef.current;
      labAbortRef.current?.abort();
      const ctrl = new AbortController();
      labAbortRef.current = ctrl;
      setLabLoading(true);
      setLabErr('');
      try {
        const res = await fetch('/api/alerts/lab', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            dataset,
            zThreshold,
            pctThreshold,
            persistenceN,
            cooldownS,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Không chạy được Threshold Lab');
        if (reqId === labReqIdRef.current) {
          setLabResult(data);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        if (reqId === labReqIdRef.current) {
          setLabErr(err?.message || 'Lỗi Threshold Lab');
        }
      } finally {
        if (reqId === labReqIdRef.current) {
          setLabLoading(false);
        }
      }
    },
    [dataset, labZ, labPct, labPersist, labCooldown],
  );

  useEffect(() => {
    setLabZ(3.0);
    setLabPct(0.99);
    setLabPersist(3);
    setLabCooldown(60);
    runThresholdLab({ z: 3.0, pct: 0.99, persist: 3, cooldown: 60 });
    return () => {
      labAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset]);

  useEffect(() => {
    if (!pickedAlert) {
      setContextRows([]);
      setTruthEvents([]);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({
      session: pickedAlert.session_date,
      symbol: pickedAlert.symbol,
      ts_ms: String(pickedAlert.ts_ms),
    });
    if (dataset) params.set('dataset', dataset);
    fetch(`/api/alerts/context?${params.toString()}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) {
          setContextRows(d.rows || []);
          setTruthEvents(d.truthEvents || []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setContextRows([]);
          setTruthEvents([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dataset, pickedAlert]);

  const timelineData = useMemo(() => {
    const prioColor: Record<string, string> = { P1: C_BAD, P2: '#fbbf24', P3: C_LARGE };
    const prioSize: Record<string, number> = { P1: 13, P2: 10, P3: 8 };
    const bySym = new Map<string, any[]>();
    for (const a of filtered) {
      const arr = bySym.get(a.symbol) || [];
      arr.push(a);
      bySym.set(a.symbol, arr);
    }
    return Array.from(bySym.entries()).map(([sym, rows]) => ({
      type: 'scatter',
      mode: 'markers',
      name: sym,
      x: rows.map((r) => toVnIsoLocal(r.ts)),
      y: rows.map((r) => fmtAlertType(r.type)),
      customdata: rows.map((r) => r.z),
      marker: {
        size: rows.map((r) => prioSize[r.priority || 'P3'] ?? 8),
        color: rows.map((r) => prioColor[r.priority || 'P3'] ?? C_LARGE),
        opacity: 0.85,
        line: { width: 1, color: '#131722' },
      },
      hovertemplate: `${sym} · %{y}<br>%{x|%H:%M:%S} · z=%{customdata:.2f}<extra></extra>`,
    }));
  }, [filtered]);

  const { contextData, contextShapes, contextAnnotations } = useMemo(() => {
    if (!pickedAlert || !contextRows.length) {
      return { contextData: [], contextShapes: [], contextAnnotations: [] };
    }
    const xs = contextRows.map((r) => toVnIsoLocal(r.ts));
    const lp = contextRows.filter((r) => r.last_price !== null && Number.isFinite(r.last_price));
    const alertX = toVnIsoLocal(pickedAlert.ts);
    const t0 = contextRows[0].ts_ms;
    const t1 = contextRows[contextRows.length - 1].ts_ms;

    const shapes: any[] = [
      {
        type: 'line',
        x0: alertX,
        x1: alertX,
        y0: 0,
        y1: 1,
        xref: 'x',
        yref: 'paper',
        line: { color: C_BAD, dash: 'dash', width: 1.5 },
      },
    ];

    for (const e of truthEvents) {
      const sMs = new Date(e.start_ts).getTime();
      const eMs = new Date(e.end_ts).getTime();
      if (eMs >= t0 && sMs <= t1) {
        shapes.push({
          type: 'rect',
          x0: toVnIsoLocal(new Date(Math.max(sMs, t0)).toISOString()),
          x1: toVnIsoLocal(new Date(Math.min(eMs, t1)).toISOString()),
          y0: 0,
          y1: 1,
          xref: 'x',
          yref: 'paper',
          fillcolor: '#f59e0b',
          opacity: 0.14,
          line: { width: 0 },
        });
      }
    }

    const annotations = [
      {
        x: alertX,
        y: 1.0,
        xref: 'x',
        yref: 'paper',
        text: 'cảnh báo',
        showarrow: false,
        font: { color: C_BAD, size: 11 },
        yanchor: 'bottom',
      },
    ];

    const data = [
      {
        x: xs,
        y: contextRows.map((r) => r.mid),
        name: 'Mid',
        type: 'scatter',
        mode: 'lines',
        line: { color: C_ACCENT, width: 1.5 },
        xaxis: 'x',
        yaxis: 'y',
      },
      {
        x: lp.map((r) => toVnIsoLocal(r.ts)),
        y: lp.map((r) => r.last_price),
        name: 'Giá khớp',
        type: 'scatter',
        mode: 'markers',
        marker: { size: 3.5, color: '#94a3b8' },
        xaxis: 'x',
        yaxis: 'y',
      },
      {
        x: xs,
        y: contextRows.map((r) => r.depth_bid_vnd),
        name: 'Depth bid',
        type: 'scatter',
        mode: 'lines',
        line: { color: C_LARGE, width: 1.3 },
        xaxis: 'x',
        yaxis: 'y2',
      },
      {
        x: xs,
        y: contextRows.map((r) => r.d_vol),
        name: 'd_vol',
        type: 'bar',
        marker: { color: '#64748b' },
        xaxis: 'x',
        yaxis: 'y3',
      },
    ];

    return { contextData: data, contextShapes: shapes, contextAnnotations: annotations };
  }, [pickedAlert, contextRows, truthEvents]);

  const prBarData = useMemo(() => {
    if (!alertPr.length) return [];
    const labels = alertPr.map((r) => fmtAlertType(r.alert_type));
    return [
      {
        type: 'bar',
        x: labels,
        y: alertPr.map((r) => Number(r.precision) * 100),
        name: 'Precision',
        marker: { color: C_ACCENT },
        text: alertPr.map((r) => `${(Number(r.precision) * 100).toFixed(0)}%`),
        textposition: 'outside',
      },
      {
        type: 'bar',
        x: labels,
        y: alertPr.map((r) => Number(r.recall) * 100),
        name: 'Recall (theo sự kiện)',
        marker: { color: C_LARGE },
        text: alertPr.map((r) => `${(Number(r.recall) * 100).toFixed(0)}%`),
        textposition: 'outside',
      },
    ];
  }, [alertPr]);

  const toggleItem = (list: string[], setList: (v: string[]) => void, val: string) => {
    if (list.includes(val)) setList(list.filter((x) => x !== val));
    else setList([...list, val]);
  };

  if (!alerts.length) {
    return <div className="callout warning">Chưa có cảnh báo nào được ghi nhận trong phiên này — vui lòng chọn phiên khác hoặc làm mới dữ liệu.</div>;
  }

  const p1Count = filtered.filter((a) => (a.priority || 'P3') === 'P1').length;
  const p2Count = filtered.filter((a) => (a.priority || 'P3') === 'P2').length;
  const uniqueSyms = new Set(filtered.map((a) => a.symbol)).size;

  return (
    <div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ flex: '1 1 480px' }}>
          <h2 className="page-subheader">Cảnh báo · Điều gì bất thường, xảy ra khi nào và vì sao?</h2>
          <p className="page-caption">
            Ngưỡng cảnh báo được tính tự động theo từng mã và khung giờ 15 phút (tôn trọng hình chữ U
            trong ngày), yêu cầu vượt đồng thời ngưỡng thống kê, phân vị 99% và duy trì tối thiểu 3 nhịp liên tiếp.
          </p>
        </div>
        {onOpenEmailModal && (
          <button
            type="button"
            id="alerts-page-email-btn"
            className="btn"
            style={{
              alignSelf: 'center',
              borderColor: emailAlertSummary?.enabled ? 'rgba(52, 211, 153, 0.45)' : 'rgba(56, 189, 248, 0.4)',
            }}
            onClick={onOpenEmailModal}
          >
            <Mail size={14} color={emailAlertSummary?.enabled ? '#34d399' : '#38bdf8'} />
            <span>
              {emailAlertSummary?.enabled
                ? `Email cảnh báo: Bật · ${emailAlertSummary.watchedCount} mã · ${emailAlertSummary.recipientCount ?? 1} email`
                : 'Trung tâm Email cảnh báo'}
            </span>
          </button>
        )}
      </div>

      {liveOverlayEnabled && realtimeSnapshot && (
        <div className="card-panel" id="live-alerts-surveillance-panel" style={{ marginBottom: 14 }}>
          <div className="h2h-header-row" style={{ marginBottom: 8 }}>
            <div>
              <div className="narrative-head" style={{ marginBottom: 2 }}>
                <span className="narrative-badge">Luồng giám sát trực tiếp</span>
                <h4 className="narrative-title">
                  Cảnh báo bất thường &amp; Bộ lọc dữ liệu trực tiếp
                </h4>
              </div>
              <p className="small-caption" style={{ margin: 0 }}>
                Phát hiện đồng thời các cú sốc chênh lệch mua–bán, hụt độ sâu, mất cân bằng sổ lệnh, room ngoại và lỗi dữ liệu ngay khi nhịp mới xuất hiện.
              </p>
            </div>
            <span className="mono" style={{ fontSize: 11.5, color: '#34d399' }}>
              {realtimeSnapshot.recentAlerts.length} cảnh báo · {realtimeSnapshot.recentTraps.length} gói nhiễu đã chặn
            </span>
          </div>

          <div className="rt-live-feed-grid" style={{ marginBottom: 0 }}>
            <div className="sse-stage-box">
              <div className="sse-stage-head">
                <span>Cảnh báo bất thường &amp; Room ngoại gần nhất</span>
                <span className="mono" style={{ color: '#f87171' }}>
                  {realtimeSnapshot.recentAlerts.length} sự kiện
                </span>
              </div>
              {realtimeSnapshot.recentAlerts.length > 0 ? (
                <div className="table-wrap table-scroll" style={{ maxHeight: 200 }}>
                  <table className="neo-table compact">
                    <thead>
                      <tr>
                        <th>Ưu tiên</th>
                        <th>Giờ</th>
                        <th>Mã</th>
                        <th>Chi tiết</th>
                        <th>Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {realtimeSnapshot.recentAlerts.slice(0, 8).map((a) => (
                        <tr key={a.id}>
                          <td>
                            <span className={`tag ${a.priority.toLowerCase()}`}>{a.priority}</span>
                          </td>
                          <td className="mono">{fmtVnHms(a.ts)}</td>
                          <td style={{ fontWeight: 700 }}>{a.symbol}</td>
                          <td style={{ fontSize: 11.5 }}>{a.message}</td>
                          <td>
                            {onSimulateAtAlert ? (
                              <button
                                type="button"
                                className="btn"
                                style={{ padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                                onClick={() => onSimulateAtAlert(a.symbol, a.ts_ms, session)}
                              >
                                Mô phỏng khớp lệnh ngay lúc này
                              </button>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="small-caption" style={{ margin: 0 }}>
                  Đang quét luồng giao dịch để phát hiện bất thường bền vững (≥ 3 nhịp liên tiếp vượt ngưỡng)…
                </div>
              )}
            </div>

            <div className="sse-stage-box">
              <div className="sse-stage-head">
                <span>Nhật ký lọc nhiễu dữ liệu vừa chặn</span>
                <span className="mono" style={{ color: '#fbbf24' }}>
                  {realtimeSnapshot.stats.trapCount} gói đã lọc
                </span>
              </div>
              {realtimeSnapshot.recentTraps.length > 0 ? (
                <div className="table-wrap table-scroll" style={{ maxHeight: 200 }}>
                  <table className="neo-table compact">
                    <thead>
                      <tr>
                        <th>STT</th>
                        <th>Giờ</th>
                        <th>Mã</th>
                        <th>Phiên</th>
                        <th>Lý do lọc</th>
                      </tr>
                    </thead>
                    <tbody>
                      {realtimeSnapshot.recentTraps.slice(0, 8).map((tr, idx) => (
                        <tr key={`${tr.seq}-${idx}`}>
                          <td className="mono">#{tr.seq}</td>
                          <td className="mono">{tr.arrivalTsVn}</td>
                          <td style={{ fontWeight: 700 }}>{tr.symbol}</td>
                          <td className="mono">{tr.sessionPhase}</td>
                          <td>
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                              {tr.traps.map((flag) => (
                                <span key={flag} className="trap-badge">
                                  {flag}
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="small-caption" style={{ margin: 0 }}>
                  Chưa phát hiện gói tin lỗi hoặc trễ nhịp nào trong cửa sổ hiện tại.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="card-panel">
        <div className="grid-4">
          <div>
            <span className="field-label">Phiên</span>
            <div className="symbol-chips">
              {allSessions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`sym-chip ${selSessions.includes(s) ? 'selected large' : ''}`}
                  onClick={() => toggleItem(selSessions, setSelSessions, s)}
                >
                  {s.slice(5)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="field-label">Loại cảnh báo</span>
            <div className="symbol-chips">
              {allTypes.map((t) => (
                <button
                  key={t}
                  type="button"
                  title={fmtAlertTypeDesc(t)}
                  className={`sym-chip ${selTypes.includes(t) ? 'selected large' : ''}`}
                  onClick={() => toggleItem(selTypes, setSelTypes, t)}
                >
                  {fmtAlertType(t)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="field-label">Mã</span>
            <div className="symbol-chips">
              {allAlertSymbols.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`sym-chip ${selSyms.includes(s) ? 'selected large' : ''}`}
                  onClick={() => toggleItem(selSyms, setSelSyms, s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="field-label">Mức ưu tiên</span>
            <div className="symbol-chips">
              {allPriorities.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`sym-chip ${selPriorities.includes(p) ? 'selected thin' : ''}`}
                  onClick={() => toggleItem(selPriorities, setSelPriorities, p)}
                >
                  {PRIO_LABEL[p] || p}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <KpiGrid
        cards={[
          {
            label: 'Cảnh báo khớp bộ lọc',
            value: filtered.length.toLocaleString('en-US'),
            sub: 'tất cả mức ưu tiên',
            color: '#38bdf8',
          },
          {
            label: 'P1 · Rất hiếm',
            value: p1Count.toLocaleString('en-US'),
            sub: 'đuôi phân vị ≥ 99,9%',
            color: '#f87171',
          },
          {
            label: 'P2 · Hiếm',
            value: p2Count.toLocaleString('en-US'),
            sub: 'đuôi phân vị ≥ 99,5%',
            color: '#fbbf24',
          },
          {
            label: 'Mã có cảnh báo',
            value: uniqueSyms.toLocaleString('en-US'),
            sub: 'khác nhau trong lát cắt',
            color: '#a78bfa',
          },
        ]}
      />

      {filtered.length === 0 ? (
        <div className="callout info" style={{ marginTop: 12 }}>
          Không có cảnh báo khớp bộ lọc — nới bộ lọc hoặc chọn phiên khác.
        </div>
      ) : (
        <>
          <PlotlyChart
            data={timelineData}
            height={340}
            title="Timeline cảnh báo trong các phiên đã chọn — cụm sự kiện nhìn một lần thấy ngay"
            layout={{
              xaxis: { title: 'Giờ (UTC+7)' },
              yaxis: { automargin: true },
              legend: { orientation: 'h', yanchor: 'top', y: -0.24, x: 0 },
              margin: { l: 150, r: 22, t: 52, b: 84 },
            }}
            alt="Timeline cảnh báo: thời điểm × loại, kích thước và màu theo mức ưu tiên."
          />

          {topDeepAlertCards.length > 0 && (
            <div className="card-panel" id="deep-alert-cards-panel" style={{ marginTop: 12, marginBottom: 12 }}>
              <div className="h2h-header-row" style={{ marginBottom: 6 }}>
                <div>
                  <div className="narrative-head" style={{ marginBottom: 2 }}>
                    <span className="narrative-badge">Phân tích 3 tầng</span>
                    <h4 className="narrative-title">
                      Card cảnh báo chuyên sâu (Sự kiện · Bằng chứng · Hành động)
                    </h4>
                  </div>
                  <p className="small-caption" style={{ margin: 0 }}>
                    Mỗi cảnh báo kèm diễn giải định lượng, đối chiếu phân vị khung giờ 15 phút và nút nhảy thẳng sang mô phỏng khớp lệnh tại đúng thời điểm xảy ra sự cố.
                  </p>
                </div>
                <span className="mono" style={{ fontSize: 11.5, color: '#7dd3fc' }}>
                  Top {topDeepAlertCards.length}/{filtered.length} sự kiện nổi bật
                </span>
              </div>
              <div className="alert-deep-list" id="deep-alert-cards-list" style={{ marginBottom: 0 }}>
                {topDeepAlertCards.map((card, idx) => {
                  const defaultExpanded = idx === 0;
                  const isExp = expandedCardIds[card.id] ?? defaultExpanded;
                  return (
                    <DeepAlertCard
                      key={card.id}
                      card={card}
                      expanded={isExp}
                      onToggle={() => toggleDeepCard(card.id, defaultExpanded)}
                      onSimulate={onSimulateAtAlert}
                      onInspectEvidence={() => {
                        const matchIdx = sortedForPick.findIndex(
                          (x) =>
                            x.session_date === card.sessionDate &&
                            x.symbol === card.symbol &&
                            x.ts_ms === card.tsMs,
                        );
                        if (matchIdx >= 0) {
                          setPickIdx(matchIdx);
                          document
                            .getElementById('alert-evidence-panel')
                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }
                      }}
                    />
                  );
                })}
              </div>
            </div>
          )}

          <details className="expander">
            <summary>⬇ Xuất danh sách cảnh báo (CSV)</summary>
            <div className="expander-body">
              <button
                className="btn"
                onClick={() =>
                  downloadCsv(
                    'neoscope_alerts.csv',
                    [
                      'priority',
                      'session_date',
                      'ts',
                      'symbol',
                      'loai_canh_bao',
                      'ma_loai',
                      'signed_value',
                      'z',
                      'pct',
                      'n_train',
                    ],
                    filtered.map((r) => [
                      r.priority,
                      r.session_date,
                      r.ts,
                      r.symbol,
                      fmtAlertType(r.type),
                      r.type,
                      r.signed_value,
                      r.z,
                      r.pct,
                      r.n_train,
                    ]),
                  )
                }
              >
                <Download size={14} /> Tải CSV
              </button>
            </div>
          </details>

          <div className="table-wrap table-scroll" style={{ marginTop: 10 }}>
            <table className="neo-table">
              <thead>
                <tr>
                  <th>Mức ưu tiên</th>
                  <th>Phiên</th>
                  <th>Giờ</th>
                  <th>Mã</th>
                  <th>Loại</th>
                  <th className="num">Giá trị (thang gốc)</th>
                  <th className="num">z</th>
                  <th className="num">Phân vị</th>
                  <th className="num">n baseline</th>
                </tr>
              </thead>
              <tbody>
                {sortedForTable.map((r, i) => {
                  const isPicked =
                    pickedAlert &&
                    r.session_date === pickedAlert.session_date &&
                    r.symbol === pickedAlert.symbol &&
                    r.ts_ms === pickedAlert.ts_ms &&
                    r.type === pickedAlert.type;
                  return (
                    <tr
                      key={i}
                      className={`clickable-row ${isPicked ? 'active-tape-row' : ''}`}
                      onClick={() => {
                        const idx = sortedForPick.findIndex(
                          (x) =>
                            x.session_date === r.session_date &&
                            x.symbol === r.symbol &&
                            x.ts_ms === r.ts_ms &&
                            x.type === r.type,
                        );
                        if (idx >= 0) {
                          setPickIdx(idx);
                          document
                            .getElementById('alert-evidence-panel')
                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }
                      }}
                    >
                      <td>{PRIO_LABEL[r.priority || 'P3'] || r.priority}</td>
                      <td>{r.session_date}</td>
                      <td className="mono">{fmtVnHms(r.ts)}</td>
                      <td style={{ fontWeight: 700 }}>{r.symbol}</td>
                      <td title={fmtAlertTypeDesc(r.type)}>{fmtAlertType(r.type)}</td>
                      <td className="num">{fmtAlertStat(r.signed_value)}</td>
                      <td className="num">{fmtNum(r.z, 2)}</td>
                      <td className="num">{fmtNum(r.pct, 3)}</td>
                      <td className="num">{r.n_train}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              margin: '18px 0 8px 0',
            }}
          >
            <h4 id="alert-evidence-panel" style={{ margin: 0, color: '#f0f3fa' }}>
              Truy nguyên một cảnh báo
            </h4>
            {pickedAlert && onSimulateAtAlert && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onSimulateAtAlert(pickedAlert.symbol, pickedAlert.ts_ms, pickedAlert.session_date)}
              >
                <CandlestickChart size={14} />
                Mô phỏng khớp lệnh ngay lúc này
              </button>
            )}
          </div>
          <div style={{ marginBottom: 12 }}>
            <label className="field-label" htmlFor="alert-pick-select">
              Chọn cảnh báo để soi bằng chứng
            </label>
            <select
              id="alert-pick-select"
              className="select-input"
              value={Math.min(pickIdx, Math.max(sortedForPick.length - 1, 0))}
              onChange={(e) => setPickIdx(Number(e.target.value))}
            >
              {sortedForPick.map((r, i) => (
                <option key={i} value={i}>
                  {`${i + 1} · ${r.session_date} ${fmtVnHms(r.ts)} · ${r.symbol} · ${fmtAlertType(r.type)}`}
                </option>
              ))}
            </select>
          </div>

          {pickedAlert && (
            <>
              {pickedAlertCard && (
                <div style={{ marginBottom: 12 }} id="picked-alert-deep-card-wrap">
                  <DeepAlertCard
                    card={pickedAlertCard}
                    expanded={expandedCardIds[`picked_${pickedAlertCard.id}`] ?? true}
                    onToggle={() => toggleDeepCard(`picked_${pickedAlertCard.id}`, true)}
                    onSimulate={onSimulateAtAlert}
                  />
                </div>
              )}

              <div className="metric-grid">
                <div className="metric-card">
                  <div className="m-label">Mức ưu tiên</div>
                  <div className="m-val">
                    {PRIO_LABEL[pickedAlert.priority || 'P3'] || 'P3'}
                  </div>
                </div>
                <div className="metric-card">
                  <div className="m-label">Giá trị quan sát</div>
                  <div className="m-val">{fmtAlertStat(pickedAlert.signed_value)}</div>
                </div>
                <div className="metric-card">
                  <div className="m-label">μ baseline ({fmtAlertScale(pickedAlert.scale)})</div>
                  <div className="m-val">{fmtAlertStat(pickedAlert.mu)}</div>
                </div>
                <div className="metric-card">
                  <div className="m-label">z-score</div>
                  <div className="m-val">{fmtNum(pickedAlert.z, 2)}</div>
                  <div className="m-delta">
                    σ = {fmtAlertStat(pickedAlert.sigma)} · mẫu nền = {pickedAlert.n_train}
                  </div>
                </div>
                <div className="metric-card">
                  <div className="m-label">Phân vị thực nghiệm</div>
                  <div className="m-val">{fmtNum(pickedAlert.pct, 3)}</div>
                </div>
              </div>

              <div className="small-caption">
                Cơ chế kích hoạt <strong>{fmtAlertType(pickedAlert.type)}</strong> (
                {fmtAlertTypeDesc(pickedAlert.type)}): thang đo{' '}
                <strong>{fmtAlertScale(pickedAlert.scale)}</strong>, chiều{' '}
                <strong>{fmtAlertDirection(pickedAlert.direction)}</strong>, khung giờ{' '}
                {pickedAlert.bucket} (15 phút), đối chiếu từ {pickedAlert.n_train} bản ghi của CÁC
                PHIÊN TRƯỚC. Giá trị này hiếm gặp so với chính mã này trong cùng khung giờ — không
                phải so với mã khác.
              </div>

              {contextData.length > 0 && (
                <PlotlyChart
                  data={contextData}
                  height={520}
                  title="Truy nguyên cảnh báo: chuyện gì đã xảy ra quanh thời điểm kích hoạt"
                  layout={{
                    xaxis: { title: 'Giờ (UTC+7)', anchor: 'y3' },
                    yaxis: { domain: [0.62, 1.0], title: 'Mid & giá khớp' },
                    yaxis2: { domain: [0.30, 0.56], title: 'Depth bid (VND)' },
                    yaxis3: { domain: [0.0, 0.24], title: 'KL khớp 5s' },
                    shapes: contextShapes,
                    annotations: contextAnnotations,
                    legend: { orientation: 'h', yanchor: 'top', y: -0.14, x: 0 },
                    margin: { l: 64, r: 22, t: 54, b: 64 },
                  }}
                  alt="Diễn biến giá, độ sâu và khối lượng quanh thời điểm cảnh báo."
                />
              )}
              {truthEvents.length > 0 && (
                <div className="small-caption">
                  Vùng nền cam = cửa sổ sự kiện ground-truth của bộ mô phỏng (chỉ có ở SYNTHETIC).
                </div>
              )}
            </>
          )}
        </>
      )}

      {alertPr.length > 0 && mode === 'SYNTHETIC' && (
        <div style={{ marginTop: 22 }}>
          <h4 style={{ margin: '8px 0', color: '#e8f0fc' }}>
            Cảnh báo có bắt đúng sự kiện thật (ground-truth) không?
          </h4>
          <PlotlyChart
            data={prBarData}
            height={350}
            title="Đối chiếu cảnh báo với sự kiện ground-truth (chỉ có ở chế độ SYNTHETIC)"
            layout={{
              barmode: 'group',
              xaxis: { automargin: true },
              yaxis: { range: [0, 115], title: '%' },
            }}
            alt="Precision và recall của cảnh báo so với sự kiện ground-truth synthetic."
          />
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table className="neo-table">
              <thead>
                <tr>
                  <th>Loại cảnh báo</th>
                  <th className="num">Số cảnh báo</th>
                  <th className="num">TP</th>
                  <th className="num">Precision</th>
                  <th className="num">Số sự kiện</th>
                  <th className="num">Bắt được</th>
                  <th className="num">Recall</th>
                </tr>
              </thead>
              <tbody>
                {alertPr.map((r, i) => (
                  <tr key={i}>
                    <td title={fmtAlertTypeDesc(r.alert_type)}>{fmtAlertType(r.alert_type)}</td>
                    <td className="num">{r.n_alerts}</td>
                    <td className="num">{r.tp}</td>
                    <td className="num">{Number(r.precision).toFixed(2)}</td>
                    <td className="num">{r.n_events_mapped}</td>
                    <td className="num">{r.events_detected}</td>
                    <td className="num">{Number(r.recall).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="small-caption">
            Precision/recall đo trên sự kiện MÔ PHỎNG có chủ đích — kiểm chứng CƠ CHẾ, không phải
            bằng chứng hiệu quả ngoài đời thật. Dung sai khớp ±30s công bố trong docs.
          </div>
        </div>
      )}

      <div className="card-panel" id="custom-alerts-card" style={{ marginTop: 20 }}>
        <div className="h2h-header-row" style={{ marginBottom: 10 }}>
          <div>
            <div className="narrative-head" style={{ marginBottom: 4 }}>
              <span className="narrative-badge">
                <BellPlus size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Cảnh báo tùy chỉnh · Ngưỡng thủ công của nhà phân tích
              </span>
              <h4 className="narrative-title">
                Thiết lập quy tắc cảnh báo tùy chỉnh
              </h4>
            </div>
            <p className="small-caption" style={{ margin: 0 }}>
              Tạo quy tắc ngưỡng cố định (ví dụ <code>LHS &lt; 10</code>, <code>σ &gt; 50 bps</code>,{' '}
              <code>Spread &gt; 25 bps</code>) và quét độc lập thành danh sách vi phạm riêng biệt bên dưới
              mà không trộn lẫn với bộ phát hiện bất thường thống kê.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <label htmlFor="custom-eval-session" className="field-label" style={{ margin: 0 }}>
              Phiên quét:
            </label>
            <select
              id="custom-eval-session"
              className="select-input"
              style={{ width: 'auto', minWidth: 130, padding: '5px 9px', fontSize: 12 }}
              value={customEvalSession || session}
              onChange={(e) => setCustomEvalSession(e.target.value)}
            >
              {(allSessions.length ? allSessions : [session]).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="preset-btn"
              onClick={() =>
                addQuickPreset({
                  name: 'LHS dưới ngưỡng thanh khoản (LHS < 20)',
                  metric: 'lhs',
                  operator: 'lt',
                  threshold: 20,
                  symbolFilter: 'ALL',
                  priority: 'P1',
                })
              }
            >
              + LHS &lt; 20
            </button>
            <button
              type="button"
              className="preset-btn"
              onClick={() =>
                addQuickPreset({
                  name: 'LHS sụt ngưỡng khẩn (< 10 điểm)',
                  metric: 'lhs',
                  operator: 'lt',
                  threshold: 10,
                  symbolFilter: 'ALL',
                  priority: 'P1',
                })
              }
            >
              + LHS &lt; 10
            </button>
            <button
              type="button"
              className="preset-btn"
              onClick={() =>
                addQuickPreset({
                  name: 'Biến động σ > 50 bps',
                  metric: 'volatility_bps',
                  operator: 'gt',
                  threshold: 50,
                  symbolFilter: 'ALL',
                  priority: 'P1',
                })
              }
            >
              + σ &gt; 50 bps
            </button>
            <button
              type="button"
              className="preset-btn"
              onClick={() =>
                addQuickPreset({
                  name: 'Room ngoại < 10%',
                  metric: 'foreign_remain_pct',
                  operator: 'lt',
                  threshold: 10,
                  symbolFilter: 'ALL',
                  priority: 'P2',
                })
              }
            >
              + Room &lt; 10%
            </button>
          </div>
        </div>

        <form onSubmit={handleAddCustomRule} className="custom-alert-builder-grid" style={{ marginBottom: 12 }}>
          <div>
            <label className="field-label" htmlFor="custom-metric-select">
              Chỉ tiêu theo dõi
            </label>
            <select
              id="custom-metric-select"
              className="select-input"
              value={newRuleMetric}
              onChange={(e) => handleMetricSelect(e.target.value as CustomAlertMetric)}
            >
              {(Object.keys(CUSTOM_ALERT_METRIC_META) as CustomAlertMetric[]).map((m) => (
                <option key={m} value={m}>
                  {CUSTOM_ALERT_METRIC_META[m].label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="custom-op-select">
              Điều kiện
            </label>
            <select
              id="custom-op-select"
              className="select-input"
              value={newRuleOp}
              onChange={(e) => setNewRuleOp(e.target.value as CustomAlertOperator)}
            >
              <option value="lt">&lt; (Nhỏ hơn)</option>
              <option value="gt">&gt; (Lớn hơn)</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="custom-threshold-input">
              Ngưỡng ({CUSTOM_ALERT_METRIC_META[newRuleMetric].unit || 'tỷ lệ'})
            </label>
            <input
              id="custom-threshold-input"
              type="number"
              step="any"
              className="select-input mono"
              value={newRuleThreshold}
              onChange={(e) => setNewRuleThreshold(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="field-label" htmlFor="custom-sym-select">
              Áp dụng mã
            </label>
            <select
              id="custom-sym-select"
              className="select-input"
              value={newRuleSym}
              onChange={(e) => setNewRuleSym(e.target.value)}
            >
              <option value="ALL">Tất cả watchlist</option>
              {symbols.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="custom-prio-select">
              Mức độ
            </label>
            <select
              id="custom-prio-select"
              className="select-input"
              value={newRulePrio}
              onChange={(e) => setNewRulePrio(e.target.value as CustomAlertPriority)}
            >
              <option value="P1">P1 · Khẩn</option>
              <option value="P2">P2 · Cảnh báo</option>
              <option value="P3">P3 · Theo dõi</option>
            </select>
          </div>
          <div>
            <button type="submit" id="add-custom-rule-btn" className="btn btn-primary" style={{ whiteSpace: 'nowrap' }}>
              <Plus size={14} /> Thêm ngưỡng
            </button>
          </div>
        </form>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}>
          {customRules.map((rule) => (
            <div key={rule.id} className={`custom-rule-row ${rule.enabled ? '' : 'disabled'}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  aria-label={`Bật hoặc tắt quy tắc ${rule.name}`}
                  onChange={() =>
                    setCustomRules((prev) =>
                      prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r)),
                    )
                  }
                />
                <span className={`tag ${rule.priority.toLowerCase()}`}>{rule.priority}</span>
                <strong style={{ fontSize: 12.5, color: '#f0f3fa' }}>{rule.name}</strong>
                <span className="mono" style={{ fontSize: 11.5, color: '#94a3b8' }}>
                  [{CUSTOM_ALERT_METRIC_META[rule.metric]?.label} {rule.operator === 'lt' ? '<' : '>'}{' '}
                  {rule.threshold}
                  {CUSTOM_ALERT_METRIC_META[rule.metric]?.unit ? ` ${CUSTOM_ALERT_METRIC_META[rule.metric].unit}` : ''} ·{' '}
                  {rule.symbolFilter}]
                </span>
              </div>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 8px', fontSize: 11.5 }}
                aria-label={`Xóa quy tắc ${rule.name}`}
                onClick={() => setCustomRules((prev) => prev.filter((r) => r.id !== rule.id))}
              >
                <Trash2 size={13} /> Xóa
              </button>
            </div>
          ))}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 8,
          }}
        >
          <h5 style={{ margin: 0, color: '#f0f3fa', fontSize: 13.5 }}>
            Danh sách Vi phạm Ngưỡng Tùy chỉnh ({combinedCustomViolations.length} vi phạm ·{' '}
            {liveCustomViolations.length > 0 ? `${liveCustomViolations.length} trực tiếp + ` : ''}phiên{' '}
            {customEvalSession || session})
          </h5>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 10px', fontSize: 11.5 }}
            onClick={() => evaluateCustomRules(customRules, customEvalSession || session)}
            disabled={customEvalLoading}
          >
            {customEvalLoading ? 'Đang quét…' : 'Quét lại ngay'}
          </button>
        </div>

        {customEvalErr && <div className="callout error">{customEvalErr}</div>}

        {combinedCustomViolations.length === 0 ? (
          <div className="callout success" style={{ marginBottom: 0 }}>
            Không ghi nhận vi phạm ngưỡng tùy chỉnh nào trên các mã đang theo dõi trong phiên{' '}
            {customEvalSession || session}. Thử nới ngưỡng (ví dụ <code>LHS &lt; 65</code> hoặc{' '}
            <code>Spread &gt; 15 bps</code>) để kiểm tra bộ lọc vi phạm.
          </div>
        ) : (
          <>
            <div className="alert-deep-list" id="custom-alert-deep-cards">
              {combinedCustomViolations.slice(0, 6).map((v, idx) => {
                const targetSess = customEvalSession || session;
                const card = buildCustomViolationCard(v, targetSess);
                const defaultExpanded = idx === 0;
                const isExp = expandedCardIds[card.id] ?? defaultExpanded;
                return (
                  <DeepAlertCard
                    key={card.id}
                    card={card}
                    expanded={isExp}
                    onToggle={() => toggleDeepCard(card.id, defaultExpanded)}
                    onSimulate={onSimulateAtAlert}
                  />
                );
              })}
            </div>

            <div className="table-wrap table-scroll" id="custom-alerts-violations-table" style={{ maxHeight: 280 }}>
              <table className="neo-table compact">
                <thead>
                  <tr>
                    <th>Ưu tiên</th>
                    <th>Thời điểm</th>
                    <th>Mã</th>
                    <th>Quy tắc vi phạm</th>
                    <th className="num">Quan sát vs Ngưỡng</th>
                    <th className="num">Độ lệch</th>
                    <th>Nguồn</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {combinedCustomViolations.map((v) => {
                    const unit = CUSTOM_ALERT_METRIC_META[v.metric]?.unit || '';
                    const isLive = v.id.startsWith('live_');
                    return (
                      <tr key={v.id}>
                        <td>
                          <span className={`tag ${v.priority.toLowerCase()}`}>{v.priority}</span>
                        </td>
                        <td className="mono">{fmtVnHms(v.ts)}</td>
                        <td style={{ fontWeight: 700 }}>{v.symbol}</td>
                        <td>{v.ruleName}</td>
                        <td className="num mono">
                          <strong style={{ color: '#f87171' }}>{fmtNum(v.observedValue, 2)}</strong>{' '}
                          <span style={{ color: '#8b99b0' }}>
                            ({v.operator === 'lt' ? '<' : '>'} {v.threshold}
                            {unit ? ` ${unit}` : ''})
                          </span>
                        </td>
                        <td className="num" style={{ color: '#fbbf24' }}>
                          {v.deviationText}
                        </td>
                        <td className="mono" style={{ fontSize: 11, color: isLive ? '#34d399' : '#94a3b8' }}>
                          {isLive ? `Trực tiếp · ${v.sourceKind}` : v.sourceKind}
                        </td>
                        <td>
                          {onSimulateAtAlert ? (
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                              onClick={() => onSimulateAtAlert(v.symbol, v.ts_ms, customEvalSession || session)}
                            >
                              Mô phỏng khớp lệnh
                            </button>
                          ) : (
                            '—'
                          )}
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

      <div className="card-panel" id="alert-threshold-lab-card" style={{ marginTop: 20 }}>
        <div className="h2h-header-row" style={{ marginBottom: 10 }}>
          <div>
            <div className="narrative-head" style={{ marginBottom: 4 }}>
              <span className="narrative-badge">
                <SlidersHorizontal size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Hiệu chỉnh độ nhạy ngưỡng cảnh báo
              </span>
              <h4 className="narrative-title">
                Phòng thí nghiệm điều chỉnh ngưỡng cảnh báo
              </h4>
            </div>
            <p className="small-caption" style={{ margin: 0 }}>
              Thay đổi trực tiếp cổng z-score, phân vị đuôi, số nhịp duy trì và thời gian giãn cách rồi chạy thử trên toàn bộ các phiên đã lưu.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="preset-btn"
              onClick={() => {
                setLabZ(2.5);
                setLabPct(0.98);
                setLabPersist(2);
                setLabCooldown(45);
                runThresholdLab({ z: 2.5, pct: 0.98, persist: 2, cooldown: 45 });
              }}
            >
              Nhạy hơn (z=2.5 · P98)
            </button>
            <button
              type="button"
              className="preset-btn"
              onClick={() => {
                setLabZ(3.0);
                setLabPct(0.99);
                setLabPersist(3);
                setLabCooldown(60);
                runThresholdLab({ z: 3.0, pct: 0.99, persist: 3, cooldown: 60 });
              }}
            >
              Chuẩn NeoScope (z=3.0)
            </button>
            <button
              type="button"
              className="preset-btn"
              onClick={() => {
                setLabZ(3.5);
                setLabPct(0.995);
                setLabPersist(4);
                setLabCooldown(90);
                runThresholdLab({ z: 3.5, pct: 0.995, persist: 4, cooldown: 90 });
              }}
            >
              Nghiêm ngặt (z=3.5)
            </button>
          </div>
        </div>

        <div className="lab-controls-grid">
          <div className="lab-control-item">
            <div className="lab-control-head">
              <label htmlFor="lab-z-slider">Cổng z-score</label>
              <span className="mono">{labZ.toFixed(1)}σ</span>
            </div>
            <input
              id="lab-z-slider"
              type="range"
              className="range-slider"
              min={2.0}
              max={4.5}
              step={0.1}
              value={labZ}
              onChange={(e) => setLabZ(Number(e.target.value))}
            />
          </div>
          <div className="lab-control-item">
            <div className="lab-control-head">
              <label htmlFor="lab-pct-slider">Phân vị đuôi baseline</label>
              <span className="mono">{(labPct * 100).toFixed(1)}%</span>
            </div>
            <input
              id="lab-pct-slider"
              type="range"
              className="range-slider"
              min={0.95}
              max={0.999}
              step={0.001}
              value={labPct}
              onChange={(e) => setLabPct(Number(e.target.value))}
            />
          </div>
          <div className="lab-control-item">
            <div className="lab-control-head">
              <label htmlFor="lab-persist-slider">Độ dai dẳng (tick)</label>
              <span className="mono">{labPersist} tick</span>
            </div>
            <input
              id="lab-persist-slider"
              type="range"
              className="range-slider"
              min={1}
              max={6}
              step={1}
              value={labPersist}
              onChange={(e) => setLabPersist(Number(e.target.value))}
            />
          </div>
          <div className="lab-control-item">
            <div className="lab-control-head">
              <label htmlFor="lab-cooldown-slider">Cooldown tối thiểu</label>
              <span className="mono">{labCooldown}s</span>
            </div>
            <input
              id="lab-cooldown-slider"
              type="range"
              className="range-slider"
              min={15}
              max={180}
              step={15}
              value={labCooldown}
              onChange={(e) => setLabCooldown(Number(e.target.value))}
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <button
            type="button"
            id="run-alert-lab-btn"
            className="btn btn-primary"
            disabled={labLoading}
            onClick={() => runThresholdLab()}
          >
            {labLoading ? 'Đang chạy trên toàn phiên…' : 'Chạy thử nghiệm trên toàn phiên'}
          </button>
          {labResult?.protocolSpec && (
            <button
              type="button"
              id="export-alert-protocol-btn"
              className="btn"
              onClick={() => {
                const blob = new Blob([JSON.stringify(labResult.protocolSpec, null, 2)], {
                  type: 'application/json;charset=utf-8;',
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `neoscope_alert_protocol_z${labZ.toFixed(1)}.json`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              <FileCode2 size={14} /> Xuất Protocol (.json)
            </button>
          )}
        </div>

        {labErr && (
          <div className="callout error" style={{ marginTop: 10 }}>
            {labErr}
          </div>
        )}

        {labResult && (
          <div style={{ marginTop: 14, opacity: labLoading ? 0.55 : 1, transition: 'opacity 0.15s' }}>
            <div className="metric-grid">
              <div className="metric-card">
                <div className="m-label">Tổng cảnh báo thí nghiệm</div>
                <div className="m-val">{Number(labResult.totalAlerts).toLocaleString('en-US')}</div>
                <div className="m-delta">
                  So với mặc định ({alerts.length}):{' '}
                  {labResult.totalAlerts - alerts.length >= 0 ? '+' : ''}
                  {labResult.totalAlerts - alerts.length}
                </div>
              </div>
              <div className="metric-card">
                <div className="m-label">Phân tầng P1 / P2 / P3</div>
                <div className="m-val" style={{ fontSize: 17 }}>
                  {labResult.p1Count} / {labResult.p2Count} / {labResult.p3Count}
                </div>
                <div className="m-delta">Quét {labResult.sessionsCount} phiên</div>
              </div>
              <div className="metric-card">
                <div className="m-label">Precision / Recall</div>
                <div className="m-val" style={{ fontSize: 17 }}>
                  {labResult.overallPrecision != null
                    ? `${(labResult.overallPrecision * 100).toFixed(1)}% / ${(labResult.overallRecall * 100).toFixed(1)}%`
                    : 'N/A (LIVE)'}
                </div>
                <div className="m-delta">
                  {labResult.overallF1 != null
                    ? `F1 = ${(labResult.overallF1 * 100).toFixed(1)}%`
                    : 'Chỉ có ground-truth ở SYNTHETIC'}
                </div>
              </div>
            </div>

            {Array.isArray(labResult.sweep) && labResult.sweep.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <PlotlyChart
                  data={[
                    {
                      type: 'bar',
                      x: labResult.sweep.map((s: any) => `z=${s.zThreshold.toFixed(1)}`),
                      y: labResult.sweep.map((s: any) => s.totalAlerts),
                      name: 'Tổng cảnh báo',
                      marker: {
                        color: 'rgba(59, 130, 246, 0.22)',
                        line: { color: 'rgba(96, 165, 250, 0.55)', width: 1 },
                      },
                      yaxis: 'y2',
                    },
                    ...(labResult.sweep.some((s: any) => s.precision != null)
                      ? [
                          {
                            type: 'scatter',
                            mode: 'lines+markers',
                            x: labResult.sweep.map((s: any) => `z=${s.zThreshold.toFixed(1)}`),
                            y: labResult.sweep.map((s: any) => (s.precision != null ? s.precision * 100 : null)),
                            name: 'Precision (%)',
                            line: { color: C_ACCENT, width: 2.2 },
                            marker: { size: 7 },
                          },
                          {
                            type: 'scatter',
                            mode: 'lines+markers',
                            x: labResult.sweep.map((s: any) => `z=${s.zThreshold.toFixed(1)}`),
                            y: labResult.sweep.map((s: any) => (s.recall != null ? s.recall * 100 : null)),
                            name: 'Recall (%)',
                            line: { color: C_LARGE, width: 2.2 },
                            marker: { size: 7 },
                          },
                        ]
                      : []),
                  ]}
                  height={280}
                  title="Đánh đổi Số cảnh báo vs Precision/Recall khi quét cổng z (2.0 → 4.0)"
                  layout={{
                    yaxis: { title: 'Precision / Recall (%)', range: [0, 108] },
                    yaxis2: {
                      title: 'Số cảnh báo',
                      overlaying: 'y',
                      side: 'right',
                      rangemode: 'tozero',
                      gridcolor: 'rgba(0,0,0,0)',
                    },
                    margin: { l: 56, r: 56, t: 54, b: 44 },
                  }}
                  alt="Đồ thị đánh đổi Precision, Recall và số lượng cảnh báo khi thay đổi ngưỡng z-score."
                />
              </div>
            )}

            {Array.isArray(labResult.byType) && labResult.byType.length > 0 && (
              <div className="table-wrap" style={{ marginTop: 10 }}>
                <table className="neo-table compact">
                  <thead>
                    <tr>
                      <th>Loại cảnh báo</th>
                      <th className="num">Số cảnh báo</th>
                      <th className="num">TP</th>
                      <th className="num">Precision</th>
                      <th className="num">Sự kiện</th>
                      <th className="num">Bắt được</th>
                      <th className="num">Recall</th>
                      <th className="num">F1</th>
                    </tr>
                  </thead>
                  <tbody>
                    {labResult.byType.map((r: any) => (
                      <tr key={r.alertType}>
                        <td title={fmtAlertTypeDesc(r.alertType)}>{fmtAlertType(r.alertType)}</td>
                        <td className="num">{r.nAlerts}</td>
                        <td className="num">{r.tp}</td>
                        <td className="num">{r.precision != null ? `${(r.precision * 100).toFixed(1)}%` : '—'}</td>
                        <td className="num">{r.nEventsMapped}</td>
                        <td className="num">{r.eventsDetected}</td>
                        <td className="num">{r.recall != null ? `${(r.recall * 100).toFixed(1)}%` : '—'}</td>
                        <td className="num">{r.f1 != null ? `${(r.f1 * 100).toFixed(1)}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card-panel" id="alert-event-study-card" style={{ marginTop: 20 }}>
        <div className="h2h-header-row" style={{ marginBottom: 10 }}>
          <div>
            <div className="narrative-head" style={{ marginBottom: 4 }}>
              <span className="narrative-badge">
                <CandlestickChart size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Diễn biến thanh khoản trước &amp; sau cảnh báo
              </span>
              <h4 className="narrative-title">
                Tác động vi cấu trúc quanh thời điểm cảnh báo
              </h4>
            </div>
            <p className="small-caption" style={{ margin: 0 }}>
              Đo trực tiếp biến động <strong>ΔSpread (bps)</strong>, <strong>% Độ sâu sổ lệnh</strong> và{' '}
              <strong>Biên độ giá (bps)</strong> quanh mốc phát cảnh báo <code>t0</code> từ -5 phút đến +10 phút
              so với giai đoạn trước đó — áp dụng được cho cả dữ liệu thật lẫn dữ liệu mô phỏng.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {['ALL', 'SPREAD_WIDEN', 'DEPTH_EVAPORATION', 'OBI_EXTREME', 'TRADE_BURST', 'FOREIGN_BURST'].map((t) => (
              <button
                key={t}
                type="button"
                className={`preset-btn ${eventStudyType === t ? 'active' : ''}`}
                onClick={() => setEventStudyType(t)}
              >
                {t === 'ALL' ? 'Tất cả loại' : fmtAlertType(t)}
              </button>
            ))}
          </div>
        </div>

        {eventStudyLoading ? (
          <div className="small-caption">Đang tính diễn biến quanh cửa sổ t0 (-5m → +10m)…</div>
        ) : eventStudy && Array.isArray(eventStudy.points) && eventStudy.points.length > 0 ? (
          <>
            <div className="metric-grid" style={{ marginBottom: 12 }}>
              <div className="metric-card">
                <div className="m-label">Cảnh báo đối chiếu</div>
                <div className="m-val">
                  {Number(eventStudy.nAlertsMatched ?? 0).toLocaleString('en-US')}/
                  {Number(eventStudy.nAlertsTotal ?? 0).toLocaleString('en-US')}
                </div>
                <div className="m-delta">Quét {eventStudy.sessionsEvaluated ?? 0} phiên</div>
              </div>
              <div className="metric-card">
                <div className="m-label">Đỉnh giãn Spread quanh t0</div>
                <div className="m-val" style={{ color: '#fbbf24' }}>
                  {eventStudy.summary?.peakSpreadDeltaBps != null
                    ? `${eventStudy.summary.peakSpreadDeltaBps >= 0 ? '+' : ''}${Number(eventStudy.summary.peakSpreadDeltaBps).toFixed(2)} bps`
                    : '—'}
                </div>
                <div className="m-delta">Trung bình so với nền [-5m..-1m]</div>
              </div>
              <div className="metric-card">
                <div className="m-label">Đáy độ sâu sổ quanh t0</div>
                <div className="m-val" style={{ color: '#f87171' }}>
                  {eventStudy.summary?.troughDepthPct != null
                    ? `${Number(eventStudy.summary.troughDepthPct).toFixed(1)}%`
                    : '—'}
                </div>
                <div className="m-delta">Mức giữ lại so với nền 100%</div>
              </div>
              <div className="metric-card">
                <div className="m-label">Phục hồi sau +5 phút</div>
                <div className="m-val" style={{ color: '#34d399' }}>
                  {eventStudy.summary?.post5mDepthPct != null
                    ? `${Number(eventStudy.summary.post5mDepthPct).toFixed(1)}%`
                    : '—'}
                </div>
                <div className="m-delta">
                  Biến động +5m:{' '}
                  {eventStudy.summary?.post5mAbsMoveBps != null
                    ? `${Number(eventStudy.summary.post5mAbsMoveBps).toFixed(1)} bps`
                    : '—'}
                </div>
              </div>
            </div>

            <PlotlyChart
              data={[
                {
                  type: 'scatter',
                  mode: 'lines+markers',
                  x: eventStudy.points.map((p: any) => p.label),
                  y: eventStudy.points.map((p: any) => p.meanSpreadDeltaBps),
                  name: 'ΔSpread trung bình (bps)',
                  line: { color: '#fbbf24', width: 2.6 },
                  marker: { size: 7 },
                },
                {
                  type: 'scatter',
                  mode: 'lines+markers',
                  x: eventStudy.points.map((p: any) => p.label),
                  y: eventStudy.points.map((p: any) => p.meanDepthPct),
                  name: '% Độ sâu sổ (nền [-5m,-1m] = 100%)',
                  yaxis: 'y2',
                  line: { color: C_ACCENT, width: 2.6 },
                  marker: { size: 7 },
                },
              ]}
              height={290}
              title={`Động học Spread & Độ sâu Sổ lệnh quanh t0 (${eventStudyType === 'ALL' ? 'Tất cả cảnh báo' : fmtAlertType(eventStudyType)})`}
              layout={{
                yaxis: { title: 'ΔSpread (bps)', zeroline: true },
                yaxis2: {
                  title: 'Độ sâu (% nền)',
                  overlaying: 'y',
                  side: 'right',
                  rangemode: 'tozero',
                  gridcolor: 'rgba(0,0,0,0)',
                },
                shapes: [
                  {
                    type: 'line',
                    xref: 'x',
                    yref: 'paper',
                    x0: 't0',
                    x1: 't0',
                    y0: 0,
                    y1: 1,
                    line: { color: C_BAD, width: 1.5, dash: 'dash' },
                  },
                ],
                margin: { l: 56, r: 58, t: 54, b: 44 },
              }}
              alt="Đồ thị Event Study so sánh biến thiên spread và độ sâu sổ lệnh từ -5 phút trước đến +10 phút sau thời điểm phát cảnh báo t0."
            />

            {eventStudy.summary?.verdict && (
              <div className="callout info" style={{ marginTop: 10, marginBottom: 0 }}>
                <span>{eventStudy.summary.verdict}</span>
              </div>
            )}
          </>
        ) : (
          <div className="small-caption">Chưa có đủ cặp snapshot trước/sau cảnh báo để dựng Event Study cho bộ lọc này.</div>
        )}
      </div>
    </div>
  );
};
