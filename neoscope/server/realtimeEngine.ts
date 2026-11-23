import {
  dataCache,
  groupOf,
  listSessionDirs,
  loadSettings,
} from '../src/server/store.js';
import type { NeoScopeSettings } from '../src/server/types.js';
import { loadSettings as loadProviderSettings } from './config.ts';
import { inspectProviderReadiness, TokenBucketLimiter } from './ssiFastConnect.ts';
import {
  readRawStockRecords,
  StreamingRawNormalizer,
  type RawReplayFrame,
  type RawStreamRecord,
  type StreamingMadAlert,
} from './rawReplay.ts';
import type { SymbolSignal } from '../src/lib/symbolFilter.js';

export type RealtimeSourceMode = 'AUTO_RAW_STREAM' | 'LIVE_SSI_API' | 'LIVE_NEO_API';
export type RealtimeSpeed = 1 | 5 | 20;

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
}

export interface RealtimeWatchlistRow {
  symbol: string;
  groupLabel: string;
  group: 'large' | 'thin';
  lhsSeries: number[];
  midLast: number | null;
  spreadBps: number | null;
  volatilityBps: number | null;
  depthBidB: number | null;
  obi: number | null;
  cumVolM: number | null;
  foreignRemain: number | null;
  foreignRoom: number | null;
  foreignRemainPct: number | null;
  foreignRemainValueVnd: number | null;
  foreignNetVal: number | null;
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
  obiCount: number;
  firstMid: number | null;
  lastMid: number | null;
  dValSum: number;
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
const MAX_BARS_PER_SYMBOL = 30;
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
  private apiConnected = false;
  private apiNote = 'Đang chạy luồng tự động từ RAW (.jsonl.gz)';

  private seq = 0;
  private latestFrame: RawReplayFrame | null = null;
  private latestEventTs = '';
  private timer: NodeJS.Timeout | null = null;
  private livePollTimer: NodeJS.Timeout | null = null;
  private recentDispatchTimestampsMs: number[] = [];

  private ticksBySymbol = new Map<string, RealtimeTickRow[]>();
  private barsBySymbol = new Map<string, MinuteBarEntry[]>();
  private barRowsHistoryBySymbol = new Map<string, RealtimeBarLhsRow[]>();
  private lhsSeriesBySymbol = new Map<string, number[]>();
  private latestLhsBySymbol = new Map<string, CrossSectionalLhsResult>();
  private alertCountBySymbol = new Map<string, { total: number; rare: number }>();
  private foreignNetSumBySymbol = new Map<string, number>();
  private foreignNetCntBySymbol = new Map<string, number>();
  private lastForeignRemainBySymbol = new Map<string, { pct: number; tsMs: number }>();
  private lastRoomAlertTsBySymbol = new Map<string, number>();
  private recentAlerts: RealtimeAlertItem[] = [];
  private recentTraps: RealtimeTrapEvent[] = [];

  private readonly subscribers = new Set<(delta: RealtimeDeltaPayload) => void>();
  private readonly restLimiter = new TokenBucketLimiter(5);
  private neoToken: { token: string; expiresAtMs: number } | null = null;
  private ssiToken: { token: string; expiresAtMs: number } | null = null;

  constructor(datasetOverride?: string) {
    this.settings = loadSettings(datasetOverride);
  }

  private isSsiLocked(): boolean {
    return this.settings.provider === 'SSI';
  }

