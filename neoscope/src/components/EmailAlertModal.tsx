import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  FileText,
  History,
  Mail,
  Plus,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';

export type EmailAlertPriority = 'P1' | 'P2' | 'P3';
export type EmailActiveWindow = 'ALWAYS' | 'HOSE_HOURS';

export interface EmailAlertConfigClient {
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

export interface SmtpReadinessClient {
  configured: boolean;
  host: string | null;
  port: number | null;
  secure: boolean;
  fromHint: string | null;
  userHint: string | null;
  missingVars: string[];
}

export interface EmailDispatchRecordClient {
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

export interface EmailAlertStatsClient {
  totalLogs: number;
  sentToday: number;
  loggedPreviewToday: number;
  failedToday: number;
  dispatchedToday: number;
  suppressedByCooldown: number;
  suppressedByQuotaOrWindow: number;
}

interface StructuredPreviewClient {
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

interface EmailPreviewResponseClient {
  subject: string;
  text: string;
  structured: StructuredPreviewClient;
}

interface EmailAlertModalProps {
  open: boolean;
  onClose: () => void;
  allSymbols: string[];
  largeSymbols?: string[];
  thinSymbols?: string[];
  onSaved?: (config: EmailAlertConfigClient) => void;
}

type ModalTab = 'rules' | 'preview' | 'logs';
type LogFilter = 'ALL' | 'SENT' | 'LOGGED_NO_SMTP' | 'FAILED';

const ALERT_TYPE_OPTIONS: { id: string; label: string; hint: string }[] = [
  { id: 'SPREAD_WIDEN', label: 'Giãn chênh lệch (Spread)', hint: 'Spread mua/bán giãn bất thường vượt baseline 15p' },
  { id: 'DEPTH_EVAPORATION', label: 'Hụt độ sâu sổ lệnh', hint: 'Thanh khoản hiển thị 3 bước giá sụt giảm đột ngột' },
  { id: 'OBI_EXTREME', label: 'Mất cân bằng OBI cực trị', hint: 'Lệch mua/bán duy trì 3 nhịp liên tiếp' },
  { id: 'TRADE_BURST', label: 'Bùng nổ khối lượng khớp', hint: 'Tốc độ khớp lệnh nội phút tăng vọt bất thường' },
  { id: 'FOREIGN_BURST', label: 'Đột biến dòng vốn ngoại', hint: 'Giá trị mua/bán ròng khối ngoại lệch chuẩn mạnh' },
  { id: 'ROOM_EXHAUSTION', label: 'Tốc độ cạn Room ngoại', hint: 'Tốc độ lấp room ngoại tăng tốc so với MA10' },
  { id: 'CUSTOM_RULE', label: 'Quy tắc tùy chỉnh (Custom)', hint: 'Các điều kiện ngưỡng do người dùng tự thiết lập' },
];

const PRIORITY_OPTIONS: { id: EmailAlertPriority; label: string }[] = [
  { id: 'P1', label: 'P1 · Rất hiếm (≥ 99.9%)' },
  { id: 'P2', label: 'P2 · Hiếm+ (≥ 99.5% · Khuyên dùng)' },
  { id: 'P3', label: 'P3 · Tất cả (≥ 99%)' },
];

const SIMPLE_EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export const EmailAlertModal: React.FC<EmailAlertModalProps> = ({
  open,
  onClose,
  allSymbols,
  largeSymbols = ['HPG', 'VCB', 'FPT', 'SSI'],
  thinSymbols = ['PDR', 'DIG', 'NLG', 'HCM'],
  onSaved,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>('rules');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [verifyingSmtp, setVerifyingSmtp] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  // Config state
  const [enabled, setEnabled] = useState(false);
  const [recipientDraft, setRecipientDraft] = useState('');
  const [recipientEmails, setRecipientEmails] = useState<string[]>([]);
  const [watchedSymbols, setWatchedSymbols] = useState<string[]>(allSymbols);
  const [minPriority, setMinPriority] = useState<EmailAlertPriority>('P2');
  const [alertTypes, setAlertTypes] = useState<string[]>(ALERT_TYPE_OPTIONS.map((t) => t.id));
  const [includeCustomAlerts, setIncludeCustomAlerts] = useState(true);
  const [cooldownMinutes, setCooldownMinutes] = useState(15);
  const [maxEmailsPerDay, setMaxEmailsPerDay] = useState(30);
  const [activeWindow, setActiveWindow] = useState<EmailActiveWindow>('ALWAYS');
  const [customSubjectPrefix, setCustomSubjectPrefix] = useState('[NeoScope]');

  // Server diagnostics & logs
  const [smtp, setSmtp] = useState<SmtpReadinessClient | null>(null);
  const [smtpVerifyResult, setSmtpVerifyResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs: number | null;
  } | null>(null);
  const [recentLogs, setRecentLogs] = useState<EmailDispatchRecordClient[]>([]);
  const [stats, setStats] = useState<EmailAlertStatsClient | null>(null);
  const [logFilter, setLogFilter] = useState<LogFilter>('ALL');
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);

  // Live preview state
  const [previewSymbol, setPreviewSymbol] = useState<string>(allSymbols[0] || 'HPG');
  const [previewType, setPreviewType] = useState<string>('SPREAD_WIDEN');
  const [previewPriority, setPreviewPriority] = useState<EmailAlertPriority>('P1');
  const [previewFormat, setPreviewFormat] = useState<'html' | 'text'>('html');
  const [previewData, setPreviewData] = useState<EmailPreviewResponseClient | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const r = await fetch('/api/alerts/email-config');
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Không thể tải cấu hình email.');
      const cfg = d.config as EmailAlertConfigClient;
      setEnabled(Boolean(cfg.enabled));
      const recList = Array.isArray(cfg.recipientEmails) && cfg.recipientEmails.length
        ? cfg.recipientEmails
        : cfg.recipientEmail
          ? [cfg.recipientEmail]
          : [];
      setRecipientEmails(recList);
      setRecipientDraft('');
      setWatchedSymbols(
        Array.isArray(cfg.watchedSymbols) && cfg.watchedSymbols.length ? cfg.watchedSymbols : allSymbols,
      );
      setMinPriority(cfg.minPriority || 'P2');
      setAlertTypes(
        Array.isArray(cfg.alertTypes) && cfg.alertTypes.length
          ? cfg.alertTypes
          : ALERT_TYPE_OPTIONS.map((t) => t.id),
      );
      setIncludeCustomAlerts(cfg.includeCustomAlerts !== false);
      setCooldownMinutes(Number(cfg.cooldownMinutes || 15));
      setMaxEmailsPerDay(Number(cfg.maxEmailsPerDay || 30));
      setActiveWindow(cfg.activeWindow === 'HOSE_HOURS' ? 'HOSE_HOURS' : 'ALWAYS');
      setCustomSubjectPrefix(cfg.customSubjectPrefix || '[NeoScope]');
      setSmtp(d.smtp || null);
      const logs = Array.isArray(d.recentLogs) ? d.recentLogs : [];
      setRecentLogs(logs);
      setStats(d.stats || null);
      if (logs.length > 0) setSelectedLogId(logs[0].id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Lỗi tải cấu hình email.');
    } finally {
      setLoading(false);
    }
  }, [allSymbols]);

