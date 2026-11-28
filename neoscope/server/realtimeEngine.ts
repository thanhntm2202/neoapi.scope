import fs from 'node:fs';
import path from 'node:path';
import {
  Auth,
  Config as SsiConfig,
  Data as SsiData,
  Stream as SsiStream,
  type DataMessage,
} from '@ssi.developer/ssi-sdk';
import {
  dataCache,
  groupOf,
  listSessionDirs,
  loadSettings,
  REPO_ROOT,
} from '../src/server/store.js';
import type { NeoScopeSettings } from '../src/server/types.js';
import { loadSettings as loadProviderSettings } from './config.ts';
import {
  authenticateSsiToken,
  inspectProviderReadiness,
  preserveSsiQuotePriceOrSentinel,
  scaleSsiTradePrice,
  TokenBucketLimiter,
  type SsiCredentialStatus,
} from './ssiFastConnect.ts';
import {
  readRawStockRecords,
  StreamingRawNormalizer,
  type RawReplayFrame,
  type RawStreamRecord,
  type StreamingMadAlert,
} from './rawReplay.ts';
import {
  flushLiveSessionArchive,
  type LiveIndexRow,
} from './liveArchive.ts';
import { computeThreeLevelSpreads } from '../src/lib/spreadLevels.js';
import type { SymbolSignal } from '../src/lib/symbolFilter.js';

export type RealtimeSourceMode = 'AUTO_RAW_STREAM' | 'LIVE_SSI_API' | 'LIVE_NEO_API';
export type RealtimeSpeed = 1 | 5 | 20;

const LIVE_REST_POLL_INTERVAL_MS = 30_000;
const WS_CONNECT_TIMEOUT_MS = 4_000;

function vnDateParts(nowMs = Date.now()): { isoDate: string; slashDate: string } {
  const isoDate = new Date(nowMs + 7 * 3600 * 1000).toISOString().slice(0, 10);
  return { isoDate, slashDate: isoDate.replace(/-/g, '/') };
}

function shiftVnDays(nowMs: number, deltaDays: number): { isoDate: string; slashDate: string } {
  return vnDateParts(nowMs + deltaDays * 86_400_000);
}