  async start(): Promise<void> {
    const dirs = listSessionDirs(this.settings.dataset_mode);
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
    if (!this.records.length && this.sessionDate) {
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

    await this.probeLiveProviders().catch(() => {});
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
    this.normalizer = new StreamingRawNormalizer({ persistenceN: 3, cooldownMs: 45_000 });
    this.ticksBySymbol.clear();
    this.barsBySymbol.clear();
    this.barRowsHistoryBySymbol.clear();
    this.lhsSeriesBySymbol.clear();
    this.latestLhsBySymbol.clear();
    this.alertCountBySymbol.clear();
    this.foreignNetSumBySymbol.clear();
    this.foreignNetCntBySymbol.clear();
    this.lastForeignRemainBySymbol.clear();
    this.lastRoomAlertTsBySymbol.clear();
    this.recentAlerts = [];
    this.recentTraps = [];
    this.recentDispatchTimestampsMs = [];
    this.latestFrame = null;

    if (this.records.length) {
      const warmupCount = Math.min(200, Math.max(48, Math.floor(this.records.length * 0.14)));
      this.ingestRecordBatch(this.records.slice(0, warmupCount), false);
      this.cursor = warmupCount % this.records.length;
    }
    this.emitEmptyControlDelta();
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
    const touchedBarKeys = new Set<string>();
    const nowMs = Date.now();
    this.recentDispatchTimestampsMs.push(
      ...Array.from({ length: batch.length }, () => nowMs),
    );
    const cutoff = nowMs - 10_000;
    this.recentDispatchTimestampsMs = this.recentDispatchTimestampsMs.filter((t) => t >= cutoff);

    const ssiLocked = this.isSsiLocked();

    for (const rec of batch) {
      const frame = this.normalizer.processRecord(rec);
      if (!frame) continue;
      this.latestFrame = frame;
      if (frame.arrivalTs) this.latestEventTs = frame.arrivalTs;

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

      const dVol = frame.normalized.dVol;
      const tradePx = frame.normalized.lastPrice ?? frame.normalized.mid;
      const dVal =
        dVol !== null && tradePx !== null && Number.isFinite(dVol) && Number.isFinite(tradePx)
          ? dVol * tradePx
          : null;

      // Enforce SSI Provenance Gate strictly
      const dForeignNet = ssiLocked ? null : frame.normalized.dForeignNetVal;
      if (!ssiLocked && dForeignNet !== null && Number.isFinite(dForeignNet)) {
        this.foreignNetSumBySymbol.set(
          frame.symbol,
          (this.foreignNetSumBySymbol.get(frame.symbol) || 0) + dForeignNet,
        );
        this.foreignNetCntBySymbol.set(
          frame.symbol,
          (this.foreignNetCntBySymbol.get(frame.symbol) || 0) + 1,
        );
      }

      const tickRow: RealtimeTickRow = {
        ts: frame.arrivalTs,
        ts_ms: validTsMs,
        seq: frame.seq,
        symbol: frame.symbol,
        session: frame.sessionPhase,
        mid: frame.normalized.mid,
        ref: frame.normalized.refPrice,
        last_price: frame.normalized.lastPrice,
        spread_bps: frame.normalized.spreadBps,
        depth_bid_vnd: frame.normalized.depthBidVnd,
        depth_ask_vnd: frame.normalized.depthAskVnd,
        obi: frame.normalized.obi,
        microprice,
        d_vol: dVol,
        d_val: dVal,
        cum_vol: frame.normalized.cumVol,
        d_f_net_val: dForeignNet,
        f_remain: frame.normalized.foreignRemain,
        f_room: frame.normalized.foreignRoom,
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
      };

      const arr = this.ticksBySymbol.get(frame.symbol) || [];
      arr.push(tickRow);
      if (arr.length > MAX_TICKS_PER_SYMBOL) arr.shift();
      this.ticksBySymbol.set(frame.symbol, arr);
      newTicks.push(tickRow);

      // Update 1-minute bar accumulator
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
            obiCount: 0,
            firstMid: tickRow.mid,
            lastMid: tickRow.mid,
            dValSum: 0,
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
        bar.obiCount += 1;
      }
      if (tickRow.mid !== null && Number.isFinite(tickRow.mid)) {
        if (bar.firstMid === null) bar.firstMid = tickRow.mid;
        bar.lastMid = tickRow.mid;
        if (bar.firstMid !== null && bar.firstMid > 0) {
          bar.retBps = ((bar.lastMid - bar.firstMid) / bar.firstMid) * 10_000;
        }
      }
      if (dVal !== null && Number.isFinite(dVal)) bar.dValSum += Math.max(0, dVal);
      if (dVol !== null && Number.isFinite(dVol)) bar.dVolSum += Math.max(0, dVol);
      touchedBarKeys.add(frame.symbol);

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
    if (touchedBarKeys.size > 0) {
      const lhsResMap = computeRealtimeCrossSectionalLhs(this.barsBySymbol, {}, 15, 2);
      this.latestLhsBySymbol = lhsResMap;

      for (const sym of touchedBarKeys) {
        const symBars = this.barsBySymbol.get(sym);
        const lastBar = symBars?.[symBars.length - 1];
        const res = lhsResMap.get(sym);
        if (!lastBar || !res) continue;

        const row: RealtimeBarLhsRow = {
          symbol: sym,
          group: groupOf(this.settings, sym),
          session_date: this.sessionDate,
          bar_ts: lastBar.barTs,
          bar_ts_ms: lastBar.barTsMs,
          lhs: res.lhs !== null ? Math.round(res.lhs * 10) / 10 : null,
          spread_bps:
            lastBar.spreadBpsCount > 0 ? lastBar.spreadBpsSum / lastBar.spreadBpsCount : null,
          depth_bid_vnd:
            lastBar.depthCount > 0 ? lastBar.depthBidSum / lastBar.depthCount : null,
          depth_ask_vnd:
            lastBar.depthCount > 0 ? lastBar.depthAskSum / lastBar.depthCount : null,
          r_tightness: res.r_tightness,
          r_depth: res.r_depth,
          r_immediacy: res.r_immediacy,
          r_stability: res.r_stability,
          r_balance: res.r_balance,
          ret_bps: lastBar.retBps,
        };
        updatedBarRows.push(row);

        const hist = this.barRowsHistoryBySymbol.get(sym) || [];
        const existingIdx = hist.findIndex((b) => b.bar_ts_ms === row.bar_ts_ms);
        if (existingIdx >= 0) hist[existingIdx] = row;
        else {
          hist.push(row);
          if (hist.length > MAX_BARS_PER_SYMBOL) hist.shift();
        }
        this.barRowsHistoryBySymbol.set(sym, hist);

        if (row.lhs !== null && Number.isFinite(row.lhs)) {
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
    const ssiLocked = this.isSsiLocked();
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

      const grp = groupOf(this.settings, sym);
      const lhsRes = this.latestLhsBySymbol.get(sym);
      const lhsSeries = this.lhsSeriesBySymbol.get(sym) || [];
      const lhsLast = lhsSeries.length ? lhsSeries[lhsSeries.length - 1] : lhsRes?.lhs ?? null;
      const midLast = validTick.mid;
      const spreadBps = validTick.spread_bps;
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
      const foreignNetVal = ssiLocked
        ? null
        : netCnt > 0
          ? this.foreignNetSumBySymbol.get(sym) ?? 0
          : null;

      const cnt = this.alertCountBySymbol.get(sym) || { total: 0, rare: 0 };

      watchlist.push({
        symbol: sym,
        groupLabel: grp === 'large' ? 'VN30 lớn' : 'Midcap mỏng',
        group: grp,
        lhsSeries,
        midLast,
        spreadBps,
        volatilityBps: lhsRes?.volatilityBps ?? null,
        depthBidB,
        obi,
        cumVolM,
        foreignRemain: fRemain,
        foreignRoom: fRoom,
        foreignRemainPct: fPct,
        foreignRemainValueVnd: fVal,
        foreignNetVal,
        alertCount: cnt.total,
        rareAlertCount: cnt.rare,
      });

      symbolSignals.push({
        symbol: sym,
        group: grp,
        volatilityBps: lhsRes?.volatilityBps ?? null,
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
      const cfg = SPEED_CONFIG[this.speed];
      return Number(((cfg.batchSize * 1000) / cfg.intervalMs).toFixed(1));
    }
    const spanS = Math.max(1, (now - Math.min(...valid)) / 1000);
    return Number((valid.length / Math.min(10, spanS)).toFixed(1));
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
      provider: this.settings.provider,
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
      provider: this.settings.provider,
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

  /**
   * Checks server-side environment credentials (`SSI_API_KEY/SECRET` or `NEO_USERNAME/PASSWORD`).
   * If configured and reachable, authenticates server-side and can poll live quotes cleanly.
   * When unset or outside trading hours, stays cleanly on AUTO_RAW_STREAM.
   */
  async probeLiveProviders(fetchImpl: typeof fetch = fetch): Promise<{
    sourceMode: RealtimeSourceMode;
    apiConnected: boolean;
    apiNote: string;
  }> {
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

    // 1. Try SSI FastConnect OAuth2 token when SSI credentials exist
    if (readiness.readyForLiveRest && this.restLimiter.tryConsume(1)) {
      const ssiCfg = (pSettings.data.ssi_api || {}) as Record<string, unknown>;
      const restCfg = (ssiCfg.rest || {}) as Record<string, unknown>;
      const authPath = String(restCfg.auth_path || 'api/v3/Market/AccessToken').replace(/^\/+/, '');
      const baseUrl = readiness.apiUrl.replace(/\/+$/, '');
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetchImpl(`${baseUrl}/${authPath}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apiKey: process.env.SSI_API_KEY,
            apiSecret: process.env.SSI_API_SECRET,
          }),
          signal: ctrl.signal,
        });
        if (res.ok) {
          const json = (await res.json()) as Record<string, any>;
          const tok = json?.data?.accessToken || json?.accessToken;
          if (tok) {
            this.ssiToken = { token: String(tok), expiresAtMs: Date.now() + 3600_000 };
            this.apiConnected = true;
            this.apiNote = 'SSI FastConnect OAuth2 đã xác thực trên server; giữ stream tự động an toàn khi ngoài giờ HOSE.';
            return {
              sourceMode: this.sourceMode,
              apiConnected: this.apiConnected,
              apiNote: this.apiNote,
            };
          }
        }
      } catch {
        // Safe fallback below
      } finally {
        clearTimeout(t);
      }
    }

    // 2. Try VPBankS NEO backup JWT & live quote poll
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

            // Probe stockDetail on first watchlist symbol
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
