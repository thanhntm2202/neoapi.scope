import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomViolationCard,
  buildStatisticalAlertCard,
  formatBucketWindow,
} from './alertCards';

test('formatBucketWindow converts 15-minute bucket index to HH:MM–HH:MM', () => {
  assert.equal(formatBucketWindow(40), '10:00–10:15');
  assert.equal(formatBucketWindow(41), '10:15–10:30');
  assert.equal(formatBucketWindow(54), '13:30–13:45');
});

test('buildStatisticalAlertCard produces 3-part Event, Evidence, Action card for OBI_EXTREME', () => {
  const card = buildStatisticalAlertCard({
    session_date: '2026-11-17',
    symbol: 'HPG',
    ts: '2026-11-17T03:08:15.000Z',
    ts_ms: 1794884895000,
    type: 'OBI_EXTREME',
    priority: 'P2',
    direction: 'high',
    signed_value: -0.85,
    mu: 0.12,
    z: 3.2,
    pct: 0.992,
    bucket: 40,
    n_train: 120,
  });

  assert.equal(card.eventText, 'OBI giảm đột biến xuống -0.85');
  assert.match(card.evidenceText, /Vượt ngưỡng p99 của khung giờ 10:00–10:15/);
  assert.match(card.evidenceText, /Z-score = 3\.20/);
  assert.equal(card.actionLabel, 'Mô phỏng khớp lệnh ngay lúc này');
});

test('buildCustomViolationCard formats LHS < 20 alert card cleanly', () => {
  const card = buildCustomViolationCard(
    {
      id: 'rule-1_PDR_123',
      ruleId: 'rule-1',
      ruleName: 'LHS < 20',
      metric: 'lhs',
      operator: 'lt',
      threshold: 20,
      observedValue: 14.3,
      deviationText: 'thấp hơn 5.7 điểm',
      symbol: 'PDR',
      ts: '2026-11-17T03:05:00.000Z',
      ts_ms: 1794884700000,
      priority: 'P1',
      sourceKind: 'BAR_1M',
    },
    '2026-11-17',
  );

  assert.match(card.eventText, /LHS sụt giảm xuống 14\.3 điểm/);
  assert.match(card.evidenceText, /Kích hoạt quy tắc "LHS < 20"/);
  assert.equal(card.actionLabel, 'Mô phỏng khớp lệnh ngay lúc này');
});
