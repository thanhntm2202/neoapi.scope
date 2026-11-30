import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { REPO_ROOT } from '../src/server/store.js';

export const ALLOWED_WATCHLIST_SYMBOLS = [
  'HPG',
  'VCB',
  'FPT',
  'SSI',
  'PDR',
  'DIG',
  'NLG',
  'HCM',
] as const;

export const ALLOWED_ALERT_TYPES = [
  'SPREAD_WIDEN',
  'DEPTH_EVAPORATION',
  'OBI_EXTREME',
  'TRADE_BURST',
  'FOREIGN_BURST',
  'ROOM_EXHAUSTION',
  'CUSTOM_RULE',
] as const;

export const ALERT_TYPE_LABELS: Record<string, string> = {
  SPREAD_WIDEN: 'Giãn chênh lệch giá mua/bán (Spread)',
  DEPTH_EVAPORATION: 'Hụt độ sâu sổ lệnh hiển thị',
  OBI_EXTREME: 'Mất cân bằng sổ lệnh (OBI cực trị)',
  TRADE_BURST: 'Bùng nổ khối lượng khớp lệnh',
  FOREIGN_BURST: 'Đột biến dòng vốn ngoại',
  ROOM_EXHAUSTION: 'Tốc độ cạn Room sở hữu ngoại',
  CUSTOM_RULE: 'Vi phạm Quy tắc cảnh báo tùy chỉnh',
};

export type EmailAlertPriority = 'P1' | 'P2' | 'P3';
export type EmailActiveWindow = 'ALWAYS' | 'HOSE_HOURS';

export interface EmailAlertConfig {
  enabled: boolean;
  recipientEmail: string;
  recipientEmails: string[];
  watchedSymbols: string[];
  minPriority: EmailAlertPriority;
  alertTypes: string[];
  includeCustomAlerts: boolean;
  cooldownMinutes: number;
  maxEmailsPerDay: number;
  activeWindow: EmailActiveWindow;
  customSubjectPrefix: string;
  updatedAtVn: string | null;
}

export interface SmtpReadiness {
  configured: boolean;
  host: string | null;
  port: number | null;
  secure: boolean;
  fromHint: string | null;
  userHint: string | null;
  missingVars: string[];
}

export interface EmailDispatchRecord {
  id: string;
  tsVn: string;
  tsMs: number;
  recipientEmail: string;
  recipientEmails?: string[];
  symbol: string;
  alertType: string;
  priority: EmailAlertPriority;
  subject: string;
  previewText: string;
  status: 'SENT' | 'LOGGED_NO_SMTP' | 'FAILED';
  detail: string;
  observed?: number | null;
  median?: number | null;
  z?: number | null;
  isTest?: boolean;
}

export interface EmailAlertStats {
  totalLogs: number;
  sentToday: number;
  loggedPreviewToday: number;
  failedToday: number;
  dispatchedToday: number;
  suppressedByCooldown: number;
  suppressedByQuotaOrWindow: number;
}

export interface AlertNotificationCandidate {
  symbol: string;
  type: string;
  priority: EmailAlertPriority;
  ts: string;
  ts_ms: number;
  message: string;
  observed?: number | null;
  median?: number | null;
  z?: number | null;
  session_date?: string;
}

export interface StructuredEmailPreview {
  brandLabel: string;
  headline: string;
  symbol: string;
  alertType: string;
  alertTypeLabel: string;
  priority: EmailAlertPriority;
  priorityLabel: string;
  timeVn: string;
  sessionDate: string | null;
  observedFormatted: string;
  medianFormatted: string;
  zFormatted: string;
  message: string;
  disclaimer: string;
}

export interface EmailPreviewResult {
  subject: string;
  text: string;
  html: string;
  structured: StructuredEmailPreview;
}

const PRIORITY_RANK: Record<EmailAlertPriority, number> = {
  P1: 0,
  P2: 1,
  P3: 2,
};

const PRIORITY_LABELS: Record<EmailAlertPriority, string> = {
  P1: 'P1 · Rất hiếm (≥99.9%)',
  P2: 'P2 · Hiếm (≥99.5%)',
  P3: 'P3 · Bất thường (≥99%)',
};

const EMAIL_REGEX = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const MAX_LOGS = 50;
const MAX_RECIPIENTS = 5;
const CONFIG_FILENAME = 'alerts_email_config.json';
const LOG_FILENAME = 'alerts_email_log.json';

function formatVnTimestamp(nowMs = Date.now()): string {
  return (
    new Date(nowMs + 7 * 3600 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19) + ' (UTC+7)'
  );
}

