import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  SNAP_COLS,
  dataCache,
  groupOf,
  listSessionDirs,
  loadSettings,
  normalizeLegacyVndSnap,
  readParquet,
  type SessionDirEntry,
} from '../src/server/store.js';
import type { SnapRow } from '../src/server/types.js';
import {
  buildCanonicalBars,
  computeLhsBars,
  computeLhsForwardIc,
  computeLhsSensitivity,
  computeObiDirection,
  computeResilienceEpisodes,
  enrichDerivedForeignSnaps,
  mergeSsiRoomEventsIntoSnaps,
  reconstructMergedSsi5sSnaps,
  reconstructStockInfo5sSnaps,
  runExpandingAlerts,
  runLiveWalkForwardValidation,
  type RawTickEvent,
} from './liveValidationMath.js';

export interface LiveAutoStatus {
  running: boolean;
  autoEnabled: boolean;
  lastRunAtIso: string | null;
  lastRunAtVn: string | null;
  lastStatus: 'idle' | 'running' | 'completed' | 'skipped' | 'error';
  lastTrigger: string | null;
  lastError: string | null;
  sessionsIncluded: number;
  datesIncluded: string[];
  testDates: string[];
  nOosOrders: number | null;
  maeFullBps: number | null;
  lastDurationMs: number | null;
}

export interface EligibleLiveSession {
  dir: SessionDirEntry;
  validBookSnaps: number;
  mtimeMs: number;
}

const AUTO_REBUILD_COOLDOWN_MS = 5 * 60 * 1000;
const AUTO_CHECK_THROTTLE_MS = 60 * 1000;
const MIN_RUNTIME_VALID_SNAPS = 50;

function formatVnNow(nowMs = Date.now()): string {
  return (
    new Date(nowMs + 7 * 3600 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19) + ' (UTC+7)'
  );
}

function atomicWriteBuffer(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

function writeJsonGz(filePath: string, data: unknown): void {
  const json = JSON.stringify(data);
  atomicWriteBuffer(filePath, zlib.gzipSync(Buffer.from(json, 'utf-8')));
}

async function readJsonlGz(gzPath: string): Promise<RawTickEvent[]> {
  if (!fs.existsSync(gzPath)) return [];
  const out: RawTickEvent[] = [];
  const rl = readline.createInterface({
    input: fs.createReadStream(gzPath).pipe(zlib.createGunzip()),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && !parsed._meta && parsed.data) {
        out.push(parsed as RawTickEvent);
      }
    } catch {
      // skip malformed line
    }
  }
  return out;
}

function stripSnapForStorage(s: SnapRow) {
  const { ts_ms: _omit, ...rest } = s;
  return rest;
}

/**
 * Checks whether a LIVE_SSI directory represents a canonical full/usable trading session
 * (either pre-curated Parquet/merged SSI raw or runtime snapshots.json.gz with >= minValidSnaps valid book rows).
 */
export function isLiveSessionDirEligible(
  dir: SessionDirEntry,
  minValidSnaps = MIN_RUNTIME_VALID_SNAPS,
): { eligible: boolean; validBookSnaps: number; mtimeMs: number } {
  const barsPq = path.join(dir.curatedDir, 'bars.parquet');
  const snapsPq = path.join(dir.curatedDir, 'snapshots.parquet');
  const quoteGz = path.join(dir.rawDir, 'ssi_quote.jsonl.gz');
  const snapsJsonGz = path.join(dir.curatedDir, 'snapshots.json.gz');

  const statMtime = (p: string) => (fs.existsSync(p) ? fs.statSync(p).mtimeMs : 0);

  if (fs.existsSync(barsPq) || fs.existsSync(snapsPq) || fs.existsSync(quoteGz)) {
    const mtimeMs = Math.max(statMtime(barsPq), statMtime(snapsPq), statMtime(quoteGz), statMtime(snapsJsonGz));
    return { eligible: true, validBookSnaps: minValidSnaps, mtimeMs };
  }

  if (fs.existsSync(snapsJsonGz)) {
    try {
      const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(snapsJsonGz)).toString('utf-8'));
      if (Array.isArray(parsed)) {
        let valid = 0;
        for (const r of parsed) {
          const mid = Number(r?.mid);
          if (r?.mid !== null && Number.isFinite(mid) && mid > 0 && r?.bid1 !== null && r?.ask1 !== null) {
            valid += 1;
          }
        }
        return {
          eligible: valid >= minValidSnaps,
          validBookSnaps: valid,
          mtimeMs: statMtime(snapsJsonGz),
        };
      }
    } catch {
      return { eligible: false, validBookSnaps: 0, mtimeMs: 0 };
    }
  }

  return { eligible: false, validBookSnaps: 0, mtimeMs: 0 };
}

