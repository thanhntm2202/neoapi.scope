import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildAlertEmailPreview,
  defaultEmailAlertConfig,
  EmailAlertService,
  escapeHtml,
  formatAlertEmailContent,
  isWithinHoseTradingWindow,
  parseRecipientEmails,
  sanitizeEmailAlertConfig,
  shouldDispatchEmailAlert,
  validateEmailAddress,
} from './emailAlerts.ts';

test('validateEmailAddress enforces valid single address and rejects CR/LF or commas', () => {
  assert.equal(validateEmailAddress('analyst@neoscope.vn').valid, true);
  assert.equal(validateEmailAddress('').valid, false);
  assert.equal(validateEmailAddress('bad\r\nBcc:evil@x.com').valid, false);
  assert.equal(validateEmailAddress('a@b.com,c@d.com').valid, false);
  assert.equal(validateEmailAddress('not-an-email').valid, false);
});

test('parseRecipientEmails supports multiple deduplicated emails and rejects invalid or >5 entries', () => {
  assert.deepEqual(
    parseRecipientEmails('a@neoscope.vn, b@neoscope.vn; A@neoscope.vn'),
    ['a@neoscope.vn', 'b@neoscope.vn'],
  );
  assert.throws(() => parseRecipientEmails('ok@a.com, bad-email'));
  assert.throws(() =>
    parseRecipientEmails(['1@a.com', '2@a.com', '3@a.com', '4@a.com', '5@a.com', '6@a.com']),
  );
});

test('sanitizeEmailAlertConfig filters allowlisted symbols/types, clamps quotas, and sanitizes prefix', () => {
  const cfg = sanitizeEmailAlertConfig({
    enabled: true,
    recipientEmails: [' researcher@example.com ', 'risk@example.com'],
    watchedSymbols: ['hpg', 'UNKNOWN', 'vcb'],
    minPriority: 'P2',
    alertTypes: ['SPREAD_WIDEN', 'BAD_TYPE'],
    cooldownMinutes: 99999,
    maxEmailsPerDay: 999,
    activeWindow: 'HOSE_HOURS',
    customSubjectPrefix: '[Desk\r\n<script>]',
  });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.recipientEmail, 'researcher@example.com');
  assert.deepEqual(cfg.recipientEmails, ['researcher@example.com', 'risk@example.com']);
  assert.deepEqual(cfg.watchedSymbols, ['HPG', 'VCB']);
  assert.deepEqual(cfg.alertTypes, ['SPREAD_WIDEN']);
  assert.equal(cfg.cooldownMinutes, 1440);
  assert.equal(cfg.maxEmailsPerDay, 200);
  assert.equal(cfg.activeWindow, 'HOSE_HOURS');
  assert.equal(cfg.customSubjectPrefix.includes('\n'), false);
  assert.equal(cfg.customSubjectPrefix.includes('<'), false);

  assert.throws(() =>
    sanitizeEmailAlertConfig({ enabled: true, recipientEmail: '', watchedSymbols: ['HPG'] }),
  );
});

test('isWithinHoseTradingWindow checks Mon-Fri 09:00-15:00 UTC+7 accurately', () => {
  // Monday 2026-11-30 10:00 UTC+7 -> 03:00 UTC
  const monMorningVn = Date.UTC(2026, 10, 30, 3, 0, 0);
  // Monday 2026-11-30 16:30 UTC+7 -> 09:30 UTC (after close)
  const monEveningVn = Date.UTC(2026, 10, 30, 9, 30, 0);
  // Sunday 2026-11-29 10:00 UTC+7 -> 03:00 UTC
  const sunMorningVn = Date.UTC(2026, 10, 29, 3, 0, 0);

  assert.equal(isWithinHoseTradingWindow(monMorningVn), true);
  assert.equal(isWithinHoseTradingWindow(monEveningVn), false);
  assert.equal(isWithinHoseTradingWindow(sunMorningVn), false);
});

test('shouldDispatchEmailAlert respects enabled flag, symbol filter, priority, daily quota, window, and cooldown', () => {
  const base = {
    ...defaultEmailAlertConfig(),
    enabled: true,
    recipientEmail: 'user@example.com',
    recipientEmails: ['user@example.com'],
    watchedSymbols: ['HPG', 'FPT'],
    minPriority: 'P2' as const,
    alertTypes: ['SPREAD_WIDEN', 'ROOM_EXHAUSTION'],
    cooldownMinutes: 10,
    maxEmailsPerDay: 5,
    activeWindow: 'ALWAYS' as const,
  };
  const sentMap = new Map<string, number>();
  const now = Date.UTC(2026, 10, 30, 3, 15, 0); // 10:15 UTC+7 Mon

  const p1Alert = {
    symbol: 'HPG',
    type: 'SPREAD_WIDEN',
    priority: 'P1' as const,
    ts: '2026-11-30 10:15:00',
    ts_ms: now,
    message: 'Spread giãn mạnh',
  };
  assert.equal(shouldDispatchEmailAlert(base, p1Alert, sentMap, now).dispatch, true);

  // Daily cap reached
  assert.equal(
    shouldDispatchEmailAlert(base, p1Alert, sentMap, now, { sentTodayCount: 5 }).suppressedBy,
    'QUOTA',
  );

  // Outside HOSE window when HOSE_HOURS enabled
  const eveningUtc = Date.UTC(2026, 10, 30, 10, 0, 0); // 17:00 UTC+7
  assert.equal(
    shouldDispatchEmailAlert({ ...base, activeWindow: 'HOSE_HOURS' }, p1Alert, sentMap, eveningUtc).suppressedBy,
    'WINDOW',
  );

  sentMap.set('HPG::SPREAD_WIDEN', now);
  // Within cooldown window
  assert.equal(shouldDispatchEmailAlert(base, p1Alert, sentMap, now + 60_000).suppressedBy, 'COOLDOWN');
  // After cooldown window
  assert.equal(shouldDispatchEmailAlert(base, p1Alert, sentMap, now + 11 * 60_000).dispatch, true);

  // Lower priority P3 ignored when minPriority is P2
  assert.equal(
    shouldDispatchEmailAlert(base, { ...p1Alert, symbol: 'FPT', priority: 'P3' }, sentMap, now).dispatch,
    false,
  );
  // Unwatched symbol ignored
  assert.equal(
    shouldDispatchEmailAlert(base, { ...p1Alert, symbol: 'VCB' }, sentMap, now).dispatch,
    false,
  );
});

