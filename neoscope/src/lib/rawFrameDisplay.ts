import type { RawReplayFrame } from '../../server/rawReplay';

export interface TrapBadgeInfo {
  code: string;
  label: string;
  description: string;
  severity: 'clean' | 'warn' | 'critical';
}

export interface RawFrameSummaryRow {
  label: string;
  value: string;
  subValue?: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'muted' | 'accent';
}

export interface RawFrameViewModel {
  phaseLabel: string;
  traps: TrapBadgeInfo[];
  changePctVsRef: number | null;
  displayPrice: number | null;
  refPrice: number | null;
  summaryRows: RawFrameSummaryRow[];
  statusLabel: string;
}

const SESSION_PHASE_LABELS: Record<string, string> = {
  ATO: 'Khớp mở cửa (ATO)',
  LO_AM: 'Liên tục sáng',
  BREAK: 'Nghỉ trưa',
  LO_PM: 'Liên tục chiều',
  ATC: 'Khớp đóng cửa (ATC)',
  POST: 'Sau giờ khớp lệnh',
};

const TRAP_INFO_MAP: Record<string, Omit<TrapBadgeInfo, 'code'>> = {
  NO_BOOK: {
    label: 'Chưa có sổ lệnh 3 mức',
    description: 'Gói tin hiện chỉ có giá khớp/OHLC hoặc ngoài giờ giao dịch nên chưa có chào mua/bán L1–L3.',
    severity: 'warn',
  },
  ATO_ATC: {
    label: 'Lệnh phiên định kỳ ATO/ATC',
    description: 'Giá chào mua/bán ở trạng thái lệnh ATO/ATC, không dùng tính chênh lệch mua–bán liên tục.',
    severity: 'warn',
  },
  NULL_FIELD: {
    label: 'Thiếu trường dữ liệu phụ',
    description: 'Một số trường tùy chọn trong gói tin bị trống và được giữ trung thực là rỗng.',
    severity: 'warn',
  },
  PARSE_FAIL: {
    label: 'Lỗi định dạng số',
    description: 'Trường giá trị không thể chuyển đổi thành số hợp lệ.',
    severity: 'critical',
  },
  DUPLICATE: {
    label: 'Gói trùng lặp (đã lọc)',
    description: 'Nội dung gói tin trùng với bản ghi gần nhất và đã được loại bỏ để tránh tính lặp.',
    severity: 'critical',
  },
  OUT_OF_ORDER: {
    label: 'Đến sai thứ tự thời gian',
    description: 'Dấu thời gian sự kiện lùi so với bản ghi trước đó.',
    severity: 'warn',
  },
  LATE_ARRIVAL: {
    label: 'Gói tin đến trễ',
    description: 'Độ trễ truyền tin vượt ngưỡng bình thường.',
    severity: 'warn',
  },
  COUNTER_RESET: {
    label: 'Đặt lại bộ đếm lũy kế',
    description: 'Khối lượng tích lũy giảm so với nhịp trước, hệ thống đặt lại mốc tính chênh lệch.',
    severity: 'warn',
  },
  STALE_GAP: {
    label: 'Gián đoạn luồng > 30 giây',
    description: 'Khoảng cách giữa hai gói tin liên tiếp vượt quá 30 giây.',
    severity: 'critical',
  },
  CROSSED_BOOK: {
    label: 'Sổ lệnh chéo (Bid ≥ Ask)',
    description: 'Giá chào mua tốt nhất lớn hơn hoặc bằng chào bán tốt nhất.',
    severity: 'critical',
  },
  BEYOND_BAND: {
    label: 'Giá vượt biên độ trần/sàn',
    description: 'Mức giá nằm ngoài biên độ trần/sàn cho phép trong phiên.',
    severity: 'critical',
  },
  MISSING_LEVEL: {
    label: 'Thiếu bậc sổ lệnh',
    description: 'Sổ lệnh chưa đủ cả 3 mức giá chào mua hoặc chào bán.',
    severity: 'warn',
  },
};

export function formatSessionPhaseLabel(phase?: string | null): string {
  const key = String(phase || '')
    .trim()
    .toUpperCase();
  return SESSION_PHASE_LABELS[key] || (key ? `Pha ${key}` : 'Đang đồng bộ');
}

export function mapTrapBadge(code: string): TrapBadgeInfo {
  const key = String(code || '')
    .trim()
    .toUpperCase();
  const mapped = TRAP_INFO_MAP[key];
  if (mapped) return { code: key, ...mapped };
  return {
    code: key,
    label: key.replace(/_/g, ' ').toLowerCase(),
    description: `Cờ chất lượng dữ liệu: ${key}`,
    severity: 'warn',
  };
}

function fmtPriceVnd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${Math.round(v).toLocaleString('en-US')} đ`;
}

function fmtCompactVol(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(2)} tr cp`;
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)} nghìn cp`;
  return `${Math.round(v).toLocaleString('en-US')} cp`;
}

function fmtCompactValueVnd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 1e9) return `${(v / 1e9).toFixed(2)} tỷ đ`;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)} tr đ`;
  return `${Math.round(v).toLocaleString('en-US')} đ`;
}