  useEffect(() => {
    if (!open) return;
    setStatusMsg('');
    setSmtpVerifyResult(null);
    void loadConfig();
  }, [open, loadConfig]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const loadPreview = useCallback(async () => {
    setPreviewLoading(true);
    try {
      const r = await fetch('/api/alerts/email-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: previewSymbol,
          alertType: previewType,
          priority: previewPriority,
        }),
      });
      const d = await r.json();
      if (r.ok && d.preview) {
        setPreviewData(d.preview);
      }
    } catch {
      // Ignore transient preview errors
    } finally {
      setPreviewLoading(false);
    }
  }, [previewSymbol, previewType, previewPriority]);

  useEffect(() => {
    if (!open || activeTab !== 'preview') return;
    void loadPreview();
  }, [open, activeTab, loadPreview]);

  const mergedRecipients = useMemo(() => {
    const out = [...recipientEmails];
    const draftTokens = recipientDraft
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const t of draftTokens) {
      if (!out.some((e) => e.toLowerCase() === t.toLowerCase())) {
        out.push(t);
      }
    }
    return out;
  }, [recipientEmails, recipientDraft]);

  const filteredLogs = useMemo(() => {
    if (logFilter === 'ALL') return recentLogs;
    return recentLogs.filter((l) => l.status === logFilter);
  }, [recentLogs, logFilter]);

  const selectedLog = useMemo(
    () => recentLogs.find((l) => l.id === selectedLogId) || filteredLogs[0] || null,
    [recentLogs, filteredLogs, selectedLogId],
  );

  if (!open) return null;

  const commitRecipientDraft = (): string[] | null => {
    const trimmed = recipientDraft.trim();
    if (!trimmed) return recipientEmails;
    const tokens = trimmed
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const next = [...recipientEmails];
    for (const t of tokens) {
      if (!SIMPLE_EMAIL_RE.test(t)) {
        setErrorMsg(`Địa chỉ email "${t}" chưa đúng định dạng (ví dụ: ten@domain.com).`);
        return null;
      }
      if (!next.some((e) => e.toLowerCase() === t.toLowerCase())) {
        next.push(t);
      }
      if (next.length > 5) {
        setErrorMsg('Tối đa 5 địa chỉ email người nhận cho mỗi cấu hình.');
        return null;
      }
    }
    setErrorMsg('');
    setRecipientEmails(next);
    setRecipientDraft('');
    return next;
  };

  const removeRecipient = (emailToRemove: string) => {
    setRecipientEmails((prev) => prev.filter((e) => e !== emailToRemove));
  };

  const toggleSymbol = (sym: string) => {
    setWatchedSymbols((prev) =>
      prev.includes(sym) ? prev.filter((s) => s !== sym) : [...prev, sym],
    );
  };

  const toggleAlertType = (typeId: string) => {
    setAlertTypes((prev) =>
      prev.includes(typeId) ? prev.filter((t) => t !== typeId) : [...prev, typeId],
    );
  };

  const applyPreset = (preset: 'defense_p1' | 'foreign_room' | 'vn30' | 'comprehensive') => {
    setErrorMsg('');
    if (preset === 'defense_p1') {
      setWatchedSymbols([...allSymbols]);
      setMinPriority('P1');
      setAlertTypes(ALERT_TYPE_OPTIONS.map((t) => t.id));
      setCooldownMinutes(30);
      setMaxEmailsPerDay(15);
      setIncludeCustomAlerts(true);
      setStatusMsg('Đã nạp hồ sơ "Phòng thủ P1" — chỉ gửi sự cố cực hiếm (≥99.9%).');
    } else if (preset === 'foreign_room') {
      setWatchedSymbols([...allSymbols]);
      setMinPriority('P2');
      setAlertTypes(['FOREIGN_BURST', 'ROOM_EXHAUSTION']);
      setCooldownMinutes(15);
      setMaxEmailsPerDay(30);
      setIncludeCustomAlerts(false);
      setStatusMsg('Đã nạp hồ sơ "Cạn Room ngoại" — tập trung dòng vốn & tốc độ lấp room.');
    } else if (preset === 'vn30') {
      setWatchedSymbols(allSymbols.filter((s) => largeSymbols.includes(s)));
      setMinPriority('P2');
      setAlertTypes(ALERT_TYPE_OPTIONS.map((t) => t.id));
      setCooldownMinutes(15);
      setMaxEmailsPerDay(25);
      setIncludeCustomAlerts(true);
      setStatusMsg('Đã nạp hồ sơ "Giám sát VN30 cốt lõi".');
    } else {
      setWatchedSymbols([...allSymbols]);
      setMinPriority('P2');
      setAlertTypes(ALERT_TYPE_OPTIONS.map((t) => t.id));
      setCooldownMinutes(15);
      setMaxEmailsPerDay(40);
      setIncludeCustomAlerts(true);
      setStatusMsg('Đã nạp hồ sơ "Toàn diện" cho toàn bộ danh mục theo dõi.');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const committed = commitRecipientDraft();
    if (committed === null) return;

    setSaving(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const r = await fetch('/api/alerts/email-config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          recipientEmail: committed[0] || '',
          recipientEmails: committed,
          watchedSymbols,
          minPriority,
          alertTypes,
          includeCustomAlerts,
          cooldownMinutes,
          maxEmailsPerDay,
          activeWindow,
          customSubjectPrefix,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || 'Không thể lưu cấu hình email.');
      setSmtp(d.smtp || null);
      if (Array.isArray(d.recentLogs)) setRecentLogs(d.recentLogs);
      if (d.stats) setStats(d.stats);
      const countEmails = Array.isArray(d.config?.recipientEmails) ? d.config.recipientEmails.length : committed.length;
      setStatusMsg(
        d.config?.enabled
          ? `Đã lưu: tự động gửi cảnh báo về ${countEmails} email (${d.config.recipientEmail}${countEmails > 1 ? ` +${countEmails - 1}` : ''}) cho ${d.config.watchedSymbols.length} mã.`
          : 'Đã lưu cấu hình (trạng thái đang tắt gửi tự động).',
      );
      onSaved?.(d.config);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Lỗi lưu cấu hình email.');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    const committed = commitRecipientDraft();
    if (committed === null) return;
    if (committed.length === 0) {
      setErrorMsg('Vui lòng nhập ít nhất 1 địa chỉ email để gửi thử.');
      return;
    }

    setTesting(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const testSym = previewSymbol || watchedSymbols[0] || allSymbols[0] || 'HPG';
      const r = await fetch('/api/alerts/email-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientEmails: committed,
          symbol: testSym,
          alertType: activeTab === 'preview' ? previewType : 'SPREAD_WIDEN',
          priority: activeTab === 'preview' ? previewPriority : 'P1',
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Không thể gửi email kiểm tra.');
      setSmtp(d.smtp || null);
      const logs = Array.isArray(d.recentLogs) ? d.recentLogs : recentLogs;
      setRecentLogs(logs);
      if (d.stats) setStats(d.stats);
      const rec = d.record as EmailDispatchRecordClient;
      if (rec?.id) setSelectedLogId(rec.id);
      if (rec?.status === 'SENT') {
        setStatusMsg(`Đã gửi email thử tới ${rec.recipientEmail} qua SMTP.`);
      } else if (rec?.status === 'LOGGED_NO_SMTP') {
        setStatusMsg(
          `Đã tạo & ghi nhận mẫu email cảnh báo cho ${rec.recipientEmail} (chưa cấu hình SMTP trong .env nên chưa gửi ra Internet).`,
        );
      } else {
        setErrorMsg(rec?.detail || 'Gửi thử email thất bại.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Lỗi khi gửi thử email.');
    } finally {
      setTesting(false);
    }
  };

  const handleVerifySmtp = async () => {
    setVerifyingSmtp(true);
    setSmtpVerifyResult(null);
    try {
      const r = await fetch('/api/alerts/email-verify', { method: 'POST' });
      const d = await r.json();
      setSmtp(d.smtp || smtp);
      setSmtpVerifyResult({
        ok: Boolean(d.ok),
        message: String(d.message || 'Đã kiểm tra xong.'),
        latencyMs: typeof d.latencyMs === 'number' ? d.latencyMs : null,
      });
    } catch (err: any) {
      setSmtpVerifyResult({
        ok: false,
        message: err?.message || 'Không thể gọi API kiểm tra SMTP.',
        latencyMs: null,
      });
    } finally {
      setVerifyingSmtp(false);
    }
  };

  const handleClearLogs = async () => {
    setClearingLogs(true);
    try {
      const r = await fetch('/api/alerts/email-logs', { method: 'DELETE' });
      const d = await r.json();
      if (r.ok && d.ok) {
        setRecentLogs([]);
        setSelectedLogId(null);
        if (d.stats) setStats(d.stats);
        setStatusMsg('Đã xóa toàn bộ nhật ký email trên server.');
      }
    } finally {
      setClearingLogs(false);
    }
  };

  const handleExportCsv = () => {
    const header = ['Thoi_gian_UTC7', 'Ma', 'Loai', 'Muc_do', 'Trang_thai', 'Nguoi_nhan', 'Tieu_de', 'Chi_tiet'];
    const lines = [
      header.join(','),
      ...recentLogs.map((l) =>
        [
          csvEscape(l.tsVn),
          csvEscape(l.symbol),
          csvEscape(l.alertType),
          csvEscape(l.priority),
          csvEscape(l.status),
          csvEscape(l.recipientEmail),
          csvEscape(l.subject),
          csvEscape(l.detail),
        ].join(','),
      ),
    ];
    const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'neoscope_email_alert_logs.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const prioColor = (p: EmailAlertPriority) =>
    p === 'P1' ? '#fda4af' : p === 'P2' ? '#fcd34d' : '#7dd3fc';

  return (
    <div
      className="tv-palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Trung tâm thông báo cảnh báo qua email"
      onClick={onClose}
    >
      <div
        className="glossary-modal"
        style={{ width: 'min(980px, 95vw)', maxHeight: '90vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header + Tabs */}
        <div
          className="glossary-modal-head"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10, paddingBottom: 12 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Mail size={19} color="#38bdf8" />
              <div>
                <h3 style={{ margin: 0, fontSize: 16, color: '#f1f5f9', fontWeight: 700 }}>
                  Trung tâm Thông báo Cảnh báo qua Email
                </h3>
                <div style={{ fontSize: 12, color: '#94a3b8' }}>
                  Quản lý người nhận, bộ lọc bất thường, xem trước mẫu HTML thực tế &amp; kiểm tra SMTP
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                className="mono"
                style={{
                  fontSize: 11.5,
                  color: smtp?.configured ? '#34d399' : '#fbbf24',
                }}
              >
                {smtp?.configured ? `SMTP: ${smtp.host}` : 'Chế độ xem trước cục bộ'}
              </span>
              <button
                type="button"
                className="tv-tool-btn"
                aria-label="Đóng hộp thiết lập email"
                onClick={onClose}
              >
                <X size={13} /> Đóng (Esc)
              </button>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Phân khu thiết lập email"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 6,
              paddingTop: 2,
            }}
          >
            <button
              type="button"
              role="tab"
              id="email-tab-rules"
              aria-selected={activeTab === 'rules'}
              className={`preset-btn ${activeTab === 'rules' ? 'active' : ''}`}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}
              onClick={() => setActiveTab('rules')}
            >
              <SlidersHorizontal size={13} />
              01. Quy tắc &amp; Người nhận
            </button>
            <button
              type="button"
              role="tab"
              id="email-tab-preview"
              aria-selected={activeTab === 'preview'}
              className={`preset-btn ${activeTab === 'preview' ? 'active' : ''}`}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}
              onClick={() => setActiveTab('preview')}
            >
              <Eye size={13} />
              02. Xem trước mẫu Email
            </button>
            <button
              type="button"
              role="tab"
              id="email-tab-logs"
              aria-selected={activeTab === 'logs'}
              className={`preset-btn ${activeTab === 'logs' ? 'active' : ''}`}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}
              onClick={() => setActiveTab('logs')}
            >
              <History size={13} />
              03. Kết nối SMTP &amp; Nhật ký ({recentLogs.length})
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <form id="email-alert-form" className="glossary-modal-body" onSubmit={handleSave} style={{ flex: 1 }}>
          {loading ? (
            <div className="small-caption">Đang tải cấu hình email từ server…</div>
          ) : activeTab === 'rules' ? (
            <>
              {/* Quick Presets */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  paddingBottom: 10,
                  borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
                }}
              >
                <span className="field-label" style={{ margin: 0 }}>
                  Hồ sơ thiết lập nhanh
                </span>
                <div className="preset-btn-row" style={{ margin: 0 }}>
                  <button
                    type="button"
                    id="email-preset-p1"
                    className="preset-btn"
                    onClick={() => applyPreset('defense_p1')}
                  >
                    Phòng thủ P1
                  </button>
                  <button
                    type="button"
                    id="email-preset-room"
                    className="preset-btn"
                    onClick={() => applyPreset('foreign_room')}
                  >
                    Cạn Room ngoại
                  </button>
                  <button
                    type="button"
                    id="email-preset-vn30"
                    className="preset-btn"
                    onClick={() => applyPreset('vn30')}
                  >
                    VN30 cốt lõi
                  </button>
                  <button
                    type="button"
                    id="email-preset-all"
                    className="preset-btn"
                    onClick={() => applyPreset('comprehensive')}
                  >
                    Toàn diện
                  </button>
                </div>
              </div>

              {/* Multi-Recipient Input + Chips */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label htmlFor="email-alert-recipient" className="field-label" style={{ margin: 0 }}>
                    Danh sách email nhận cảnh báo ({mergedRecipients.length}/5)
                  </label>
                  <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
                    Nhấn Enter hoặc dấu phẩy để thêm nhiều người nhận
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    id="email-alert-recipient"
                    type="text"
                    className="select-input"
                    style={{ flex: 1 }}
                    placeholder="vi-du@neoscope.vn (có thể nhập nhiều email cách nhau bởi dấu phẩy)"
                    value={recipientDraft}
                    onChange={(e) => setRecipientDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',') {
                        e.preventDefault();
                        commitRecipientDraft();
                      }
                    }}
                  />
                  <button
                    type="button"
                    id="email-alert-add-recipient-btn"
                    className="btn"
                    style={{ whiteSpace: 'nowrap', shrink: 0 } as React.CSSProperties}
                    onClick={() => commitRecipientDraft()}
                  >
                    <Plus size={14} /> Thêm email
                  </button>
                </div>

                {recipientEmails.length > 0 && (
                  <div className="symbol-chips" style={{ marginTop: 8 }}>
                    {recipientEmails.map((mail) => (
                      <span
                        key={mail}
                        className="sym-chip selected large"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'default' }}
                      >
                        <span className="mono" style={{ fontSize: 12 }}>{mail}</span>
                        <button
                          type="button"
                          aria-label={`Xóa email ${mail}`}
                          onClick={() => removeRecipient(mail)}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#94a3b8',
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                          }}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Rule Parameters Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
                  gap: 12,
                  alignItems: 'end',
                }}
              >
                <label style={{ gridColumn: 'span 3', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    Mức ưu tiên tối thiểu
                  </span>
                  <select
                    id="email-alert-priority"
                    className="select-input"
                    value={minPriority}
                    onChange={(e) => setMinPriority(e.target.value as EmailAlertPriority)}
                  >
                    {PRIORITY_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ gridColumn: 'span 3', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    Khung giờ gửi (UTC+7)
                  </span>
                  <select
                    id="email-alert-window"
                    className="select-input"
                    value={activeWindow}
                    onChange={(e) => setActiveWindow(e.target.value as EmailActiveWindow)}
                  >
                    <option value="ALWAYS">24/7 · Mọi thời điểm (gồm Replay)</option>
                    <option value="HOSE_HOURS">Giờ HOSE (09:00–15:00 T2–T6)</option>
                  </select>
                </label>

                <label style={{ gridColumn: 'span 2', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    Cooldown (phút)
                  </span>
                  <input
                    id="email-alert-cooldown"
                    type="number"
                    min={1}
                    max={1440}
                    className="select-input"
                    value={cooldownMinutes}
                    onChange={(e) => setCooldownMinutes(Number(e.target.value) || 15)}
                  />
                </label>

                <label style={{ gridColumn: 'span 2', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    Giới hạn / ngày
                  </span>
                  <input
                    id="email-alert-daily-cap"
                    type="number"
                    min={1}
                    max={200}
                    className="select-input"
                    value={maxEmailsPerDay}
                    onChange={(e) => setMaxEmailsPerDay(Number(e.target.value) || 30)}
                  />
                </label>

                <label style={{ gridColumn: 'span 2', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    Tiền tố tiêu đề
                  </span>
                  <input
                    id="email-alert-prefix"
                    type="text"
                    maxLength={24}
                    className="select-input"
                    value={customSubjectPrefix}
                    onChange={(e) => setCustomSubjectPrefix(e.target.value)}
                    placeholder="[NeoScope]"
                  />
                </label>
              </div>

              {/* Enable Toggles */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 18,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'rgba(15, 23, 42, 0.55)',
                  border: '1px solid rgba(56, 189, 248, 0.2)',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                  <input
                    id="email-alert-enabled"
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                  />
                  <strong style={{ color: enabled ? '#34d399' : '#cbd5e1' }}>
                    Kích hoạt tự động gửi email khi phát hiện bất thường
                  </strong>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, color: '#cbd5e1' }}>
                  <input
                    type="checkbox"
                    checked={includeCustomAlerts}
                    onChange={(e) => setIncludeCustomAlerts(e.target.checked)}
                  />
                  <span>Bao gồm vi phạm từ Quy tắc cảnh báo tùy chỉnh</span>
                </label>
              </div>

              {/* Watchlist Symbol Chips */}
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 6,
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <span className="field-label" style={{ margin: 0 }}>
                    Mã cổ phiếu theo dõi nhận email ({watchedSymbols.length}/{allSymbols.length})
                  </span>
                  <div className="preset-btn-row" style={{ margin: 0 }}>
                    <button
                      type="button"
                      className={`preset-btn ${watchedSymbols.length === allSymbols.length ? 'active' : ''}`}
                      onClick={() => setWatchedSymbols([...allSymbols])}
                    >
                      Tất cả
                    </button>
                    <button
                      type="button"
                      className="preset-btn"
                      onClick={() => setWatchedSymbols(allSymbols.filter((s) => largeSymbols.includes(s)))}
                    >
                      VN30 lớn
                    </button>
                    <button
                      type="button"
                      className="preset-btn"
                      onClick={() => setWatchedSymbols(allSymbols.filter((s) => thinSymbols.includes(s)))}
                    >
                      Midcap mỏng
                    </button>
                  </div>
                </div>
                <div className="symbol-chips">
                  {allSymbols.map((sym) => {
                    const active = watchedSymbols.includes(sym);
                    const grpClass = largeSymbols.includes(sym) ? 'large' : 'thin';
                    return (
                      <button
                        key={sym}
                        type="button"
                        aria-pressed={active}
                        className={`sym-chip ${active ? `selected ${grpClass}` : ''}`}
                        onClick={() => toggleSymbol(sym)}
                      >
                        {sym}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Alert Type Chips */}
              <div>
                <span className="field-label" style={{ marginBottom: 6, display: 'block' }}>
                  Loại bất thường kích hoạt thông báo ({alertTypes.length}/{ALERT_TYPE_OPTIONS.length})
                </span>
                <div className="symbol-chips">
                  {ALERT_TYPE_OPTIONS.map((t) => {
                    const active = alertTypes.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        title={t.hint}
                        aria-pressed={active}
                        className={`sym-chip ${active ? 'selected large' : ''}`}
                        onClick={() => toggleAlertType(t.id)}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : activeTab === 'preview' ? (
            <>
              {/* Preview Controls */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'end',
                  justifyContent: 'space-between',
                  gap: 12,
                  paddingBottom: 12,
                  borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="field-label" style={{ margin: 0 }}>Mã cổ phiếu mẫu</span>
                    <select
                      id="email-preview-symbol"
                      className="select-input"
                      value={previewSymbol}
                      onChange={(e) => setPreviewSymbol(e.target.value)}
                    >
                      {allSymbols.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="field-label" style={{ margin: 0 }}>Loại bất thường mẫu</span>
                    <select
                      id="email-preview-type"
                      className="select-input"
                      value={previewType}
                      onChange={(e) => setPreviewType(e.target.value)}
                    >
                      {ALERT_TYPE_OPTIONS.map((t) => (
                        <option key={t.id} value={t.id}>{t.label}</option>
                      ))}
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="field-label" style={{ margin: 0 }}>Mức độ</span>
                    <select
                      id="email-preview-priority"
                      className="select-input"
                      value={previewPriority}
                      onChange={(e) => setPreviewPriority(e.target.value as EmailAlertPriority)}
                    >
                      <option value="P1">P1 · Rất hiếm</option>
                      <option value="P2">P2 · Hiếm</option>
                      <option value="P3">P3 · Bất thường</option>
                    </select>
                  </label>
                </div>

                <div className="preset-btn-row" style={{ margin: 0 }}>
                  <button
                    type="button"
                    className={`preset-btn ${previewFormat === 'html' ? 'active' : ''}`}
                    onClick={() => setPreviewFormat('html')}
                  >
                    Giao diện HTML
                  </button>
                  <button
                    type="button"
                    className={`preset-btn ${previewFormat === 'text' ? 'active' : ''}`}
                    onClick={() => setPreviewFormat('text')}
                  >
                    Văn bản thuần
                  </button>
                </div>
              </div>

              {/* Email Client Frame */}
              {previewLoading || !previewData ? (
                <div className="small-caption">Đang dựng bản xem trước nội dung email…</div>
              ) : (
                <div
                  style={{
                    borderRadius: 10,
                    border: '1px solid rgba(56, 189, 248, 0.22)',
                    background: '#020617',
                    overflow: 'hidden',
                  }}
                >
                  {/* Mail Header Bar */}
                  <div
                    style={{
                      padding: '12px 16px',
                      background: 'rgba(15, 23, 42, 0.85)',
                      borderBottom: '1px solid rgba(148, 163, 184, 0.16)',
                      display: 'grid',
                      gap: 4,
                      fontSize: 12.5,
                    }}
                  >
                    <div>
                      <span style={{ color: '#94a3b8' }}>Tiêu đề: </span>
                      <strong style={{ color: '#f8fafc' }}>
                        {customSubjectPrefix.trim() || '[NeoScope]'}{' '}
                        {previewData.subject.replace(/^\[[^\]]+\]\s*/, '')}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, color: '#94a3b8', fontSize: 11.5 }}>
                      <span>Từ: <span className="mono">{smtp?.fromHint || 'neoscope-alerts (qua SMTP .env)'}</span></span>
                      <span>
                        Đến:{' '}
                        <span className="mono" style={{ color: '#e2e8f0' }}>
                          {mergedRecipients.length ? mergedRecipients.join(', ') : 'chưa-nhập@domain.com'}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Body Preview (Pure Safe React JSX — Zero Raw HTML Injection) */}
                  {previewFormat === 'html' ? (
                    <div style={{ padding: 18 }}>
                      <div
                        style={{
                          maxWidth: 640,
                          margin: '0 auto',
                          background: '#0f172a',
                          border: '1px solid #1e293b',
                          borderRadius: 10,
                          overflow: 'hidden',
                        }}
                      >
                        <div style={{ padding: '16px 20px', background: '#0b1220', borderBottom: '1px solid #1e293b' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.07em', color: '#38bdf8' }}>
                              {previewData.structured.brandLabel}
                            </span>
                            <span
                              className="mono"
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                color: prioColor(previewData.structured.priority),
                              }}
                            >
                              {previewData.structured.priorityLabel}
                            </span>
                          </div>
                          <div style={{ marginTop: 8, fontSize: 18, fontWeight: 700, color: '#f8fafc' }}>
                            {previewData.structured.headline}
                          </div>
                          <div style={{ marginTop: 4, fontSize: 12, color: '#94a3b8' }}>
                            Thời điểm phát hiện: {previewData.structured.timeVn}
                            {previewData.structured.sessionDate ? ` · Phiên ${previewData.structured.sessionDate}` : ''}
                          </div>
                        </div>

                        <div style={{ padding: '16px 20px', display: 'grid', gap: 14 }}>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
                            <div style={{ background: '#020617', border: '1px solid #1e293b', borderRadius: 6, padding: '10px 12px' }}>
                              <div style={{ fontSize: 11, color: '#94a3b8' }}>Giá trị quan sát</div>
                              <div className="mono" style={{ marginTop: 4, fontSize: 16, fontWeight: 700, color: '#f8fafc' }}>
                                {previewData.structured.observedFormatted}
                              </div>
                            </div>
                            <div style={{ background: '#020617', border: '1px solid #1e293b', borderRadius: 6, padding: '10px 12px' }}>
                              <div style={{ fontSize: 11, color: '#94a3b8' }}>Nền tham chiếu</div>
                              <div className="mono" style={{ marginTop: 4, fontSize: 16, fontWeight: 700, color: '#cbd5e1' }}>
                                {previewData.structured.medianFormatted}
                              </div>
                            </div>
                            <div style={{ background: '#020617', border: '1px solid #1e293b', borderRadius: 6, padding: '10px 12px' }}>
                              <div style={{ fontSize: 11, color: '#94a3b8' }}>Độ lệch Z_MAD</div>
                              <div className="mono" style={{ marginTop: 4, fontSize: 16, fontWeight: 700, color: '#38bdf8' }}>
                                {previewData.structured.zFormatted}
                              </div>
                            </div>
                          </div>

                          <div
                            style={{
                              background: '#111c33',
                              border: '1px solid #1e3a5f',
                              borderRadius: 6,
                              padding: '12px 14px',
                            }}
                          >
                            <div style={{ fontSize: 11, fontWeight: 700, color: '#7dd3fc', marginBottom: 4 }}>
                              DIỄN GIẢI ĐỊNH LƯỢNG
                            </div>
                            <div style={{ fontSize: 13.5, lineHeight: 1.55, color: '#e2e8f0' }}>
                              {previewData.structured.message}
                            </div>
                          </div>
                        </div>

                        <div
                          style={{
                            padding: '12px 20px',
                            background: '#0b1220',
                            borderTop: '1px solid #1e293b',
                            fontSize: 11.5,
                            color: '#94a3b8',
                          }}
                        >
                          {previewData.structured.disclaimer}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: 18,
                        fontSize: 12,
                        lineHeight: 1.6,
                        color: '#cbd5e1',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {previewData.text}
                    </pre>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {/* Tab 3: SMTP Readiness & Handshake Verify */}
              <div
                className={`callout ${smtp?.configured ? 'info' : 'warning'}`}
                style={{
                  margin: 0,
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flex: '1 1 420px' }}>
                  <ShieldCheck size={17} style={{ marginTop: 2, flexShrink: 0 }} />
                  <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                    {smtp?.configured ? (
                      <>
                        <strong>SMTP sẵn sàng:</strong>{' '}
                        <span className="mono">{smtp.host}:{smtp.port}</span> · TLS:{' '}
                        {smtp.secure ? 'SSL (465)' : 'STARTTLS'} · Tài khoản:{' '}
                        <span className="mono">{smtp.userHint}</span> · Người gửi:{' '}
                        <span className="mono">{smtp.fromHint}</span>
                      </>
                    ) : (
                      <>
                        <strong>Chế độ xem trước cục bộ:</strong> Chưa khai báo{' '}
                        <span className="mono">{(smtp?.missingVars || ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']).join(', ')}</span>{' '}
                        trong tệp <span className="mono">.env</span> server-side. Hệ thống vẫn lưu nhật ký đầy đủ để kiểm tra định dạng mà không gửi ra Internet.
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  id="email-smtp-verify-btn"
                  className="btn"
                  disabled={verifyingSmtp}
                  onClick={handleVerifySmtp}
                >
                  <Wifi size={14} />
                  {verifyingSmtp ? 'Đang kiểm tra…' : 'Kiểm tra kết nối SMTP'}
                </button>
              </div>

              {smtpVerifyResult && (
                <div
                  className={`callout ${smtpVerifyResult.ok ? 'success' : 'warning'}`}
                  style={{ margin: 0, fontSize: 12.5 }}
                >
                  <span>
                    {smtpVerifyResult.message}
                    {smtpVerifyResult.latencyMs !== null ? ` (${smtpVerifyResult.latencyMs} ms)` : ''}
                  </span>
                </div>
              )}

              {/* Usage Telemetry Strip */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                  gap: 10,
                }}
              >
                <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(15, 23, 42, 0.55)', border: '1px solid rgba(148,163,184,0.16)' }}>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>Kích hoạt hôm nay</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: '#f8fafc', marginTop: 2 }}>
                    {stats?.dispatchedToday ?? 0} / {maxEmailsPerDay}
                  </div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(15, 23, 42, 0.55)', border: '1px solid rgba(148,163,184,0.16)' }}>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>Đã gửi SMTP thật</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: '#34d399', marginTop: 2 }}>
                    {stats?.sentToday ?? 0}
                  </div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(15, 23, 42, 0.55)', border: '1px solid rgba(148,163,184,0.16)' }}>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>Xem trước cục bộ</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: '#fbbf24', marginTop: 2 }}>
                    {stats?.loggedPreviewToday ?? 0}
                  </div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(15, 23, 42, 0.55)', border: '1px solid rgba(148,163,184,0.16)' }}>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>Chặn Cooldown / Giới hạn</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: '#94a3b8', marginTop: 2 }}>
                    {(stats?.suppressedByCooldown ?? 0) + (stats?.suppressedByQuotaOrWindow ?? 0)}
                  </div>
                </div>
              </div>

              {/* Filter & Log Actions */}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div className="preset-btn-row" style={{ margin: 0 }}>
                  {(
                    [
                      ['ALL', 'Tất cả'],
                      ['SENT', 'Đã gửi SMTP'],
                      ['LOGGED_NO_SMTP', 'Xem trước cục bộ'],
                      ['FAILED', 'Lỗi SMTP'],
                    ] as [LogFilter, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`preset-btn ${logFilter === id ? 'active' : ''}`}
                      onClick={() => setLogFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={recentLogs.length === 0}
                    onClick={handleExportCsv}
                  >
                    <Download size={13} /> Xuất CSV
                  </button>
                  <button
                    type="button"
                    id="email-clear-logs-btn"
                    className="btn"
                    disabled={clearingLogs || recentLogs.length === 0}
                    onClick={handleClearLogs}
                  >
                    <Trash2 size={13} /> {clearingLogs ? 'Đang xóa…' : 'Xóa nhật ký'}
                  </button>
                </div>
              </div>

              {/* Dispatch Table */}
              {filteredLogs.length === 0 ? (
                <div className="small-caption" style={{ margin: 0 }}>
                  Chưa có bản ghi nào khớp bộ lọc. Bấm <strong>Gửi thử email test</strong> để kiểm tra ngay.
                </div>
              ) : (
                <>
                  <div className="table-wrap table-scroll" style={{ maxHeight: 220 }}>
                    <table className="neo-table compact">
                      <thead>
                        <tr>
                          <th>Thời gian (UTC+7)</th>
                          <th>Mã</th>
                          <th>Mức</th>
                          <th>Trạng thái</th>
                          <th>Người nhận &amp; Tiêu đề</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredLogs.slice(0, 20).map((log) => {
                          const isSelected = selectedLog?.id === log.id;
                          return (
                            <tr
                              key={log.id}
                              onClick={() => setSelectedLogId(log.id)}
                              style={{
                                cursor: 'pointer',
                                background: isSelected ? 'rgba(56, 189, 248, 0.12)' : undefined,
                              }}
                            >
                              <td className="mono">{log.tsVn}</td>
                              <td style={{ fontWeight: 700 }}>{log.symbol}</td>
                              <td>
                                <span className={`tag ${log.priority.toLowerCase()}`}>{log.priority}</span>
                              </td>
                              <td>
                                <span
                                  className="mono"
                                  style={{
                                    fontSize: 11,
                                    color:
                                      log.status === 'SENT'
                                        ? '#34d399'
                                        : log.status === 'LOGGED_NO_SMTP'
                                          ? '#fbbf24'
                                          : '#f87171',
                                  }}
                                >
                                  {log.status === 'SENT'
                                    ? 'Đã gửi SMTP'
                                    : log.status === 'LOGGED_NO_SMTP'
                                      ? 'Xem trước cục bộ'
                                      : 'Lỗi SMTP'}
                                </span>
                              </td>
                              <td style={{ fontSize: 11.5 }}>
                                <div style={{ fontWeight: 600, color: '#e2e8f0' }}>{log.subject}</div>
                                <div style={{ color: '#94a3b8' }}>Tới: {log.recipientEmail}</div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {selectedLog && (
                    <div
                      style={{
                        padding: '10px 14px',
                        borderRadius: 8,
                        background: 'rgba(15, 23, 42, 0.72)',
                        border: '1px solid rgba(56, 189, 248, 0.22)',
                        fontSize: 12,
                        display: 'grid',
                        gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#7dd3fc', fontWeight: 600 }}>
                        <FileText size={13} />
                        <span>Chi tiết bản ghi đã chọn: {selectedLog.subject}</span>
                      </div>
                      <div style={{ color: '#e2e8f0' }}>{selectedLog.previewText}</div>
                      <div style={{ color: '#94a3b8' }}>{selectedLog.detail}</div>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {errorMsg && (
            <div className="callout error" role="alert" style={{ margin: 0 }}>
              <span>{errorMsg}</span>
            </div>
          )}
          {statusMsg && (
            <div
              className="callout info"
              role="status"
              style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}
            >
              <CheckCircle2 size={15} color="#34d399" />
              <span>{statusMsg}</span>
            </div>
          )}
        </form>

        {/* Sticky Footer */}
        <div
          style={{
            padding: '12px 18px',
            borderTop: '1px solid var(--border)',
            background: 'rgba(15, 23, 42, 0.92)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div className="mono" style={{ fontSize: 11.5, color: '#94a3b8' }}>
            {enabled ? 'Đang bật' : 'Đang tắt'} · {mergedRecipients.length} email · {watchedSymbols.length}/{allSymbols.length} mã · {minPriority}+ · Tối đa {maxEmailsPerDay}/ngày
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              id="email-alert-test-btn"
              className="btn"
              disabled={testing || saving}
              onClick={handleSendTest}
            >
              <Send size={14} />
              {testing ? 'Đang gửi thử…' : 'Gửi thử email test'}
            </button>
            <button
              type="submit"
              form="email-alert-form"
              id="email-alert-save-btn"
              className="btn btn-primary"
              disabled={saving || testing}
            >
              <Mail size={14} />
              {saving ? 'Đang lưu…' : 'Lưu cấu hình Email'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