function getVnDateKey(nowMs = Date.now()): string {
  return new Date(nowMs + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

export function isWithinHoseTradingWindow(nowMs = Date.now()): boolean {
  const vnDate = new Date(nowMs + 7 * 3600 * 1000);
  const day = vnDate.getUTCDay(); // 0 = Sun, 6 = Sat
  if (day === 0 || day === 6) return false;
  const minutes = vnDate.getUTCHours() * 60 + vnDate.getUTCMinutes();
  return minutes >= 9 * 60 && minutes <= 15 * 60;
}

export function defaultEmailAlertConfig(): EmailAlertConfig {
  return {
    enabled: false,
    recipientEmail: '',
    recipientEmails: [],
    watchedSymbols: [...ALLOWED_WATCHLIST_SYMBOLS],
    minPriority: 'P2',
    alertTypes: [...ALLOWED_ALERT_TYPES],
    includeCustomAlerts: true,
    cooldownMinutes: 15,
    maxEmailsPerDay: 30,
    activeWindow: 'ALWAYS',
    customSubjectPrefix: '[NeoScope]',
    updatedAtVn: null,
  };
}

export function validateEmailAddress(raw: string): { valid: boolean; email: string; error?: string } {
  const cleaned = String(raw || '').trim();
  if (!cleaned) {
    return { valid: false, email: '', error: 'Vui lòng nhập địa chỉ email người nhận.' };
  }
  if (cleaned.length > 254 || /[\r\n\0,;]/.test(cleaned)) {
    return { valid: false, email: '', error: 'Địa chỉ email chứa ký tự không hợp lệ.' };
  }
  if (!EMAIL_REGEX.test(cleaned)) {
    return { valid: false, email: '', error: 'Định dạng email không hợp lệ (ví dụ: ten@domain.com).' };
  }
  return { valid: true, email: cleaned };
}

export function parseRecipientEmails(rawInput: string | string[] | undefined): string[] {
  const tokens: string[] = Array.isArray(rawInput)
    ? rawInput.map((v) => String(v || '').trim()).filter(Boolean)
    : String(rawInput || '')
        .split(/[\s,;]+/)
        .map((v) => v.trim())
        .filter(Boolean);

  const seen = new Set<string>();
  const validEmails: string[] = [];
  for (const token of tokens) {
    const check = validateEmailAddress(token);
    if (!check.valid) {
      throw new Error(`Email "${token}" không hợp lệ: ${check.error || 'Sai định dạng.'}`);
    }
    const lower = check.email.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      validEmails.push(check.email);
    }
    if (validEmails.length > MAX_RECIPIENTS) {
      throw new Error(`Tối đa ${MAX_RECIPIENTS} địa chỉ email người nhận cho mỗi cấu hình.`);
    }
  }
  return validEmails;
}

export function stripHeaderCrlf(value: string): string {
  return String(value || '').replace(/[\r\n\0]+/g, ' ').trim();
}

export function sanitizeSubjectPrefix(raw: string | undefined): string {
  const cleaned = stripHeaderCrlf(String(raw || ''))
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, 24);
  return cleaned || '[NeoScope]';
}

export function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeEmailAlertConfig(
  input: Partial<EmailAlertConfig> & { recipientEmails?: string[] | string },
): EmailAlertConfig {
  const enabled = Boolean(input.enabled);
  const hasRecipientArray = Array.isArray(input.recipientEmails) || typeof input.recipientEmails === 'string';
  const recipientEmails = hasRecipientArray
    ? parseRecipientEmails(input.recipientEmails)
    : parseRecipientEmails(input.recipientEmail || '');

  if (enabled && recipientEmails.length === 0) {
    throw new Error('Cần nhập ít nhất 1 địa chỉ email người nhận khi bật tự động gửi cảnh báo.');
  }
  const recipientEmail = recipientEmails[0] || '';

  const symAllow = new Set<string>(ALLOWED_WATCHLIST_SYMBOLS);
  const watchedSymbols = Array.isArray(input.watchedSymbols)
    ? Array.from(
        new Set(
          input.watchedSymbols.map((s) => String(s).trim().toUpperCase()).filter((s) => symAllow.has(s)),
        ),
      )
    : [...ALLOWED_WATCHLIST_SYMBOLS];

  if (enabled && watchedSymbols.length === 0) {
    throw new Error('Cần chọn ít nhất 1 mã cổ phiếu theo dõi để nhận thông báo email.');
  }

  const rawPrio = String(input.minPriority || 'P2').toUpperCase();
  const minPriority: EmailAlertPriority =
    rawPrio === 'P1' || rawPrio === 'P2' || rawPrio === 'P3' ? rawPrio : 'P2';

  const typeAllow = new Set<string>(ALLOWED_ALERT_TYPES);
  const alertTypes = Array.isArray(input.alertTypes)
    ? Array.from(
        new Set(input.alertTypes.map((t) => String(t).trim().toUpperCase()).filter((t) => typeAllow.has(t))),
      )
    : [...ALLOWED_ALERT_TYPES];

  if (enabled && alertTypes.length === 0) {
    throw new Error('Cần chọn ít nhất 1 loại cảnh báo bất thường.');
  }

  const rawCooldown = Number(input.cooldownMinutes ?? 15);
  const cooldownMinutes = Number.isFinite(rawCooldown)
    ? Math.max(1, Math.min(1440, Math.round(rawCooldown)))
    : 15;

  const rawDaily = Number(input.maxEmailsPerDay ?? 30);
  const maxEmailsPerDay = Number.isFinite(rawDaily)
    ? Math.max(1, Math.min(200, Math.round(rawDaily)))
    : 30;

  const activeWindow: EmailActiveWindow =
    String(input.activeWindow || 'ALWAYS').toUpperCase() === 'HOSE_HOURS' ? 'HOSE_HOURS' : 'ALWAYS';

  return {
    enabled,
    recipientEmail,
    recipientEmails,
    watchedSymbols,
    minPriority,
    alertTypes,
    includeCustomAlerts: input.includeCustomAlerts !== false,
    cooldownMinutes,
    maxEmailsPerDay,
    activeWindow,
    customSubjectPrefix: sanitizeSubjectPrefix(input.customSubjectPrefix),
    updatedAtVn: formatVnTimestamp(),
  };
}