export function buildRawFrameViewModel(frame: RawReplayFrame): RawFrameViewModel {
  const raw = (frame.rawSnippet || {}) as Record<string, unknown>;
  const norm = frame.normalized;

  const refPrice =
    typeof norm?.refPrice === 'number' && Number.isFinite(norm.refPrice)
      ? norm.refPrice
      : typeof raw.refPrice === 'number' && Number.isFinite(raw.refPrice)
        ? raw.refPrice
        : null;

  const lastPrice =
    typeof norm?.lastPrice === 'number' && Number.isFinite(norm.lastPrice)
      ? norm.lastPrice
      : typeof raw.closePrice === 'number' && Number.isFinite(raw.closePrice)
        ? raw.closePrice
        : null;

  const midPrice =
    typeof norm?.mid === 'number' && Number.isFinite(norm.mid) ? norm.mid : null;

  const displayPrice = midPrice ?? lastPrice ?? refPrice;

  const changePctVsRef =
    displayPrice !== null && refPrice !== null && refPrice > 0
      ? ((displayPrice - refPrice) / refPrice) * 100
      : null;

  const bid1Price = typeof raw.bidPrice1 === 'number' && Number.isFinite(raw.bidPrice1) ? raw.bidPrice1 : null;
  const bid1Vol = typeof raw.bidVol1 === 'number' && Number.isFinite(raw.bidVol1) ? raw.bidVol1 : null;
  const ask1Price = typeof raw.askPrice1 === 'number' && Number.isFinite(raw.askPrice1) ? raw.askPrice1 : null;
  const ask1Vol = typeof raw.askVol1 === 'number' && Number.isFinite(raw.askVol1) ? raw.askVol1 : null;

  const cumVol =
    typeof norm?.cumVol === 'number' && Number.isFinite(norm.cumVol)
      ? norm.cumVol
      : typeof raw.totalTradingVolume === 'number' && Number.isFinite(raw.totalTradingVolume)
        ? raw.totalTradingVolume
        : null;

  const dVol = typeof norm?.dVol === 'number' && Number.isFinite(norm.dVol) ? norm.dVol : null;
  const totalVal =
    typeof norm?.totalTradingValue === 'number' && Number.isFinite(norm.totalTradingValue)
      ? norm.totalTradingValue
      : null;

  const fRemainPct =
    typeof norm?.foreignRemainPct === 'number' && Number.isFinite(norm.foreignRemainPct)
      ? norm.foreignRemainPct
      : null;
  const dFNetVal =
    typeof norm?.dForeignNetVal === 'number' && Number.isFinite(norm.dForeignNetVal)
      ? norm.dForeignNetVal
      : null;

  const priceTone: RawFrameSummaryRow['tone'] =
    changePctVsRef === null
      ? 'neutral'
      : changePctVsRef > 0.005
        ? 'positive'
        : changePctVsRef < -0.005
          ? 'negative'
          : 'neutral';

  const summaryRows: RawFrameSummaryRow[] = [
    {
      label: midPrice !== null ? 'Giá Mid / Khớp' : 'Giá khớp / Đóng cửa',
      value: fmtPriceVnd(displayPrice),
      subValue:
        changePctVsRef !== null
          ? `${changePctVsRef >= 0 ? '+' : ''}${changePctVsRef.toFixed(2)}% so với TC`
          : refPrice !== null
            ? `Tham chiếu: ${fmtPriceVnd(refPrice)}`
            : 'Chưa có giá tham chiếu',
      tone: priceTone,
    },
    {
      label: 'Chào mua 1 (Bid 1)',
      value: bid1Price !== null ? fmtPriceVnd(bid1Price) : 'Chưa mở sổ',
      subValue:
        bid1Price !== null && bid1Vol !== null
          ? `KL: ${Math.round(bid1Vol).toLocaleString('en-US')} cp`
          : 'Đang chờ feed L1–L3',
      tone: bid1Price !== null ? 'positive' : 'muted',
    },
    {
      label: 'Chào bán 1 (Ask 1)',
      value: ask1Price !== null ? fmtPriceVnd(ask1Price) : 'Chưa mở sổ',
      subValue:
        ask1Price !== null && ask1Vol !== null
          ? `KL: ${Math.round(ask1Vol).toLocaleString('en-US')} cp`
          : 'Đang chờ feed L1–L3',
      tone: ask1Price !== null ? 'negative' : 'muted',
    },
    {
      label: 'Khối lượng phiên',
      value: fmtCompactVol(cumVol),
      subValue:
        totalVal !== null
          ? `GT: ${fmtCompactValueVnd(totalVal)}`
          : dVol !== null && dVol > 0
            ? `Nhịp này: +${Math.round(dVol).toLocaleString('en-US')} cp`
            : 'Tích lũy trong phiên',
      tone: 'accent',
    },
    {
      label: 'Room khối ngoại',
      value: fRemainPct !== null ? `${fRemainPct.toFixed(2)}% còn lại` : 'Không kèm room',
      subValue:
        dFNetVal !== null
          ? `Ròng nhịp: ${dFNetVal >= 0 ? '+' : ''}${fmtCompactValueVnd(dFNetVal)}`
          : refPrice !== null
            ? `Giá tham chiếu: ${fmtPriceVnd(refPrice)}`
            : undefined,
      tone: fRemainPct !== null ? 'neutral' : 'muted',
    },
    {
      label: 'Chuẩn hóa gói tin',
      value: frame.droppedDuplicate ? 'Đã loại trùng' : 'Đạt chuẩn hiển thị',
      subValue:
        frame.traps?.length > 0
          ? `${frame.traps.length} lưu ý chất lượng`
          : 'Không có bất thường',
      tone: frame.droppedDuplicate ? 'negative' : frame.traps?.length ? 'neutral' : 'positive',
    },
  ];

  return {
    phaseLabel: formatSessionPhaseLabel(frame.sessionPhase),
    traps: (frame.traps || []).map(mapTrapBadge),
    changePctVsRef,
    displayPrice,
    refPrice,
    summaryRows,
    statusLabel: frame.droppedDuplicate ? 'Đã lọc trùng' : 'Hợp lệ',
  };
}