test('formatAlertEmailContent & buildAlertEmailPreview escape HTML entities and strip header newlines', () => {
  const formatted = formatAlertEmailContent({
    symbol: 'HPG\r\nBcc:evil@test.com',
    type: 'SPREAD_WIDEN',
    priority: 'P1',
    ts: '2026-11-30 10:00:00',
    ts_ms: Date.now(),
    observed: 34.5,
    median: 12.1,
    z: 4.18,
    message: '<script>alert(1)</script> & spread spike',
  });
  assert.equal(formatted.subject.includes('\r'), false);
  assert.equal(formatted.subject.includes('\n'), false);
  assert.equal(formatted.html.includes('<script>'), false);
  assert.equal(formatted.html.includes(escapeHtml('<script>alert(1)</script>')), true);

  const preview = buildAlertEmailPreview(
    {
      symbol: 'FPT',
      type: 'ROOM_EXHAUSTION',
      priority: 'P1',
      ts: '2026-11-30 10:05:00',
      ts_ms: Date.now(),
      observed: 1.4,
      median: 8.6,
      z: 3.81,
      message: 'Room ngoại cạn nhanh',
    },
    { subjectPrefix: '[QuantDesk]' },
  );
  assert.equal(preview.subject.startsWith('[QuantDesk] [P1]'), true);
  assert.equal(preview.structured.observedFormatted, '1.400');
  assert.equal(preview.structured.zFormatted, '+3.81');
});

test('EmailAlertService persists multi-recipient config, generates previews, verifies SMTP readiness, and clears logs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neoscope-email-'));
  try {
    const svc = new EmailAlertService(tmpDir);
    const updated = svc.updateConfig({
      enabled: true,
      recipientEmails: ['trader@example.com', 'risk@example.com'],
      watchedSymbols: ['FPT'],
      minPriority: 'P2',
      alertTypes: ['SPREAD_WIDEN'],
      cooldownMinutes: 15,
      maxEmailsPerDay: 25,
    });
    assert.equal(updated.config.enabled, true);
    assert.deepEqual(updated.config.recipientEmails, ['trader@example.com', 'risk@example.com']);

    const preview = svc.getPreview({ symbol: 'FPT', alertType: 'ROOM_EXHAUSTION', priority: 'P1' });
    assert.equal(preview.structured.symbol, 'FPT');

    const verify = await svc.verifySmtpConnection();
    assert.equal(typeof verify.ok, 'boolean');

    const testRes = await svc.sendTestEmail({ symbol: 'FPT', alertType: 'SPREAD_WIDEN', priority: 'P1' });
    assert.equal(testRes.record.symbol, 'FPT');
    assert.deepEqual(testRes.record.recipientEmails, ['trader@example.com', 'risk@example.com']);
    assert.equal(['SENT', 'LOGGED_NO_SMTP'].includes(testRes.record.status), true);

    const dispatched = await svc.maybeNotifyAlert({
      symbol: 'FPT',
      type: 'SPREAD_WIDEN',
      priority: 'P1',
      ts: '2026-11-30 10:20:00',
      ts_ms: Date.now(),
      message: 'FPT spread 28 bps',
    });
    assert.ok(dispatched);
    assert.equal(dispatched?.symbol, 'FPT');

    // Second alert within cooldown is suppressed and counted
    const suppressed = await svc.maybeNotifyAlert({
      symbol: 'FPT',
      type: 'SPREAD_WIDEN',
      priority: 'P1',
      ts: '2026-11-30 10:21:00',
      ts_ms: Date.now(),
      message: 'FPT spread still high',
    });
    assert.equal(suppressed, null);
    assert.equal(svc.getState().stats.suppressedByCooldown, 1);

    // Reload from disk verifies persistence
    const reloaded = new EmailAlertService(tmpDir);
    assert.deepEqual(reloaded.getState().config.recipientEmails, ['trader@example.com', 'risk@example.com']);
    assert.equal(reloaded.getState().recentLogs.length >= 2, true);

    const cleared = reloaded.clearLogs();
    assert.equal(cleared.recentLogs.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