export function shouldDispatchEmailAlert(
  config: EmailAlertConfig,
  alert: AlertNotificationCandidate,
  lastSentByKey: Map<string, number>,
  nowMs = Date.now(),
  options?: { sentTodayCount?: number },
): { dispatch: boolean; reason: string; cooldownKey: string; suppressedBy?: 'COOLDOWN' | 'QUOTA' | 'WINDOW' } {
  const sym = String(alert.symbol || '').toUpperCase();
  const type = String(alert.type || '').toUpperCase();
  const cooldownKey = `${sym}::${type}`;

  if (!config.enabled) {
    return { dispatch: false, reason: 'Thông báo email đang tắt.', cooldownKey };
  }
  const recipients =
    Array.isArray(config.recipientEmails) && config.recipientEmails.length
      ? config.recipientEmails
      : config.recipientEmail
        ? [config.recipientEmail]
        : [];
  if (recipients.length === 0 || recipients.some((r) => !validateEmailAddress(r).valid)) {
    return { dispatch: false, reason: 'Email người nhận chưa hợp lệ.', cooldownKey };
  }
  if (!config.watchedSymbols.includes(sym)) {
    return { dispatch: false, reason: `Mã ${sym} không nằm trong danh sách theo dõi email.`, cooldownKey };
  }
  if (type === 'CUSTOM_RULE') {
    if (!config.includeCustomAlerts && !config.alertTypes.includes('CUSTOM_RULE')) {
      return { dispatch: false, reason: 'Cảnh báo quy tắc tùy chỉnh đang tắt gửi email.', cooldownKey };
    }
  } else if (!config.alertTypes.includes(type)) {
    return { dispatch: false, reason: `Loại ${type} chưa được chọn gửi email.`, cooldownKey };
  }

  const prio: EmailAlertPriority =
    alert.priority === 'P1' || alert.priority === 'P2' || alert.priority === 'P3' ? alert.priority : 'P3';
  if (PRIORITY_RANK[prio] > PRIORITY_RANK[config.minPriority]) {
    return {
      dispatch: false,
      reason: `Mức ${prio} thấp hơn ngưỡng tối thiểu ${config.minPriority}.`,
      cooldownKey,
    };
  }

  if (config.activeWindow === 'HOSE_HOURS' && !isWithinHoseTradingWindow(nowMs)) {
    return {
      dispatch: false,
      reason: 'Ngoài khung giờ giao dịch HOSE (09:00–15:00 UTC+7).',
      cooldownKey,
      suppressedBy: 'WINDOW',
    };
  }

  const sentToday = Number(options?.sentTodayCount || 0);
  const dailyCap = Number(config.maxEmailsPerDay || 30);
  if (sentToday >= dailyCap) {
    return {
      dispatch: false,
      reason: `Đã đạt giới hạn tối đa ${dailyCap} email/ngày.`,
      cooldownKey,
      suppressedBy: 'QUOTA',
    };
  }

  const lastSent = lastSentByKey.get(cooldownKey) || 0;
  const cooldownMs = config.cooldownMinutes * 60 * 1000;
  if (lastSent > 0 && nowMs - lastSent < cooldownMs) {
    return {
      dispatch: false,
      reason: `Đang trong thời gian nghỉ cooldown ${config.cooldownMinutes} phút cho ${sym} (${type}).`,
      cooldownKey,
      suppressedBy: 'COOLDOWN',
    };
  }

  return { dispatch: true, reason: 'Đạt đủ điều kiện gửi cảnh báo email.', cooldownKey };
}