function normalizeSsiDateOnly(raw: string | undefined): { isoDate: string; slashDate: string } | null {
  if (!raw) return null;
  const s = String(raw).trim();
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (ymd) {
    const isoDate = `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
    return { isoDate, slashDate: isoDate.replace(/-/g, '/') };
  }
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(s);
  if (dmy) {
    const isoDate = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    return { isoDate, slashDate: isoDate.replace(/-/g, '/') };
  }
  return null;
}

function parseSsiDateTimeToIso(
  raw: string | undefined,
  defaultTimeHms = '14:45:00',
  fallbackIsoDate?: string,
): string {
  const s = String(raw || '').trim();
  const baseIsoDate = fallbackIsoDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackIsoDate)
    ? fallbackIsoDate
    : vnDateParts().isoDate;
  if (!s) {
    if (fallbackIsoDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackIsoDate)) {
      const ms = Date.parse(`${fallbackIsoDate}T${defaultTimeHms}+07:00`);
      if (Number.isFinite(ms)) return new Date(ms).toISOString();
    }
    return new Date().toISOString();
  }
  // Already ISO with timezone
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(s)) {
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  const ymdHms = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(s);
  if (ymdHms) {
    const isoDate = `${ymdHms[1]}-${ymdHms[2].padStart(2, '0')}-${ymdHms[3].padStart(2, '0')}`;
    const hh = (ymdHms[4] ?? defaultTimeHms.slice(0, 2)).padStart(2, '0');
    const mm = (ymdHms[5] ?? defaultTimeHms.slice(3, 5)).padStart(2, '0');
    const ss = (ymdHms[6] ?? defaultTimeHms.slice(6, 8)).padStart(2, '0');
    const ms = Date.parse(`${isoDate}T${hh}:${mm}:${ss}+07:00`);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  const dmyHms = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(s);
  if (dmyHms) {
    const isoDate = `${dmyHms[3]}-${dmyHms[2].padStart(2, '0')}-${dmyHms[1].padStart(2, '0')}`;
    const hh = (dmyHms[4] ?? defaultTimeHms.slice(0, 2)).padStart(2, '0');
    const mm = (dmyHms[5] ?? defaultTimeHms.slice(3, 5)).padStart(2, '0');
    const ss = (dmyHms[6] ?? defaultTimeHms.slice(6, 8)).padStart(2, '0');
    const ms = Date.parse(`${isoDate}T${hh}:${mm}:${ss}+07:00`);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  // Bare HH:MM:SS (some live WS frames emit only time)
  const hmsOnly = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(s);
  if (hmsOnly) {
    const ms = Date.parse(
      `${baseIsoDate}T${hmsOnly[1].padStart(2, '0')}:${hmsOnly[2]}:${hmsOnly[3]}+07:00`,
    );
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

export interface RealtimeTickRow {
  ts: string;
  ts_ms: number;
  seq: number;
  symbol: string;
  session: string;
  mid: number | null;
  ref: number | null;
  last_price: number | null;
  spread_bps: number | null;
  depth_bid_vnd: number | null;
  depth_ask_vnd: number | null;
  obi: number | null;
  microprice: number | null;
  d_vol: number | null;
  d_val: number | null;
  cum_vol: number | null;
  d_f_net_val: number | null;
  f_remain: number | null;
  f_room: number | null;
  bid1: number | null;
  bid2: number | null;
  bid3: number | null;
  ask1: number | null;
  ask2: number | null;
  ask3: number | null;
  bidvol1: number | null;
  bidvol2: number | null;
  bidvol3: number | null;
  askvol1: number | null;
  askvol2: number | null;
  askvol3: number | null;
}

export interface RealtimeBarLhsRow {
  symbol: string;
  group: 'large' | 'thin';
  session_date: string;
  bar_ts: string;
  bar_ts_ms: number;
  lhs: number | null;
  spread_bps: number | null;
  depth_bid_vnd: number | null;
  depth_ask_vnd: number | null;
  r_tightness: number | null;
  r_depth: number | null;
  r_immediacy: number | null;
  r_stability: number | null;
  r_balance: number | null;
  ret_bps: number | null;
  d_val: number | null;
  d_val_signed?: number | null;
  d_vol: number | null;
  obi_mean: number | null;
}

export interface RealtimeWatchlistRow {
  symbol: string;
  groupLabel: string;
  group: 'large' | 'thin';
  lhsSeries: number[];
  midLast: number | null;
  spreadBps: number | null;
  spreadL1Bps: number | null;
  spreadL2Bps: number | null;
  spreadL3Bps: number | null;
  spreadStepBps: number | null;
  volatilityBps: number | null;
  depthBidB: number | null;
  obi: number | null;
  cumVolM: number | null;
  foreignRemain: number | null;
  foreignRoom: number | null;
  foreignRemainPct: number | null;
  foreignRemainValueVnd: number | null;
  foreignNetVal: number | null;
  foreignFlowSource?: 'CONFIRMED' | 'DERIVED_ROOM' | 'MISSING';
  alertCount: number;
  rareAlertCount: number;
}

export interface RealtimeAlertItem {
  id: string;
  symbol: string;
  session_date: string;
  ts: string;
  ts_ms: number;
  type: string;
  priority: 'P1' | 'P2' | 'P3';
  z: number;
  pct: number;
  observed: number | null;
  median: number | null;
  persistence: number;
  message: string;
  source: 'MAD_STREAM' | 'ROOM_VELOCITY';
}

export interface RealtimeTrapEvent {
  seq: number;
  symbol: string;
  arrivalTs: string;
  arrivalTsVn: string;
  sessionPhase: string;
  traps: string[];
}

export interface RealtimeKpis {
  symbolCount: number;
  spreadNow: number | null;
  depthNow: number | null;
  lhsNow: number | null;
  alertCount: number;
  rareCount: number;
}

export interface RealtimeSnapshotPayload {
  seq: number;
  running: boolean;
  speed: RealtimeSpeed;
  sourceMode: RealtimeSourceMode;
  provider: 'SYNTHETIC' | 'SSI' | 'NEO';
  sessionDate: string;
  serverTimeVn: string;
  latestEventTsVn: string;
  tickRateMsgPerSec: number;
  apiConnected: boolean;
  apiNote: string;
  cycleCount: number;
  stats: {
    rawCount: number;
    curatedCount: number;
    duplicateCount: number;
    trapCount: number;
    alertCount: number;
  };
  kpis: RealtimeKpis;
  watchlist: RealtimeWatchlistRow[];
  barsLhs: RealtimeBarLhsRow[];
  indices: LiveIndexRow[];
  symbolSignals: SymbolSignal[];
  recentAlerts: RealtimeAlertItem[];
  recentTraps: RealtimeTrapEvent[];
  latestFrame: RawReplayFrame | null;
  ticksBySymbol: Record<string, RealtimeTickRow[]>;
  latestTickBySymbol: Record<string, RealtimeTickRow>;
}

export interface RealtimeDeltaPayload {
  seq: number;
  running: boolean;
  speed: RealtimeSpeed;
  sourceMode: RealtimeSourceMode;
  provider: 'SYNTHETIC' | 'SSI' | 'NEO';
  sessionDate: string;
  serverTimeVn: string;
  latestEventTsVn: string;
  tickRateMsgPerSec: number;
  apiConnected: boolean;
  apiNote: string;
  cycleCount: number;
  stats: RealtimeSnapshotPayload['stats'];
  kpis: RealtimeKpis;
  watchlist: RealtimeWatchlistRow[];
  indices: LiveIndexRow[];
  symbolSignals: SymbolSignal[];
  latestBars: RealtimeBarLhsRow[];
  newTicks: RealtimeTickRow[];
  newAlerts: RealtimeAlertItem[];
  newTraps: RealtimeTrapEvent[];
  latestFrame: RawReplayFrame | null;
  latestTickBySymbol: Record<string, RealtimeTickRow>;
}

export interface MinuteBarEntry {
  barTsMs: number;
  barTs: string;
  spreadBpsSum: number;
  spreadBpsCount: number;
  spreadSamples: number[];
  depthBidSum: number;
  depthAskSum: number;
  depthCount: number;
  obiAbsSum: number;
  obiSignedSum?: number;
  obiCount: number;
  firstMid: number | null;
  lastMid: number | null;
  dValSum: number;
  dValSignedSum?: number;
  dVolSum: number;
  retBps: number | null;
}

export interface CrossSectionalLhsResult {
  lhs: number | null;
  r_tightness: number | null;
  r_depth: number | null;
  r_immediacy: number | null;
  r_stability: number | null;
  r_balance: number | null;
  volatilityBps: number | null;
}

const COMP_KEYS = ['tightness', 'depth', 'immediacy', 'stability', 'balance'] as const;

function vnTimeString(nowMs = Date.now()): string {
  return (
    new Date(nowMs + 7 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' (UTC+7)'
  );
}

function sampleStd(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let sumSq = 0;
  for (const v of values) sumSq += (v - mean) ** 2;
  return Math.sqrt(sumSq / (values.length - 1));
}

function medianOf(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
}

/**
 * Compute pandas-equivalent `.rank(pct=True)` across valid finite entries.
 * Ties receive average rank; returned scores lie in [1/N, 1].
 */
function percentileRanks(valuesBySym: Map<string, number | null>): Map<string, number | null> {
  const valid: { sym: string; val: number }[] = [];
  const out = new Map<string, number | null>();
  for (const [sym, val] of valuesBySym.entries()) {
    if (val !== null && Number.isFinite(val)) {
      valid.push({ sym, val });
    } else {
      out.set(sym, null);
    }
  }
  const n = valid.length;
  if (n === 0) return out;
  valid.sort((a, b) => a.val - b.val);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && Math.abs(valid[j + 1].val - valid[i].val) <= 1e-12) {
      j += 1;
    }
    const avgRank1Based = (i + 1 + (j + 1)) / 2;
    const pct = avgRank1Based / n;
    for (let k = i; k <= j; k++) {
      out.set(valid[k].sym, pct);
    }
    i = j + 1;
  }
  return out;
}

/**
 * Pure TypeScript equivalent of `src/neoscope/analytics/lhs.py`:
 * Evaluates 5 liquidity dimensions over the trailing rolling minute-bar window
 * and ranks cross-sectionally across active watchlist symbols into LHS [0, 100].
 */
export function computeRealtimeCrossSectionalLhs(
  barsBySymbol: Map<string, MinuteBarEntry[]>,
  weights: Partial<Record<(typeof COMP_KEYS)[number], number>> = {},
  windowSize = 15,
  minBars = 2,
): Map<string, CrossSectionalLhsResult> {
  const w: Record<(typeof COMP_KEYS)[number], number> = {
    tightness: weights.tightness ?? 1,
    depth: weights.depth ?? 1,
    immediacy: weights.immediacy ?? 1,
    stability: weights.stability ?? 1,
    balance: weights.balance ?? 1,
  };

  const rawComp: Record<(typeof COMP_KEYS)[number], Map<string, number | null>> = {
    tightness: new Map(),
    depth: new Map(),
    immediacy: new Map(),
    stability: new Map(),
    balance: new Map(),
  };
  const volMap = new Map<string, number | null>();

  for (const [sym, bars] of barsBySymbol.entries()) {
    const win = bars.slice(-windowSize);
    const rets = win
      .map((b) => b.retBps)
      .filter((r): r is number => r !== null && Number.isFinite(r));
    volMap.set(sym, sampleStd(rets));

    if (win.length < minBars) {
      for (const k of COMP_KEYS) rawComp[k].set(sym, null);
      continue;
    }

    const barSpreadMeans: number[] = [];
    const spreadSamplesAll: number[] = [];
    const barDepthAvg: number[] = [];
    const barObiAbs: number[] = [];
    let absRetSum = 0;
    let valSum = 0;

    for (const b of win) {
      if (b.spreadBpsCount > 0) {
        barSpreadMeans.push(b.spreadBpsSum / b.spreadBpsCount);
      }
      for (const sp of b.spreadSamples) {
        if (Number.isFinite(sp)) spreadSamplesAll.push(sp);
      }
      if (b.depthCount > 0) {
        const avgBid = b.depthBidSum / b.depthCount;
        const avgAsk = b.depthAskSum / b.depthCount;
        barDepthAvg.push((avgBid + avgAsk) / 2);
      }
      if (b.obiCount > 0) {
        barObiAbs.push(b.obiAbsSum / b.obiCount);
      }
      if (b.retBps !== null && Number.isFinite(b.retBps)) {
        absRetSum += Math.abs(b.retBps);
      }
      valSum += Math.max(0, b.dValSum);
    }

    // Tightness: -mean(spread_bps)
    rawComp.tightness.set(
      sym,
      barSpreadMeans.length
        ? -(barSpreadMeans.reduce((a, b) => a + b, 0) / barSpreadMeans.length)
        : null,
    );

    // Depth: log1p(mean(depth))
    rawComp.depth.set(
      sym,
      barDepthAvg.length
        ? Math.log1p(Math.max(0, barDepthAvg.reduce((a, b) => a + b, 0) / barDepthAvg.length))
        : null,
    );

    // Immediacy: -sum(|ret_bps|) / (sum(d_val)/1e9)
    const valB = valSum / 1e9;
    rawComp.immediacy.set(sym, valB > 1e-9 ? -(absRetSum / valB) : null);

    // Stability: -std(spread)
    const sd = sampleStd(spreadSamplesAll.length >= 2 ? spreadSamplesAll : barSpreadMeans);
    rawComp.stability.set(sym, sd !== null ? -sd : barSpreadMeans.length >= 1 ? 0 : null);

    // Balance: -mean(|obi|)
    rawComp.balance.set(
      sym,
      barObiAbs.length ? -(barObiAbs.reduce((a, b) => a + b, 0) / barObiAbs.length) : null,
    );
  }

  const ranks: Record<(typeof COMP_KEYS)[number], Map<string, number | null>> = {
    tightness: percentileRanks(rawComp.tightness),
    depth: percentileRanks(rawComp.depth),
    immediacy: percentileRanks(rawComp.immediacy),
    stability: percentileRanks(rawComp.stability),
    balance: percentileRanks(rawComp.balance),
  };

  const out = new Map<string, CrossSectionalLhsResult>();
  for (const sym of barsBySymbol.keys()) {
    let wSum = 0;
    let wrSum = 0;
    for (const k of COMP_KEYS) {
      const r = ranks[k].get(sym) ?? null;
      if (r !== null && Number.isFinite(r) && w[k] > 0) {
        wSum += w[k];
        wrSum += w[k] * r;
      }
    }
    const lhs = wSum > 0 ? Math.max(0, Math.min(100, (100 * wrSum) / wSum)) : null;
    out.set(sym, {
      lhs,
      r_tightness: ranks.tightness.get(sym) ?? null,
      r_depth: ranks.depth.get(sym) ?? null,
      r_immediacy: ranks.immediacy.get(sym) ?? null,
      r_stability: ranks.stability.get(sym) ?? null,
      r_balance: ranks.balance.get(sym) ?? null,
      volatilityBps: volMap.get(sym) ?? null,
    });
  }
  return out;
}

const SPEED_CONFIG: Record<RealtimeSpeed, { intervalMs: number; batchSize: number }> = {
  1: { intervalMs: 900, batchSize: 4 },
  5: { intervalMs: 400, batchSize: 8 },
  20: { intervalMs: 160, batchSize: 14 },
};

const MAX_TICKS_PER_SYMBOL = 160;
const MAX_BARS_PER_SYMBOL = 260;
const MAX_RECENT_ALERTS = 60;
const MAX_RECENT_TRAPS = 25;

export class RealtimeSurveillanceEngine {
  private settings: NeoScopeSettings;
  private normalizer = new StreamingRawNormalizer({ persistenceN: 3, cooldownMs: 45_000 });
  private records: RawStreamRecord[] = [];
  private cursor = 0;
  private cycleCount = 1;
  private sessionDate = '';

  private running = true;
  private speed: RealtimeSpeed = 1;
  private sourceMode: RealtimeSourceMode = 'AUTO_RAW_STREAM';
  private liveProvider: 'SYNTHETIC' | 'SSI' | 'NEO';
  private apiConnected = false;
  private apiNote = 'Đang chạy luồng tự động từ RAW (.jsonl.gz)';

  private seq = 0;
  private latestFrame: RawReplayFrame | null = null;
  private latestEventTs = '';
  private timer: NodeJS.Timeout | null = null;
  private livePollTimer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private consecutivePollFailures = 0;
  private lastAutoProbeMs = 0;
  private recentDispatchTimestampsMs: number[] = [];

  private ticksBySymbol = new Map<string, RealtimeTickRow[]>();
  private barsBySymbol = new Map<string, MinuteBarEntry[]>();
  private barRowsHistoryBySymbol = new Map<string, RealtimeBarLhsRow[]>();
  private lhsSeriesBySymbol = new Map<string, number[]>();
  private latestLhsBySymbol = new Map<string, CrossSectionalLhsResult>();
  private alertCountBySymbol = new Map<string, { total: number; rare: number }>();
  private foreignNetSumBySymbol = new Map<string, number>();
  private foreignNetCntBySymbol = new Map<string, number>();
  private foreignFlowSourceBySymbol = new Map<string, 'CONFIRMED' | 'DERIVED_ROOM'>();
  private lastForeignRemainBySymbol = new Map<string, { pct: number; tsMs: number }>();
  private lastRoomAlertTsBySymbol = new Map<string, number>();
  private recentAlerts: RealtimeAlertItem[] = [];
  private recentTraps: RealtimeTrapEvent[] = [];

  private readonly subscribers = new Set<(delta: RealtimeDeltaPayload) => void>();
  private readonly restLimiter = new TokenBucketLimiter(5);
  private readonly enableLiveProbe: boolean;
  private readonly persistArchive: boolean;
  private readonly dataDir: string;
  private neoToken: { token: string; expiresAtMs: number } | null = null;
  private ssiToken: { token: string; expiresAtMs: number; baseUrl: string; apiVersion: 'v3' | 'v2' } | null = null;
  private ssiAuth: Auth | null = null;
  private ssiData: SsiData | null = null;
  private ssiStream: SsiStream | null = null;
  private ssiWsConnected = false;
  private manualRawOverride = false;
  private masterRefBySymbol = new Map<string, { refPrice?: number; ceiling?: number; floor?: number; tradingDate?: string }>();
  private lastRestBarKeyBySymbol = new Map<string, string>();
  private lastSummaryFpBySymbol = new Map<string, string>();
  private lastBookBySymbol = new Map<
    string,
    {
      sessionDate: string;
      mid: number | null;
      spread_bps: number | null;
      depth_bid_vnd: number | null;
      depth_ask_vnd: number | null;
      obi: number | null;
      microprice: number | null;
      bid1: number | null;
      bid2: number | null;
      bid3: number | null;
      ask1: number | null;
      ask2: number | null;
      ask3: number | null;
      bidvol1: number | null;
      bidvol2: number | null;
      bidvol3: number | null;
      askvol1: number | null;
      askvol2: number | null;
      askvol3: number | null;
    }
  >();
  private lastRoomBySymbol = new Map<string, { sessionDate: string; f_remain: number | null; f_room: number | null }>();
  private lastTradeBySymbol = new Map<string, { sessionDate: string; last_price: number | null; cum_vol: number | null }>();
  private indicesBySession = new Map<string, LiveIndexRow[]>();
  private pendingRawStockByDate = new Map<string, RawStreamRecord[]>();
  private pendingRawIndexByDate = new Map<string, RawStreamRecord[]>();
  private qualityFlagCounts = new Map<string, number>();
  private flushInFlight: Promise<{ ok: boolean; sessionDate: string; recordsFlushed: number }> | null = null;
  private lastFlushMs = 0;

  constructor(
    datasetOverride?: string,
    opts?: { enableLiveProbe?: boolean; persistArchive?: boolean; dataDir?: string },
  ) {
    this.settings = loadSettings(datasetOverride);
    this.liveProvider = this.settings.provider;
    this.enableLiveProbe = opts?.enableLiveProbe ?? true;
    this.persistArchive = opts?.persistArchive ?? false;
    this.dataDir = opts?.dataDir || path.join(REPO_ROOT, 'data');
  }

  async start(): Promise<void> {
    const isDefaultDataDir = this.dataDir === path.join(REPO_ROOT, 'data');
    const dirs = listSessionDirs(this.settings.dataset_mode, this.dataDir);
    const chosen = dirs.length ? dirs[dirs.length - 1] : null;
    if (chosen) {
      this.sessionDate = chosen.date;
      const rawDir = chosen.rawDir;
      let loaded = await readRawStockRecords({
        rawSessionDir: rawDir,
        symbol: 'ALL',
        startPhase: 'LO_AM',
        maxRecords: 2400,
      });
      if (!loaded.length) {
        loaded = await readRawStockRecords({
          rawSessionDir: rawDir,
          symbol: 'ALL',
          startPhase: 'ALL',
          maxRecords: 2400,
        });
      }
      this.records = loaded;
    }

    // Fallback to curated latest snapshot if raw archive is unavailable
    if (!this.records.length && this.sessionDate && isDefaultDataDir) {
      const snaps = await dataCache.getSnaps(this.settings, this.sessionDate);
      this.records = snaps.slice(0, 800).map((s, idx) => ({
        seq: Number(s.seq ?? idx + 1),
        arrival_ts: s.ts,
        channel: 'curated:fallback',
        data: {
          symbol: s.symbol,
          event_ts: s.ts,
          refPrice: s.ref,
          floorPrice: s.floor,
          ceilingPrice: s.ceiling,
          bidPrice1: s.bid1,
          bidVol1: s.bidvol1,
          bidPrice2: s.bid2,
          bidVol2: s.bidvol2,
          bidPrice3: s.bid3,
          bidVol3: s.bidvol3,
          askPrice1: s.ask1,
          askVol1: s.askvol1,
          askPrice2: s.ask2,
          askVol2: s.askvol2,
          askPrice3: s.ask3,
          askVol3: s.askvol3,
          closePrice: s.last_price,
          totalTradingVolume: s.cum_vol,
          totalTradingValue: s.cum_val,
          foreignRemain: s.f_remain,
          foreignRoom: s.f_room,
          foreignNetValue: s.d_f_net_val,
        },
      }));
    }

    // Synchronous warmup so page load has all 8 symbols, LHS scores, DOM, and tape immediately
    if (this.records.length) {
      const warmupCount = Math.min(200, Math.max(48, Math.floor(this.records.length * 0.14)));
      this.ingestRecordBatch(this.records.slice(0, warmupCount), false);
      this.cursor = warmupCount % this.records.length;
    }

    if (this.sessionDate && isDefaultDataDir && !(this.indicesBySession.get(this.sessionDate)?.length)) {
      const existingIndices = await dataCache.getIndices(this.settings, this.sessionDate).catch(() => []);
      if (existingIndices.length) {
        const mapped: LiveIndexRow[] = existingIndices.map((r: any) => ({
          ts: String(r.ts || ''),
          ts_ms: Number(r.ts_ms ?? Date.parse(String(r.ts || ''))),
          session_date: String(r.session_date || this.sessionDate),
          index_code: String(r.index_code || 'VNINDEX'),
          index_value: r.index_value != null ? Number(r.index_value) : null,
          change: r.change != null ? Number(r.change) : null,
          change_pct: r.change_pct != null ? Number(r.change_pct) : null,
          advances: r.advances != null ? Number(r.advances) : null,
          declines: r.declines != null ? Number(r.declines) : null,
          no_change: r.no_change != null ? Number(r.no_change) : null,
          ceilings: r.ceilings != null ? Number(r.ceilings) : null,
          floors: r.floors != null ? Number(r.floors) : null,
          total_vol: r.total_vol != null ? Number(r.total_vol) : null,
          total_val: r.total_val != null ? Number(r.total_val) : null,
        }));
        this.indicesBySession.set(this.sessionDate, mapped);
      }
    }

    if (this.enableLiveProbe) {
      await this.probeLiveProviders().catch(() => {});
    }
    this.scheduleLoop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.livePollTimer) {
      clearInterval(this.livePollTimer);
      this.livePollTimer = null;
    }
    if (this.ssiStream) {
      void this.ssiStream.disconnect().catch(() => {});
      this.ssiStream = null;
    }
    this.ssiWsConnected = false;
  }

  private scheduleLoop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.running) return;
    const cfg = SPEED_CONFIG[this.speed];
    this.timer = setInterval(() => {
      if (!this.running || this.sourceMode !== 'AUTO_RAW_STREAM') return;
      this.stepBatch(cfg.batchSize);
    }, cfg.intervalMs);
    this.timer.unref?.();
  }

  private clearSurveillanceState(newSessionDate?: string): void {
    this.normalizer = new StreamingRawNormalizer({ persistenceN: 3, cooldownMs: 45_000 });
    this.ticksBySymbol.clear();
    this.barsBySymbol.clear();
    this.barRowsHistoryBySymbol.clear();
    this.lhsSeriesBySymbol.clear();
    this.latestLhsBySymbol.clear();
    this.alertCountBySymbol.clear();
    this.foreignNetSumBySymbol.clear();
    this.foreignNetCntBySymbol.clear();
    this.foreignFlowSourceBySymbol.clear();
    this.lastForeignRemainBySymbol.clear();
    this.lastRoomAlertTsBySymbol.clear();
    this.lastBookBySymbol.clear();
    this.lastRoomBySymbol.clear();
    this.lastTradeBySymbol.clear();
    this.qualityFlagCounts.clear();
    this.recentAlerts = [];
    this.recentTraps = [];
    this.recentDispatchTimestampsMs = [];
    this.lastRestBarKeyBySymbol.clear();
    this.lastSummaryFpBySymbol.clear();
    this.latestFrame = null;
    this.latestEventTs = '';
    if (newSessionDate) this.sessionDate = newSessionDate;
  }

  subscribe(listener: (delta: RealtimeDeltaPayload) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  pause(): void {
    this.running = false;
    this.scheduleLoop();
    this.emitEmptyControlDelta();
  }

  resume(): void {
    this.running = true;
    this.scheduleLoop();
    if (this.sourceMode === 'LIVE_SSI_API') {
      void this.runLivePollCycle().catch(() => {});
    }
    this.emitEmptyControlDelta();
  }

  setSpeed(next: RealtimeSpeed): void {
    this.speed = next;
    this.scheduleLoop();
    this.emitEmptyControlDelta();
  }

  reset(): void {
    this.cursor = 0;
    this.cycleCount = 1;
    this.seq = 0;
    this.clearSurveillanceState();

    if (this.sourceMode === 'LIVE_SSI_API') {
      void this.seedOrRefreshSsiRest({ resetState: true, emitDelta: true }).catch(() => {});
      this.emitEmptyControlDelta();
      return;
    }

    if (this.records.length) {
      const warmupCount = Math.min(200, Math.max(48, Math.floor(this.records.length * 0.14)));
      this.ingestRecordBatch(this.records.slice(0, warmupCount), false);
      this.cursor = warmupCount % this.records.length;
    }
    this.emitEmptyControlDelta();
  }

  async switchToRawStream(): Promise<void> {
    this.manualRawOverride = true;
    const prevStream = this.ssiStream;
    this.ssiStream = null;
    if (prevStream) {
      await prevStream.disconnect().catch(() => {});
    }
    this.ssiWsConnected = false;
    this.apiConnected = false;
    this.sourceMode = 'AUTO_RAW_STREAM';

    // Load rich intraday L1-L3 RAW replay records (from SYNTHETIC when coming from REST/LIVE)
    if (this.liveProvider !== 'SYNTHETIC' || this.records.length < 100) {
      const synthSettings = loadSettings('SYNTHETIC');
      const dirs = listSessionDirs('SYNTHETIC', this.dataDir);
      const chosen = dirs.length ? dirs[dirs.length - 1] : null;
      if (chosen) {
        const loaded = await readRawStockRecords({
          rawSessionDir: chosen.rawDir,
          symbol: 'ALL',
          startPhase: 'LO_AM',
          maxRecords: 2400,
        });
        if (loaded.length) {
          this.records = loaded;
          this.sessionDate = chosen.date;
          this.settings = synthSettings;
          this.liveProvider = 'SYNTHETIC';
        }
      }
    }

    this.running = true;
    this.apiNote = `Đang phát lại luồng RAW ${this.sessionDate || ''} liên tục (chế độ chạy thử ngoài giờ HOSE).`;
    this.reset();
    this.scheduleLoop();
  }

  private emitEmptyControlDelta(): void {
    if (!this.subscribers.size) return;
    const delta = this.buildDeltaPayload([], [], [], []);
    for (const fn of this.subscribers) {
      try {
        fn(delta);
      } catch {
        // ignore listener failure
      }
    }
  }

  stepBatch(batchSize = SPEED_CONFIG[this.speed].batchSize): RealtimeDeltaPayload | null {
    if (!this.records.length) return null;
    const batch: RawStreamRecord[] = [];
    for (let i = 0; i < batchSize; i++) {
      if (this.cursor >= this.records.length) {
        this.cursor = 0;
        this.cycleCount += 1;
        this.normalizer.resetCycleState();
      }
      batch.push(this.records[this.cursor]);
      this.cursor += 1;
    }
    return this.ingestRecordBatch(batch, true);
  }

  ingestExternalRecord(rec: RawStreamRecord): RealtimeDeltaPayload | null {
    return this.ingestRecordBatch([rec], true);
  }

  private ingestRecordBatch(batch: RawStreamRecord[], emit: boolean): RealtimeDeltaPayload {
    const newTicks: RealtimeTickRow[] = [];
    const newAlerts: RealtimeAlertItem[] = [];
    const newTraps: RealtimeTrapEvent[] = [];
    const touchedBarTsBySymbol = new Map<string, Set<number>>();
    const nowMs = Date.now();
    this.recentDispatchTimestampsMs.push(
      ...Array.from({ length: batch.length }, () => nowMs),
    );
    const cutoff = nowMs - 10_000;
    this.recentDispatchTimestampsMs = this.recentDispatchTimestampsMs.filter((t) => t >= cutoff);

    for (const rec of batch) {
      const frame = this.normalizer.processRecord(rec);
      if (!frame) continue;
      this.latestFrame = frame;
      if (frame.arrivalTs) this.latestEventTs = frame.arrivalTs;

      const frameVnDate = frame.arrivalTs
        ? vnDateParts(Number.isFinite(Date.parse(frame.arrivalTs)) ? Date.parse(frame.arrivalTs) : nowMs).isoDate
        : '';

      if (
        this.sourceMode === 'LIVE_SSI_API' &&
        frameVnDate &&
        this.sessionDate &&
        frameVnDate > this.sessionDate
      ) {
        const closingDate = this.sessionDate;
        if (this.persistArchive) {
          void this.flushLiveSessionToDisk(closingDate).catch(() => {});
        }
        this.clearSurveillanceState(frameVnDate);
        // Re-process or trigger async masterData refresh so ceiling/floor/refPrice reflect the new day
        if (this.enableLiveProbe) {
          void this.refreshMasterRefOnRollover().catch(() => {});
        }
      } else if (!this.sessionDate && frameVnDate) {
        this.sessionDate = frameVnDate;
      }

      if (this.persistArchive && (this.sourceMode === 'LIVE_SSI_API' || this.sourceMode === 'LIVE_NEO_API')) {
        const archiveDate = frameVnDate || this.sessionDate || vnDateParts(nowMs).isoDate;
        const buf = this.pendingRawStockByDate.get(archiveDate) || [];
        buf.push(rec);
        this.pendingRawStockByDate.set(archiveDate, buf);
      }

      for (const fl of frame.traps) {
        const key = `${frame.symbol}|${fl}`;
        this.qualityFlagCounts.set(key, (this.qualityFlagCounts.get(key) || 0) + 1);
      }
      if (!frame.traps.length) {
        const cleanKey = `${frame.symbol}|CLEAN`;
        this.qualityFlagCounts.set(cleanKey, (this.qualityFlagCounts.get(cleanKey) || 0) + 1);
      }

      if (frame.traps.length > 0) {
        const trapEv: RealtimeTrapEvent = {
          seq: frame.seq,
          symbol: frame.symbol,
          arrivalTs: frame.arrivalTs,
          arrivalTsVn: frame.arrivalTsVn,
          sessionPhase: frame.sessionPhase,
          traps: frame.traps,
        };
        newTraps.push(trapEv);
        this.recentTraps.unshift(trapEv);
        if (this.recentTraps.length > MAX_RECENT_TRAPS) this.recentTraps.length = MAX_RECENT_TRAPS;
      }

      if (frame.droppedDuplicate) continue;

      const tsMs = Date.parse(frame.arrivalTs);
      const validTsMs = Number.isFinite(tsMs) ? tsMs : nowMs;
      const b1 = frame.dom.bids.find((l) => l.level === 1);
      const b2 = frame.dom.bids.find((l) => l.level === 2);
      const b3 = frame.dom.bids.find((l) => l.level === 3);
      const a1 = frame.dom.asks.find((l) => l.level === 1);
      const a2 = frame.dom.asks.find((l) => l.level === 2);
      const a3 = frame.dom.asks.find((l) => l.level === 3);

      let microprice: number | null = frame.normalized.mid;
      if (
        b1?.price != null &&
        a1?.price != null &&
        b1.vol != null &&
        a1.vol != null &&
        b1.vol + a1.vol > 0
      ) {
        microprice = (b1.price * a1.vol + a1.price * b1.vol) / (b1.vol + a1.vol);
      }

      const activeDate = frameVnDate || this.sessionDate;
      const hasIncomingBook = b1?.price != null || a1?.price != null;
      if (frame.traps.includes('ATO_ATC')) {
        // Periodic ATO/ATC opening/closing batch invalidates continuous limit book levels
        this.lastBookBySymbol.delete(frame.symbol);
      } else if (hasIncomingBook) {
        this.lastBookBySymbol.set(frame.symbol, {
          sessionDate: activeDate,
          mid: frame.normalized.mid,
          spread_bps: frame.normalized.spreadBps,
          depth_bid_vnd: frame.normalized.depthBidVnd,
          depth_ask_vnd: frame.normalized.depthAskVnd,
          obi: frame.normalized.obi,
          microprice,
          bid1: b1?.price ?? null,
          bid2: b2?.price ?? null,
          bid3: b3?.price ?? null,
          ask1: a1?.price ?? null,
          ask2: a2?.price ?? null,
          ask3: a3?.price ?? null,
          bidvol1: b1?.vol ?? null,
          bidvol2: b2?.vol ?? null,
          bidvol3: b3?.vol ?? null,
          askvol1: a1?.vol ?? null,
          askvol2: a2?.vol ?? null,
          askvol3: a3?.vol ?? null,
        });
      }

      if (frame.normalized.foreignRemain !== null || frame.normalized.foreignRoom !== null) {
        const prevRm = this.lastRoomBySymbol.get(frame.symbol);
        this.lastRoomBySymbol.set(frame.symbol, {
          sessionDate: activeDate,
          f_remain: frame.normalized.foreignRemain ?? (prevRm?.sessionDate === activeDate ? prevRm.f_remain : null),
          f_room: frame.normalized.foreignRoom ?? (prevRm?.sessionDate === activeDate ? prevRm.f_room : null),
        });
      }

      if (frame.normalized.lastPrice !== null || frame.normalized.cumVol !== null) {
        const prevTr = this.lastTradeBySymbol.get(frame.symbol);
        this.lastTradeBySymbol.set(frame.symbol, {
          sessionDate: activeDate,
          last_price: frame.normalized.lastPrice ?? (prevTr?.sessionDate === activeDate ? prevTr.last_price : null),
          cum_vol: frame.normalized.cumVol ?? (prevTr?.sessionDate === activeDate ? prevTr.cum_vol : null),
        });
      }

      const cachedBook = !frame.traps.includes('ATO_ATC') ? this.lastBookBySymbol.get(frame.symbol) : undefined;
      const useCachedBook = Boolean(!hasIncomingBook && cachedBook && cachedBook.sessionDate === activeDate);
      const cachedRoom = this.lastRoomBySymbol.get(frame.symbol);
      const useCachedRoom = Boolean(cachedRoom && cachedRoom.sessionDate === activeDate);
      const cachedTrade = this.lastTradeBySymbol.get(frame.symbol);
      const useCachedTrade = Boolean(cachedTrade && cachedTrade.sessionDate === activeDate);

      const effMid = hasIncomingBook ? frame.normalized.mid : useCachedBook ? cachedBook!.mid : null;
      const effSpreadBps = hasIncomingBook ? frame.normalized.spreadBps : useCachedBook ? cachedBook!.spread_bps : null;
      const effDepthBid = hasIncomingBook ? frame.normalized.depthBidVnd : useCachedBook ? cachedBook!.depth_bid_vnd : null;
      const effDepthAsk = hasIncomingBook ? frame.normalized.depthAskVnd : useCachedBook ? cachedBook!.depth_ask_vnd : null;
      const effObi = hasIncomingBook ? frame.normalized.obi : useCachedBook ? cachedBook!.obi : null;
      const effMicro = hasIncomingBook ? microprice : useCachedBook ? cachedBook!.microprice : null;

      const dVol = frame.normalized.dVol;
      const tradePx = frame.normalized.lastPrice ?? effMid;
      const dVal =
        dVol !== null && tradePx !== null && Number.isFinite(dVol) && Number.isFinite(tradePx)
          ? dVol * tradePx
          : null;
      let dValSigned: number | null = null;
      if (dVal !== null && Number.isFinite(dVal) && dVal > 0) {
        if (frame.normalized.tradeSide === 'B') dValSigned = dVal;
        else if (frame.normalized.tradeSide === 'S') dValSigned = -dVal;
        else if (effObi !== null && Number.isFinite(effObi)) {
          dValSigned = dVal * Math.max(-1, Math.min(1, effObi));
        }
      }

      // SSI FastConnect v3 is approved as full replacement/primary source; accept explicit or room-derived flow
      const dForeignNet = frame.normalized.dForeignNetVal;
      const dForeignSrc = frame.normalized.dForeignNetSource;
      if (dForeignNet !== null && Number.isFinite(dForeignNet)) {
        this.foreignNetSumBySymbol.set(
          frame.symbol,
          (this.foreignNetSumBySymbol.get(frame.symbol) || 0) + dForeignNet,
        );
        this.foreignNetCntBySymbol.set(
          frame.symbol,
          (this.foreignNetCntBySymbol.get(frame.symbol) || 0) + 1,
        );
        const prevSrc = this.foreignFlowSourceBySymbol.get(frame.symbol);
        if (dForeignSrc === 'CONFIRMED') {
          this.foreignFlowSourceBySymbol.set(frame.symbol, 'CONFIRMED');
        } else if (dForeignSrc === 'DERIVED_ROOM' && prevSrc !== 'CONFIRMED') {
          this.foreignFlowSourceBySymbol.set(frame.symbol, 'DERIVED_ROOM');
        }
      }

      const tickRow: RealtimeTickRow = {
        ts: frame.arrivalTs,
        ts_ms: validTsMs,
        seq: frame.seq,
        symbol: frame.symbol,
        session: frame.sessionPhase,
        mid: effMid,
        ref: frame.normalized.refPrice,
        last_price: frame.normalized.lastPrice ?? (useCachedTrade ? cachedTrade!.last_price : null),
        spread_bps: effSpreadBps,
        depth_bid_vnd: effDepthBid,
        depth_ask_vnd: effDepthAsk,
        obi: effObi,
        microprice: effMicro,
        d_vol: dVol,
        d_val: dVal,
        cum_vol: frame.normalized.cumVol ?? (useCachedTrade ? cachedTrade!.cum_vol : null),
        d_f_net_val: dForeignNet,
        f_remain: frame.normalized.foreignRemain ?? (useCachedRoom ? cachedRoom!.f_remain : null),
        f_room: frame.normalized.foreignRoom ?? (useCachedRoom ? cachedRoom!.f_room : null),
        bid1: hasIncomingBook ? (b1?.price ?? null) : useCachedBook ? cachedBook!.bid1 : null,
        bid2: hasIncomingBook ? (b2?.price ?? null) : useCachedBook ? cachedBook!.bid2 : null,
        bid3: hasIncomingBook ? (b3?.price ?? null) : useCachedBook ? cachedBook!.bid3 : null,
        ask1: hasIncomingBook ? (a1?.price ?? null) : useCachedBook ? cachedBook!.ask1 : null,
        ask2: hasIncomingBook ? (a2?.price ?? null) : useCachedBook ? cachedBook!.ask2 : null,
        ask3: hasIncomingBook ? (a3?.price ?? null) : useCachedBook ? cachedBook!.ask3 : null,
        bidvol1: hasIncomingBook ? (b1?.vol ?? null) : useCachedBook ? cachedBook!.bidvol1 : null,
        bidvol2: hasIncomingBook ? (b2?.vol ?? null) : useCachedBook ? cachedBook!.bidvol2 : null,
        bidvol3: hasIncomingBook ? (b3?.vol ?? null) : useCachedBook ? cachedBook!.bidvol3 : null,
        askvol1: hasIncomingBook ? (a1?.vol ?? null) : useCachedBook ? cachedBook!.askvol1 : null,
        askvol2: hasIncomingBook ? (a2?.vol ?? null) : useCachedBook ? cachedBook!.askvol2 : null,
        askvol3: hasIncomingBook ? (a3?.vol ?? null) : useCachedBook ? cachedBook!.askvol3 : null,
      };

      const arr = this.ticksBySymbol.get(frame.symbol) || [];
      arr.push(tickRow);
      if (arr.length > MAX_TICKS_PER_SYMBOL) arr.shift();
      this.ticksBySymbol.set(frame.symbol, arr);
      newTicks.push(tickRow);

      // Update 1-minute bar accumulator (skip empty post-market heartbeats/snapshots so active intraday bars stay intact)
      const isSummarySnapshot = rec.channel === 'ssi:rest:summary';
      const isNonTradingRoomOrSummary = isSummarySnapshot || rec.channel === 'ssi:ws:room';
      const pxProxy =
        tickRow.mid !== null && Number.isFinite(tickRow.mid) ? tickRow.mid : tickRow.last_price;
      const skipEmptyPostBar =
        frame.sessionPhase === 'POST' &&
        !(dVol !== null && dVol > 0) &&
        (pxProxy === null || (!hasIncomingBook && isNonTradingRoomOrSummary));

      if (!skipEmptyPostBar) {
        const barTsMs = Math.floor(validTsMs / 60_000) * 60_000;
        const barTs = new Date(barTsMs).toISOString();
        const bars = this.barsBySymbol.get(frame.symbol) || [];
        let bar = bars.length ? bars[bars.length - 1] : null;
        if (!bar || bar.barTsMs !== barTsMs) {
          if (bar && bar.barTsMs > barTsMs) {
            // Out-of-order late bar timestamp; attach to matching or skip creating backward bar
            bar = bars.find((b) => b.barTsMs === barTsMs) || bar;
          } else {
            bar = {
              barTsMs,
              barTs,
              spreadBpsSum: 0,
              spreadBpsCount: 0,
              spreadSamples: [],
              depthBidSum: 0,
              depthAskSum: 0,
              depthCount: 0,
              obiAbsSum: 0,
              obiSignedSum: 0,
              obiCount: 0,
              firstMid: pxProxy,
              lastMid: pxProxy,
              dValSum: 0,
              dValSignedSum: 0,
              dVolSum: 0,
              retBps: null,
            };
            bars.push(bar);
            if (bars.length > MAX_BARS_PER_SYMBOL) bars.shift();
            this.barsBySymbol.set(frame.symbol, bars);
          }
        }

        if (tickRow.spread_bps !== null && Number.isFinite(tickRow.spread_bps)) {
          bar.spreadBpsSum += tickRow.spread_bps;
          bar.spreadBpsCount += 1;
          bar.spreadSamples.push(tickRow.spread_bps);
        }
        if (
          tickRow.depth_bid_vnd !== null &&
          tickRow.depth_ask_vnd !== null &&
          Number.isFinite(tickRow.depth_bid_vnd) &&
          Number.isFinite(tickRow.depth_ask_vnd)
        ) {
          bar.depthBidSum += tickRow.depth_bid_vnd;
          bar.depthAskSum += tickRow.depth_ask_vnd;
          bar.depthCount += 1;
        }
        if (tickRow.obi !== null && Number.isFinite(tickRow.obi)) {
          bar.obiAbsSum += Math.abs(tickRow.obi);
          bar.obiSignedSum = (bar.obiSignedSum ?? 0) + tickRow.obi;
          bar.obiCount += 1;
        }
        if (pxProxy !== null && Number.isFinite(pxProxy)) {
          if (bar.firstMid === null) bar.firstMid = pxProxy;
          bar.lastMid = pxProxy;
          const barIdx = bars.indexOf(bar);
          const prevBar = barIdx > 0 ? bars[barIdx - 1] : null;
          const returnAnchor =
            prevBar?.lastMid !== null && prevBar?.lastMid !== undefined && prevBar.lastMid > 0
              ? prevBar.lastMid
              : bar.firstMid;
          if (returnAnchor !== null && returnAnchor > 0) {
            bar.retBps = ((bar.lastMid - returnAnchor) / returnAnchor) * 10_000;
          }
        }
        if (bar.dValSignedSum === undefined) bar.dValSignedSum = 0;
        if (!isSummarySnapshot) {
          if (dVal !== null && Number.isFinite(dVal)) bar.dValSum += Math.max(0, dVal);
          if (dVol !== null && Number.isFinite(dVol)) bar.dVolSum += Math.max(0, dVol);
          if (dValSigned !== null && Number.isFinite(dValSigned)) bar.dValSignedSum += dValSigned;
        }
        let tsSet = touchedBarTsBySymbol.get(frame.symbol);
        if (!tsSet) {
          tsSet = new Set<number>();
          touchedBarTsBySymbol.set(frame.symbol, tsSet);
        }
        tsSet.add(bar.barTsMs);
      }

      // Record MAD stream alert if triggered
      if (frame.madAlert) {
        const alertItem = this.mapMadAlert(frame.madAlert);
        newAlerts.push(alertItem);
        this.pushAlert(alertItem);
      }

      // Check real-time Foreign Room Exhaustion velocity spike
      if (frame.normalized.foreignRemainPct !== null) {
        const curPct = frame.normalized.foreignRemainPct;
        const prevRoom = this.lastForeignRemainBySymbol.get(frame.symbol);
        if (prevRoom && validTsMs > prevRoom.tsMs) {
          const dtHrs = (validTsMs - prevRoom.tsMs) / 3_600_000;
          const pctDrop = prevRoom.pct - curPct;
          const lastFired = this.lastRoomAlertTsBySymbol.get(frame.symbol) || 0;
          if (
            curPct < 10 &&
            pctDrop > 0.05 &&
            dtHrs > 0 &&
            pctDrop / dtHrs > 1.5 &&
            validTsMs - lastFired > 120_000
          ) {
            this.lastRoomAlertTsBySymbol.set(frame.symbol, validTsMs);
            const roomAlert: RealtimeAlertItem = {
              id: `room_${frame.symbol}_${validTsMs}`,
              symbol: frame.symbol,
              session_date: this.sessionDate,
              ts: frame.arrivalTs,
              ts_ms: validTsMs,
              type: 'ROOM_EXHAUSTION',
              priority: curPct < 5 ? 'P1' : 'P2',
              z: Number((pctDrop / dtHrs).toFixed(2)),
              pct: curPct / 100,
              observed: curPct,
              median: 10,
              persistence: 1,
              message: `${frame.symbol} room ngoại còn ${curPct.toFixed(2)}% (tốc độ hút −${(pctDrop / dtHrs).toFixed(2)} đpt/h)`,
              source: 'ROOM_VELOCITY',
            };
            newAlerts.push(roomAlert);
            this.pushAlert(roomAlert);
          }
        }
        this.lastForeignRemainBySymbol.set(frame.symbol, { pct: curPct, tsMs: validTsMs });
      }
    }

    // Recompute cross-sectional LHS if bars updated
    const updatedBarRows: RealtimeBarLhsRow[] = [];
    if (touchedBarTsBySymbol.size > 0) {
      const lhsResMap = computeRealtimeCrossSectionalLhs(this.barsBySymbol, {}, 15, 2);
      this.latestLhsBySymbol = lhsResMap;

      const lhsCacheByTs = new Map<number, Map<string, CrossSectionalLhsResult>>();
      const getLhsAtBarTs = (targetBarTsMs: number): Map<string, CrossSectionalLhsResult> => {
        const cached = lhsCacheByTs.get(targetBarTsMs);
        if (cached) return cached;
        const sliced = new Map<string, MinuteBarEntry[]>();
        for (const [s, arr] of this.barsBySymbol.entries()) {
          const upTo = arr.filter((b) => b.barTsMs <= targetBarTsMs);
          if (upTo.length > 0) sliced.set(s, upTo);
        }
        const computed = computeRealtimeCrossSectionalLhs(sliced, {}, 15, 2);
        lhsCacheByTs.set(targetBarTsMs, computed);
        return computed;
      };

      for (const [sym, tsSet] of touchedBarTsBySymbol.entries()) {
        const symBars = this.barsBySymbol.get(sym);
        if (!symBars || !symBars.length) continue;
        const latestBarTsMs = symBars[symBars.length - 1].barTsMs;
        const sortedTs = Array.from(tsSet).sort((a, b) => a - b);

        for (const barTsMs of sortedTs) {
          const bar = symBars.find((b) => b.barTsMs === barTsMs);
          if (!bar) continue;
          const res =
            barTsMs === latestBarTsMs
              ? lhsResMap.get(sym)
              : getLhsAtBarTs(barTsMs).get(sym);

          const row: RealtimeBarLhsRow = {
            symbol: sym,
            group: groupOf(this.settings, sym),
            session_date: this.sessionDate,
            bar_ts: bar.barTs,
            bar_ts_ms: bar.barTsMs,
            lhs: res && res.lhs !== null ? Math.round(res.lhs * 10) / 10 : null,
            spread_bps:
              bar.spreadBpsCount > 0 ? bar.spreadBpsSum / bar.spreadBpsCount : null,
            depth_bid_vnd:
              bar.depthCount > 0 ? bar.depthBidSum / bar.depthCount : null,
            depth_ask_vnd:
              bar.depthCount > 0 ? bar.depthAskSum / bar.depthCount : null,
            r_tightness: res?.r_tightness ?? null,
            r_depth: res?.r_depth ?? null,
            r_immediacy: res?.r_immediacy ?? null,
            r_stability: res?.r_stability ?? null,
            r_balance: res?.r_balance ?? null,
            ret_bps: bar.retBps,
            d_val: bar.dValSum,
            d_val_signed: bar.dValSignedSum ?? 0,
            d_vol: bar.dVolSum,
            obi_mean: bar.obiCount > 0 ? (bar.obiSignedSum ?? 0) / bar.obiCount : null,
          };
          updatedBarRows.push(row);

          const hist = this.barRowsHistoryBySymbol.get(sym) || [];
          const existingIdx = hist.findIndex((b) => b.bar_ts_ms === row.bar_ts_ms);
          if (existingIdx >= 0) hist[existingIdx] = row;
          else {
            hist.push(row);
            hist.sort((a, b) => a.bar_ts_ms - b.bar_ts_ms);
            if (hist.length > MAX_BARS_PER_SYMBOL) {
              hist.splice(0, hist.length - MAX_BARS_PER_SYMBOL);
            }
          }
          this.barRowsHistoryBySymbol.set(sym, hist);

          this.lhsSeriesBySymbol.set(
            sym,
            hist
              .map((b) => b.lhs)
              .filter((v): v is number => v !== null && Number.isFinite(v)),
          );
        }
      }
    }

    this.seq += 1;
    const delta = this.buildDeltaPayload(newTicks, newAlerts, newTraps, updatedBarRows);

    if (emit && this.subscribers.size > 0) {
      for (const fn of this.subscribers) {
        try {
          fn(delta);
        } catch {
          // ignore listener failure
        }
      }
    }
    return delta;
  }

  private mapMadAlert(m: StreamingMadAlert): RealtimeAlertItem {
    return {
      id: m.id,
      symbol: m.symbol,
      session_date: this.sessionDate,
      ts: m.ts,
      ts_ms: m.ts_ms,
      type: m.type,
      priority: m.priority,
      z: m.z,
      pct: Math.min(0.999, Math.max(0.001, 1 - 1 / (1 + Math.abs(m.z)))),
      observed: m.observed,
      median: m.median,
      persistence: m.persistence,
      message: m.message,
      source: 'MAD_STREAM',
    };
  }

  private pushAlert(item: RealtimeAlertItem): void {
    this.recentAlerts.unshift(item);
    if (this.recentAlerts.length > MAX_RECENT_ALERTS) {
      this.recentAlerts.length = MAX_RECENT_ALERTS;
    }
    const cnt = this.alertCountBySymbol.get(item.symbol) || { total: 0, rare: 0 };
    cnt.total += 1;
    if (item.priority === 'P1' || item.priority === 'P2') cnt.rare += 1;
    this.alertCountBySymbol.set(item.symbol, cnt);
  }

  private computeWatchlistAndKpis(): {
    watchlist: RealtimeWatchlistRow[];
    kpis: RealtimeKpis;
    symbolSignals: SymbolSignal[];
    latestTickBySymbol: Record<string, RealtimeTickRow>;
  } {
    const watchlist: RealtimeWatchlistRow[] = [];
    const symbolSignals: SymbolSignal[] = [];
    const latestTickBySymbol: Record<string, RealtimeTickRow> = {};
    const spreads: number[] = [];
    const depthsB: number[] = [];
    const lhsVals: number[] = [];

    const allSyms = new Set<string>([
      ...this.settings.allSymbols,
      ...Array.from(this.ticksBySymbol.keys()),
    ]);

    for (const sym of allSyms) {
      const ticks = this.ticksBySymbol.get(sym);
      if (!ticks || !ticks.length) continue;
      const last = ticks[ticks.length - 1];
      latestTickBySymbol[sym] = last;

      // Prefer latest valid mid/spread/depth if last tick was ATO_ATC/NO_BOOK
      let validTick = last;
      for (let i = ticks.length - 1; i >= 0; i--) {
        if (ticks[i].mid !== null && ticks[i].spread_bps !== null) {
          validTick = ticks[i];
          break;
        }
      }
      let validBookTick = validTick;
      for (let i = ticks.length - 1; i >= 0; i--) {
        if (ticks[i].bid1 !== null && ticks[i].ask1 !== null && ticks[i].mid !== null) {
          validBookTick = ticks[i];
          break;
        }
      }

      const grp = groupOf(this.settings, sym);
      const lhsRes = this.latestLhsBySymbol.get(sym);
      const lhsSeries = this.lhsSeriesBySymbol.get(sym) || [];
      const lhsLast = lhsSeries.length ? lhsSeries[lhsSeries.length - 1] : lhsRes?.lhs ?? null;
      const midLast = validTick.mid ?? last.last_price ?? null;
      const spreadBps = validTick.spread_bps;
      const spreads3 = computeThreeLevelSpreads({
        bid1: validBookTick.bid1,
        bid2: validBookTick.bid2,
        bid3: validBookTick.bid3,
        ask1: validBookTick.ask1,
        ask2: validBookTick.ask2,
        ask3: validBookTick.ask3,
        mid: validBookTick.mid,
      });
      const spreadL1Bps = spreads3.spreadL1Bps ?? spreadBps;
      const depthBidB =
        validTick.depth_bid_vnd !== null ? validTick.depth_bid_vnd / 1e9 : null;
      const depthAskB =
        validTick.depth_ask_vnd !== null ? validTick.depth_ask_vnd / 1e9 : null;
      const obi = validTick.obi;
      const cumVolM =
        last.cum_vol !== null && Number.isFinite(last.cum_vol) ? last.cum_vol / 1e6 : null;

      if (spreadBps !== null && Number.isFinite(spreadBps)) spreads.push(spreadBps);
      if (depthBidB !== null && Number.isFinite(depthBidB)) depthsB.push(depthBidB);
      if (depthAskB !== null && Number.isFinite(depthAskB)) depthsB.push(depthAskB);
      if (lhsLast !== null && Number.isFinite(lhsLast)) lhsVals.push(lhsLast);

      const fRemain = last.f_remain;
      const fRoom = last.f_room;
      const fPct =
        fRemain !== null && fRoom !== null && fRoom > 0 ? (fRemain / fRoom) * 100 : null;
      const fVal =
        fRemain !== null && midLast !== null && Number.isFinite(fRemain) && Number.isFinite(midLast)
          ? fRemain * midLast
          : null;

      const netCnt = this.foreignNetCntBySymbol.get(sym) || 0;
      const foreignNetVal =
        netCnt > 0 ? (this.foreignNetSumBySymbol.get(sym) ?? 0) : null;
      const foreignFlowSource: 'CONFIRMED' | 'DERIVED_ROOM' | 'MISSING' =
        foreignNetVal !== null
          ? (this.foreignFlowSourceBySymbol.get(sym) ?? 'DERIVED_ROOM')
          : 'MISSING';

      const cnt = this.alertCountBySymbol.get(sym) || { total: 0, rare: 0 };

      watchlist.push({
        symbol: sym,
        groupLabel: grp === 'large' ? 'VN30 lớn' : 'Midcap mỏng',
        group: grp,
        lhsSeries,
        midLast,
        spreadBps,
        spreadL1Bps,
        spreadL2Bps: spreads3.spreadL2Bps,
        spreadL3Bps: spreads3.spreadL3Bps,
        spreadStepBps: spreads3.spreadStepBps,
        volatilityBps: lhsRes?.volatilityBps ?? null,
        depthBidB,
        obi,
        cumVolM,
        foreignRemain: fRemain,
        foreignRoom: fRoom,
        foreignRemainPct: fPct,
        foreignRemainValueVnd: fVal,
        foreignNetVal,
        foreignFlowSource,
        alertCount: cnt.total,
        rareAlertCount: cnt.rare,
      });

      symbolSignals.push({
        symbol: sym,
        group: grp,
        volatilityBps: lhsRes?.volatilityBps ?? null,
        spreadBps,
        lhsLast,
        alertCount: cnt.total,
        rareAlertCount: cnt.rare,
      });
    }

    watchlist.sort((a, b) => (b.midLast ?? -Infinity) - (a.midLast ?? -Infinity));
    const rareCount = this.recentAlerts.filter(
      (a) => a.priority === 'P1' || a.priority === 'P2',
    ).length;

    return {
      watchlist,
      symbolSignals,
      latestTickBySymbol,
      kpis: {
        symbolCount: watchlist.length,
        spreadNow: medianOf(spreads),
        depthNow: medianOf(depthsB),
        lhsNow: medianOf(lhsVals),
        alertCount: this.recentAlerts.length,
        rareCount,
      },
    };
  }

  private getStats(): RealtimeSnapshotPayload['stats'] {
    return (
      this.latestFrame?.stats ?? {
        rawCount: 0,
        curatedCount: 0,
        duplicateCount: 0,
        trapCount: 0,
        alertCount: this.recentAlerts.length,
      }
    );
  }

  private getTickRateMsgPerSec(): number {
    if (!this.running) return 0;
    const now = Date.now();
    const valid = this.recentDispatchTimestampsMs.filter((t) => now - t <= 10_000);
    if (!valid.length) {
      if (this.sourceMode === 'LIVE_SSI_API' || this.sourceMode === 'LIVE_NEO_API') {
        return 0;
      }
      const cfg = SPEED_CONFIG[this.speed];
      return Number(((cfg.batchSize * 1000) / cfg.intervalMs).toFixed(1));
    }
    const spanS = Math.max(1, (now - Math.min(...valid)) / 1000);
    return Number((valid.length / Math.min(10, spanS)).toFixed(1));
  }

  getLiveStatusSummary(): Record<string, any> | null {
    const readiness = inspectProviderReadiness(loadProviderSettings());
    if (
      !readiness.readyForLiveRest &&
      !readiness.neoBackupReady &&
      this.sourceMode === 'AUTO_RAW_STREAM'
    ) {
      return null;
    }
    const state = this.apiConnected
      ? this.ssiWsConnected
        ? 'connected'
        : 'polling'
      : 'offline';
    return {
      provider: this.liveProvider === 'NEO' ? 'NEO' : 'SSI',
      state,
      messages: this.getStats().rawCount,
      queue_depth: this.pollInFlight ? 1 : 0,
      callback_errors: this.consecutivePollFailures,
      source_mode: this.sourceMode,
      api_connected: this.apiConnected,
      ws_connected: this.ssiWsConnected,
      session_date: this.sessionDate,
      updated_at: new Date().toISOString(),
    };
  }

  getSnapshot(): RealtimeSnapshotPayload {
    const { watchlist, kpis, symbolSignals, latestTickBySymbol } = this.computeWatchlistAndKpis();
    const barsLhs: RealtimeBarLhsRow[] = [];
    for (const rows of this.barRowsHistoryBySymbol.values()) {
      barsLhs.push(...rows);
    }
    barsLhs.sort((a, b) => a.bar_ts_ms - b.bar_ts_ms);

    const ticksObj: Record<string, RealtimeTickRow[]> = {};
    for (const [sym, arr] of this.ticksBySymbol.entries()) {
      ticksObj[sym] = arr;
    }

    return {
      seq: this.seq,
      running: this.running,
      speed: this.speed,
      sourceMode: this.sourceMode,
      provider: this.liveProvider,
      sessionDate: this.sessionDate,
      serverTimeVn: vnTimeString(),
      latestEventTsVn: this.latestEventTs ? vnTimeString(Date.parse(this.latestEventTs)) : '—',
      tickRateMsgPerSec: this.getTickRateMsgPerSec(),
      apiConnected: this.apiConnected,
      apiNote: this.apiNote,
      cycleCount: this.cycleCount,
      stats: this.getStats(),
      kpis,
      watchlist,
      barsLhs,
      indices: this.getActiveIndices(),
      symbolSignals,
      recentAlerts: this.recentAlerts,
      recentTraps: this.recentTraps,
      latestFrame: this.latestFrame,
      ticksBySymbol: ticksObj,
      latestTickBySymbol,
    };
  }

  private buildDeltaPayload(
    newTicks: RealtimeTickRow[],
    newAlerts: RealtimeAlertItem[],
    newTraps: RealtimeTrapEvent[],
    latestBars: RealtimeBarLhsRow[],
  ): RealtimeDeltaPayload {
    const { watchlist, kpis, symbolSignals, latestTickBySymbol } = this.computeWatchlistAndKpis();
    return {
      seq: this.seq,
      running: this.running,
      speed: this.speed,
      sourceMode: this.sourceMode,
      provider: this.liveProvider,
      sessionDate: this.sessionDate,
      serverTimeVn: vnTimeString(),
      latestEventTsVn: this.latestEventTs ? vnTimeString(Date.parse(this.latestEventTs)) : '—',
      tickRateMsgPerSec: this.getTickRateMsgPerSec(),
      apiConnected: this.apiConnected,
      apiNote: this.apiNote,
      cycleCount: this.cycleCount,
      stats: this.getStats(),
      kpis,
      watchlist,
      indices: this.getActiveIndices(),
      symbolSignals,
      latestBars,
      newTicks,
      newAlerts,
      newTraps,
      latestFrame: this.latestFrame,
      latestTickBySymbol,
    };
  }

  getLatestTick(symbol: string): RealtimeTickRow | null {
    const sym = symbol.trim().toUpperCase();
    const arr = this.ticksBySymbol.get(sym);
    if (!arr || !arr.length) return null;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].bid1 !== null && arr[i].ask1 !== null && arr[i].mid !== null) {
        return arr[i];
      }
    }
    return arr[arr.length - 1];
  }

  private recordIndexSnapshot(row: LiveIndexRow, rawRec?: RawStreamRecord): void {
    const sess = row.session_date || this.sessionDate || vnDateParts().isoDate;
    const list = this.indicesBySession.get(sess) || [];
    const sameIdx = list.findIndex(
      (x) => x.index_code === row.index_code && Math.abs(x.ts_ms - row.ts_ms) < 5_000,
    );
    if (sameIdx >= 0) {
      list[sameIdx] = row;
    } else {
      list.push(row);
      list.sort((a, b) => a.ts_ms - b.ts_ms);
      if (list.length > 2000) list.splice(0, list.length - 2000);
    }
    this.indicesBySession.set(sess, list);

    if (
      rawRec &&
      this.persistArchive &&
      (this.sourceMode === 'LIVE_SSI_API' || this.sourceMode === 'LIVE_NEO_API')
    ) {
      const buf = this.pendingRawIndexByDate.get(sess) || [];
      buf.push(rawRec);
      this.pendingRawIndexByDate.set(sess, buf);
    }
  }

  private getActiveIndices(): LiveIndexRow[] {
    const sess = this.sessionDate || vnDateParts().isoDate;
    const rows = this.indicesBySession.get(sess) || [];
    const vnindex = rows.filter((r) => r.index_code === 'VNINDEX');
    return vnindex.length ? vnindex : rows;
  }

  ingestSsiIndexMessage(msg: any): LiveIndexRow | null {
    const outer = (msg && typeof msg === 'object' ? msg : {}) as Record<string, any>;
    const inner =
      outer.data && typeof outer.data === 'object' ? (outer.data as Record<string, any>) : outer;
    const rawCode = String(
      inner.s ?? inner.indexCode ?? outer.index ?? outer.symbol ?? '',
    )
      .trim()
      .toUpperCase();
    if (!rawCode || (rawCode !== 'VNINDEX' && rawCode !== 'VN30')) return null;

    const numOrNull = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const rawTime = String(
      inner.t ??
        inner.tradingTime ??
        outer.tradingTime ??
        inner.tradingDate ??
        outer.tradingDate ??
        '',
    ).trim();
    const todayVn = vnDateParts().isoDate;
    const fallbackDate =
      this.sessionDate && this.sessionDate >= todayVn ? this.sessionDate : todayVn;
    const tsIso = rawTime
      ? parseSsiDateTimeToIso(rawTime, '14:45:00', fallbackDate)
      : new Date().toISOString();
    const tsMs = Number.isFinite(Date.parse(tsIso)) ? Date.parse(tsIso) : Date.now();
    const sessionDate = vnDateParts(tsMs).isoDate;

    const row: LiveIndexRow = {
      ts: tsIso,
      ts_ms: tsMs,
      session_date: sessionDate,
      index_code: rawCode,
      index_value: numOrNull(inner.v ?? inner.indexValue ?? outer.value),
      change: numOrNull(inner.c ?? inner.indexChange ?? outer.change),
      change_pct: numOrNull(inner.cr ?? inner.indexChangePercent ?? outer.changePercent),
      advances: numOrNull(inner.adv ?? inner.totalAdvanceStock ?? outer.advances),
      declines: numOrNull(inner.dec ?? inner.totalDeclineStock ?? outer.declines),
      no_change: numOrNull(inner.nc ?? inner.totalSteadyStock ?? outer.noChange),
      ceilings: numOrNull(inner.ce ?? inner.totalCeilingStock ?? outer.ceilings),
      floors: numOrNull(inner.fl ?? inner.totalFloorStock ?? outer.floors),
      total_vol: numOrNull(inner.tq ?? inner.totalMatch ?? outer.totalQuantity),
      total_val: numOrNull(inner.tv ?? inner.totalMatchValue ?? outer.totalValue),
    };

    this.recordIndexSnapshot(row, {
      seq: this.seq + 1,
      arrival_ts: tsIso,
      channel: 'ssi:ws:indexsummary',
      data: outer,
    });
    return row;
  }

  private async refreshMasterRefOnRollover(): Promise<void> {
    if (!this.ssiData) return;
    const md = this.ssiData.marketData;
    const symSet = new Set(this.settings.allSymbols);
    const nowMs = Date.now();
    const today = vnDateParts(nowMs);
    const from5d = shiftVnDays(nowMs, -5);
    let masters = await md.getMasterData().catch(() => []);
    if (!masters.length) {
      masters = await md.getMasterDataHistorical(from5d.slashDate, today.slashDate).catch(() => []);
    }
    for (const item of masters) {
      const s = String(item.symbol || '').trim().toUpperCase();
      if (!symSet.has(s)) continue;
      const curDate = normalizeSsiDateOnly(item.tradingDate)?.isoDate || '';
      const prev = this.masterRefBySymbol.get(s);
      if (!prev || !prev.tradingDate || curDate >= prev.tradingDate) {
        this.masterRefBySymbol.set(s, {
          refPrice: Number.isFinite(item.refPrice) && item.refPrice > 0 ? item.refPrice : prev?.refPrice,
          ceiling: Number.isFinite(item.ceiling) && item.ceiling > 0 ? item.ceiling : prev?.ceiling,
          floor: Number.isFinite(item.floor) && item.floor > 0 ? item.floor : prev?.floor,
          tradingDate: curDate || prev?.tradingDate,
        });
      }
    }
  }

  async flushLiveSessionToDisk(
    targetDate?: string,
  ): Promise<{
    ok: boolean;
    sessionDate: string;
    sessionName: string;
    recordsFlushed: number;
    snapshots: number;
    bars: number;
  }> {
    const sessionDate = targetDate || this.sessionDate || vnDateParts().isoDate;
    const provider: 'SSI' | 'NEO' = this.liveProvider === 'NEO' ? 'NEO' : 'SSI';
    const sessionName = `LIVE_${provider}_${sessionDate}`;
    const rawStockRecords = [...(this.pendingRawStockByDate.get(sessionDate) || [])];
    const rawIndexRecords = [...(this.pendingRawIndexByDate.get(sessionDate) || [])];

    const snapshots: Record<string, any>[] = [];
    for (const [sym, ticks] of this.ticksBySymbol.entries()) {
      for (const t of ticks) {
        if (vnDateParts(t.ts_ms).isoDate !== sessionDate && sessionDate !== this.sessionDate) continue;
        const m = this.masterRefBySymbol.get(sym);
        const vnHhmm = new Date(t.ts_ms + 7 * 3600 * 1000).toISOString().slice(11, 16);
        snapshots.push({
          ts: t.ts,
          ts_ms: t.ts_ms,
          seq: t.seq,
          symbol: sym,
          session_date: sessionDate,
          session: t.session,
          group: groupOf(this.settings, sym),
          bucket: vnHhmm,
          mid: t.mid,
          ref: t.ref ?? m?.refPrice ?? null,
          ceiling: m?.ceiling ?? null,
          floor: m?.floor ?? null,
          last_price: t.last_price,
          spread_bps: t.spread_bps,
          depth_bid_vnd: t.depth_bid_vnd,
          depth_ask_vnd: t.depth_ask_vnd,
          obi: t.obi,
          microprice: t.microprice,
          d_vol: t.d_vol,
          d_val: t.d_val,
          cum_vol: t.cum_vol,
          d_f_net_val: t.d_f_net_val,
          f_remain: t.f_remain,
          f_room: t.f_room,
          bid1: t.bid1,
          bid2: t.bid2,
          bid3: t.bid3,
          ask1: t.ask1,
          ask2: t.ask2,
          ask3: t.ask3,
          bidvol1: t.bidvol1,
          bidvol2: t.bidvol2,
          bidvol3: t.bidvol3,
          askvol1: t.askvol1,
          askvol2: t.askvol2,
          askvol3: t.askvol3,
        });
      }
    }
    snapshots.sort((a, b) => a.ts_ms - b.ts_ms || String(a.symbol).localeCompare(String(b.symbol)));

    const bars: Record<string, any>[] = [];
    for (const [sym, list] of this.barsBySymbol.entries()) {
      for (const b of list) {
        if (vnDateParts(b.barTsMs).isoDate !== sessionDate && sessionDate !== this.sessionDate) continue;
        const vnHhmm = new Date(b.barTsMs + 7 * 3600 * 1000).toISOString().slice(11, 16);
        bars.push({
          symbol: sym,
          group: groupOf(this.settings, sym),
          session_date: sessionDate,
          bar_ts: b.barTs,
          bar_ts_ms: b.barTsMs,
          bucket: vnHhmm,
          spread_bps: b.spreadBpsCount > 0 ? b.spreadBpsSum / b.spreadBpsCount : null,
          depth_bid_vnd: b.depthCount > 0 ? b.depthBidSum / b.depthCount : null,
          depth_ask_vnd: b.depthCount > 0 ? b.depthAskSum / b.depthCount : null,
          obi_mean: b.obiCount > 0 ? (b.obiSignedSum ?? 0) / b.obiCount : null,
          ret_bps: b.retBps,
          d_val: b.dValSum,
          d_vol: b.dVolSum,
        });
      }
    }

    const barsLhs: Record<string, any>[] = [];
    for (const list of this.barRowsHistoryBySymbol.values()) {
      for (const row of list) {
        if (row.session_date === sessionDate) barsLhs.push(row);
      }
    }

    const indices = [...(this.indicesBySession.get(sessionDate) || [])];
    const alerts = this.recentAlerts.filter((a) => a.session_date === sessionDate);

    const quality: Record<string, any>[] = [];
    for (const [key, n] of this.qualityFlagCounts.entries()) {
      const [sym, flags] = key.split('|');
      if (!sym || !flags) continue;
      quality.push({
        symbol: sym,
        session_date: sessionDate,
        flags,
        n,
      });
    }
    const stats = this.getStats();
    const qualityMeta = [
      {
        session_date: sessionDate,
        provider,
        n_raw_total: stats.rawCount,
        n_curated_total: stats.curatedCount,
        n_duplicates_dropped: stats.duplicateCount,
        n_traps_total: stats.trapCount,
      },
    ];

    const totalCount =
      rawStockRecords.length +
      rawIndexRecords.length +
      snapshots.length +
      barsLhs.length +
      indices.length;
    if (totalCount === 0) {
      return { ok: true, sessionDate, sessionName, recordsFlushed: 0, snapshots: 0, bars: 0 };
    }

    if (this.sourceMode === 'AUTO_RAW_STREAM') {
      this.pendingRawStockByDate.delete(sessionDate);
      this.pendingRawIndexByDate.delete(sessionDate);
      return { ok: true, sessionDate, sessionName, recordsFlushed: 0, snapshots: 0, bars: 0 };
    }

    const validBookCount = snapshots.filter(
      (s) => s.mid !== null && Number.isFinite(s.mid) && s.bid1 !== null && s.ask1 !== null,
    ).length;
    const curatedBase = path.join(this.dataDir, 'curated');
    const prefix = `LIVE_${provider}_${sessionDate}`;
    const hasBetterCuratedArchive =
      fs.existsSync(curatedBase) &&
      fs
        .readdirSync(curatedBase, { withFileTypes: true })
        .some(
          (d) =>
            d.isDirectory() &&
            d.name.startsWith(prefix) &&
            (d.name.includes('_MERGED') ||
              d.name.includes('_RECOVERED') ||
              fs.existsSync(path.join(curatedBase, d.name, 'snapshots.parquet'))),
        );
    if (hasBetterCuratedArchive && (validBookCount === 0 || snapshots.length < 1000)) {
      this.pendingRawStockByDate.delete(sessionDate);
      this.pendingRawIndexByDate.delete(sessionDate);
      return { ok: true, sessionDate, sessionName, recordsFlushed: 0, snapshots: 0, bars: 0 };
    }

    this.pendingRawStockByDate.delete(sessionDate);
    this.pendingRawIndexByDate.delete(sessionDate);

    const liveStatusSnapshot = this.getLiveStatusSummary();
    const prevFlush = this.flushInFlight;
    const currentFlush = (async () => {
      if (prevFlush) {
        await prevFlush.catch(() => {});
      }
      await flushLiveSessionArchive(this.dataDir, {
        provider,
        sessionDate,
        configHash: this.settings.config_hash,
        rawStockRecords,
        rawIndexRecords,
        snapshots,
        bars,
        barsLhs,
        indices,
        alerts,
        quality,
        qualityMeta,
      });

      this.lastFlushMs = Date.now();
      if (liveStatusSnapshot) {
        const statusPath = path.join(this.dataDir, `live_status_${provider.toLowerCase()}.json`);
        fs.mkdirSync(path.dirname(statusPath), { recursive: true });
        const tmp = `${statusPath}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmp, JSON.stringify(liveStatusSnapshot, null, 2));
        fs.renameSync(tmp, statusPath);
      }

      dataCache.clear();
      return {
        ok: true,
        sessionDate,
        sessionName,
        recordsFlushed: rawStockRecords.length + rawIndexRecords.length + snapshots.length,
        snapshots: snapshots.length,
        bars: barsLhs.length,
      };
    })().finally(() => {
      if (this.flushInFlight === currentFlush) {
        this.flushInFlight = null;
      }
    });

    this.flushInFlight = currentFlush;
    return await currentFlush;
  }

  private async ensureSsiSdkReady(
    pSettings: ReturnType<typeof loadProviderSettings>,
    readiness: SsiCredentialStatus,
    fetchImpl: typeof fetch = fetch,
  ): Promise<boolean> {
    const ssiCfg = (pSettings.data.ssi_api || {}) as Record<string, unknown>;
    const marginMs = Math.max(30, Number(ssiCfg.token_ttl_margin_s || 120)) * 1000;

    if (!this.ssiToken || Date.now() >= this.ssiToken.expiresAtMs - marginMs) {
      if (!this.restLimiter.tryConsume(1)) return Boolean(this.ssiToken);
      const outcome = await authenticateSsiToken(pSettings, fetchImpl);
      if (!outcome.ok || !outcome.accessToken) return false;
      this.ssiToken = {
        token: outcome.accessToken,
        expiresAtMs: outcome.expiresAtMs ?? Date.now() + 3600_000,
        baseUrl: outcome.baseUrl,
        apiVersion: outcome.apiVersion,
      };
    }

    if (!this.ssiAuth || !this.ssiData) {
      const cfg = new SsiConfig({
        apiUrl: this.ssiToken.baseUrl || readiness.apiUrl,
        streamingUrl: readiness.streamingUrl,
        apiKey: process.env.SSI_API_KEY?.trim() || '',
        apiSecret: process.env.SSI_API_SECRET?.trim() || '',
        rateLimitPerSecond: Math.min(5, Math.max(1, readiness.rateLimitRps)),
        timeoutMs: Number(ssiCfg.timeout_ms || 12000),
        maxRetries: 1,
        autoReconnect: true,
        logLevel: 'ERROR',
      });
      this.ssiAuth = new Auth(cfg);
      this.ssiData = new SsiData(this.ssiAuth);
    }

    this.ssiAuth.setToken({
      accessToken: this.ssiToken.token,
      expiresAt: Math.floor(this.ssiToken.expiresAtMs / 1000),
    });
    if (this.ssiStream) {
      this.ssiStream.updateToken(this.ssiToken.token);
    }
    return true;
  }

  private mapSsiStreamMessageToRaw(msg: DataMessage): RawStreamRecord | null {
    const m = msg as Record<string, any>;
    const rawSym = m?.symbol ? String(m.symbol).trim().toUpperCase() : '';
    if (!rawSym || !this.settings.allSymbols.includes(rawSym)) return null;

    if (m.type === undefined && ('refPrice' in m || 'ceiling' in m || 'floor' in m)) {
      const prev = this.masterRefBySymbol.get(rawSym) || {};
      this.masterRefBySymbol.set(rawSym, {
        ...prev,
        refPrice: Number.isFinite(Number(m.refPrice)) ? Number(m.refPrice) : prev.refPrice,
        ceiling: Number.isFinite(Number(m.ceiling)) ? Number(m.ceiling) : prev.ceiling,
        floor: Number.isFinite(Number(m.floor)) ? Number(m.floor) : prev.floor,
      });
      return null;
    }

    const master = this.masterRefBySymbol.get(rawSym);
    const todayVn = vnDateParts().isoDate;
    const sessionAnchor =
      master?.tradingDate && master.tradingDate >= todayVn
        ? master.tradingDate
        : this.sourceMode === 'LIVE_SSI_API' && this.sessionDate && this.sessionDate >= todayVn
          ? this.sessionDate
          : todayVn;
    const rawTradingTime = typeof m.tradingTime === 'string' ? m.tradingTime.trim() : '';
    const tsIso = rawTradingTime
      ? parseSsiDateTimeToIso(rawTradingTime, '14:46:00', sessionAnchor)
      : new Date().toISOString();
    const payload: Record<string, any> = {
      symbol: rawSym,
      event_ts: tsIso,
      ...(master?.refPrice !== undefined ? { refPrice: master.refPrice } : {}),
      ...(master?.ceiling !== undefined ? { ceilingPrice: master.ceiling } : {}),
      ...(master?.floor !== undefined ? { floorPrice: master.floor } : {}),
    };

    if (m.type === 'trade') {
      const px = scaleSsiTradePrice(m.price ?? m.close);
      if (px !== null) payload.closePrice = px;
      const qty = Number(m.quantity ?? m.volume);
      if (Number.isFinite(qty) && qty > 0) {
        payload.lastVol = qty;
      }
      if (typeof m.side === 'string' && m.side.trim()) {
        payload.tradeSide = m.side.trim().toUpperCase();
      }
      const totVol = Number(m.totalVolume);
      if (Number.isFinite(totVol) && totVol > 0) {
        payload.totalTradingVolume = totVol;
      }
      return {
        seq: this.seq + 1,
        arrival_ts: tsIso,
        channel: 'ssi:ws:trade',
        data: payload,
      };
    }

    if (m.type === 'quote') {
      const bidPrices: unknown[] = Array.isArray(m.bidPrices) ? m.bidPrices : [];
      const bidVolumes: unknown[] = Array.isArray(m.bidVolumes) ? m.bidVolumes : [];
      const askPrices: unknown[] = Array.isArray(m.askPrices) ? m.askPrices : [];
      const askVolumes: unknown[] = Array.isArray(m.askVolumes) ? m.askVolumes : [];
      for (let i = 0; i < 3; i++) {
        const bp = preserveSsiQuotePriceOrSentinel(bidPrices[i]);
        const ap = preserveSsiQuotePriceOrSentinel(askPrices[i]);
        const bv = Number(bidVolumes[i]);
        const av = Number(askVolumes[i]);
        if (bp !== null) payload[`bidPrice${i + 1}`] = bp;
        if (ap !== null) payload[`askPrice${i + 1}`] = ap;
        if (Number.isFinite(bv) && bv >= 0) payload[`bidVol${i + 1}`] = bv;
        if (Number.isFinite(av) && av >= 0) payload[`askVol${i + 1}`] = av;
      }
      return {
        seq: this.seq + 1,
        arrival_ts: tsIso,
        channel: 'ssi:ws:quote',
        data: payload,
      };
    }

    if (m.type === 'room') {
      if (Number.isFinite(Number(m.currentRoom))) payload.currentRoom = Number(m.currentRoom);
      if (Number.isFinite(Number(m.totalRoom))) payload.totalRoom = Number(m.totalRoom);
      if (Number.isFinite(Number(m.buyValue))) payload.foreignBuyValue = Number(m.buyValue);
      if (Number.isFinite(Number(m.sellValue))) payload.foreignSellValue = Number(m.sellValue);
      if (Number.isFinite(Number(m.buyQuantity))) payload.foreignBuyVolume = Number(m.buyQuantity);
      if (Number.isFinite(Number(m.sellQuantity))) payload.foreignSellVolume = Number(m.sellQuantity);
      return {
        seq: this.seq + 1,
        arrival_ts: tsIso,
        channel: 'ssi:ws:room',
        data: payload,
      };
    }

    return null;
  }

  private async connectSsiWebSocket(readiness: SsiCredentialStatus): Promise<void> {
    if (!this.ssiAuth || this.ssiStream) return;
    const stream = new SsiStream(this.ssiAuth);
    this.ssiStream = stream;

    stream.streaming.onConnection = (ev) => {
      if (this.manualRawOverride || this.ssiStream !== stream) return;
      this.ssiWsConnected = ev.state === 'connected' || ev.state === 'reconnected';
      if (this.sourceMode === 'LIVE_SSI_API') {
        this.apiNote = this.ssiWsConnected
          ? `SSI FastConnect v3 đang mở WebSocket + REST (${this.sessionDate}, ${readiness.streamingUrl}).`
          : `SSI FastConnect v3 REST tự động (${this.sessionDate}); WS chờ phiên/OTP hoặc đang giữ polling 30s.`;
      }
    };

    stream.streaming.onIndexSummary = (msg) => {
      if (!this.running || this.manualRawOverride || this.ssiStream !== stream) return;
      const idxRow = this.ingestSsiIndexMessage(msg);
      if (!idxRow) return;
      this.sourceMode = 'LIVE_SSI_API';
      this.liveProvider = 'SSI';
      this.apiConnected = true;
      this.emitEmptyControlDelta();
    };

    stream.streaming.onData = (msg) => {
      if (!this.running || this.manualRawOverride || this.ssiStream !== stream) return;
      const anyMsg = msg as Record<string, any>;
      if (
        anyMsg?.type === 'indexsummary' ||
        anyMsg?.index === 'VNINDEX' ||
        anyMsg?.index === 'VN30' ||
        anyMsg?.symbol === 'VNINDEX' ||
        anyMsg?.symbol === 'VN30'
      ) {
        const idxRow = this.ingestSsiIndexMessage(anyMsg);
        if (idxRow) {
          this.sourceMode = 'LIVE_SSI_API';
          this.liveProvider = 'SSI';
          this.apiConnected = true;
          this.emitEmptyControlDelta();
        }
        return;
      }
      const rec = this.mapSsiStreamMessageToRaw(msg);
      if (!rec) return;
      this.sourceMode = 'LIVE_SSI_API';
      this.liveProvider = 'SSI';
      this.apiConnected = true;
      this.ingestExternalRecord(rec);
    };

    const connectAttempt = stream.streaming
      .connect()
      .then(async () => {
        this.ssiWsConnected = true;
        await stream.streaming.subscribeSymbol(this.settings.allSymbols).catch(() => {});
        await stream.streaming.subscribeMarket(this.settings.allSymbols).catch(() => {});
        await stream.streaming.subscribeIndexSummary(['VNINDEX', 'VN30']).catch(() => {});
      })
      .catch(() => {
        this.ssiWsConnected = false;
        if (this.ssiStream === stream) {
          this.ssiStream = null;
        }
        void stream.disconnect().catch(() => {});
      });

    await Promise.race([
      connectAttempt,
      new Promise<void>((resolve) => setTimeout(resolve, WS_CONNECT_TIMEOUT_MS)),
    ]);
  }

  async seedOrRefreshSsiRest(opts?: {
    resetState?: boolean;
    fetchImpl?: typeof fetch;
    emitDelta?: boolean;
  }): Promise<boolean> {
    const pSettings = loadProviderSettings();
    const readiness = inspectProviderReadiness(pSettings);
    if (!readiness.readyForLiveRest) return false;

    const authed = await this.ensureSsiSdkReady(pSettings, readiness, opts?.fetchImpl);
    if (!authed || !this.ssiData) return false;

    const md = this.ssiData.marketData;
    const nowMs = Date.now();
    const today = vnDateParts(nowMs);
    const from5d = shiftVnDays(nowMs, -5);
    const from21d = shiftVnDays(nowMs, -21);
    const symbols = this.settings.allSymbols;
    const symSet = new Set(symbols);

    // 1. Refresh master data (ceiling/floor/refPrice) when resetting, cache empty, or dated before today
    const masterStale = Array.from(this.masterRefBySymbol.values()).some(
      (m) => m.tradingDate && m.tradingDate < today.isoDate,
    );
    if (opts?.resetState || this.masterRefBySymbol.size === 0 || masterStale) {
      await this.refreshMasterRefOnRollover();
    }

    // 2. Pull latest securitiesSummary per watchlist symbol (today live intraday + 5d historical fallback)
    const latestSummaryBySymbol = new Map<string, { row: any; isoDate: string; slashDate: string }>();
    let latestIsoDate = '';

    for (const sym of symbols) {
      const [intradayRows, histRows] = await Promise.all([
        md.getSecuritiesSummary(sym).catch(() => []),
        md.getSecuritiesSummaryHistorical(sym, from5d.slashDate, today.slashDate).catch(() => []),
      ]);
      const rows = [...histRows, ...intradayRows];
      if (!rows.length) continue;
      rows.sort((a, b) => {
        const da = normalizeSsiDateOnly(a.tradingDate)?.isoDate || '';
        const db = normalizeSsiDateOnly(b.tradingDate)?.isoDate || '';
        return da.localeCompare(db);
      });
      const latest = rows[rows.length - 1];
      const dNorm = normalizeSsiDateOnly(latest.tradingDate) || today;
      latestSummaryBySymbol.set(sym, { row: latest, isoDate: dNorm.isoDate, slashDate: dNorm.slashDate });
      if (dNorm.isoDate > latestIsoDate) latestIsoDate = dNorm.isoDate;
    }

    if (!latestIsoDate) {
      for (const m of this.masterRefBySymbol.values()) {
        if (m.tradingDate && m.tradingDate > latestIsoDate) latestIsoDate = m.tradingDate;
      }
    }
    if (!latestIsoDate) latestIsoDate = today.isoDate;

    // Probe today's 1m OHLC when summary lags on a previous session date so live intraday bars roll forward cleanly
    const prefetchedTodayOhlcBySymbol = new Map<string, any[]>();
    if (latestIsoDate < today.isoDate) {
      for (const sym of symbols) {
        const todayBars = await md
          .getOhlcAll(sym, '1m', `${today.slashDate} 00:00:00`, `${today.slashDate} 23:59:59`, 300, true)
          .catch(() => []);
        if (todayBars.length > 0) {
          prefetchedTodayOhlcBySymbol.set(sym, todayBars);
          latestIsoDate = today.isoDate;
        }
      }
    }

    // 2b. Pull live VNINDEX summary for Độ rộng thị trường (advances / declines / indexValue)
    const vnIdxSummary = await md.getIndexSummary('VNINDEX').catch(() => undefined);
    if (vnIdxSummary && typeof vnIdxSummary.indexValue === 'number' && vnIdxSummary.indexValue > 0) {
      const idxDate = normalizeSsiDateOnly(vnIdxSummary.tradingDate)?.isoDate || latestIsoDate;
      if (idxDate > latestIsoDate && idxDate <= today.isoDate) {
        latestIsoDate = idxDate;
      }
      const idxTsIso = idxDate === today.isoDate
        ? new Date(nowMs).toISOString()
        : parseSsiDateTimeToIso(vnIdxSummary.tradingDate, '14:46:00', idxDate);
      const idxTsMs = Number.isFinite(Date.parse(idxTsIso)) ? Date.parse(idxTsIso) : nowMs;
      this.recordIndexSnapshot(
        {
          ts: idxTsIso,
          ts_ms: idxTsMs,
          session_date: idxDate,
          index_code: 'VNINDEX',
          index_value: vnIdxSummary.indexValue,
          change: Number.isFinite(vnIdxSummary.indexChange) ? vnIdxSummary.indexChange : null,
          change_pct: Number.isFinite(vnIdxSummary.indexChangePercent) ? vnIdxSummary.indexChangePercent : null,
          advances: Number.isFinite(vnIdxSummary.totalAdvanceStock) ? vnIdxSummary.totalAdvanceStock : null,
          declines: Number.isFinite(vnIdxSummary.totalDeclineStock) ? vnIdxSummary.totalDeclineStock : null,
          no_change: Number.isFinite(vnIdxSummary.totalSteadyStock) ? vnIdxSummary.totalSteadyStock : null,
          ceilings: Number.isFinite(vnIdxSummary.totalCeilingStock) ? vnIdxSummary.totalCeilingStock : null,
          floors: Number.isFinite(vnIdxSummary.totalFloorStock) ? vnIdxSummary.totalFloorStock : null,
          total_vol: Number.isFinite(vnIdxSummary.totalMatch) ? vnIdxSummary.totalMatch : null,
          total_val: Number.isFinite(vnIdxSummary.totalMatchValue) ? vnIdxSummary.totalMatchValue : null,
        },
        {
          seq: this.seq + 1,
          arrival_ts: idxTsIso,
          channel: 'ssi:rest:indexsummary',
          data: vnIdxSummary as unknown as Record<string, any>,
        },
      );
    }

    const targetSlashDate = latestIsoDate.replace(/-/g, '/');

    const rolledOver =
      this.sourceMode === 'LIVE_SSI_API' && Boolean(this.sessionDate) && latestIsoDate > this.sessionDate;
    const shouldFullSeed = Boolean(opts?.resetState) || rolledOver || this.sourceMode !== 'LIVE_SSI_API';

    if (rolledOver && this.persistArchive && this.sessionDate) {
      await this.flushLiveSessionToDisk(this.sessionDate).catch(() => {});
    }

    if (shouldFullSeed && (latestSummaryBySymbol.size > 0 || this.masterRefBySymbol.size > 0 || prefetchedTodayOhlcBySymbol.size > 0)) {
      this.clearSurveillanceState(latestIsoDate);
      if (rolledOver) {
        await this.refreshMasterRefOnRollover();
      }
    }

    // 3. Pull 1m OHLC bars (fallback 1d over 21 days when 1m unavailable/holiday)
    const recordsToIngest: RawStreamRecord[] = [];
    for (const sym of symbols) {
      const bars = this.barsBySymbol.get(sym) || [];
      const needBars = shouldFullSeed || bars.length < 2;
      let ohlcBars =
        latestIsoDate === today.isoDate && prefetchedTodayOhlcBySymbol.has(sym)
          ? prefetchedTodayOhlcBySymbol.get(sym)!
          : await md
              .getOhlcAll(sym, '1m', `${targetSlashDate} 00:00:00`, `${targetSlashDate} 23:59:59`, 300, true)
              .catch(() => []);
      let defaultBarHms = '09:15:00';
      if (!ohlcBars.length && needBars) {
        ohlcBars = await md
          .getOhlcAll(sym, '1d', `${from21d.slashDate} 00:00:00`, `${targetSlashDate} 23:59:59`, 100, true)
          .catch(() => []);
        defaultBarHms = '14:45:00';
      }

      const isIntraday1m = defaultBarHms === '09:15:00';
      const sortedOhlc = [...ohlcBars]
        .map((b) => ({
          b,
          tsIso: parseSsiDateTimeToIso(b.tradingDate, defaultBarHms),
        }))
        .sort((x, y) => Date.parse(x.tsIso) - Date.parse(y.tsIso));

      const master = this.masterRefBySymbol.get(sym);
      const sumEntry = latestSummaryBySymbol.get(sym);
      const sumRow = sumEntry && sumEntry.isoDate >= latestIsoDate ? sumEntry.row : null;

      const sliceCount = needBars ? MAX_BARS_PER_SYMBOL : 5;
      const tailStartIdx = Math.max(0, sortedOhlc.length - sliceCount);
      let runningCumVol = 0;
      let runningCumVal = 0;
      if (isIntraday1m && tailStartIdx > 0) {
        for (let i = 0; i < tailStartIdx; i++) {
          const item = sortedOhlc[i].b;
          const v = Number.isFinite(item.volume) && item.volume >= 0 ? item.volume : 0;
          const valItem =
            Number.isFinite(item.value) && item.value >= 0
              ? item.value
              : v * (Number.isFinite(item.closePrice) ? item.closePrice : 0);
          runningCumVol += v;
          runningCumVal += valItem;
        }
      }
      const tailOhlc = sortedOhlc.slice(tailStartIdx);

      for (const { b, tsIso } of tailOhlc) {
        const vol = Number.isFinite(b.volume) && b.volume >= 0 ? b.volume : 0;
        const val = Number.isFinite(b.value) && b.value >= 0 ? b.value : 0;
        if (isIntraday1m) {
          runningCumVol += vol;
          runningCumVal += val;
        }
        const barKey = `${sym}|${tsIso}|${b.closePrice}|${vol}`;
        const prevKey = this.lastRestBarKeyBySymbol.get(`${sym}|${tsIso}`);
        if (!shouldFullSeed && prevKey === barKey) continue;
        this.lastRestBarKeyBySymbol.set(`${sym}|${tsIso}`, barKey);

        recordsToIngest.push({
          seq: recordsToIngest.length + 1,
          arrival_ts: tsIso,
          channel: 'ssi:rest:ohlc',
          data: {
            symbol: sym,
            event_ts: tsIso,
            ...(master?.refPrice !== undefined ? { refPrice: master.refPrice } : {}),
            ...(master?.ceiling !== undefined ? { ceilingPrice: master.ceiling } : {}),
            ...(master?.floor !== undefined ? { floorPrice: master.floor } : {}),
            closePrice: b.closePrice,
            ...(isIntraday1m && vol > 0 ? { lastVol: vol } : {}),
            ...(isIntraday1m && runningCumVol > 0
              ? { totalTradingVolume: runningCumVol, totalTradingValue: runningCumVal }
              : {}),
          },
        });
      }

      if (sumRow && sumEntry) {
        const fp = [
          sumEntry.isoDate,
          sumRow.closePrice,
          sumRow.totalMatch,
          sumRow.remainForeignRoom,
          sumRow.totalForeignBuyValue,
          sumRow.totalForeignSellValue,
        ].join('|');
        const prevFp = this.lastSummaryFpBySymbol.get(sym);
        if (shouldFullSeed || prevFp !== fp) {
          this.lastSummaryFpBySymbol.set(sym, fp);
          const sameDayAsClock = sumEntry.isoDate === today.isoDate;
          const summaryTsIso = sameDayAsClock
            ? new Date().toISOString()
            : parseSsiDateTimeToIso(sumRow.tradingDate, '14:46:00');
          const effTotalVol =
            sumRow.totalMatch && sumRow.totalMatch > 0
              ? Math.max(isIntraday1m ? runningCumVol : 0, sumRow.totalMatch)
              : undefined;
          recordsToIngest.push({
            seq: recordsToIngest.length + 1,
            arrival_ts: summaryTsIso,
            channel: 'ssi:rest:summary',
            data: {
              symbol: sym,
              event_ts: summaryTsIso,
              ...(master?.refPrice !== undefined ? { refPrice: master.refPrice } : {}),
              ...(master?.ceiling !== undefined ? { ceilingPrice: master.ceiling } : {}),
              ...(master?.floor !== undefined ? { floorPrice: master.floor } : {}),
              closePrice: sumRow.closePrice || undefined,
              ...(effTotalVol !== undefined ? { totalTradingVolume: effTotalVol } : {}),
              totalTradingValue: sumRow.totalMatchValue || undefined,
              foreignRemain: sumRow.remainForeignRoom,
              foreignRoom: sumRow.totalForeignRoom,
              foreignBuyValue: sumRow.totalForeignBuyValue,
              foreignSellValue: sumRow.totalForeignSellValue,
            },
          });
        }
      }
    }

    if (this.manualRawOverride) return false;

    recordsToIngest.sort((a, b) => Date.parse(a.arrival_ts) - Date.parse(b.arrival_ts));

    this.liveProvider = 'SSI';
    this.apiConnected = true;
    this.consecutivePollFailures = 0;
    this.sourceMode = 'LIVE_SSI_API';
    this.sessionDate = latestIsoDate;

    if (recordsToIngest.length > 0) {
      // If seeding initial snapshot at startup, emit=false unless explicitly requested
      this.ingestRecordBatch(recordsToIngest, Boolean(opts?.emitDelta ?? !opts?.resetState));
    } else if (opts?.emitDelta) {
      this.emitEmptyControlDelta();
    }

    if (
      this.persistArchive &&
      (shouldFullSeed || Date.now() - this.lastFlushMs >= 45_000)
    ) {
      await this.flushLiveSessionToDisk(this.sessionDate).catch(() => {});
    }

    this.apiNote = this.ssiWsConnected
      ? `SSI FastConnect v3 Live WS + REST tự động (phiên ${this.sessionDate}).`
      : `SSI FastConnect v3 REST tự động mỗi 30s (phiên ${this.sessionDate}; chưa có feed L1–L3 WS nên DOM giữ trung thực = 0).`;

    return true;
  }

  private async runLivePollCycle(): Promise<void> {
    if (this.pollInFlight || !this.running) return;
    this.pollInFlight = true;
    try {
      if (this.sourceMode === 'LIVE_SSI_API') {
        const ok = await this.seedOrRefreshSsiRest({ resetState: false, emitDelta: true });
        if (ok) {
          this.consecutivePollFailures = 0;
          if (this.persistArchive && Date.now() - this.lastFlushMs >= 60_000) {
            await this.flushLiveSessionToDisk(this.sessionDate).catch(() => {});
          }
        } else {
          this.consecutivePollFailures += 1;
          if (this.consecutivePollFailures >= 2) {
            this.apiConnected = false;
            this.apiNote = 'Mất kết nối tạm thời tới SSI FastConnect v3 — đang chờ tự động kết nối lại.';
            this.emitEmptyControlDelta();
          }
        }
      } else if (!this.apiConnected && this.enableLiveProbe && !this.manualRawOverride) {
        const now = Date.now();
        if (now - this.lastAutoProbeMs >= 20_000) {
          this.lastAutoProbeMs = now;
          await this.probeLiveProviders();
        }
      }
    } catch {
      this.consecutivePollFailures += 1;
      if (this.consecutivePollFailures >= 2) {
        this.apiConnected = false;
        this.apiNote = 'Mất kết nối tạm thời tới SSI FastConnect v3 — đang chờ tự động kết nối lại.';
        this.emitEmptyControlDelta();
      }
    } finally {
      this.pollInFlight = false;
    }
  }

  private startLivePollLoop(): void {
    if (this.livePollTimer) {
      clearInterval(this.livePollTimer);
      this.livePollTimer = null;
    }
    this.livePollTimer = setInterval(() => {
      void this.runLivePollCycle();
    }, LIVE_REST_POLL_INTERVAL_MS);
    this.livePollTimer.unref?.();
  }

  /**
   * Checks server-side environment credentials (`SSI_API_KEY/SECRET` or `NEO_USERNAME/PASSWORD`).
   * If configured and reachable, authenticates server-side, seeds live SSI REST, attaches WebSocket,
   * and starts continuous 30s REST polling with automatic token renewal.
   */
  async probeLiveProviders(fetchImpl: typeof fetch = fetch): Promise<{
    sourceMode: RealtimeSourceMode;
    apiConnected: boolean;
    apiNote: string;
  }> {
    this.manualRawOverride = false;
    this.lastAutoProbeMs = Date.now();
    const pSettings = loadProviderSettings();
    const readiness = inspectProviderReadiness(pSettings);

    if (!readiness.readyForLiveRest && !readiness.neoBackupReady) {
      this.sourceMode = 'AUTO_RAW_STREAM';
      this.apiConnected = false;
      this.apiNote = `Tự động stream liên tục từ RAW ${this.sessionDate} (chưa nạp API key trực tiếp SSI/NEO trên server).`;
      return {
        sourceMode: this.sourceMode,
        apiConnected: this.apiConnected,
        apiNote: this.apiNote,
      };
    }

    // 1. Primary: SSI FastConnect v3 (REST MarketData seed + WebSocket Stream + 30s live poll)
    if (readiness.readyForLiveRest) {
      try {
        const seeded = await this.seedOrRefreshSsiRest({
          resetState: this.sourceMode !== 'LIVE_SSI_API',
          fetchImpl,
          emitDelta: true,
        });
        if (seeded) {
          await this.connectSsiWebSocket(readiness).catch(() => {});
          this.startLivePollLoop();
          return {
            sourceMode: this.sourceMode,
            apiConnected: this.apiConnected,
            apiNote: this.apiNote,
          };
        }
      } catch {
        // Keep poll loop active so SSI can auto-recover on transient outage
      }
      this.startLivePollLoop();
    }

    // 2. Fallback: VPBankS NEO backup JWT & live quote poll
    if (readiness.neoBackupReady && this.restLimiter.tryConsume(1)) {
      const neoCfg = (pSettings.data.neo_api || {}) as Record<string, unknown>;
      const authUrl = String(neoCfg.auth_url || 'https://external.vpbanks.com.vn/auth/token');
      const restBase = String(
        neoCfg.rest_url || neoCfg.base_url || 'https://neoapi.vpbanks.com.vn/neo-api',
      ).replace(/\/+$/, '');
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetchImpl(authUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: process.env.NEO_USERNAME,
            password: process.env.NEO_PASSWORD,
          }),
          signal: ctrl.signal,
        });
        if (res.ok) {
          const json = (await res.json()) as Record<string, any>;
          const tok = json?.data?.access_token ? String(json.data.access_token) : '';
          if (json?.status === 1 && tok) {
            const ttl = Number(json?.data?.expires_in || 3600) * 1000;
            this.neoToken = { token: tok, expiresAtMs: Date.now() + ttl };
            this.apiConnected = true;

            const probeSym = this.settings.watchlist.large[0] || 'HPG';
            const det = await fetchImpl(
              `${restBase}/stock/stockDetail?symbol=${encodeURIComponent(probeSym)}`,
              {
                headers: { Authorization: `Bearer ${tok}`, Accept: 'application/json' },
                signal: ctrl.signal,
              },
            );
            if (det.ok) {
              const detJson = (await det.json()) as Record<string, any>;
              const row = detJson?.data;
              if (row && (row.bidPrice1 || row.askPrice1)) {
                this.liveProvider = 'NEO';
                this.sourceMode = 'LIVE_NEO_API';
                this.apiNote = `Kết nối trực tiếp VPBankS NEO API đang hoạt động (${probeSym}).`;
                this.ingestExternalRecord({
                  seq: this.seq + 1,
                  arrival_ts: new Date().toISOString(),
                  channel: 'neo:rest:stockDetail',
                  data: { ...row, symbol: probeSym, event_ts: new Date().toISOString() },
                });
                return {
                  sourceMode: this.sourceMode,
                  apiConnected: this.apiConnected,
                  apiNote: this.apiNote,
                };
              }
            }
            this.apiNote = 'VPBankS NEO JWT xác thực thành công; ngoài giờ HOSE tiếp tục tự động stream RAW.';
          }
        }
      } catch {
        // Safe fallback to AUTO_RAW_STREAM
      } finally {
        clearTimeout(t);
      }
    }

    this.sourceMode = 'AUTO_RAW_STREAM';
    this.apiNote = `Tự động stream liên tục từ RAW ${this.sessionDate} (fallback an toàn ngoài giờ/chưa có feed trực tiếp).`;
    return {
      sourceMode: this.sourceMode,
      apiConnected: this.apiConnected,
      apiNote: this.apiNote,
    };
  }
}
