import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCustomAlertRules,
  type CustomAlertRule,
} from './customAlerts.ts';

test('evaluateCustomAlertRules catches LHS < 10, sigma > 50 bps, spread > 25 bps and deduplicates within cooldown', () => {
  const rules: CustomAlertRule[] = [
    {
      id: 'r-lhs',
      name: 'LHS dưới 10',
      metric: 'lhs',
      operator: 'lt',
      threshold: 10,
      symbolFilter: 'ALL',
      priority: 'P1',
      enabled: true,
    },
    {
      id: 'r-vol',
      name: 'Biến động > 50 bps',
      metric: 'volatility_bps',
      operator: 'gt',
      threshold: 50,
      symbolFilter: 'DIG',
      priority: 'P1',
      enabled: true,
    },
    {
      id: 'r-sp',
      name: 'Spread > 25 bps',
      metric: 'spread_bps',
      operator: 'gt',
      threshold: 25,
      symbolFilter: 'ALL',
      priority: 'P2',
      enabled: true,
    },
    {
      id: 'r-off',
      name: 'Tắt quy tắc',
      metric: 'abs_obi',
      operator: 'gt',
      threshold: 0.1,
      symbolFilter: 'ALL',
      priority: 'P3',
      enabled: false,
    },
  ];

  const t0 = Date.parse('2026-11-16T10:00:00+07:00');
  const bars = [
    { bar_ts: '2026-11-16T10:00:00+07:00', bar_ts_ms: t0, symbol: 'HPG', lhs: 62, ret_bps: 4 },
    { bar_ts: '2026-11-16T10:01:00+07:00', bar_ts_ms: t0 + 60_000, symbol: 'HPG', lhs: 8.4, ret_bps: -12 },
    { bar_ts: '2026-11-16T10:02:00+07:00', bar_ts_ms: t0 + 120_000, symbol: 'HPG', lhs: 7.9, ret_bps: -5 }, // skipped by 120s cooldown
    { bar_ts: '2026-11-16T10:01:00+07:00', bar_ts_ms: t0 + 60_000, symbol: 'DIG', lhs: 30, ret_bps: -68 },
  ];

  const snaps = [
    { ts: '2026-11-16T10:01:05+07:00', ts_ms: t0 + 65_000, symbol: 'DIG', spread_bps: 41.2, obi: -0.82 },
    { ts: '2026-11-16T10:01:10+07:00', ts_ms: t0 + 70_000, symbol: 'HPG', spread_bps: 14.0, obi: 0.25 },
  ];

  const out = evaluateCustomAlertRules({
    rules,
    snaps,
    bars,
    cooldownMs: 120_000,
  });

  assert.equal(out.length, 3);
  const lhsViol = out.find((v) => v.ruleId === 'r-lhs');
  const volViol = out.find((v) => v.ruleId === 'r-vol');
  const spViol = out.find((v) => v.ruleId === 'r-sp');

  assert.ok(lhsViol);
  assert.equal(lhsViol.symbol, 'HPG');
  assert.equal(lhsViol.observedValue, 8.4);

  assert.ok(volViol);
  assert.equal(volViol.symbol, 'DIG');
  assert.ok(volViol.observedValue >= 68);

  assert.ok(spViol);
  assert.equal(spViol.symbol, 'DIG');
  assert.equal(spViol.priority, 'P2');
});
