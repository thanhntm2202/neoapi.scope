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

function writeJsonGz(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const json = JSON.stringify(data);
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(json, 'utf-8')));
}

function stripSnapForStorage(s: SnapRow) {
  const { ts_ms: _omit, ...rest } = s;
  return rest;
}

async function ensureCanonical5sSnapshots(dir: SessionDirEntry, groupOfSym: (sym: string) => 'large' | 'thin') {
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
        (!fs.existsSync(ssiRoomPath) || parsed.some((r: any) => r.d_f_net_val !== null && Number.isFinite(r.d_f_net_val)))
      ) {
        console.log(`[live-gen] ${dir.date}: existing snapshots.json.gz with confirmed flow found (${dir.name})`);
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
      console.log(`[live-gen] ${dir.date}: merging ssi_room.jsonl.gz confirmed flow into existing snapshots.parquet...`);
      const rooms = await readJsonlGz(ssiRoomPath);
      const enriched = mergeSsiRoomEventsIntoSnaps(rows, rooms, dir.date);
      writeJsonGz(snapJsonGz, enriched.map(stripSnapForStorage));
      const nWithFlow = enriched.filter((r) => r.d_f_net_val !== null && Number.isFinite(r.d_f_net_val)).length;
      console.log(
        `[live-gen] ${dir.date}: wrote ${enriched.length} enriched snapshots (${nWithFlow} bins w/ SSI buy/sell flow) -> ${path.relative(REPO_ROOT, snapJsonGz)}`,
      );
      return;
    }
    console.log(`[live-gen] ${dir.date}: existing snapshots.parquet found (${dir.name})`);
    return;
  }

  if (fs.existsSync(stockInfoPath)) {
    console.log(`[live-gen] ${dir.date}: reconstructing 5s canonical-VND snapshots from stockInfo.jsonl.gz...`);
    const rawRecs = await readJsonlGz(stockInfoPath);
    const { snaps: baseSnaps, nRaw, nDuplicatesDropped } = reconstructStockInfo5sSnaps(rawRecs, dir.date, groupOfSym);
    let snaps = baseSnaps;
    if (fs.existsSync(ssiRoomPath)) {
      const rooms = await readJsonlGz(ssiRoomPath);
      snaps = mergeSsiRoomEventsIntoSnaps(baseSnaps, rooms, dir.date);
    }
    const nWithFlow = snaps.filter((r) => r.d_f_net_val !== null && Number.isFinite(r.d_f_net_val)).length;
    writeJsonGz(snapJsonGz, snaps.map(stripSnapForStorage));
    console.log(
      `[live-gen] ${dir.date}: wrote ${snaps.length} 5s snapshots (${nWithFlow} bins w/ SSI flow) -> ${path.relative(REPO_ROOT, snapJsonGz)} (raw=${nRaw}, dupDropped=${nDuplicatesDropped})`,
    );
    return;
  }

  if (fs.existsSync(quotePath)) {
    console.log(`[live-gen] ${dir.date}: reconstructing 5s canonical-VND snapshots from ssi_quote/trade/room...`);
    const [quotes, trades, rooms] = await Promise.all([
      readJsonlGz(quotePath),
      readJsonlGz(path.join(dir.rawDir, 'ssi_trade.jsonl.gz')),
      readJsonlGz(ssiRoomPath),
    ]);
    const merged = [...quotes, ...trades, ...rooms];
    const { snaps, nRaw, nDuplicatesDropped } = reconstructMergedSsi5sSnaps(merged, dir.date, groupOfSym);
    const nWithFlow = snaps.filter((r) => r.d_f_net_val !== null && Number.isFinite(r.d_f_net_val)).length;
    writeJsonGz(snapJsonGz, snaps.map(stripSnapForStorage));
    console.log(
      `[live-gen] ${dir.date}: wrote ${snaps.length} 5s snapshots (${nWithFlow} bins w/ SSI flow) -> ${path.relative(REPO_ROOT, snapJsonGz)} (raw=${nRaw}, dupDropped=${nDuplicatesDropped})`,
    );
    return;
  }

  throw new Error(`No raw files found in ${dir.rawDir} to reconstruct snapshots for ${dir.date}`);
}