/**
 * Pure decision function determining if LIVE_SSI walk-forward results are stale or missing
 * relative to eligible session directories on disk.
 */
export function computeNeedsLiveRebuild(
  existingSummary: Record<string, any> | null,
  eligibleDates: string[],
  latestArtifactMtimeMs: number,
): { needed: boolean; reason: string } {
  if (eligibleDates.length < 4) {
    return { needed: false, reason: `Cần >= 4 phiên LIVE_SSI chuẩn (hiện có ${eligibleDates.length}).` };
  }
  if (!existingSummary || typeof existingSummary !== 'object') {
    return { needed: true, reason: 'Chưa có summary.json kiểm chứng OOS.' };
  }
  const metrics = Array.isArray(existingSummary.metrics) ? existingSummary.metrics : [];
  if (metrics.length === 0) {
    return { needed: true, reason: 'summary.json chưa có bảng metrics Walk-Forward.' };
  }
  const summaryDates = Array.isArray(existingSummary?.dataset?.dates)
    ? (existingSummary.dataset.dates as string[]).map(String)
    : [];
  const summarySet = new Set(summaryDates);
  const newDates = eligibleDates.filter((d) => !summarySet.has(d));
  if (newDates.length > 0) {
    return { needed: true, reason: `Phát hiện ${newDates.length} phiên LIVE_SSI mới (${newDates.join(', ')}).` };
  }
  const updatedMs = existingSummary.updated_at ? Date.parse(String(existingSummary.updated_at)) : 0;
  if (Number.isFinite(updatedMs) && latestArtifactMtimeMs > updatedMs + AUTO_REBUILD_COOLDOWN_MS) {
    return { needed: true, reason: 'Dữ liệu phiên LIVE_SSI mới được cập nhật sau lần tính kiểm chứng gần nhất.' };
  }
  return { needed: false, reason: 'Kết quả Walk-Forward LIVE_SSI đã đồng bộ mới nhất.' };
}

