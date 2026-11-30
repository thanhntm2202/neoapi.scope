import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { BarRow, SnapRow } from '../src/server/types.ts';

const BPS = 10_000.0;

export interface RawTradeRecordInput {
  seq?: number;
  arrival_ts?: string;
  symbol?: string;
  price?: number | string | null;
  total_volume?: number | string | null;
  trading_time?: string;
  data?: Record<string, any>;
}

export interface RestDailyOhlcBar {
  tradingDate: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

export interface WsCuratedSymbolSummary {
  symbol: string;
  group: 'large' | 'thin';
  wsSourceKind: 'CURATED_SNAPSHOTS' | 'RAW_TRADE_GUARDED' | 'CURATED_BARS_ONLY';
  wsLastPrice: number | null;
  wsMidClose: number | null;
  wsEffectivePrice: number | null;
  wsCumVol: number | null;
  wsBarsVol: number;
  nSnaps: number;
  nBars: number;
  duplicatesDropped: number;
  lateArrivalCount: number;
  lastTs: string | null;
}

export type ReconciliationRowStatus =
  | 'MATCHED'
  | 'PARTIAL_COVERAGE'
  | 'PRICE_DRIFT'
  | 'REST_NO_BAR'
  | 'INTERNAL_ONLY';

export interface ReconciliationSymbolRow {
  symbol: string;
  group: 'large' | 'thin';
  wsSourceKind: WsCuratedSymbolSummary['wsSourceKind'];
  wsLastPrice: number | null;
  wsMidClose: number | null;
  wsEffectivePrice: number | null;
  wsCumVol: number | null;
  wsBarsVol: number;
  restTradingDate: string | null;
  restDateMatched: boolean;
  restClose: number | null;
  restVolume: number | null;
  deltaPriceBps: number | null;
  absDeltaPriceBps: number | null;
  volumeCoveragePct: number | null;
  wsInternalPriceDiffBps: number | null;
  wsBarsCoveragePct: number | null;
  duplicatesDropped: number;
  lateArrivalCount: number;
  lastTs: string | null;
  status: ReconciliationRowStatus;
  note: string;
}

export interface CrossSourceReconciliationReport {
  sessionDate: string;
  dataset: string;
  provider: string;
  market: string;
  restSource: 'LIVE_SSI_REST' | 'SAFE_FALLBACK';
  restMessage: string;
  checkedAtVn: string;
  summary: {
    totalSymbols: number;
    restMatchedDateCount: number;
    matchedCount: number;
    partialCoverageCount: number;
    priceDriftCount: number;
    restNoBarCount: number;
    internalOnlyCount: number;
    medianAbsDeltaPriceBps: number | null;
    maxAbsDeltaPriceBps: number | null;
    medianVolumeCoveragePct: number | null;
    minVolumeCoveragePct: number | null;
    medianWsBarsCoveragePct: number | null;
    totalDuplicatesDropped: number;
    totalLateArrivals: number;
    totalRawTradesScanned: number;
    narrativeVerdict: string;
  };
  rows: ReconciliationSymbolRow[];
}

function isFinitePos(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function calcMedian(vals: number[]): number | null {
  const arr = vals.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!arr.length) return null;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 === 0 ? (arr[mid - 1] + arr[mid]) / 2 : arr[mid];
}

export function normalizeRestDateToIso(rawDate: string): string | null {
  const s = String(rawDate || '').trim();
  if (!s) return null;
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
  }
  return null;
}

function scalePriceToVnd(rawPrice: number | null, referencePrice: number | null): number | null {
  if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice <= 0) return null;
  if (rawPrice >= 1_000_000) return rawPrice / 1000;
  if (referencePrice !== null && referencePrice >= 1_000 && rawPrice < 1_000) {
    return rawPrice * 1000;
  }
  return rawPrice;
}

