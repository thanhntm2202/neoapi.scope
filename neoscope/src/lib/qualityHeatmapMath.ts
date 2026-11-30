export interface QualityRowInput {
  symbol?: string | null;
  flags?: string | null;
  n?: number | null;
  session_date?: string | null;
}

export type QualitySeverityTier = 'critical' | 'warn' | 'info';
export type QualityCellTone = 'empty' | 'cyan' | 'amber' | 'red';

export interface QualityCellSymbolCount {
  symbol: string;
  count: number;
}

export interface QualityHeatmapCell {
  flag: string;
  sessionDate: string;
  sessionShort: string;
  count: number;
  tone: QualityCellTone;
  intensity: number; // 0..1
  bySymbol: QualityCellSymbolCount[];
  tooltipHeadline: string;
  tooltipAction: string;
}

export interface QualityHeatmapRow {
  flag: string;
  severity: QualitySeverityTier;
  total: number;
  maxInRow: number;
  description: string;
  cells: QualityHeatmapCell[];
}

export interface QualityHeatmapMatrix {
  sessions: string[];
  rows: QualityHeatmapRow[];
  totalFlaggedRecords: number;
  criticalCount: number;
  sessionsWithIssues: number;
}

const CRITICAL_FLAGS = new Set([
  'PARSE_FAIL',
  'STALE_GAP',
  'STALE_TICK',
  'CROSSED_BOOK',
  'BEYOND_BAND',
  'COUNTER_RESET',
  'LATE_ARRIVAL',
]);

const WARN_FLAGS = new Set([
  'NULL_FIELD',
  'OUT_OF_ORDER',
  'DUPLICATE',
  'MISSING_LEVEL',
  'NO_BOOK',
]);

const FLAG_EVENT_PHRASES: Record<string, string> = {
  NULL_FIELD: 'bị null trường quan trọng (totalBidQTTY/totalAskQTTY hoặc sổ lệnh)',
  PARSE_FAIL: 'ép kiểu thất bại (PARSE_FAIL)',
  STALE_GAP: 'mất tín hiệu quá ngưỡng trong phiên LO (STALE_GAP)',
  STALE_TICK: 'chậm/treo nhịp cập nhật (STALE_TICK)',
  ATO_ATC: "có giá mức 1 là 'ATO'/'ATC' trong phiên định kỳ",
  DUPLICATE: 'trùng hash payload trong cửa sổ khử lặp',
  OUT_OF_ORDER: 'đến sai thứ tự thời gian (OUT_OF_ORDER)',
  LATE_ARRIVAL: 'đến muộn với bộ đếm lũy kế cũ hơn trạng thái đã nhận',
  COUNTER_RESET: 'bị reset bộ đếm lũy kế giữa phiên',
  CROSSED_BOOK: 'có sổ lệnh bắt chéo ngoài phiên định kỳ',
  BEYOND_BAND: 'có giá vượt biên [sàn, trần]',
  MISSING_LEVEL: 'bị thiếu mức sổ lệnh 2/3',
  NO_BOOK: 'không dựng được sổ lệnh/mid hợp lệ (NO_BOOK)',
};

export function formatSessionDdMm(sessionDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(sessionDate || '').trim());
  if (!m) return String(sessionDate || '');
  return `${m[3]}/${m[2]}`;
}

export function getFlagSeverityTier(flag: string): QualitySeverityTier {
  const f = String(flag || '').toUpperCase();
  if (CRITICAL_FLAGS.has(f)) return 'critical';
  if (WARN_FLAGS.has(f)) return 'warn';
  return 'info';
}

export function formatQualityCellHeadline(
  flag: string,
  count: number,
  sessionDate: string,
): string {
  const ddmm = formatSessionDdMm(sessionDate);
  if (count <= 0) {
    return `Không có bản ghi ${flag} ở phiên ngày ${ddmm}`;
  }
  const phrase = FLAG_EVENT_PHRASES[flag] || `gắn cờ ${flag}`;
  return `${count.toLocaleString('en-US')} bản ghi ${phrase} ở phiên ngày ${ddmm}`;
}