async function ensureCanonical5sSnapshots(
  dir: SessionDirEntry,
  groupOfSym: (sym: string) => 'large' | 'thin',
  log: (msg: string) => void,
) {
  const snapParquet = path.join(dir.curatedDir, 'snapshots.parquet');
  const snapJsonGz = path.join(dir.curatedDir, 'snapshots.json.gz');
  const ssiRoomPath = path.join(dir.rawDir, 'ssi_room.jsonl.gz');
  const stockInfoPath = path.join(dir.rawDir, 'stockInfo.jsonl.gz');
  const quotePath = path.join(dir.rawDir, 'ssi_quote.jsonl.gz');

  if (fs.existsSync(snapJsonGz)) {
    try {
      const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(snapJsonGz)).toString('utf-8'));
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        (!fs.existsSync(ssiRoomPath) ||
          parsed.some((r: any) => r.d_f_net_val !== null && Number.isFinite(r.d_f_net_val)))
      ) {
        log(`[live-gen] ${dir.date}: existing snapshots.json.gz ready (${dir.name})`);
        return;
      }
    } catch {
      // Fall through and rebuild corrupted json.gz
    }
  }

  if (fs.existsSync(snapParquet)) {
    const rawRows = await readParquet(snapParquet, SNAP_COLS);
    const rows: SnapRow[] = rawRows.map((r) => {
      const norm = normalizeLegacyVndSnap(r) as SnapRow;
      norm.ts_ms = norm.ts ? new Date(norm.ts).getTime() : 0;
      return norm;
    });
    const hasConfirmedFlow = rows.some((r) => r.d_f_net_val !== null && Number.isFinite(r.d_f_net_val));
    if (!hasConfirmedFlow && fs.existsSync(ssiRoomPath)) {
      log(`[live-gen] ${dir.date}: merging ssi_room.jsonl.gz confirmed flow into existing snapshots.parquet...`);
      const rooms = await readJsonlGz(ssiRoomPath);
      const enriched = mergeSsiRoomEventsIntoSnaps(rows, rooms, dir.date);
      writeJsonGz(snapJsonGz, enriched.map(stripSnapForStorage));
      return;
    }
    return;
  }

  if (fs.existsSync(stockInfoPath)) {
    log(`[live-gen] ${dir.date}: reconstructing 5s canonical-VND snapshots from stockInfo.jsonl.gz...`);
    const rawRecs = await readJsonlGz(stockInfoPath);
    const { snaps: baseSnaps } = reconstructStockInfo5sSnaps(rawRecs, dir.date, groupOfSym);
    let snaps = baseSnaps;
    if (fs.existsSync(ssiRoomPath)) {
      const rooms = await readJsonlGz(ssiRoomPath);
      snaps = mergeSsiRoomEventsIntoSnaps(baseSnaps, rooms, dir.date);
    }
    writeJsonGz(snapJsonGz, snaps.map(stripSnapForStorage));
    return;
  }

  if (fs.existsSync(quotePath)) {
    log(`[live-gen] ${dir.date}: reconstructing 5s canonical-VND snapshots from ssi_quote/trade/room...`);
    const [quotes, trades, rooms] = await Promise.all([
      readJsonlGz(quotePath),
      readJsonlGz(path.join(dir.rawDir, 'ssi_trade.jsonl.gz')),
      readJsonlGz(ssiRoomPath),
    ]);
    const merged = [...quotes, ...trades, ...rooms];
    const { snaps } = reconstructMergedSsi5sSnaps(merged, dir.date, groupOfSym);
    writeJsonGz(snapJsonGz, snaps.map(stripSnapForStorage));
    return;
  }

  throw new Error(`No raw/curated files found in ${dir.rawDir} for ${dir.date}`);
}