function splitFlags(flagsStr: string | null | undefined): string[] {
  if (!flagsStr) return [];
  return String(flagsStr)
    .split(/[,|;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Reads ssi_trade.jsonl.gz from a session raw dir (if present) when snapshots.parquet
 * was not persisted on disk, preserving raw trade records for dedup & LATE_ARRIVAL guard.
 */
export function readRawSsiTradesFromDir(rawDir: string): RawTradeRecordInput[] {
  const tradePath = path.join(rawDir, 'ssi_trade.jsonl.gz');
  if (!fs.existsSync(tradePath)) return [];
  try {
    const text = zlib.gunzipSync(fs.readFileSync(tradePath)).toString('utf-8');
    const out: RawTradeRecordInput[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && !parsed._meta) {
          out.push(parsed as RawTradeRecordInput);
        }
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Computes per-symbol WS curated price & cumulative volume after dedup and LATE_ARRIVAL monotonic guard.
 */
export function extractWsCuratedSummary(params: {
  watchlist: string[];
  groupOf: (symbol: string) => 'large' | 'thin';
  snaps: SnapRow[];
  bars: BarRow[];
  quality?: Record<string, any>[];
  rawTrades?: RawTradeRecordInput[];
}): { summaries: WsCuratedSymbolSummary[]; rawTradesScanned: number } {
  const { watchlist, groupOf, snaps, bars, rawTrades = [] } = params;

  const snapsBySym = new Map<string, SnapRow[]>();
  for (const s of snaps) {
    const arr = snapsBySym.get(s.symbol);
    if (arr) arr.push(s);
    else snapsBySym.set(s.symbol, [s]);
  }

  const barsBySym = new Map<string, BarRow[]>();
  for (const b of bars) {
    const arr = barsBySym.get(b.symbol);
    if (arr) arr.push(b);
    else barsBySym.set(b.symbol, [b]);
  }

  // Group raw trade records by symbol and apply dedup window + LATE_ARRIVAL monotonic guard
  const tradesBySym = new Map<string, RawTradeRecordInput[]>();
  let rawTradesScanned = 0;
  for (const rec of rawTrades) {
    const payload = rec.data || (rec as Record<string, any>);
    const sym = String(payload?.symbol || rec.symbol || '')
      .trim()
      .toUpperCase();
    if (!sym) continue;
    rawTradesScanned += 1;
    const arr = tradesBySym.get(sym);
    if (arr) arr.push(rec);
    else tradesBySym.set(sym, [rec]);
  }

  const summaries: WsCuratedSymbolSummary[] = watchlist.map((symbol) => {
    const symSnaps = snapsBySym.get(symbol) || [];
    const symBars = barsBySym.get(symbol) || [];
    const symTrades = tradesBySym.get(symbol) || [];

    let wsBarsVol = 0;
    let barMidClose: number | null = null;
    let barLastTs: string | null = null;
    for (const b of symBars) {
      if (typeof b.d_vol === 'number' && Number.isFinite(b.d_vol) && b.d_vol > 0) {
        wsBarsVol += b.d_vol;
      }
      if (isFinitePos(b.mid_close)) {
        barMidClose = b.mid_close;
      }
      if (b.bar_ts) barLastTs = b.bar_ts;
    }

    if (symSnaps.length > 0) {
      let lastPrice: number | null = null;
      let lastMid: number | null = null;
      let cumVolMonotonic: number | null = null;
      let lateArrivalCount = 0;
      let duplicateCount = 0;
      let lastTs: string | null = null;

      for (const row of symSnaps) {
        const flags = splitFlags(row.flags);
        const isDuplicate = flags.includes('DUPLICATE');
        if (isDuplicate) {
          duplicateCount += 1;
          continue;
        }
        if (flags.includes('LATE_ARRIVAL')) {
          lateArrivalCount += 1;
        }
        if (isFinitePos(row.last_price)) {
          lastPrice = row.last_price;
        }
        if (isFinitePos(row.mid)) {
          lastMid = row.mid;
        }
        if (typeof row.cum_vol === 'number' && Number.isFinite(row.cum_vol) && row.cum_vol >= 0) {
          if (cumVolMonotonic === null) {
            cumVolMonotonic = row.cum_vol;
          } else if (row.cum_vol >= cumVolMonotonic) {
            cumVolMonotonic = row.cum_vol;
          } else {
            // Guard against non-monotonic stale/late arrival snapshots
            if (!flags.includes('LATE_ARRIVAL')) {
              lateArrivalCount += 1;
            }
          }
        }
        if (row.ts) lastTs = row.ts;
      }

      const wsMidClose = lastMid ?? barMidClose;
      const wsEffectivePrice = lastPrice ?? wsMidClose;
      return {
        symbol,
        group: groupOf(symbol),
        wsSourceKind: 'CURATED_SNAPSHOTS',
        wsLastPrice: lastPrice,
        wsMidClose,
        wsEffectivePrice,
        wsCumVol: cumVolMonotonic,
        wsBarsVol: Math.round(wsBarsVol),
        nSnaps: symSnaps.length,
        nBars: symBars.length,
        duplicatesDropped: duplicateCount,
        lateArrivalCount,
        lastTs: lastTs ?? barLastTs,
      };
    }

    if (symTrades.length > 0) {
      const recentHashes: string[] = [];
      let lastPrice: number | null = null;
      let cumVolMonotonic: number | null = null;
      let duplicatesDropped = 0;
      let lateArrivalCount = 0;
      let lastTs: string | null = null;

      // Sort by arrival_ts / seq if present
      const ordered = [...symTrades].sort((a, b) => {
        const ta = Date.parse(String(a.arrival_ts || a.data?.trading_time || '')) || 0;
        const tb = Date.parse(String(b.arrival_ts || b.data?.trading_time || '')) || 0;
        if (ta !== tb) return ta - tb;
        return Number(a.seq ?? 0) - Number(b.seq ?? 0);
      });

      for (const rec of ordered) {
        const payload = (rec.data || rec) as Record<string, any>;
        const sortedKeys = Object.keys(payload).sort();
        const canonical: Record<string, any> = {};
        for (const k of sortedKeys) canonical[k] = payload[k];
        const hash = crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 20);
        if (recentHashes.includes(hash)) {
          duplicatesDropped += 1;
          continue;
        }
        recentHashes.push(hash);
        if (recentHashes.length > 5) recentHashes.shift();

        const rawPx = Number(payload.price ?? rec.price);
        if (Number.isFinite(rawPx) && rawPx > 0) {
          lastPrice = rawPx >= 1_000_000 ? rawPx / 1000 : rawPx;
        }
        const rawVol = Number(payload.total_volume ?? rec.total_volume);
        if (Number.isFinite(rawVol) && rawVol >= 0) {
          if (cumVolMonotonic === null) {
            cumVolMonotonic = rawVol;
          } else if (rawVol >= cumVolMonotonic) {
            cumVolMonotonic = rawVol;
          } else {
            // LATE_ARRIVAL guard: preserve monotonic max cum_vol
            lateArrivalCount += 1;
          }
        }
        const tsCandidate = rec.arrival_ts || payload.trading_time;
        if (tsCandidate) lastTs = String(tsCandidate);
      }

      const wsEffectivePrice = lastPrice ?? barMidClose;
      return {
        symbol,
        group: groupOf(symbol),
        wsSourceKind: 'RAW_TRADE_GUARDED',
        wsLastPrice: lastPrice,
        wsMidClose: barMidClose,
        wsEffectivePrice,
        wsCumVol: cumVolMonotonic,
        wsBarsVol: Math.round(wsBarsVol),
        nSnaps: 0,
        nBars: symBars.length,
        duplicatesDropped,
        lateArrivalCount,
        lastTs: lastTs ?? barLastTs,
      };
    }

    return {
      symbol,
      group: groupOf(symbol),
      wsSourceKind: 'CURATED_BARS_ONLY',
      wsLastPrice: null,
      wsMidClose: barMidClose,
      wsEffectivePrice: barMidClose,
      wsCumVol: wsBarsVol > 0 ? Math.round(wsBarsVol) : null,
      wsBarsVol: Math.round(wsBarsVol),
      nSnaps: 0,
      nBars: symBars.length,
      duplicatesDropped: 0,
      lateArrivalCount: 0,
      lastTs: barLastTs,
    };
  });

  return { summaries, rawTradesScanned };
}

/**
 * Reconciles WS Curated end-of-session price & volume against official REST DailyOHLC bars.
 */
export function reconcileWsVsRest(params: {
  sessionDate: string;
  dataset: string;
  provider: string;
  market: string;
  checkedAtVn: string;
  restSource: 'LIVE_SSI_REST' | 'SAFE_FALLBACK';
  restMessage: string;
  wsSummaries: WsCuratedSymbolSummary[];
  restOhlcBySymbol: Record<string, RestDailyOhlcBar[]>;
  sessionQualityMeta?: { n_duplicates_dropped?: number; n_raw?: number; n_curated?: number } | null;
  sessionQualityRows?: Record<string, any>[];
  rawTradesScanned?: number;
}): CrossSourceReconciliationReport {
  const {
    sessionDate,
    dataset,
    provider,
    market,
    checkedAtVn,
    restSource,
    restMessage,
    wsSummaries,
    restOhlcBySymbol,
    sessionQualityMeta,
    sessionQualityRows = [],
    rawTradesScanned = 0,
  } = params;

  const qualityLateCount = sessionQualityRows
    .filter((r) => String(r.flags || '').includes('LATE_ARRIVAL'))
    .reduce((acc, r) => acc + Number(r.n || 0), 0);
  const qualityDupCount = Number(sessionQualityMeta?.n_duplicates_dropped ?? 0);

  const rows: ReconciliationSymbolRow[] = wsSummaries.map((ws) => {
    const restBars = restOhlcBySymbol[ws.symbol] || [];
    const exactBar = restBars.find((b) => normalizeRestDateToIso(b.tradingDate) === sessionDate) || null;
    const latestBar = !exactBar && restBars.length > 0 ? restBars[restBars.length - 1] : null;
    const chosenBar = exactBar || latestBar;
    const restDateMatched = Boolean(exactBar);

    const restClose = chosenBar
      ? scalePriceToVnd(chosenBar.close, ws.wsEffectivePrice ?? ws.wsMidClose)
      : null;
    const restVolume =
      chosenBar && typeof chosenBar.volume === 'number' && Number.isFinite(chosenBar.volume)
        ? chosenBar.volume
        : null;

    const deltaPriceBps =
      restDateMatched && isFinitePos(ws.wsEffectivePrice) && isFinitePos(restClose)
        ? ((ws.wsEffectivePrice - restClose) / restClose) * BPS
        : null;
    const absDeltaPriceBps = deltaPriceBps !== null ? Math.abs(deltaPriceBps) : null;
    const volumeCoveragePct =
      restDateMatched && ws.wsCumVol !== null && Number.isFinite(ws.wsCumVol) && isFinitePos(restVolume)
        ? (ws.wsCumVol / restVolume) * 100
        : null;

    const wsInternalPriceDiffBps =
      isFinitePos(ws.wsLastPrice) && isFinitePos(ws.wsMidClose)
        ? ((ws.wsLastPrice - ws.wsMidClose) / ws.wsMidClose) * BPS
        : null;
    const wsBarsCoveragePct =
      ws.wsCumVol !== null && ws.wsCumVol > 0 && ws.wsBarsVol > 0
        ? (ws.wsBarsVol / ws.wsCumVol) * 100
        : null;

    let status: ReconciliationRowStatus = 'INTERNAL_ONLY';
    let note = '';

    if (restSource === 'LIVE_SSI_REST' && restDateMatched) {
      const priceOk = absDeltaPriceBps !== null && absDeltaPriceBps <= 25;
      const volOk = volumeCoveragePct !== null && volumeCoveragePct >= 95 && volumeCoveragePct <= 105;
      if (priceOk && volOk) {
        status = 'MATCHED';
        note = 'Khớp chặt giữa WS curated và DailyOHLC REST chính thức.';
      } else if (!volOk && volumeCoveragePct !== null) {
        status = 'PARTIAL_COVERAGE';
        note =
          volumeCoveragePct < 95
            ? `Độ phủ KL ${volumeCoveragePct.toFixed(1)}% (<95%): phiên WS bắt đầu sau ATO hoặc ngắt giữa phiên.`
            : `KL WS vượt ${volumeCoveragePct.toFixed(1)}% so với DailyOHLC REST — kiểm tra đơn vị/reset.`;
      } else if (!priceOk && absDeltaPriceBps !== null) {
        status = 'PRICE_DRIFT';
        note = `Chênh giá ${absDeltaPriceBps.toFixed(1)} bps (>25 bps): thường do khớp ATC trên REST hoặc dừng stream trước đóng cửa.`;
      } else {
        status = 'REST_NO_BAR';
        note = 'Thiếu trường giá/KL hợp lệ để đối chiếu.';
      }
    } else if (restSource === 'LIVE_SSI_REST') {
      status = 'REST_NO_BAR';
      note = chosenBar
        ? `SSI REST chưa có thanh DailyOHLC đúng ngày ${sessionDate} (gần nhất: ${chosenBar.tradingDate}).`
        : `SSI REST không trả thanh DailyOHLC cho ${ws.symbol}.`;
    } else {
      status = 'INTERNAL_ONLY';
      note =
        ws.wsSourceKind === 'CURATED_SNAPSHOTS'
          ? 'Đã kiểm tra nội bộ Snapshot (last_price/cum_vol) ↔ Bars 1m.'
          : ws.wsSourceKind === 'RAW_TRADE_GUARDED'
            ? 'Đã quét raw ssi_trade (dedup + LATE_ARRIVAL guard) ↔ Bars 1m.'
            : 'Chỉ có Bars 1m curated trong phiên.';
    }

    return {
      symbol: ws.symbol,
      group: ws.group,
      wsSourceKind: ws.wsSourceKind,
      wsLastPrice: ws.wsLastPrice,
      wsMidClose: ws.wsMidClose,
      wsEffectivePrice: ws.wsEffectivePrice,
      wsCumVol: ws.wsCumVol,
      wsBarsVol: ws.wsBarsVol,
      restTradingDate: chosenBar ? chosenBar.tradingDate : null,
      restDateMatched,
      restClose,
      restVolume,
      deltaPriceBps,
      absDeltaPriceBps,
      volumeCoveragePct,
      wsInternalPriceDiffBps,
      wsBarsCoveragePct,
      duplicatesDropped: ws.duplicatesDropped,
      lateArrivalCount: ws.lateArrivalCount,
      lastTs: ws.lastTs,
      status,
      note,
    };
  });

  const absDeltas = rows
    .map((r) => r.absDeltaPriceBps)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const volCovs = rows
    .map((r) => r.volumeCoveragePct)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const barCovs = rows
    .map((r) => r.wsBarsCoveragePct)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const matchedCount = rows.filter((r) => r.status === 'MATCHED').length;
  const partialCoverageCount = rows.filter((r) => r.status === 'PARTIAL_COVERAGE').length;
  const priceDriftCount = rows.filter((r) => r.status === 'PRICE_DRIFT').length;
  const restNoBarCount = rows.filter((r) => r.status === 'REST_NO_BAR').length;
  const internalOnlyCount = rows.filter((r) => r.status === 'INTERNAL_ONLY').length;
  const restMatchedDateCount = rows.filter((r) => r.restDateMatched).length;

  const medianAbsDeltaPriceBps = calcMedian(absDeltas);
  const maxAbsDeltaPriceBps = absDeltas.length ? Math.max(...absDeltas) : null;
  const medianVolumeCoveragePct = calcMedian(volCovs);
  const minVolumeCoveragePct = volCovs.length ? Math.min(...volCovs) : null;
  const medianWsBarsCoveragePct = calcMedian(barCovs);

  const rowSumDup = rows.reduce((s, r) => s + r.duplicatesDropped, 0);
  const rowSumLate = rows.reduce((s, r) => s + r.lateArrivalCount, 0);
  const totalDuplicatesDropped = Math.max(rowSumDup, qualityDupCount);
  const totalLateArrivals = Math.max(rowSumLate, qualityLateCount);

  let narrativeVerdict = '';
  if (restSource === 'LIVE_SSI_REST' && restMatchedDateCount > 0) {
    narrativeVerdict = `Đã đối chiếu ${restMatchedDateCount}/${rows.length} mã với DailyOHLC REST SSI ngày ${sessionDate}: ${matchedCount} mã khớp chặt, trung vị |Δ Price| = ${medianAbsDeltaPriceBps !== null ? `${medianAbsDeltaPriceBps.toFixed(1)} bps` : '—'}, trung vị độ phủ KL = ${medianVolumeCoveragePct !== null ? `${medianVolumeCoveragePct.toFixed(1)}%` : '—'} (sau loại ${totalDuplicatesDropped.toLocaleString('en-US')} bản ghi lặp & guard ${totalLateArrivals.toLocaleString('en-US')} LATE_ARRIVAL).`;
  } else if (restSource === 'LIVE_SSI_REST') {
    narrativeVerdict = `Đã gọi SSI REST DailyOHLC nhưng chưa có thanh khớp đúng ngày ${sessionDate}; đã hoàn tất kiểm chứng nội bộ WS curated (loại ${totalDuplicatesDropped.toLocaleString('en-US')} trùng lặp, guard ${totalLateArrivals.toLocaleString('en-US')} LATE_ARRIVAL).`;
  } else {
    narrativeVerdict = `Chưa bật khóa SSI REST trên server (hoặc đang xem tập ${dataset}): đã tự động tổng hợp WS curated (cum_vol sau dedup ${totalDuplicatesDropped.toLocaleString('en-US')} gói lặp & guard ${totalLateArrivals.toLocaleString('en-US')} LATE_ARRIVAL) và đối chiếu chéo với Bars 1 phút (trung vị độ phủ Bars/WS = ${medianWsBarsCoveragePct !== null ? `${medianWsBarsCoveragePct.toFixed(1)}%` : '—'}). Nạp SSI_API_KEY/SSI_API_SECRET để so trực tiếp với DailyOHLC chính thức.`;
  }

  return {
    sessionDate,
    dataset,
    provider,
    market,
    restSource,
    restMessage,
    checkedAtVn,
    summary: {
      totalSymbols: rows.length,
      restMatchedDateCount,
      matchedCount,
      partialCoverageCount,
      priceDriftCount,
      restNoBarCount,
      internalOnlyCount,
      medianAbsDeltaPriceBps,
      maxAbsDeltaPriceBps,
      medianVolumeCoveragePct,
      minVolumeCoveragePct,
      medianWsBarsCoveragePct,
      totalDuplicatesDropped,
      totalLateArrivals,
      totalRawTradesScanned: rawTradesScanned,
      narrativeVerdict,
    },
    rows,
  };
}