export function buildAlertEmailPreview(
  alert: AlertNotificationCandidate,
  options?: { subjectPrefix?: string; isTest?: boolean },
): EmailPreviewResult {
  const sym = stripHeaderCrlf(alert.symbol || 'N/A').toUpperCase();
  const type = stripHeaderCrlf(alert.type || 'ALERT').toUpperCase();
  const prio: EmailAlertPriority =
    alert.priority === 'P1' || alert.priority === 'P2' || alert.priority === 'P3' ? alert.priority : 'P2';
  const timeVn = stripHeaderCrlf(alert.ts || formatVnTimestamp(alert.ts_ms || Date.now()));
  const msg = String(alert.message || 'Phát hiện bất thường thanh khoản trên sổ lệnh.');
  const prefix = sanitizeSubjectPrefix(options?.subjectPrefix);
  const alertTypeLabel = ALERT_TYPE_LABELS[type] || type;
  const priorityLabel = PRIORITY_LABELS[prio];

  const baseSubject = stripHeaderCrlf(`${prefix} [${prio}] Cảnh báo ${sym} · ${type}`);
  const subject = options?.isTest ? `[TEST] ${baseSubject}` : baseSubject;

  const observedFormatted =
    alert.observed != null && Number.isFinite(alert.observed) ? Number(alert.observed).toFixed(3) : '—';
  const medianFormatted =
    alert.median != null && Number.isFinite(alert.median) ? Number(alert.median).toFixed(3) : '—';
  const zFormatted =
    alert.z != null && Number.isFinite(alert.z) ? `${Number(alert.z) >= 0 ? '+' : ''}${Number(alert.z).toFixed(2)}` : '—';

  const disclaimer =
    'Thông báo phục vụ nghiên cứu định lượng vi cấu trúc thị trường trên NeoScope (chỉ đọc) — không phải khuyến nghị mua/bán chứng khoán.';

  const detailLines = [
    `Mã cổ phiếu: ${sym}`,
    `Mức độ ưu tiên: ${priorityLabel}`,
    `Loại bất thường: ${alertTypeLabel} (${type})`,
    `Thời điểm (UTC+7): ${timeVn}`,
    alert.session_date ? `Phiên: ${alert.session_date}` : null,
    `Giá trị quan sát: ${observedFormatted}`,
    `Ngưỡng nền tham chiếu: ${medianFormatted}`,
    `Độ lệch Z_MAD: ${zFormatted}`,
    `Diễn giải: ${msg}`,
  ].filter(Boolean) as string[];

  const text = [
    'NEOSCOPE · CẢNH BÁO VI CẤU TRÚC THỊ TRƯỜNG (CHỈ ĐỌC)',
    '------------------------------------------------------------',
    ...detailLines,
    '',
    `Lưu ý: ${disclaimer}`,
  ].join('\n');

  const prioBg = prio === 'P1' ? '#4c1d24' : prio === 'P2' ? '#422006' : '#082f49';
  const prioColor = prio === 'P1' ? '#fda4af' : prio === 'P2' ? '#fcd34d' : '#7dd3fc';
  const prioBorder = prio === 'P1' ? '#f43f5e' : prio === 'P2' ? '#f59e0b' : '#38bdf8';

  const html = `
<!DOCTYPE html>
<html lang="vi">
<body style="margin:0;padding:24px;background:#020617;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:640px;margin:0 auto;background:#0f172a;border:1px solid #1e293b;border-radius:10px;overflow:hidden;">
    <tr>
      <td style="padding:18px 22px;background:#0b1220;border-bottom:1px solid #1e293b;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#38bdf8;">NEOSCOPE · MARKET MICROSTRUCTURE ALERT</td>
            <td align="right">
              <span style="display:inline-block;padding:3px 10px;border-radius:4px;font-size:11px;font-weight:700;background:${prioBg};color:${prioColor};border:1px solid ${prioBorder};">${escapeHtml(prio)}</span>
            </td>
          </tr>
        </table>
        <h1 style="margin:10px 0 4px;font-size:19px;line-height:1.35;color:#f8fafc;">${escapeHtml(sym)} · ${escapeHtml(alertTypeLabel)}</h1>
        <div style="font-size:12px;color:#94a3b8;">Thời điểm phát hiện: ${escapeHtml(timeVn)}${alert.session_date ? ` · Phiên ${escapeHtml(alert.session_date)}` : ''}</div>
      </td>
    </tr>
    <tr>
      <td style="padding:18px 22px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:8px 0;margin:0 -8px 16px;">
          <tr>
            <td width="33%" style="background:#020617;border:1px solid #1e293b;border-radius:6px;padding:10px 12px;">
              <div style="font-size:11px;color:#94a3b8;">Giá trị quan sát</div>
              <div style="margin-top:4px;font-size:16px;font-weight:700;color:#f8fafc;font-family:monospace;">${escapeHtml(observedFormatted)}</div>
            </td>
            <td width="33%" style="background:#020617;border:1px solid #1e293b;border-radius:6px;padding:10px 12px;">
              <div style="font-size:11px;color:#94a3b8;">Nền tham chiếu</div>
              <div style="margin-top:4px;font-size:16px;font-weight:700;color:#cbd5e1;font-family:monospace;">${escapeHtml(medianFormatted)}</div>
            </td>
            <td width="33%" style="background:#020617;border:1px solid #1e293b;border-radius:6px;padding:10px 12px;">
              <div style="font-size:11px;color:#94a3b8;">Độ lệch Z_MAD</div>
              <div style="margin-top:4px;font-size:16px;font-weight:700;color:#38bdf8;font-family:monospace;">${escapeHtml(zFormatted)}</div>
            </td>
          </tr>
        </table>
        <div style="background:#111c33;border:1px solid #1e3a5f;border-radius:6px;padding:12px 14px;margin-bottom:14px;">
          <div style="font-size:11px;font-weight:700;color:#7dd3fc;margin-bottom:4px;">DIỄN GIẢI ĐỊNH LƯỢNG</div>
          <div style="font-size:13.5px;line-height:1.55;color:#e2e8f0;">${escapeHtml(msg)}</div>
        </div>
        <table role="presentation" width="100%" cellpadding="6" cellspacing="0" style="font-size:12.5px;border-top:1px solid #1e293b;">
          <tr>
            <td style="color:#94a3b8;width:36%;">Mã chứng khoán</td>
            <td style="color:#f8fafc;font-weight:700;">${escapeHtml(sym)}</td>
          </tr>
          <tr>
            <td style="color:#94a3b8;">Phân loại sự kiện</td>
            <td style="color:#e2e8f0;">${escapeHtml(type)}</td>
          </tr>
          <tr>
            <td style="color:#94a3b8;">Mức độ hiếm thống kê</td>
            <td style="color:#e2e8f0;">${escapeHtml(priorityLabel)}</td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:12px 22px;background:#0b1220;border-top:1px solid #1e293b;font-size:11.5px;line-height:1.5;color:#94a3b8;">
        ${escapeHtml(disclaimer)}
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  return {
    subject,
    text,
    html,
    structured: {
      brandLabel: 'NEOSCOPE · CẢNH BÁO VI CẤU TRÚC THỊ TRƯỜNG',
      headline: `${sym} · ${alertTypeLabel}`,
      symbol: sym,
      alertType: type,
      alertTypeLabel,
      priority: prio,
      priorityLabel,
      timeVn,
      sessionDate: alert.session_date || null,
      observedFormatted,
      medianFormatted,
      zFormatted,
      message: msg,
      disclaimer,
    },
  };
}

export function formatAlertEmailContent(
  alert: AlertNotificationCandidate,
  options?: { subjectPrefix?: string; isTest?: boolean },
): {
  subject: string;
  text: string;
  html: string;
} {
  const { subject, text, html } = buildAlertEmailPreview(alert, options);
  return { subject, text, html };
}

function maskEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const local = parts[0];
  const visible = local.length <= 2 ? local[0] || '*' : `${local.slice(0, 2)}***`;
  return `${visible}@${parts[1]}`;
}

export function inspectSmtpReadiness(): SmtpReadiness {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const from = (process.env.SMTP_FROM || user).trim();
  const rawPort = Number.parseInt((process.env.SMTP_PORT || '587').trim(), 10);
  const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 587;
  const secure = String(process.env.SMTP_SECURE || (port === 465 ? 'true' : 'false')).toLowerCase() === 'true';

  const missingVars: string[] = [];
  if (!host) missingVars.push('SMTP_HOST');
  if (!user) missingVars.push('SMTP_USER');
  if (!pass) missingVars.push('SMTP_PASS');

  const configured = missingVars.length === 0;
  return {
    configured,
    host: host || null,
    port: host ? port : null,
    secure,
    fromHint: from ? maskEmail(from) : null,
    userHint: user ? maskEmail(user) : null,
    missingVars,
  };
}

function resolveSafeDataFile(dataDir: string, filename: typeof CONFIG_FILENAME | typeof LOG_FILENAME): string {
  const baseDir = path.resolve(dataDir);
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid email alert storage path.');
  }
  return resolved;
}

function atomicWriteJson(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function buildSampleAlertCandidate(params?: {
  symbol?: string;
  alertType?: string;
  priority?: EmailAlertPriority;
}): AlertNotificationCandidate {
  const symRaw = String(params?.symbol || 'HPG').toUpperCase();
  const sym = (ALLOWED_WATCHLIST_SYMBOLS as readonly string[]).includes(symRaw) ? symRaw : 'HPG';
  const typeRaw = String(params?.alertType || 'SPREAD_WIDEN').toUpperCase();
  const type = (ALLOWED_ALERT_TYPES as readonly string[]).includes(typeRaw) ? typeRaw : 'SPREAD_WIDEN';
  const prioRaw = String(params?.priority || 'P1').toUpperCase();
  const prio: EmailAlertPriority =
    prioRaw === 'P1' || prioRaw === 'P2' || prioRaw === 'P3' ? prioRaw : 'P1';
  const nowMs = Date.now();

  const samples: Record<string, { observed: number; median: number; z: number; message: string }> = {
    SPREAD_WIDEN: {
      observed: 34.5,
      median: 12.1,
      z: 4.18,
      message: `Spread chào mua/bán của ${sym} giãn lên 34.5 bps (gấp 2.85× nền tham chiếu 12.1 bps trong khung 15 phút).`,
    },
    DEPTH_EVAPORATION: {
      observed: 185.0,
      median: 840.0,
      z: -3.64,
      message: `Độ sâu 3 bước giá hiển thị của ${sym} sụt giảm còn 185 triệu VND so với nền trung vị 840 triệu VND.`,
    },
    OBI_EXTREME: {
      observed: -0.78,
      median: -0.05,
      z: -3.42,
      message: `Mất cân bằng sổ lệnh ${sym} nghiêng mạnh về phía bán (OBI = -0.780) duy trì tối thiểu 3 nhịp liên tiếp.`,
    },
    TRADE_BURST: {
      observed: 412000,
      median: 68500,
      z: 5.02,
      message: `Khối lượng khớp lệnh nội phút của ${sym} tăng đột biến 6.0× mức nền trung vị khung giờ.`,
    },
    FOREIGN_BURST: {
      observed: -28.4,
      median: -2.1,
      z: -3.95,
      message: `Khối ngoại bán ròng đột biến -28.4 tỷ VND trên ${sym} vượt ngưỡng đuôi thống kê 99.5%.`,
    },
    ROOM_EXHAUSTION: {
      observed: 1.4,
      median: 8.6,
      z: 3.81,
      message: `Tốc độ cạn Room sở hữu nước ngoài của ${sym} tăng tốc mạnh; tỷ lệ room còn lại giảm về 1.4% (vượt cảnh báo MA10).`,
    },
    CUSTOM_RULE: {
      observed: 41.2,
      median: 25.0,
      z: 3.12,
      message: `Quy tắc tùy chỉnh "Cảnh báo Spread & LHS mỏng": giá trị quan sát 41.2 vượt ngưỡng cấu hình 25.0.`,
    },
  };

  const sample = samples[type] || samples.SPREAD_WIDEN;
  return {
    symbol: sym,
    type,
    priority: prio,
    ts: formatVnTimestamp(nowMs),
    ts_ms: nowMs,
    observed: sample.observed,
    median: sample.median,
    z: sample.z,
    session_date: getVnDateKey(nowMs),
    message: sample.message,
  };
}

export class EmailAlertService {
  private readonly dataDir: string;
  private config: EmailAlertConfig;
  private logs: EmailDispatchRecord[] = [];
  private readonly lastSentByKey = new Map<string, number>();
  private suppressedByCooldown = 0;
  private suppressedByQuotaOrWindow = 0;

  constructor(dataDir = path.join(REPO_ROOT, 'data')) {
    this.dataDir = dataDir;
    this.config = this.loadConfigFromDisk();
    this.logs = this.loadLogsFromDisk();
  }

  private loadConfigFromDisk(): EmailAlertConfig {
    try {
      const p = resolveSafeDataFile(this.dataDir, CONFIG_FILENAME);
      if (!fs.existsSync(p)) return defaultEmailAlertConfig();
      const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
      const base = defaultEmailAlertConfig();
      const recipientEmails = Array.isArray(raw?.recipientEmails)
        ? raw.recipientEmails
        : raw?.recipientEmail
          ? [raw.recipientEmail]
          : [];
      return sanitizeEmailAlertConfig({
        ...base,
        ...raw,
        recipientEmails,
        enabled: Boolean(raw?.enabled && recipientEmails.length > 0),
      });
    } catch {
      return defaultEmailAlertConfig();
    }
  }

  private loadLogsFromDisk(): EmailDispatchRecord[] {
    try {
      const p = resolveSafeDataFile(this.dataDir, LOG_FILENAME);
      if (!fs.existsSync(p)) return [];
      const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
      return Array.isArray(raw) ? raw.slice(0, MAX_LOGS) : [];
    } catch {
      return [];
    }
  }

  private saveConfig(): void {
    const p = resolveSafeDataFile(this.dataDir, CONFIG_FILENAME);
    atomicWriteJson(p, this.config);
  }

  private appendLog(record: EmailDispatchRecord): void {
    this.logs = [record, ...this.logs].slice(0, MAX_LOGS);
    const p = resolveSafeDataFile(this.dataDir, LOG_FILENAME);
    atomicWriteJson(p, this.logs);
  }

  private computeStats(nowMs = Date.now()): EmailAlertStats {
    const todayKey = getVnDateKey(nowMs);
    let sentToday = 0;
    let loggedPreviewToday = 0;
    let failedToday = 0;
    for (const log of this.logs) {
      if (getVnDateKey(log.tsMs) !== todayKey) continue;
      if (log.status === 'SENT') sentToday += 1;
      else if (log.status === 'LOGGED_NO_SMTP') loggedPreviewToday += 1;
      else failedToday += 1;
    }
    return {
      totalLogs: this.logs.length,
      sentToday,
      loggedPreviewToday,
      failedToday,
      dispatchedToday: sentToday + loggedPreviewToday,
      suppressedByCooldown: this.suppressedByCooldown,
      suppressedByQuotaOrWindow: this.suppressedByQuotaOrWindow,
    };
  }

  getState(): {
    config: EmailAlertConfig;
    smtp: SmtpReadiness;
    recentLogs: EmailDispatchRecord[];
    stats: EmailAlertStats;
  } {
    return {
      config: { ...this.config, recipientEmails: [...this.config.recipientEmails] },
      smtp: inspectSmtpReadiness(),
      recentLogs: [...this.logs],
      stats: this.computeStats(),
    };
  }

  updateConfig(input: Partial<EmailAlertConfig> & { recipientEmails?: string[] | string }): {
    config: EmailAlertConfig;
    smtp: SmtpReadiness;
    recentLogs: EmailDispatchRecord[];
    stats: EmailAlertStats;
  } {
    const sanitized = sanitizeEmailAlertConfig(input);
    this.config = sanitized;
    this.saveConfig();
    return this.getState();
  }

  clearLogs(): {
    config: EmailAlertConfig;
    smtp: SmtpReadiness;
    recentLogs: EmailDispatchRecord[];
    stats: EmailAlertStats;
  } {
    this.logs = [];
    const p = resolveSafeDataFile(this.dataDir, LOG_FILENAME);
    atomicWriteJson(p, []);
    return this.getState();
  }

  getPreview(params?: { symbol?: string; alertType?: string; priority?: EmailAlertPriority }): EmailPreviewResult {
    const candidate = buildSampleAlertCandidate(params);
    return buildAlertEmailPreview(candidate, {
      subjectPrefix: this.config.customSubjectPrefix,
      isTest: false,
    });
  }

  async verifySmtpConnection(): Promise<{
    ok: boolean;
    configured: boolean;
    latencyMs: number | null;
    message: string;
    smtp: SmtpReadiness;
  }> {
    const smtp = inspectSmtpReadiness();
    if (!smtp.configured) {
      return {
        ok: false,
        configured: false,
        latencyMs: null,
        message: `Chưa đủ cấu hình SMTP trong .env (thiếu: ${smtp.missingVars.join(', ')}).`,
        smtp,
      };
    }

    const host = (process.env.SMTP_HOST || '').trim();
    const user = (process.env.SMTP_USER || '').trim();
    const pass = (process.env.SMTP_PASS || '').trim();
    const port = smtp.port ?? 587;
    const t0 = Date.now();
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: smtp.secure,
      auth: { user, pass },
      connectionTimeout: 8_000,
      greetingTimeout: 8_000,
      socketTimeout: 8_000,
    });

    try {
      await transporter.verify();
      return {
        ok: true,
        configured: true,
        latencyMs: Date.now() - t0,
        message: `Kết nối bắt tay SMTP thành công tới ${smtp.host}:${port}.`,
        smtp,
      };
    } catch (err: any) {
      return {
        ok: false,
        configured: true,
        latencyMs: Date.now() - t0,
        message: `Không thể xác thực SMTP (${smtp.host}:${port}): ${err?.message || 'Unknown error'}`,
        smtp,
      };
    } finally {
      transporter.close();
    }
  }

  private async deliverViaSmtpOrPreview(
    recipients: string[],
    alert: AlertNotificationCandidate,
    isTest = false,
  ): Promise<EmailDispatchRecord> {
    const nowMs = Date.now();
    const { subject, text, html } = buildAlertEmailPreview(alert, {
      subjectPrefix: this.config.customSubjectPrefix,
      isTest,
    });
    const smtp = inspectSmtpReadiness();
    const id = `mail_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
    const tsVn = formatVnTimestamp(nowMs);
    const primaryRecipient = recipients[0] || '';
    const recipientSummary = recipients.join(', ');

    if (!smtp.configured) {
      const record: EmailDispatchRecord = {
        id,
        tsVn,
        tsMs: nowMs,
        recipientEmail: recipientSummary,
        recipientEmails: [...recipients],
        symbol: alert.symbol,
        alertType: alert.type,
        priority: alert.priority,
        subject,
        previewText: alert.message,
        status: 'LOGGED_NO_SMTP',
        detail: `Chưa cấu hình ${smtp.missingVars.join(', ')} trong .env nên hệ thống ghi nhật ký xem trước cho ${recipients.length} người nhận (${recipientSummary}).`,
        observed: alert.observed ?? null,
        median: alert.median ?? null,
        z: alert.z ?? null,
        isTest,
      };
      this.appendLog(record);
      return record;
    }

    const host = (process.env.SMTP_HOST || '').trim();
    const user = (process.env.SMTP_USER || '').trim();
    const pass = (process.env.SMTP_PASS || '').trim();
    const from = stripHeaderCrlf((process.env.SMTP_FROM || user).trim());
    const port = smtp.port ?? 587;

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: smtp.secure,
      auth: { user, pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
    });

    try {
      const info = await transporter.sendMail({
        from,
        to: recipients.join(', '),
        subject,
        text,
        html,
      });

      const record: EmailDispatchRecord = {
        id,
        tsVn,
        tsMs: nowMs,
        recipientEmail: recipientSummary || primaryRecipient,
        recipientEmails: [...recipients],
        symbol: alert.symbol,
        alertType: alert.type,
        priority: alert.priority,
        subject,
        previewText: alert.message,
        status: 'SENT',
        detail: `Đã gửi tới ${recipients.length} email qua ${smtp.host}:${port} · messageId=${info.messageId || 'ok'}.`,
        observed: alert.observed ?? null,
        median: alert.median ?? null,
        z: alert.z ?? null,
        isTest,
      };
      this.appendLog(record);
      return record;
    } catch (err: any) {
      const record: EmailDispatchRecord = {
        id,
        tsVn,
        tsMs: nowMs,
        recipientEmail: recipientSummary || primaryRecipient,
        recipientEmails: [...recipients],
        symbol: alert.symbol,
        alertType: alert.type,
        priority: alert.priority,
        subject,
        previewText: alert.message,
        status: 'FAILED',
        detail: `Lỗi gửi SMTP: ${err?.message || 'Unknown error'}`,
        observed: alert.observed ?? null,
        median: alert.median ?? null,
        z: alert.z ?? null,
        isTest,
      };
      this.appendLog(record);
      return record;
    } finally {
      transporter.close();
    }
  }

  async sendTestEmail(params: {
    recipientEmail?: string;
    recipientEmails?: string[] | string;
    symbol?: string;
    alertType?: string;
    priority?: EmailAlertPriority;
  }): Promise<{
    record: EmailDispatchRecord;
    smtp: SmtpReadiness;
    recentLogs: EmailDispatchRecord[];
    stats: EmailAlertStats;
  }> {
    const rawRecipients =
      params.recipientEmails !== undefined
        ? params.recipientEmails
        : params.recipientEmail !== undefined
          ? params.recipientEmail
          : this.config.recipientEmails.length
            ? this.config.recipientEmails
            : this.config.recipientEmail;

    const recipients = parseRecipientEmails(rawRecipients);
    if (recipients.length === 0) {
      throw new Error('Vui lòng nhập ít nhất 1 địa chỉ email hợp lệ để gửi thử.');
    }

    const candidate = buildSampleAlertCandidate({
      symbol: params.symbol || this.config.watchedSymbols[0] || 'HPG',
      alertType: params.alertType || 'SPREAD_WIDEN',
      priority: params.priority || 'P1',
    });

    const record = await this.deliverViaSmtpOrPreview(recipients, candidate, true);
    return {
      record,
      smtp: inspectSmtpReadiness(),
      recentLogs: [...this.logs],
      stats: this.computeStats(),
    };
  }

  async maybeNotifyAlert(alert: AlertNotificationCandidate): Promise<EmailDispatchRecord | null> {
    const nowMs = Date.now();
    const stats = this.computeStats(nowMs);
    const check = shouldDispatchEmailAlert(this.config, alert, this.lastSentByKey, nowMs, {
      sentTodayCount: stats.dispatchedToday,
    });
    if (!check.dispatch) {
      if (check.suppressedBy === 'COOLDOWN') this.suppressedByCooldown += 1;
      else if (check.suppressedBy === 'QUOTA' || check.suppressedBy === 'WINDOW') {
        this.suppressedByQuotaOrWindow += 1;
      }
      return null;
    }
    this.lastSentByKey.set(check.cooldownKey, nowMs);
    const recipients =
      this.config.recipientEmails.length > 0
        ? this.config.recipientEmails
        : this.config.recipientEmail
          ? [this.config.recipientEmail]
          : [];
    return await this.deliverViaSmtpOrPreview(recipients, alert, false);
  }
}