export async function rebuildLiveValidationResults(opts?: {
  dataDir?: string;
  quiet?: boolean;
  onComplete?: () => void;
}): Promise<{
  n_sessions: number;
  dates: string[];
  test_dates: string[];
  n_orders_all: number;
  n_oos_preds: number;
  mae_full_bps: number | null;
  alerts_count: number;
}> {
  const dataDir = opts?.dataDir || path.join(REPO_ROOT, 'data');
  const log = (msg: string) => {
    if (!opts?.quiet) console.log(msg);
  };

  const settings = loadSettings('LIVE_SSI');
  const groupOfSym = (sym: string): 'large' | 'thin' => groupOf(settings, sym);

  for (const base of ['raw', 'curated']) {
    const shadow = path.join(dataDir, base, 'LIVE_SSI_2026-11-27');
    if (fs.existsSync(shadow)) {
      fs.rmSync(shadow, { recursive: true, force: true });
    }
  }

  const dirs = listSessionDirs('LIVE_SSI', dataDir).filter(
    (d) => isLiveSessionDirEligible(d).eligible,
  );
  if (dirs.length < 4) {
    throw new Error(`Expected >= 4 canonical LIVE_SSI sessions, found ${dirs.length}`);
  }

  for (const d of dirs) {
    await ensureCanonical5sSnapshots(d, groupOfSym, log);
  }

  dataCache.clear();

  log(`[live-gen] Loading all ${dirs.length} canonical LIVE_SSI sessions...`);
  const allSnapsRaw: SnapRow[] = [];
  for (const d of dirs) {
    const s = await dataCache.getSnaps(settings, d.date);
    for (const row of s) allSnapsRaw.push(row);
  }

  const snapsAll = enrichDerivedForeignSnaps(allSnapsRaw);
  const barsAll = buildCanonicalBars(snapsAll, settings.bars.freq_s);

  const qualityBundle = await dataCache.getQuality(settings);
  const nRawTotal = qualityBundle.quality_meta.reduce((acc, q) => acc + Number(q.n_raw || 0), 0);
  const nCuratedTotal = qualityBundle.quality_meta.reduce((acc, q) => acc + Number(q.n_curated || 0), 0);
  const nDuplicatesDropped = qualityBundle.quality_meta.reduce(
    (acc, q) => acc + Number(q.n_duplicates_dropped || 0),
    0,
  );

  const minTrainSessions = Math.min(2, dirs.length - 1);
  const wf = runLiveWalkForwardValidation({
    settings,
    snapsAll,
    barsAll,
    minTrainSessions,
    ordersPerSymbolSession: 30,
    bootstrapReps: 2000,
    bootstrapSeed: 7,
  });

  const barsLhs = computeLhsBars(barsAll, 15);
  const lhsIc = computeLhsForwardIc(barsLhs, wf.testDates);
  const lhsSens = computeLhsSensitivity(barsLhs);
  const { table: obiDir, q5MinusQ1Bps: obiQ5MinusQ1Bps } = computeObiDirection(barsAll, wf.testDates);
  const { rows: resilienceRows, summary: resilienceSummary } = computeResilienceEpisodes(snapsAll);
  const alerts = runExpandingAlerts(snapsAll, groupOfSym, {
    zThreshold: 3.0,
    pctThreshold: 0.99,
    foreignTailMult: 2.0,
    persistenceN: 3,
    cooldownS: 60,
    warmupSessions: 1,
  });

  const dates = dirs.map((d) => d.date).sort();
  const lhsIcOverall = lhsIc.length ? lhsIc.reduce((a, r) => a + r.mean_ic, 0) / lhsIc.length : null;
  const meanNotional =
    wf.orders.length > 0
      ? wf.orders.reduce((a, o) => a + Number(o.notional_vnd || 0), 0) / wf.orders.length
      : null;
  const meanUnfilled =
    wf.orders.length > 0
      ? wf.orders.reduce((a, o) => a + Number(o.unfilled_frac || 0), 0) / wf.orders.length
      : null;

  const summary = {
    mode: 'LIVE',
    provider: 'SSI',
    synthetic: false,
    updated_at: new Date().toISOString(),
    dataset: {
      n_sessions: dates.length,
      dates,
      sessions: dirs.map((d) => d.name),
      n_symbols: settings.allSymbols.length,
      symbols: [...settings.allSymbols].sort(),
      n_snapshots: snapsAll.length,
      test_dates: wf.testDates,
    },
    quality: {
      n_raw_total: nRawTotal || null,
      n_curated_total: nCuratedTotal || null,
      n_duplicates_dropped: nDuplicatesDropped || null,
    },
    orders: {
      n: wf.orders.length,
      mean_notional_vnd: meanNotional,
      mean_unfilled_frac: meanUnfilled,
    },
    metrics: wf.metrics,
    metrics_by_coverage: wf.metricsCoverage,
    bootstrap_full_vs_ladder_beyond_book: wf.bootFullVsLadderBeyond,
    bootstrap_full_vs_ladder: wf.bootFullVsLadder,
    bootstrap_full_vs_naive: wf.bootFullVsNaive,
    pi_coverage: wf.coverage,
    coverage: wf.coverage,
    lhs_forward_ic: lhsIc,
    lhs_ic_overall: lhsIcOverall,
    obi_direction: obiDir,
    obi_q5_minus_q1_bps: obiQ5MinusQ1Bps,
    alert_pr: [],
    fold_params: wf.foldParams,
    lhs_sensitivity: lhsSens,
    resilience: resilienceSummary,
    config_hash: settings.config_hash,
  };

  const outDir = path.join(dataDir, 'results', 'SSI');
  fs.mkdirSync(outDir, { recursive: true });

  const barsLhsForSave = barsLhs.map(({ bar_ts_ms: _m, ...rest }) => rest);

  writeJsonGz(path.join(outDir, 'metrics.json.gz'), wf.metrics);
  writeJsonGz(path.join(outDir, 'metrics_coverage.json.gz'), wf.metricsCoverage);
  writeJsonGz(path.join(outDir, 'coverage.json.gz'), wf.coverage);
  writeJsonGz(path.join(outDir, 'fold_params.json.gz'), wf.foldParams);
  writeJsonGz(path.join(outDir, 'lhs_ic.json.gz'), lhsIc);
  writeJsonGz(path.join(outDir, 'lhs_sensitivity.json.gz'), lhsSens);
  writeJsonGz(path.join(outDir, 'obi_direction.json.gz'), obiDir);
  writeJsonGz(path.join(outDir, 'alerts.json.gz'), alerts);
  writeJsonGz(path.join(outDir, 'alert_pr.json.gz'), []);
  writeJsonGz(path.join(outDir, 'bars_lhs.json.gz'), barsLhsForSave);
  writeJsonGz(path.join(outDir, 'resilience.json.gz'), resilienceRows);
  writeJsonGz(path.join(outDir, 'orders.json.gz'), wf.orders);
  writeJsonGz(path.join(outDir, 'predictions.json.gz'), wf.predictions);
  atomicWriteBuffer(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

  dataCache.clear();
  opts?.onComplete?.();

  const fullAll = wf.metrics.find((m) => m.model === 'full' && m.group === 'ALL');
  return {
    n_sessions: dates.length,
    dates,
    test_dates: wf.testDates,
    n_orders_all: wf.orders.length,
    n_oos_preds: wf.predictions.filter((p) => p.model === 'full').length,
    mae_full_bps: fullAll?.mae_bps ?? null,
    alerts_count: alerts.length,
  };
}

export class LiveAutoValidationCoordinator {
  private readonly dataDir: string;
  private readonly onRebuilt?: () => void;
  private inFlight: Promise<LiveAutoStatus> | null = null;
  private lastAutoCheckMs = 0;
  private status: LiveAutoStatus = {
    running: false,
    autoEnabled: true,
    lastRunAtIso: null,
    lastRunAtVn: null,
    lastStatus: 'idle',
    lastTrigger: null,
    lastError: null,
    sessionsIncluded: 0,
    datesIncluded: [],
    testDates: [],
    nOosOrders: null,
    maeFullBps: null,
    lastDurationMs: null,
  };

  constructor(opts?: { dataDir?: string; onRebuilt?: () => void }) {
    this.dataDir = opts?.dataDir || path.join(REPO_ROOT, 'data');
    this.onRebuilt = opts?.onRebuilt;
    this.hydrateFromExistingSummary();
  }

  private hydrateFromExistingSummary(): void {
    const summaryPath = path.join(this.dataDir, 'results', 'SSI', 'summary.json');
    if (!fs.existsSync(summaryPath)) return;
    try {
      const s = JSON.parse(fs.readFileSync(summaryPath, 'utf-8'));
      const dates = Array.isArray(s?.dataset?.dates) ? s.dataset.dates.map(String) : [];
      const testDates = Array.isArray(s?.dataset?.test_dates) ? s.dataset.test_dates.map(String) : [];
      const fullAll = Array.isArray(s?.metrics)
        ? s.metrics.find((m: any) => m.model === 'full' && m.group === 'ALL')
        : null;
      this.status = {
        ...this.status,
        lastRunAtIso: s?.updated_at || null,
        lastRunAtVn: s?.updated_at ? formatVnNow(Date.parse(String(s.updated_at))) : null,
        lastStatus: fullAll ? 'completed' : 'idle',
        lastTrigger: 'startup-summary',
        sessionsIncluded: dates.length,
        datesIncluded: dates,
        testDates,
        nOosOrders: s?.orders?.n ?? null,
        maeFullBps: fullAll?.mae_bps ?? null,
      };
    } catch {
      // ignore corrupted summary at boot; checkIfNeeded will rebuild
    }
  }

  getStatus(): LiveAutoStatus {
    return { ...this.status };
  }

  async checkAndRebuildIfNeeded(opts?: {
    trigger?: string;
    force?: boolean;
  }): Promise<LiveAutoStatus> {
    if (this.inFlight) return this.inFlight;
    const trigger = opts?.trigger || 'auto';
    const force = Boolean(opts?.force);
    const now = Date.now();
    if (!force && now - this.lastAutoCheckMs < AUTO_CHECK_THROTTLE_MS) {
      return this.getStatus();
    }
    this.lastAutoCheckMs = now;

    const dirs = listSessionDirs('LIVE_SSI', this.dataDir);
    const eligible = dirs
      .map((d) => ({ dir: d, check: isLiveSessionDirEligible(d) }))
      .filter((x) => x.check.eligible);

    const eligibleDates = eligible.map((x) => x.dir.date).sort();
    const latestMtime = eligible.reduce((mx, x) => Math.max(mx, x.check.mtimeMs), 0);

    let existingSummary: Record<string, any> | null = null;
    const summaryPath = path.join(this.dataDir, 'results', 'SSI', 'summary.json');
    if (fs.existsSync(summaryPath)) {
      try {
        existingSummary = JSON.parse(fs.readFileSync(summaryPath, 'utf-8'));
      } catch {
        existingSummary = null;
      }
    }

    const decision = force
      ? { needed: eligibleDates.length >= 4, reason: 'Kích hoạt tính lại Walk-Forward thủ công.' }
      : computeNeedsLiveRebuild(existingSummary, eligibleDates, latestMtime);

    if (!decision.needed) {
      return this.getStatus();
    }

    const t0 = Date.now();
    this.status = {
      ...this.status,
      running: true,
      lastStatus: 'running',
      lastTrigger: trigger,
      lastError: null,
    };

    this.inFlight = (async () => {
      try {
        const res = await rebuildLiveValidationResults({
          dataDir: this.dataDir,
          quiet: true,
        });
        const doneAt = Date.now();
        this.status = {
          running: false,
          autoEnabled: true,
          lastRunAtIso: new Date(doneAt).toISOString(),
          lastRunAtVn: formatVnNow(doneAt),
          lastStatus: 'completed',
          lastTrigger: trigger,
          lastError: null,
          sessionsIncluded: res.n_sessions,
          datesIncluded: res.dates,
          testDates: res.test_dates,
          nOosOrders: res.n_orders_all,
          maeFullBps: res.mae_full_bps,
          lastDurationMs: doneAt - t0,
        };
        this.onRebuilt?.();
        return this.getStatus();
      } catch (err: any) {
        const failAt = Date.now();
        this.status = {
          ...this.status,
          running: false,
          lastRunAtIso: new Date(failAt).toISOString(),
          lastRunAtVn: formatVnNow(failAt),
          lastStatus: 'error',
          lastTrigger: trigger,
          lastError: err?.message || 'Lỗi tự động tính lại kiểm chứng LIVE_SSI.',
          lastDurationMs: failAt - t0,
        };
        return this.getStatus();
      } finally {
        this.inFlight = null;
      }
    })();

    return this.inFlight;
  }
}