async function main() {
  const settings = loadSettings('LIVE_SSI');
  const groupOfSym = (sym: string): 'large' | 'thin' => groupOf(settings, sym);

  // Clean up any empty shadow session dir if present
  for (const base of ['raw', 'curated']) {
    const shadow = path.join(REPO_ROOT, 'data', base, 'LIVE_SSI_2026-11-27');
    if (fs.existsSync(shadow)) {
      fs.rmSync(shadow, { recursive: true, force: true });
      console.log(`[live-gen] Removed empty shadow dir: ${path.relative(REPO_ROOT, shadow)}`);
    }
  }

  const dirs = listSessionDirs('LIVE_SSI').filter(
    (d) =>
      fs.existsSync(path.join(d.curatedDir, 'bars.parquet')) ||
      fs.existsSync(path.join(d.curatedDir, 'snapshots.parquet')) ||
      fs.existsSync(path.join(d.rawDir, 'ssi_quote.jsonl.gz')),
  );
  if (dirs.length < 4) {
    throw new Error(`Expected >= 4 canonical LIVE_SSI sessions, found ${dirs.length}`);
  }

  for (const d of dirs) {
    await ensureCanonical5sSnapshots(d, groupOfSym);
  }

  dataCache.clear();

  console.log(`[live-gen] Loading all ${dirs.length} canonical LIVE_SSI sessions via store.ts...`);
  const allSnapsRaw: SnapRow[] = [];
  for (const d of dirs) {
    const s = await dataCache.getSnaps(settings, d.date);
    for (const row of s) allSnapsRaw.push(row);
  }

  const snapsAll = enrichDerivedForeignSnaps(allSnapsRaw);
  const barsAll = buildCanonicalBars(snapsAll, settings.bars.freq_s);
  console.log(`[live-gen] Loaded ${snapsAll.length} snapshots, built ${barsAll.length} canonical 1m bars.`);

  const qualityBundle = await dataCache.getQuality(settings);
  const nRawTotal = qualityBundle.quality_meta.reduce((acc, q) => acc + Number(q.n_raw || 0), 0);
  const nCuratedTotal = qualityBundle.quality_meta.reduce((acc, q) => acc + Number(q.n_curated || 0), 0);
  const nDuplicatesDropped = qualityBundle.quality_meta.reduce((acc, q) => acc + Number(q.n_duplicates_dropped || 0), 0);

  const minTrainSessions = Math.min(2, dirs.length - 1);
  console.log(`[live-gen] Running Walk-Forward OOS validation (minTrainSessions=${minTrainSessions})...`);
  const wf = runLiveWalkForwardValidation({
    settings,
    snapsAll,
    barsAll,
    minTrainSessions,
    ordersPerSymbolSession: 30,
    bootstrapReps: 2000,
    bootstrapSeed: 7,
  });

  console.log(`[live-gen] Computing LHS, Forward IC, Sensitivity, OBI Direction, Resilience & Expanding Alerts...`);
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

  const outDir = path.join(REPO_ROOT, 'data', 'results', 'SSI');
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
  fs.writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf-8');

  console.log('[live-gen] COMPLETE! Summary metrics:');
  console.log(JSON.stringify({
    n_sessions: dates.length,
    test_dates: wf.testDates,
    n_orders_all: wf.orders.length,
    n_oos_preds: wf.predictions.filter((p) => p.model === 'full').length,
    metrics: wf.metrics.filter((m) => m.group === 'ALL'),
    metrics_beyond: wf.metricsCoverage.filter((m) => m.regime === 'beyond_book'),
    pi_beyond: wf.coverage.find((c) => c.group === 'ALL:beyond_book'),
    boot_beyond: wf.bootFullVsLadderBeyond,
    lhs_ic_overall: lhsIcOverall,
    obi_q5_minus_q1_bps: obiQ5MinusQ1Bps,
    alerts_count: alerts.length,
    resilience: resilienceSummary,
  }, null, 2));
}

main().catch((err) => {
  console.error('[live-gen] FATAL:', err);
  process.exit(1);
});