export function classifyCellTone(
  flag: string,
  count: number,
  maxInRow: number,
): { tone: QualityCellTone; intensity: number } {
  if (count <= 0) return { tone: 'empty', intensity: 0 };
  const tier = getFlagSeverityTier(flag);
  const ratio = maxInRow > 0 ? Math.min(1, count / maxInRow) : 1;

  if (tier === 'critical') {
    if (count >= 15 || ratio >= 0.65) {
      return { tone: 'red', intensity: Math.max(0.55, ratio) };
    }
    return { tone: 'amber', intensity: Math.max(0.35, ratio) };
  }

  if (tier === 'warn') {
    if (ratio >= 0.78 && count >= 50) {
      return { tone: 'red', intensity: ratio };
    }
    if (ratio >= 0.35 || count >= 15) {
      return { tone: 'amber', intensity: Math.max(0.3, ratio) };
    }
    return { tone: 'cyan', intensity: Math.max(0.25, ratio) };
  }

  if (ratio >= 0.8 && count >= 100) {
    return { tone: 'amber', intensity: ratio };
  }
  return { tone: 'cyan', intensity: Math.max(0.25, ratio) };
}

export function buildQualityFlagMatrix(
  quality: QualityRowInput[],
  sessions: string[],
  flagDescriptions: Record<string, string>,
): QualityHeatmapMatrix {
  const sessionList = sessions.length
    ? [...sessions]
    : Array.from(new Set(quality.map((r) => String(r.session_date || '')))).filter(Boolean).sort();

  const cellCounts = new Map<string, number>();
  const cellSymbols = new Map<string, Map<string, number>>();
  const totalByFlag = new Map<string, number>();
  const sessionsWithAnomalies = new Set<string>();

  for (const row of quality) {
    const flag = String(row.flags || '').trim();
    const sd = String(row.session_date || '').trim();
    const n = Number(row.n || 0);
    if (!flag || !sd || !Number.isFinite(n)) continue;
    const key = `${flag}|${sd}`;
    cellCounts.set(key, (cellCounts.get(key) || 0) + n);
    totalByFlag.set(flag, (totalByFlag.get(flag) || 0) + n);
    if (n > 0) sessionsWithAnomalies.add(sd);

    const sym = String(row.symbol || '').trim();
    if (sym && n > 0) {
      let symMap = cellSymbols.get(key);
      if (!symMap) {
        symMap = new Map<string, number>();
        cellSymbols.set(key, symMap);
      }
      symMap.set(sym, (symMap.get(sym) || 0) + n);
    }
  }

  const tierRank: Record<QualitySeverityTier, number> = { critical: 0, warn: 1, info: 2 };
  const flags = Array.from(totalByFlag.keys()).sort((a, b) => {
    const ta = tierRank[getFlagSeverityTier(a)];
    const tb = tierRank[getFlagSeverityTier(b)];
    if (ta !== tb) return ta - tb;
    return (totalByFlag.get(b) || 0) - (totalByFlag.get(a) || 0) || a.localeCompare(b);
  });

  let totalFlaggedRecords = 0;
  let criticalCount = 0;

  const rows: QualityHeatmapRow[] = flags.map((flag) => {
    const severity = getFlagSeverityTier(flag);
    const total = totalByFlag.get(flag) || 0;
    totalFlaggedRecords += total;
    if (severity === 'critical') criticalCount += total;

    const countsForRow = sessionList.map((sd) => cellCounts.get(`${flag}|${sd}`) || 0);
    const maxInRow = countsForRow.reduce((m, v) => (v > m ? v : m), 0);
    const description = flagDescriptions[flag] || 'Ghi nhận và cô lập trong bước chuẩn hóa.';

    const cells: QualityHeatmapCell[] = sessionList.map((sd, idx) => {
      const count = countsForRow[idx];
      const { tone, intensity } = classifyCellTone(flag, count, maxInRow);
      const symMap = cellSymbols.get(`${flag}|${sd}`);
      const bySymbol: QualityCellSymbolCount[] = symMap
        ? Array.from(symMap.entries())
            .map(([symbol, c]) => ({ symbol, count: c }))
            .sort((a, b) => b.count - a.count)
        : [];
      return {
        flag,
        sessionDate: sd,
        sessionShort: formatSessionDdMm(sd),
        count,
        tone,
        intensity,
        bySymbol,
        tooltipHeadline: formatQualityCellHeadline(flag, count, sd),
        tooltipAction: description,
      };
    });

    return {
      flag,
      severity,
      total,
      maxInRow,
      description,
      cells,
    };
  });

  return {
    sessions: sessionList,
    rows,
    totalFlaggedRecords,
    criticalCount,
    sessionsWithIssues: sessionsWithAnomalies.size,
  };
}
