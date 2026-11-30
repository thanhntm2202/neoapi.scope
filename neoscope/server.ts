import express from 'express';
import fs from 'fs';
import { spawn } from 'node:child_process';
import path from 'path';
import { marked } from 'marked';
import {
  buildCostCurve,
  buildOrderBookFromSnap,
  buildOrderSlicingComparison,
  buildSigmaFallback,
  buildTopFailureCases,
  buildVolumeProfile,
  computeStaticFeatures,
  foldParamsFor,
  ladderWalk,
  lastValidBySymbol,
  median,
  predictAllModels,
  simulateOrder,
  tradingCostsBps,
} from './src/server/analytics.js';
import {
  RealtimeSurveillanceEngine,
  type RealtimeSpeed,
} from './server/realtimeEngine.ts';
import {
  dataCache,
  FLAG_DESCRIPTIONS,
  formatVnTimestamp,
  groupOf,
  hasRawReplayFiles,
  listAvailableDatasets,
  listSessionDirs,
  loadSettings,
  readLiveStatus,
  REPO_ROOT,
} from './src/server/store.js';
import { computeSymbolSignals, type SignalBarLike } from './src/lib/symbolFilter.js';
import { buildSessionNarrative } from './server/liquidityMath.ts';
import { loadSettings as loadProviderSettings } from './server/config.ts';
import {
  inspectProviderReadiness,
  testSsiFastConnectConnection,
} from './server/ssiFastConnect.ts';
import {
  computeCalibrationCurve,
  computeIntradayUShape,
  computeLiquidityBeta,
  computePortfolioStress,
  evaluateAlertThresholdLab,
  type TruthEventInput,
} from './server/portfolioAndProfileMath.ts';
import {
  buildSystemSelfCheck,
  fetchSsiDailyOhlcBatch,
  fetchSsiRestContext,
  getCachedRestOhlcBySymbol,
  simulateChaosScenario,
  testNeoApiConnection,
  type ChaosScenarioId,
} from './server/providerExtras.ts';
import { buildPriceTierLiquidityHeatmap } from './server/priceTierHeatmapMath.ts';
import { computeSpread2SigmaAlerts } from './server/spreadAlertMath.ts';
import { computeAlertEventStudy } from './server/alertEventStudyMath.ts';
import { buildSymbolLhsHistory } from './server/lhsHistoryMath.ts';
import {
  buildForeignMultiSessionHistory,
  computeSessionForeignFlowBySymbol,
  probeForeignContractSemantics,
} from './server/foreignHistoryMath.ts';
import { checkForeignRoomFeasibility } from './src/lib/foreignFlow.ts';
import { runTwapSequentialReplay } from './server/twapReplayMath.ts';
import { runTwapBatchBenchmark } from './server/twapBatchBenchmark.ts';
import {
  buildSessionComparisonVerdict,
  formatVnTimeOfDayLabel,
  matchTimeOfDaySnapshot,
  mergeUnifiedSlots15m,
  summarizeSessionSymbolStats,
  vnTimeOfDaySec,
} from './server/sessionComparisonMath.ts';
import {
  extractWsCuratedSummary,
  readRawSsiTradesFromDir,
  reconcileWsVsRest,
} from './server/reconciliationMath.ts';
import { evaluateCustomAlertRules, type CustomAlertRule } from './src/lib/customAlerts.ts';
import { computeThreeLevelSpreads } from './src/lib/spreadLevels.js';
import { readRawStockRecords, StreamingRawNormalizer } from './server/rawReplay.ts';
import { createNewsRouter, startNewsScheduler } from './server/news/index.ts';
import { LiveAutoValidationCoordinator } from './server/liveResultsBuilder.ts';
import { EmailAlertService } from './server/emailAlerts.ts';

const NGINX_PORT = process.env.NGINX_PORT ? Number(process.env.NGINX_PORT) : null;
const ENV_PORT = process.env.PORT ? Number(process.env.PORT) : null;
const PORT =
  Number(process.env.APP_PORT || process.env.DEFAULT_APP_PORT) ||
  (ENV_PORT && ENV_PORT !== NGINX_PORT ? ENV_PORT : 3000);
const HOST = '0.0.0.0';

const ALLOWED_DOCS = new Set([
  'methodology.md',
  'thresholds.md',
  'validation_protocol.md',
  'limitations.md',
  'architecture.md',
  'references.md',
]);

let liveSyncRunning = false;

function hasLocalPythonVenv(): boolean {
  const windowsVenv = path.join(REPO_ROOT, '..', '.venv', 'Scripts', 'python.exe');
  const unixVenv = path.join(REPO_ROOT, '..', '.venv', 'bin', 'python');
  return Boolean(process.env.PYTHON_PATH?.trim()) || fs.existsSync(windowsVenv) || fs.existsSync(unixVenv);
}

function resolvePythonExecutable(): string {
  const configured = process.env.PYTHON_PATH?.trim();
  if (configured) return configured;
  const windowsVenv = path.join(REPO_ROOT, '..', '.venv', 'Scripts', 'python.exe');
  if (process.platform === 'win32' && fs.existsSync(windowsVenv)) return windowsVenv;
  const unixVenv = path.join(REPO_ROOT, '..', '.venv', 'bin', 'python');
  if (fs.existsSync(unixVenv)) return unixVenv;
  return process.platform === 'win32' ? 'python.exe' : 'python3';
}

async function runLiveSync(provider: 'SSI' | 'NEO'): Promise<{ ok: boolean; output: string; error?: string }> {
  if (liveSyncRunning) return { ok: false, output: '', error: 'LIVE-SYNC đang chạy; bỏ qua lượt trùng.' };
  liveSyncRunning = true;
  const python = resolvePythonExecutable();
  return await new Promise((resolve) => {
    const child = spawn(python, ['-m', 'neoscope.cli', '--mode', 'LIVE', 'live-sync'], {
      cwd: REPO_ROOT,
      env: { ...process.env, NEOSCOPE_MODE: 'LIVE', NEOSCOPE_PROVIDER: provider },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve({ ok: false, output: stdout, error: 'LIVE-SYNC quá thời gian 120 giây.' });
    }, 120_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      liveSyncRunning = false;
      if (code === 0) {
        resolve({ ok: true, output: stdout });
      } else {
        const rawErr = stderr.trim();
        const friendlyErr = rawErr.includes('No module named')
          ? `Môi trường container hiện chỉ chạy Node.js (thiếu Python package neoscope/pandas: ${rawErr}). Để chạy LIVE-SYNC Python, hãy cài đặt neoscope/.venv hoặc kích hoạt Python CLI cục bộ.`
          : rawErr || `LIVE-SYNC thoát mã ${code}.`;
        resolve({ ok: false, output: stdout, error: friendlyErr });
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      liveSyncRunning = false;
      resolve({ ok: false, output: stdout, error: `Không khởi chạy được Python (${error.message}).` });
    });
  });
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const realtimeEngine = new RealtimeSurveillanceEngine(undefined, { persistArchive: true });
  const realtimeStartPromise = realtimeEngine.start();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'neoscope', realtimeRunning: realtimeEngine.getSnapshot().running });
  });

  const foreignHistoryCache = new Map<string, any>();
  const liquidityProfileCache = new Map<string, any>();

  const clearAnalyticsCaches = () => {
    dataCache.clear();
    foreignHistoryCache.clear();
    liquidityProfileCache.clear();
  };

  interface LiveSyncBroadcastPayload {
    tsMs: number;
    trigger: string;
    flushedCount: number;
    rebuilt: boolean;
    autoStatus: ReturnType<LiveAutoValidationCoordinator['getStatus']> | null;
  }
  const liveSyncListeners = new Set<(payload: LiveSyncBroadcastPayload) => void>();
  const broadcastLiveSync = (payload: LiveSyncBroadcastPayload) => {
    for (const listener of liveSyncListeners) {
      try {
        listener(payload);
      } catch {
        // ignore broken listener
      }
    }
  };

  const liveAutoCoordinator = new LiveAutoValidationCoordinator({
    onRebuilt: () => {
      clearAnalyticsCaches();
      broadcastLiveSync({
        tsMs: Date.now(),
        trigger: 'live-auto-coordinator',
        flushedCount: 0,
        rebuilt: true,
        autoStatus: liveAutoCoordinator.getStatus(),
      });
    },
  });
  const emailAlertService = new EmailAlertService();

  // Hook live anomaly alerts (MAD_STREAM & ROOM_VELOCITY) to EmailAlertService
  realtimeEngine.subscribe((delta) => {
    if (!Array.isArray(delta.newAlerts) || delta.newAlerts.length === 0) return;
    for (const a of delta.newAlerts) {
      void emailAlertService
        .maybeNotifyAlert({
          symbol: a.symbol,
          type: a.type,
          priority: a.priority,
          ts: a.ts,
          ts_ms: a.ts_ms,
          observed: a.observed,
          median: a.median,
          z: a.z,
          session_date: a.session_date,
          message: a.message,
        })
        .catch(() => {});
    }
  });

  // Trigger non-blocking auto check at startup and every 60 seconds for new LIVE_SSI sessions
  void realtimeStartPromise.then(() => {
    void liveAutoCoordinator.checkAndRebuildIfNeeded({ trigger: 'startup-auto' }).catch(() => {});
  });
  const autoRebuildTimer = setInterval(() => {
    void liveAutoCoordinator.checkAndRebuildIfNeeded({ trigger: 'periodic-60s' }).catch(() => {});
  }, 60 * 1000);
  autoRebuildTimer.unref?.();

  app.post('/api/refresh', (_req, res) => {
    clearAnalyticsCaches();
    res.json({ ok: true });
  });

  const resolveLiveStatus = (provider: string) => {
    const disk = readLiveStatus(provider);
    if (disk) return disk;
    return realtimeEngine.getLiveStatusSummary();
  };

  app.get('/api/live-status', (req, res) => {
    const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
    const settings = loadSettings(dataset);
    res.json({
      mode: settings.mode,
      provider: settings.provider,
      dataset_mode: settings.dataset_mode,
      liveStatus: resolveLiveStatus(settings.provider),
    });
  });

  app.get('/api/live-sync/auto-status', (_req, res) => {
    res.json(liveAutoCoordinator.getStatus());
  });

  app.post('/api/live-sync', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      if (settings.mode !== 'LIVE') {
        return res.status(400).json({ ok: false, error: 'LIVE-SYNC chỉ dùng với dữ liệu LIVE.' });
      }
      const provider = settings.provider;
      if (provider !== 'SSI' && provider !== 'NEO') {
        return res.status(400).json({ ok: false, error: 'Provider LIVE không hợp lệ.' });
      }
      const isAuto = Boolean((req.body as { auto?: boolean } | undefined)?.auto);
      const flushed = await realtimeEngine.flushLiveSessionToDisk();
      if (flushed.recordsFlushed > 0) {
        clearAnalyticsCaches();
      }

      const prevAutoIso = liveAutoCoordinator.getStatus().lastRunAtIso;
      // Pure TypeScript walk-forward rebuild if SSI so Node environment never depends on Python .venv
      const autoStatus =
        provider === 'SSI'
          ? await liveAutoCoordinator.checkAndRebuildIfNeeded({
              trigger: isAuto ? 'auto-live-sync' : 'manual-live-sync',
              force: !isAuto,
            })
          : null;

      const rebuilt = Boolean(
        autoStatus?.lastStatus === 'completed' &&
          autoStatus.lastRunAtIso &&
          autoStatus.lastRunAtIso !== prevAutoIso,
      );

      // Run optional Python CLI only on explicit manual sync when local .venv Python exists
      const pyResult =
        !isAuto && hasLocalPythonVenv() ? await runLiveSync(provider) : { ok: false, output: '' };
      if (pyResult.ok) {
        clearAnalyticsCaches();
      }

      if (flushed.recordsFlushed > 0 || rebuilt) {
        broadcastLiveSync({
          tsMs: Date.now(),
          trigger: isAuto ? 'auto-live-sync' : 'manual-live-sync',
          flushedCount: flushed.recordsFlushed,
          rebuilt,
          autoStatus,
        });
      }

      const liveStatus = resolveLiveStatus(provider);
      const hasFlushed = flushed.recordsFlushed > 0;
      if (pyResult.ok) {
        return res.json({
          ...pyResult,
          flushedCount: flushed.recordsFlushed,
          snapshots: flushed.snapshots,
          bars: flushed.bars,
          rebuilt: true,
          autoStatus,
          liveStatus,
        });
      }

      return res.json({
        ok: true,
        mode: rebuilt ? 'ts-auto-walkforward' : hasFlushed ? 'node-archive' : 'node-realtime',
        flushedCount: flushed.recordsFlushed,
        snapshots: flushed.snapshots,
        bars: flushed.bars,
        rebuilt,
        session: hasFlushed ? flushed.sessionName : null,
        autoStatus,
        liveStatus,
        output: rebuilt
          ? `Đã đồng bộ & tính lại Walk-Forward OOS cho ${autoStatus?.sessionsIncluded ?? 0} phiên LIVE_SSI (MAE full: ${autoStatus?.maeFullBps?.toFixed(2) ?? '—'} bps).`
          : hasFlushed
            ? `Đã đồng bộ lưu trữ Node (${flushed.sessionName}: ${flushed.snapshots} snapshots, ${flushed.bars} bars).`
            : 'Đang chạy luồng Node.js realtime tự động (chưa có dữ liệu mới cần ghi thêm).',
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'LIVE-SYNC thất bại.' });
    }
  });

  app.get('/api/provider/status', (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const providerSettings = loadProviderSettings(dataset);
      res.json(inspectProviderReadiness(providerSettings));
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Cannot inspect provider readiness' });
    }
  });

  app.post('/api/provider/probe', async (req, res) => {
    try {
      const datasetRaw = req.body?.dataset ?? req.query.dataset;
      const dataset = datasetRaw ? String(datasetRaw) : undefined;
      const target = String(req.body?.target || 'BOTH').toUpperCase();
      const providerSettings = loadProviderSettings(dataset);
      const status = inspectProviderReadiness(providerSettings);
      const [probe, neoProbe] = await Promise.all([
        target === 'NEO' ? Promise.resolve(null) : testSsiFastConnectConnection(providerSettings),
        target === 'SSI' ? Promise.resolve(null) : testNeoApiConnection(providerSettings),
      ]);
      res.json({ status, probe, neoProbe });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Provider probe failed' });
    }
  });

  app.get('/api/provider/rest-context', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const providerSettings = loadProviderSettings(dataset);
      const result = await fetchSsiRestContext(providerSettings, {
        symbol: req.query.symbol ? String(req.query.symbol) : undefined,
        market: req.query.market ? String(req.query.market) : undefined,
        fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
        toDate: req.query.toDate ? String(req.query.toDate) : undefined,
      });
      res.json(result);
    } catch (err: any) {
      const msg = err?.message || 'SSI REST context error';
      res.status(msg.includes('không hợp lệ') || msg.includes('YYYY-MM-DD') ? 400 : 500).json({ error: msg });
    }
  });

  app.get('/api/data-quality/reconciliation', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const market = String(req.query.market || 'HOSE').trim().toUpperCase();
      if (!['HOSE', 'HNX', 'UPCOM'].includes(market)) {
        return res.status(400).json({ error: 'Sàn giao dịch không hợp lệ (chỉ chấp nhận HOSE, HNX, UPCOM).' });
      }
      const forceRest = req.query.forceRest === '1' || req.query.forceRest === 'true';
      const storeSettings = loadSettings(dataset);
      const providerSettings = loadProviderSettings(dataset);
      const sessionDirs = listSessionDirs(storeSettings.dataset_mode);
      if (!sessionDirs.length) {
        return res.status(404).json({ error: `Chưa có phiên curated cho ${storeSettings.dataset_mode}.` });
      }
      const reqSession = req.query.session ? String(req.query.session).trim() : '';
      const dir =
        (reqSession ? sessionDirs.find((d) => d.date === reqSession) : null) ||
        sessionDirs[sessionDirs.length - 1];
      const sessionDate = dir.date;

      const [snaps, bars, qualityBundle] = await Promise.all([
        dataCache.getSnaps(storeSettings, sessionDate),
        dataCache.getBars(storeSettings, sessionDate),
        dataCache.getQuality(storeSettings),
      ]);

      const rawTrades = snaps.length === 0 ? readRawSsiTradesFromDir(dir.rawDir) : [];
      const { summaries, rawTradesScanned } = extractWsCuratedSummary({
        watchlist: storeSettings.allSymbols,
        groupOf: (sym) => groupOf(storeSettings, sym),
        snaps,
        bars,
        rawTrades,
      });

      const sessionQualityMeta =
        qualityBundle.quality_meta.find((m: any) => String(m.session_date) === sessionDate) || null;
      const sessionQualityRows = qualityBundle.quality.filter(
        (q: any) => String(q.session_date) === sessionDate,
      );

      let restSource: 'LIVE_SSI_REST' | 'SAFE_FALLBACK' = 'SAFE_FALLBACK';
      let checkedAtVn = formatVnTimestamp(new Date());
      let restMessage =
        storeSettings.mode !== 'LIVE' && !forceRest
          ? `Tập ${storeSettings.dataset_mode} dùng kiểm tra nội bộ WS Curated ↔ Bars 1m (chọn LIVE_SSI để đối chiếu DailyOHLC thật).`
          : 'Đang dùng kiểm tra nội bộ WS Curated ↔ Bars 1m.';
      let restOhlcBySymbol = getCachedRestOhlcBySymbol();

      const shouldQueryRest =
        (storeSettings.mode === 'LIVE' && storeSettings.provider === 'SSI') || forceRest;
      if (shouldQueryRest) {
        const restBatch = await fetchSsiDailyOhlcBatch(providerSettings, {
          symbols: storeSettings.allSymbols,
          sessionDate,
          market,
        });
        restSource = restBatch.restSource;
        checkedAtVn = restBatch.checkedAtVn;
        restMessage = restBatch.message;
        restOhlcBySymbol = restBatch.ohlcBySymbol;
      }

      const report = reconcileWsVsRest({
        sessionDate,
        dataset: storeSettings.dataset_mode,
        provider: storeSettings.provider,
        market,
        checkedAtVn,
        restSource,
        restMessage,
        wsSummaries: summaries,
        restOhlcBySymbol,
        sessionQualityMeta,
        sessionQualityRows,
        rawTradesScanned,
      });

      res.json(report);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Cross-source reconciliation error' });
    }
  });

  app.post('/api/system/chaos-demo', (req, res) => {
    const scenarioId = String(req.body?.scenarioId || '') as ChaosScenarioId;
    const allowed = new Set(['RATE_LIMIT_429', 'STALE_GAP_30S', 'DIRTY_DATA_TRAPS', 'MISSING_FOLD_PARAMS']);
    if (!allowed.has(scenarioId)) {
      return res.status(400).json({ error: 'Unknown chaos scenarioId' });
    }
    res.json(simulateChaosScenario(scenarioId));
  });

  app.get('/api/system/self-check', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const storeSettings = loadSettings(dataset);
      const providerSettings = loadProviderSettings(dataset);
      const summary = dataCache.getSummary(storeSettings);
      const qualityBundle = await dataCache.getQuality(storeSettings);
      const availableDatasets = listAvailableDatasets();
      res.json(
        buildSystemSelfCheck({
          settings: providerSettings,
          summary,
          qualityMeta: qualityBundle.quality_meta,
          availableDatasets,
        }),
      );
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Self-check failed' });
    }
  });

  app.get('/api/system/audit-evidence', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const storeSettings = loadSettings(dataset);
      const providerSettings = loadProviderSettings(dataset);
      const summary = dataCache.getSummary(storeSettings);
      const qualityBundle = await dataCache.getQuality(storeSettings);
      const manifests = dataCache.getManifests(storeSettings);
      const availableDatasets = listAvailableDatasets();
      const selfCheck = buildSystemSelfCheck({
        settings: providerSettings,
        summary,
        qualityMeta: qualityBundle.quality_meta,
        availableDatasets,
      });
      const providerReadiness = inspectProviderReadiness(providerSettings);

      const totalRaw = qualityBundle.quality_meta.reduce((s: number, r: any) => s + Number(r.n_raw || 0), 0);
      const totalCurated = qualityBundle.quality_meta.reduce((s: number, r: any) => s + Number(r.n_curated || 0), 0);
      const totalDuplicatesDropped = qualityBundle.quality_meta.reduce(
        (s: number, r: any) => s + Number(r.n_duplicates_dropped || 0),
        0,
      );

      const latestSnapsForProbe =
        manifests.length > 0 || listSessionDirs(storeSettings.dataset_mode).length > 0
          ? (() => {
              const sDates = listSessionDirs(storeSettings.dataset_mode).map((d) => d.date);
              return sDates.length > 0 ? sDates[sDates.length - 1] : null;
            })()
          : null;
      const latestSnapsArr = latestSnapsForProbe
        ? await dataCache.getSnaps(storeSettings, latestSnapsForProbe)
        : [];
      const foreignContractProbe = probeForeignContractSemantics(
        latestSnapsForProbe ? [{ session: latestSnapsForProbe, snaps: latestSnapsArr }] : [],
        storeSettings.provider,
      );

      res.json({
        schemaVersion: 'neoscope.audit_evidence.v1',
        generatedAtVn: selfCheck.checkedAtVn,
        datasetMode: storeSettings.dataset_mode,
        mode: storeSettings.mode,
        providerPrimary: storeSettings.provider,
        providerBackup: storeSettings.provider === 'SSI' ? 'NEO' : 'SSI',
        instructorApprovedReplacement:
          'SSI FastConnect API v3 approved by course instructor as complete primary/replacement source for VPBankS NEO API per course brief.',
        reproducibility: {
          configHash: storeSettings.config_hash,
          timezone: storeSettings.timezone,
          watchlist: storeSettings.watchlist,
          executionDefaults: storeSettings.execution,
        },
        securityHygiene: {
          readOnlyMarketData: true,
          orderSubmissionEndpoints: 0,
          secretsPolicy: 'Credentials read strictly via server-side process.env; zero secret emitted in HTTP JSON responses.',
          providerReadiness,
        },
        foreignContractProbe,
        selfCheck,
        pipelineAudit: {
          nSessions: qualityBundle.quality_meta.length,
          totalRawMessages: totalRaw,
          totalCuratedRows: totalCurated,
          totalDuplicatesDropped,
          manifests: manifests.map((m: any) => ({
            date: m.date,
            sessionDir: m.session_dir,
            totalMessages: m.total_messages ?? null,
            synthetic: Boolean(m.synthetic),
            seed: m.seed ?? null,
            configHash: m.config_hash ?? null,
            sha256Keys: m.sha256 ? Object.keys(m.sha256) : [],
          })),
        },
        validationMetrics: {
          orders: summary?.orders ?? null,
          metrics: summary?.metrics ?? [],
          metricsByCoverage: summary?.metrics_by_coverage ?? [],
          lhsIcOverall: summary?.lhs_ic_overall ?? null,
          coverageSummary: summary?.coverage ?? [],
        },
        automatedVerification: {
          testCommand: 'npx tsx --test server/*.test.ts src/server/*.test.ts src/lib/*.test.ts src/news/*.test.ts',
          pythonCommand: 'pytest',
          availableDatasets,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Audit evidence export failed' });
    }
  });

  app.get('/api/bootstrap', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const summary = dataCache.getSummary(settings);
      const sessionDirs = listSessionDirs(settings.dataset_mode);
      const sessions = sessionDirs.map((d) => d.date);

      const [
        metrics,
        metrics_coverage,
        fold_params,
        coverage,
        alerts,
        alert_pr,
        lhs_ic,
        lhs_sensitivity,
        obi_direction,
        qualityBundle,
      ] = await Promise.all([
        dataCache.getResult(settings, 'metrics'),
        dataCache.getResult(settings, 'metrics_coverage'),
        dataCache.getResult(settings, 'fold_params'),
        dataCache.getResult(settings, 'coverage'),
        dataCache.getAlerts(settings),
        dataCache.getResult(settings, 'alert_pr'),
        dataCache.getResult(settings, 'lhs_ic'),
        dataCache.getResult(settings, 'lhs_sensitivity'),
        dataCache.getResult(settings, 'obi_direction'),
        dataCache.getQuality(settings),
      ]);

      const manifests = dataCache.getManifests(settings);

      // Freshness from latest session's snapshots
      let freshnessStr = 'chưa có dữ liệu';
      if (sessions.length > 0) {
        const latestSnaps = await dataCache.getSnaps(settings, sessions[sessions.length - 1]);
        if (latestSnaps.length > 0) {
          let maxTs = 0;
          let maxIso = latestSnaps[0].ts;
          for (const s of latestSnaps) {
            if (s.ts_ms > maxTs) {
              maxTs = s.ts_ms;
              maxIso = s.ts;
            }
          }
          freshnessStr = formatVnTimestamp(maxIso);
        }
      }

      const allSymbols = Array.from(
        new Set(settings.allSymbols.length ? settings.allSymbols : summary?.dataset?.symbols ?? []),
      ).sort();

      const sessionCapabilities = dataCache.getSessionCapabilities(settings);

      res.json({
        settings,
        sessions,
        sessionCapabilities,
        allSymbols,
        freshness: freshnessStr,
        availableDatasets: listAvailableDatasets(),
        liveStatus: resolveLiveStatus(settings.provider),
        summary,
        results: {
          metrics,
          metrics_coverage,
          fold_params,
          coverage,
          alerts,
          alert_pr,
          lhs_ic,
          lhs_sensitivity,
          obi_direction,
        },
        quality: qualityBundle.quality,
        quality_meta: qualityBundle.quality_meta,
        flag_descriptions: FLAG_DESCRIPTIONS,
        manifests,
      });
    } catch (err: any) {
      console.error('[bootstrap error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/trends', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      const hasSymbolsParam = req.query.symbols !== undefined;
      const symbolsParam = String(req.query.symbols || '');
      const selectedSymbols = hasSymbolsParam
        ? symbolsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : settings.allSymbols;
      const symSet = new Set(selectedSymbols);

      const [barsLhsAll, alertsAll] = await Promise.all([
        dataCache.getResult(settings, 'bars_lhs'),
        dataCache.getAlerts(settings),
      ]);

      const rows = await Promise.all(
        sessions.map(async (sessionDate) => {
          const snapsAll = await dataCache.getSnaps(settings, sessionDate);
          const daySnaps = snapsAll.filter((s) => symSet.has(s.symbol));
          const sp = Array.from(lastValidBySymbol(daySnaps, 'spread_bps').values());
          const dpBid = Array.from(lastValidBySymbol(daySnaps, 'depth_bid_vnd').values());
          const dpAsk = Array.from(lastValidBySymbol(daySnaps, 'depth_ask_vnd').values());

          const dayLhsRows = barsLhsAll.filter(
            (b) => b.session_date === sessionDate && symSet.has(b.symbol) && b.lhs !== null && Number.isFinite(b.lhs),
          );
          const lastLhsBySym = new Map<string, number>();
          for (const r of dayLhsRows) {
            lastLhsBySym.set(r.symbol, Number(r.lhs));
          }

          const alertCount = alertsAll.filter(
            (a) => a.session_date === sessionDate && symSet.has(a.symbol),
          ).length;

          return {
            session: sessionDate,
            spreadMed: median(sp),
            depthMed: median([...dpBid, ...dpAsk].map((v) => v / 1e9)),
            lhsMed: median(Array.from(lastLhsBySym.values())),
            alertCount,
          };
        }),
      );

      res.json({ rows });
    } catch (err: any) {
      console.error('[trends error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/session/:date', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const sessionDate = req.params.date;
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      if (!sessions.includes(sessionDate)) {
        return res.status(404).json({ error: `Unknown session ${sessionDate}` });
      }

      const hasSymbolsParam = req.query.symbols !== undefined;
      const symbolsParam = String(req.query.symbols || '');
      const selectedSymbols = hasSymbolsParam
        ? symbolsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : settings.allSymbols;
      const symSet = new Set(selectedSymbols);

      const [snapsAll, indicesAll, barsLhsAll, alertsAll] = await Promise.all([
        dataCache.getSnaps(settings, sessionDate),
        dataCache.getIndices(settings, sessionDate),
        dataCache.getResult(settings, 'bars_lhs'),
        dataCache.getAlerts(settings),
      ]);

      const daySnaps = snapsAll.filter((s) => symSet.has(s.symbol));
      const dayLhs = barsLhsAll.filter((b) => b.session_date === sessionDate && symSet.has(b.symbol));
      const dayLhsAllSyms = barsLhsAll.filter((b) => b.session_date === sessionDate);
      const rawSignalBars = dayLhsAllSyms.length > 0 ? dayLhsAllSyms : await dataCache.getBars(settings, sessionDate);
      const signalBars = (rawSignalBars as SignalBarLike[]).filter((b) => typeof b.symbol === 'string');
      const dayAlertsAllSyms = alertsAll.filter((a) => a.session_date === sessionDate);
      const groupMap: Record<string, 'large' | 'thin'> = {};
      for (const sym of settings.allSymbols) {
        groupMap[sym] = groupOf(settings, sym);
      }
      const symbolSignals = computeSymbolSignals(
        signalBars,
        dayAlertsAllSyms,
        settings.allSymbols,
        groupMap,
      );

      // Previous session for KPI deltas
      const sessIdx = sessions.indexOf(sessionDate);
      const prevSession = sessIdx > 0 ? sessions[sessIdx - 1] : null;
      let spreadPrevMed: number | null = null;
      let depthPrevMed: number | null = null;
      let lhsPrevMed: number | null = null;

      if (prevSession) {
        const prevSnapsAll = await dataCache.getSnaps(settings, prevSession);
        const prevSnaps = prevSnapsAll.filter((s) => symSet.has(s.symbol));
        const spPrev = Array.from(lastValidBySymbol(prevSnaps, 'spread_bps').values());
        const dpBidPrev = Array.from(lastValidBySymbol(prevSnaps, 'depth_bid_vnd').values());
        const dpAskPrev = Array.from(lastValidBySymbol(prevSnaps, 'depth_ask_vnd').values());
        spreadPrevMed = median(spPrev);
        depthPrevMed = median([...dpBidPrev, ...dpAskPrev].map((v) => v / 1e9));

        const prevLhsRows = barsLhsAll.filter(
          (b) => b.session_date === prevSession && symSet.has(b.symbol) && b.lhs !== null && Number.isFinite(b.lhs),
        );
        const lastPrevLhsBySym = new Map<string, number>();
        for (const r of prevLhsRows) {
          lastPrevLhsBySym.set(r.symbol, Number(r.lhs));
        }
        lhsPrevMed = median(Array.from(lastPrevLhsBySym.values()));
      }

      const spreadMap = lastValidBySymbol(daySnaps, 'spread_bps');
      const depthBidMap = lastValidBySymbol(daySnaps, 'depth_bid_vnd');
      const depthAskMap = lastValidBySymbol(daySnaps, 'depth_ask_vnd');
      const midMap = lastValidBySymbol(daySnaps, 'mid');
      const obiMap = lastValidBySymbol(daySnaps, 'obi');

      const latestBySymbol = new Map<string, (typeof daySnaps)[number]>();
      const latestBookBySymbol = new Map<string, (typeof daySnaps)[number]>();
      for (const s of daySnaps) {
        latestBySymbol.set(s.symbol, s);
        if (s.bid1 != null && s.ask1 != null && Number.isFinite(s.bid1) && Number.isFinite(s.ask1)) {
          latestBookBySymbol.set(s.symbol, s);
        }
      }

      const spreadNow = median(Array.from(spreadMap.values()));
      const depthNow = median(
        [...Array.from(depthBidMap.values()), ...Array.from(depthAskMap.values())].map((v) => v / 1e9),
      );

      const lhsLastBySym = new Map<string, number>();
      const lhsSeriesBySym = new Map<string, number[]>();
      const sortedDayLhs = [...dayLhs].sort((a, b) => a.bar_ts_ms - b.bar_ts_ms);
      for (const r of sortedDayLhs) {
        if (r.lhs !== null && Number.isFinite(r.lhs)) {
          lhsLastBySym.set(r.symbol, Number(r.lhs));
          const arr = lhsSeriesBySym.get(r.symbol) || [];
          arr.push(Math.round(Number(r.lhs) * 10) / 10);
          lhsSeriesBySym.set(r.symbol, arr);
        }
      }
      const lhsNow = median(Array.from(lhsLastBySym.values()));

      const alertCut = alertsAll.filter((a) => a.session_date === sessionDate && symSet.has(a.symbol));
      const rareCount = alertCut.filter((a) => a.priority === 'P1' || a.priority === 'P2').length;
      const alertTypes: Record<string, number> = {};
      for (const a of alertCut) {
        const t = String(a.type || 'OTHER');
        alertTypes[t] = (alertTypes[t] || 0) + 1;
      }

      const alertPulse = [...alertCut]
        .sort((a, b) => b.ts_ms - a.ts_ms)
        .slice(0, 6);

      const signalMap = new Map(symbolSignals.map((s) => [s.symbol, s]));
      const latestLhsRowsBySym = new Map<string, Record<string, unknown>>();
      for (const r of sortedDayLhs) {
        if (r.lhs !== null && Number.isFinite(r.lhs)) {
          latestLhsRowsBySym.set(r.symbol, r);
        }
      }

      const foreignFlowBySym = computeSessionForeignFlowBySymbol(daySnaps);

      const watchlist = Array.from(latestBySymbol.values())
        .map((last) => {
          const sym = last.symbol;
          const db = depthBidMap.get(sym);
          const midVal = midMap.get(sym) ?? null;
          const bookSnap = latestBookBySymbol.get(sym);
          const threeLevel = computeThreeLevelSpreads({
            bid1: bookSnap?.bid1 ?? null,
            bid2: bookSnap?.bid2 ?? null,
            bid3: bookSnap?.bid3 ?? null,
            ask1: bookSnap?.ask1 ?? null,
            ask2: bookSnap?.ask2 ?? null,
            ask3: bookSnap?.ask3 ?? null,
            mid: midVal,
          });
          const sig = signalMap.get(sym);
          const fFlow = foreignFlowBySym.get(sym);
          const fNetVal = fFlow ? fFlow.netVal : null;
          const foreignFlowSource: 'CONFIRMED' | 'DERIVED_ROOM' | 'MISSING' = fFlow ? fFlow.source : 'MISSING';
          return {
            symbol: sym,
            groupLabel: groupOf(settings, sym) === 'large' ? 'VN30 lớn' : 'Midcap mỏng',
            group: groupOf(settings, sym),
            lhsSeries: lhsSeriesBySym.get(sym) ?? [],
            midLast: midVal,
            spreadBps: spreadMap.get(sym) ?? null,
            spreadL1Bps: threeLevel.spreadL1Bps,
            spreadL2Bps: threeLevel.spreadL2Bps,
            spreadL3Bps: threeLevel.spreadL3Bps,
            spreadStepBps: threeLevel.spreadStepBps,
            volatilityBps: sig?.volatilityBps ?? null,
            depthBidB: db !== undefined ? db / 1e9 : null,
            obi: obiMap.get(sym) ?? null,
            cumVolM: last.cum_vol !== null && Number.isFinite(last.cum_vol) ? last.cum_vol / 1e6 : null,
            foreignRemain: last.f_remain ?? null,
            foreignRoom: last.f_room ?? null,
            foreignRemainPct: last.f_remain != null && last.f_room != null && Number(last.f_room) > 0
              ? (Number(last.f_remain) / Number(last.f_room)) * 100
              : null,
            foreignRemainValueVnd:
              last.f_remain != null && midVal != null && Number.isFinite(last.f_remain) && Number.isFinite(midVal)
                ? Number(last.f_remain) * Number(midVal)
                : null,
            foreignNetVal: fNetVal,
            foreignFlowSource,
            alertCount: sig?.alertCount ?? 0,
            rareAlertCount: sig?.rareAlertCount ?? 0,
          };
        })
        .sort((a, b) => (b.midLast ?? -Infinity) - (a.midLast ?? -Infinity));

      const narrative = buildSessionNarrative({
        session: sessionDate,
        mode: settings.mode,
        watchlistRows: watchlist.map((w) => ({
          symbol: w.symbol,
          groupLabel: w.groupLabel,
          lhsSeries: w.lhsSeries,
          mid: w.midLast,
          spreadBps: w.spreadBps,
          depthBidB: w.depthBidB,
          obi: w.obi,
          cumVolM: w.cumVolM,
        })),
        lhsRanking: Array.from(latestLhsRowsBySym.values()),
        alertCount: alertCut.length,
        rareCount,
        alertTypes,
      });

      const availableTapeSymbols = Array.from(latestBySymbol.keys()).sort();
      const sessionDir = listSessionDirs(settings.dataset_mode).find((d) => d.date === sessionDate);
      const loBookCount = snapsAll.filter(
        (s) =>
          (s.session === 'LO_AM' || s.session === 'LO_PM') &&
          s.mid !== null &&
          Number.isFinite(s.mid) &&
          s.bid1 !== null &&
          s.ask1 !== null,
      ).length;
      const sessionReadiness = {
        hasBookSnapshots: loBookCount > 0,
        loBookCount,
        hasRawReplay: sessionDir ? hasRawReplayFiles(sessionDir.rawDir) : false,
      };

      res.json({
        session: sessionDate,
        prevSession,
        sessionReadiness,
        kpis: {
          symbolCount: latestBySymbol.size,
          spreadNow,
          spreadPrev: spreadPrevMed,
          depthNow,
          depthPrev: depthPrevMed,
          lhsNow,
          lhsPrev: lhsPrevMed,
          alertCount: alertCut.length,
          rareCount,
        },
        narrative,
        alertPulse,
        dayAlerts: alertCut,
        indices: indicesAll.filter((r) => r.index_code === 'VNINDEX'),
        barsLhs: dayLhsAllSyms,
        watchlist,
        availableTapeSymbols,
        symbolSignals,
      });
    } catch (err: any) {
      console.error('[session error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/tape/:date/:symbol', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const { date, symbol } = req.params;
      const snapsAll = await dataCache.getSnaps(settings, date);
      const rows = snapsAll
        .filter((s) => s.symbol === symbol)
        .map((s) => ({
          ts: s.ts,
          ts_ms: s.ts_ms,
          mid: s.mid,
          last_price: s.last_price,
          depth_bid_vnd: s.depth_bid_vnd,
          depth_ask_vnd: s.depth_ask_vnd,
          spread_bps: s.spread_bps,
          obi: s.obi,
          microprice: s.microprice,
          bid1: s.bid1,
          bid2: s.bid2,
          bid3: s.bid3,
          ask1: s.ask1,
          ask2: s.ask2,
          ask3: s.ask3,
          bidvol1: s.bidvol1,
          bidvol2: s.bidvol2,
          bidvol3: s.bidvol3,
          askvol1: s.askvol1,
          askvol2: s.askvol2,
          askvol3: s.askvol3,
          d_f_net_val: s.d_f_net_val,
          f_remain: s.f_remain,
          f_room: s.f_room,
          d_vol: s.d_vol,
          d_val: s.d_val,
          session: s.session,
        }));
      res.json({ rows });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/execution/timestamps', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const sessionDate = String(req.query.session || '');
      const symbol = String(req.query.symbol || '');
      const snapsAll = await dataCache.getSnaps(settings, sessionDate);
      const lo = snapsAll.filter(
        (s) =>
          s.symbol === symbol &&
          (s.session === 'LO_AM' || s.session === 'LO_PM') &&
          s.mid !== null &&
          Number.isFinite(s.mid),
      );

      const summary = dataCache.getSummary(settings);
      const fpAll = await dataCache.getResult(settings, 'fold_params');
      const testDates: string[] = summary?.dataset?.test_dates || [];
      const { note } = foldParamsFor(fpAll, sessionDate, testDates);

      res.json({
        timestamps: lo.map((r) => ({ ts: r.ts, ts_ms: r.ts_ms })),
        foldNote: note,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.post('/api/execution/estimate', async (req, res) => {
    try {
      const {
        dataset,
        session: sessionDate,
        symbol,
        side,
        notional,
        ts_ms,
        feeRate,
        participationRate,
        replenishmentRate,
        riskAversion,
        sliceCounts,
        twapIntervalS,
      } = req.body as {
        dataset?: string;
        session: string;
        symbol: string;
        side: 1 | -1;
        notional: number;
        ts_ms: number;
        feeRate?: number;
        participationRate?: number;
        replenishmentRate?: number;
        riskAversion?: number;
        sliceCounts?: number[];
        twapIntervalS?: number;
      };
      const cleanSession = String(sessionDate ?? '').trim();
      const cleanSymbol = String(symbol ?? '').trim();
      const cleanSide: 1 | -1 | null =
        Number(side) === 1 ? 1 : Number(side) === -1 ? -1 : null;
      const cleanNotional = Number(notional);
      const cleanTsMs = Number(ts_ms);
      if (
        !cleanSession ||
        !cleanSymbol ||
        cleanSide === null ||
        !Number.isFinite(cleanNotional) ||
        cleanNotional <= 0 ||
        !Number.isFinite(cleanTsMs) ||
        cleanTsMs < 0
      ) {
        return res.status(400).json({ error: 'Thông tin lệnh không hợp lệ.' });
      }
      const settings = loadSettings(dataset);

      const effectiveFeeRate =
        typeof feeRate === 'number' && Number.isFinite(feeRate)
          ? Math.max(0.0005, Math.min(0.01, feeRate))
          : settings.execution.fee_rate;
      const effectiveRho =
        typeof participationRate === 'number' && Number.isFinite(participationRate)
          ? Math.max(0.01, Math.min(0.5, participationRate))
          : settings.execution.participation_rate;
      const effectiveReplenishment =
        typeof replenishmentRate === 'number' && Number.isFinite(replenishmentRate)
          ? Math.max(0.1, Math.min(1.0, replenishmentRate))
          : 0.75;
      const effectiveRiskAversion =
        typeof riskAversion === 'number' && Number.isFinite(riskAversion)
          ? Math.max(0, Math.min(3.0, riskAversion))
          : 0.45;
      const requestedSliceCounts = Array.isArray(sliceCounts)
        ? sliceCounts
            .map(Number)
            .filter((v) => Number.isFinite(v) && v > 0)
            .map((v) => Math.max(1, Math.min(24, Math.round(v))))
        : [];
      const effectiveSliceCounts = requestedSliceCounts.length
        ? requestedSliceCounts
        : [1, 2, 4, 8, 12];
      const effectiveTwapInterval =
        typeof twapIntervalS === 'number' && Number.isFinite(twapIntervalS)
          ? Math.max(5, Math.min(180, Math.round(twapIntervalS)))
          : 30;

      const [snapsAll, barsAll, fpAll, predsAll] = await Promise.all([
        dataCache.getSnaps(settings, cleanSession),
        dataCache.getBars(settings, cleanSession),
        dataCache.getResult(settings, 'fold_params'),
        dataCache.getResult(settings, 'predictions'),
      ]);

      const snapsSym = snapsAll.filter((s) => s.symbol === cleanSymbol);
      const barsSym = barsAll.filter((b) => b.symbol === cleanSymbol);
      const summary = dataCache.getSummary(settings);
      const testDates: string[] = summary?.dataset?.test_dates || [];
      const allDates: string[] = summary?.dataset?.dates || [];
      const { rows: fpRows, note: foldNote } = foldParamsFor(fpAll, cleanSession, testDates);

      const lo = snapsSym.filter((s) => (s.session === 'LO_AM' || s.session === 'LO_PM') && s.mid !== null);
      if (!lo.length) {
        return res.status(400).json({ error: 'Mã này không có sổ lệnh hợp lệ trong phiên LO.' });
      }

      // Match searchsorted(..., side='right') - 1
      let rightIdx = 0;
      while (rightIdx < snapsSym.length && snapsSym[rightIdx].ts_ms <= cleanTsMs) rightIdx++;
      const arr = snapsSym[Math.max(rightIdx - 1, 0)];
      const orderBook = arr ? buildOrderBookFromSnap(arr) : null;
      if (!arr || !orderBook || arr.mid === null || !Number.isFinite(arr.mid)) {
        return res.status(400).json({
          error: 'Không dựng được sổ lệnh hợp lệ tại thời điểm này (cờ NO_BOOK/ATO_ATC) — mô hình từ chối ước tính.',
        });
      }

      const mid = arr.mid;
      const qty = Math.max(Math.round(cleanNotional / mid / 100) * 100, 100);
      const feat = computeStaticFeatures(cleanTsMs, cleanSide, qty, snapsSym, barsSym, settings);
      if (!feat) {
        return res.status(400).json({
          error: 'Không dựng được sổ lệnh hợp lệ tại thời điểm này (cờ NO_BOOK/ATO_ATC) — mô hình từ chối ước tính.',
        });
      }

      const lad = feat.ladder;
      const costs = tradingCostsBps(
        qty * mid,
        cleanSide,
        effectiveFeeRate,
        settings.execution.sell_tax_rate,
      );
      const ladderPayload = {
        ...lad,
        prices: feat.prices,
        vols: feat.vols,
        fills: lad.fills.map((f) => ({
          ...f,
          cost_bps: (cleanSide * (f.price - mid) / mid) * 10000,
        })),
      };

      const foreignRoomCheck = checkForeignRoomFeasibility({
        side: cleanSide,
        orderQtyShares: qty,
        fRemainShares: arr.f_remain ?? null,
        fRoomShares: arr.f_room ?? null,
      });

      if (!fpRows.length) {
        const costCurve = buildCostCurve({
          mid,
          side: cleanSide,
          prices: feat.prices,
          vols: feat.vols,
          hs_bps: feat.hs_bps,
          obi_now: feat.obi_now,
          v_rate: null,
          sigma: null,
          kappa: 0,
          y_risk: 1.0,
          settings,
          hasFoldModel: false,
          rhoOverride: effectiveRho,
        });
        const slicingComparison = buildOrderSlicingComparison({
          mid,
          side: cleanSide,
          qty,
          prices: feat.prices,
          vols: feat.vols,
          hs_bps: feat.hs_bps,
          obi_now: feat.obi_now,
          v_rate: null,
          sigma: null,
          kappa: 0,
          y_risk: 1.0,
          settings,
          hasFoldModel: false,
          sliceCounts: effectiveSliceCounts,
          feeRateOverride: effectiveFeeRate,
          participationRateOverride: effectiveRho,
          replenishmentRate: effectiveReplenishment,
          riskAversion: effectiveRiskAversion,
        });
        const twapReplayNoFold = runTwapSequentialReplay({
          symbol: cleanSymbol,
          snapsSym,
          ts0Ms: cleanTsMs,
          side: cleanSide,
          qty,
          rho: effectiveRho,
          horizonS: settings.execution.horizon_s,
          feeRate: effectiveFeeRate,
          sellTaxRate: settings.execution.sell_tax_rate,
          intervalS: effectiveTwapInterval,
          idealizedRows: slicingComparison.rows,
          sliceCounts: effectiveSliceCounts,
        });
        return res.json({
          hasFoldModel: false,
          foldNote:
            foldNote ||
            'Chưa có tham số fold (cần nhiều phiên để chạy `neoscope validate`) — chỉ hiển thị sổ lệnh 3 mức & quét tất định.',
          mid,
          qty,
          side: cleanSide,
          effectiveFeeRate,
          effectiveRho,
          orderBook,
          costs,
          foreignRoomCheck,
          ladder: ladderPayload,
          costCurve,
          slicingComparison,
          twapReplay: twapReplayNoFold,
          full: null,
          waterfallParts: null,
          benchmarks: [],
          transparency: {
            mid_arrival_vnd: mid,
            half_spread_bps: feat.hs_bps,
            OBI_now: feat.obi_now,
            effective_fee_rate: effectiveFeeRate,
            participation_rho: effectiveRho,
            note: 'Chỉ hiển thị chi phí quét sổ 3 mức tất định (chưa có tham số kappa/Y_cov từ walk-forward).',
          },
          nOos: 0,
        });
      }

      const grp = groupOf(settings, cleanSymbol);
      const fpRow = fpRows.find((r) => r.group === grp) || fpRows[0];
      const trainDates = allDates.filter((d) => d < String(fpRow.test_date));
      const trainBars = await dataCache.getAllBarsForDates(settings, trainDates);
      const profile = buildVolumeProfile(trainBars);
      const sigFb = buildSigmaFallback(trainBars);

      const sigma =
        feat.sigma_trail !== null && Number.isFinite(feat.sigma_trail)
          ? feat.sigma_trail
          : (sigFb.get(`${grp}|${feat.bucket}`) ?? null);
      const v_rate = profile.lookup(cleanSymbol, grp, feat.bucket);

      const preds = predictAllModels({
        feat,
        side: cleanSide,
        qty,
        v_rate,
        sigma,
        kappa: Number(fpRow.kappa_bps_per_s),
        y_risk: Number(fpRow.y_cov),
        settings,
        rhoOverride: effectiveRho,
      });

      const full = preds._full_obj;
      const mu = full.detail.mu_bps_per_s;
      const waterfallParts: Record<string, number> = {
        'Sweep sổ hiển thị': full.w_vis * (lad.cost_vis_bps ?? 0),
      };
      if (full.w_res > 0) {
        waterfallParts['Nửa spread phần dư'] = full.w_res * full.detail.hs_bps;
        waterfallParts['Trôi giá κ·OBI (phần dư)'] = full.w_res * cleanSide * mu * full.tau_s / 2.0;
      }
      if (full.w_unf > 0) {
        waterfallParts['Chi phí cơ hội phần chưa khớp'] =
          full.w_unf * cleanSide * mu * settings.execution.horizon_s;
      }

      const nOos = predsAll.filter((r) => r.model === 'full').length;
      const costCurve = buildCostCurve({
        mid,
        side: cleanSide,
        prices: feat.prices,
        vols: feat.vols,
        hs_bps: feat.hs_bps,
        obi_now: feat.obi_now,
        v_rate,
        sigma,
        kappa: Number(fpRow.kappa_bps_per_s),
        y_risk: Number(fpRow.y_cov),
        settings,
        hasFoldModel: true,
        rhoOverride: effectiveRho,
      });
      const slicingComparison = buildOrderSlicingComparison({
        mid,
        side: cleanSide,
        qty,
        prices: feat.prices,
        vols: feat.vols,
        hs_bps: feat.hs_bps,
        obi_now: feat.obi_now,
        v_rate,
        sigma,
        kappa: Number(fpRow.kappa_bps_per_s),
        y_risk: Number(fpRow.y_cov),
        settings,
        hasFoldModel: true,
        sliceCounts: effectiveSliceCounts,
        feeRateOverride: effectiveFeeRate,
        participationRateOverride: effectiveRho,
        replenishmentRate: effectiveReplenishment,
        riskAversion: effectiveRiskAversion,
      });

      const twapReplay = runTwapSequentialReplay({
        symbol: cleanSymbol,
        snapsSym,
        ts0Ms: cleanTsMs,
        side: cleanSide,
        qty,
        rho: effectiveRho,
        horizonS: settings.execution.horizon_s,
        feeRate: effectiveFeeRate,
        sellTaxRate: settings.execution.sell_tax_rate,
        intervalS: effectiveTwapInterval,
        idealizedRows: slicingComparison.rows,
        sliceCounts: effectiveSliceCounts,
      });

      res.json({
        hasFoldModel: true,
        foldNote,
        mid,
        qty,
        side: cleanSide,
        effectiveFeeRate,
        effectiveRho,
        orderBook,
        costs,
        foreignRoomCheck,
        ladder: ladderPayload,
        costCurve,
        slicingComparison,
        twapReplay,
        full: {
          e_is_bps: full.e_is_bps,
          sigma_is_bps: full.sigma_is_bps,
          lo_bps: full.lo_bps,
          hi_bps: full.hi_bps,
          tau_s: full.tau_s,
          w_vis: full.w_vis,
          w_res: full.w_res,
          w_unf: full.w_unf,
          coverage: full.coverage,
          flags: full.flags,
        },
        waterfallParts,
        benchmarks: [
          { model: 'naive_mid (bỏ qua mọi chi phí)', e_is_bps: 0.0 },
          {
            model: 'ladder_only (phần dư tại giá tốt nhất, không trôi giá)',
            e_is_bps: preds.ladder_only.e,
          },
          { model: 'full (ladder + trôi giá + rủi ro thời điểm)', e_is_bps: preds.full.e },
        ],
        transparency: {
          mid_arrival_vnd: mid,
          half_spread_bps: feat.hs_bps,
          OBI_now: feat.obi_now,
          'kappa_bps_per_s (fold)': Number(fpRow.kappa_bps_per_s),
          'Y_coverage (fold)': Number(fpRow.y_cov),
          sigma_bps_per_sqrt_s: sigma,
          'v_rate_shares_per_s (profile train)': v_rate,
          effective_fee_rate: effectiveFeeRate,
          participation_rho: effectiveRho,
          replenishment_rate: effectiveReplenishment,
          risk_aversion_lambda: effectiveRiskAversion,
          horizon_s: settings.execution.horizon_s,
          mu_drift_bps_per_s: full.detail.mu_bps_per_s,
          tau_eff_s: full.detail.tau_eff,
          weights: { vis: full.w_vis, res: full.w_res, unf: full.w_unf },
        },
        nOos,
      });
    } catch (err: any) {
      console.error('[execution estimate error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.post('/api/execution/compare-sessions', async (req, res) => {
    try {
      const {
        dataset,
        sessionA,
        sessionB,
        symbol,
        side,
        notional,
        targetTsMsA,
        feeRate,
        participationRate,
        replenishmentRate,
        riskAversion,
      } = req.body as {
        dataset?: string;
        sessionA: string;
        sessionB: string;
        symbol: string;
        side: 1 | -1;
        notional: number;
        targetTsMsA?: number;
        feeRate?: number;
        participationRate?: number;
        replenishmentRate?: number;
        riskAversion?: number;
      };

      const cleanSessionA = String(sessionA ?? '').trim();
      const cleanSessionB = String(sessionB ?? '').trim();
      const cleanSymbol = String(symbol ?? '').trim();
      const cleanSide: 1 | -1 | null =
        Number(side) === 1 ? 1 : Number(side) === -1 ? -1 : null;
      const cleanNotional = Number(notional);

      if (
        !cleanSessionA ||
        !cleanSessionB ||
        !cleanSymbol ||
        cleanSide === null ||
        !Number.isFinite(cleanNotional) ||
        cleanNotional <= 0
      ) {
        return res.status(400).json({ error: 'Thiếu tham số so sánh hai phiên giao dịch.' });
      }

      const settings = loadSettings(dataset);
      const effectiveFeeRate =
        typeof feeRate === 'number' && Number.isFinite(feeRate)
          ? Math.max(0.0005, Math.min(0.01, feeRate))
          : settings.execution.fee_rate;
      const effectiveRho =
        typeof participationRate === 'number' && Number.isFinite(participationRate)
          ? Math.max(0.01, Math.min(0.5, participationRate))
          : settings.execution.participation_rate;
      const effectiveRep =
        typeof replenishmentRate === 'number' && Number.isFinite(replenishmentRate)
          ? Math.max(0.1, Math.min(1.0, replenishmentRate))
          : 0.75;
      const effectiveRiskAversion =
        typeof riskAversion === 'number' && Number.isFinite(riskAversion)
          ? Math.max(0, Math.min(3.0, riskAversion))
          : 0.45;

      const summary = dataCache.getSummary(settings);
      const testDates: string[] = summary?.dataset?.test_dates || [];
      const allDates: string[] = summary?.dataset?.dates || [];
      const [fpAll, barsLhsAll] = await Promise.all([
        dataCache.getResult(settings, 'fold_params'),
        dataCache.getResult(settings, 'bars_lhs'),
      ]);

      // Default to 10:15:00 UTC+7 (36900s) if no timestamp is provided
      const targetTimeOfDaySec =
        typeof targetTsMsA === 'number' && Number.isFinite(targetTsMsA) && targetTsMsA > 0
          ? vnTimeOfDaySec(targetTsMsA)
          : 10 * 3600 + 15 * 60;

      const evaluateSession = async (sessionDate: string) => {
        const [snapsAll, barsAll] = await Promise.all([
          dataCache.getSnaps(settings, sessionDate),
          dataCache.getBars(settings, sessionDate),
        ]);
        const snapsSym = snapsAll.filter((s) => s.symbol === cleanSymbol);
        const barsSym = barsAll.filter((b) => b.symbol === cleanSymbol);
        const barsLhsSym = barsLhsAll.filter(
          (b: any) => b.session_date === sessionDate && b.symbol === cleanSymbol,
        );
        const stats = summarizeSessionSymbolStats(snapsSym, barsSym, barsLhsSym);

        const matchedSnap = matchTimeOfDaySnapshot(snapsSym, targetTimeOfDaySec);
        if (!matchedSnap || matchedSnap.mid === null || !Number.isFinite(matchedSnap.mid)) {
          return {
            session: sessionDate,
            hasBook: false,
            stats,
            execution: null,
          };
        }

        const mid = matchedSnap.mid;
        const qty = Math.max(Math.round(cleanNotional / mid / 100) * 100, 100);
        const feat = computeStaticFeatures(
          matchedSnap.ts_ms,
          cleanSide,
          qty,
          snapsSym,
          barsSym,
          settings,
        );
        if (!feat) {
          return {
            session: sessionDate,
            hasBook: false,
            stats,
            execution: null,
          };
        }

        const costs = tradingCostsBps(
          qty * mid,
          cleanSide,
          effectiveFeeRate,
          settings.execution.sell_tax_rate,
        );
        const feeTaxBps = costs.fee_bps + costs.tax_bps;

        const { rows: fpRows } = foldParamsFor(fpAll, sessionDate, testDates);
        const grp = groupOf(settings, cleanSymbol);
        const hasFoldModel = fpRows.length > 0;
        let v_rate: number | null = null;
        let sigma: number | null = feat.sigma_trail;
        let kappa = 0;
        let y_risk = 1.0;

        if (hasFoldModel) {
          const fpRow = fpRows.find((r) => r.group === grp) || fpRows[0];
          const trainDates = allDates.filter((d) => d < String(fpRow.test_date));
          const trainBars = await dataCache.getAllBarsForDates(settings, trainDates);
          const profile = buildVolumeProfile(trainBars);
          const sigFb = buildSigmaFallback(trainBars);
          v_rate = profile.lookup(cleanSymbol, grp, feat.bucket);
          sigma =
            feat.sigma_trail !== null && Number.isFinite(feat.sigma_trail)
              ? feat.sigma_trail
              : (sigFb.get(`${grp}|${feat.bucket}`) ?? null);
          kappa = Number(fpRow.kappa_bps_per_s);
          y_risk = Number(fpRow.y_cov);
        }

        const preds = predictAllModels({
          feat,
          side: cleanSide,
          qty,
          v_rate,
          sigma,
          kappa,
          y_risk,
          settings,
          rhoOverride: effectiveRho,
        });

        const costCurve = buildCostCurve({
          mid,
          side: cleanSide,
          prices: feat.prices,
          vols: feat.vols,
          hs_bps: feat.hs_bps,
          obi_now: feat.obi_now,
          v_rate,
          sigma,
          kappa,
          y_risk,
          settings,
          hasFoldModel,
          rhoOverride: effectiveRho,
        });

        const slicing4 = buildOrderSlicingComparison({
          mid,
          side: cleanSide,
          qty,
          prices: feat.prices,
          vols: feat.vols,
          hs_bps: feat.hs_bps,
          obi_now: feat.obi_now,
          v_rate,
          sigma,
          kappa,
          y_risk,
          settings,
          hasFoldModel,
          sliceCounts: [1, 4],
          feeRateOverride: effectiveFeeRate,
          participationRateOverride: effectiveRho,
          replenishmentRate: effectiveRep,
          riskAversion: effectiveRiskAversion,
        });
        const slice4Row = slicing4.rows.find((r) => r.slices === 4) || null;

        const detCostBps = feat.ladder.cost_vis_bps ?? 0;
        const eIsBps =
          hasFoldModel && Number.isFinite(preds.full.e)
            ? preds.full.e
            : preds.ladder_only.e;
        const allInBps = Number.isFinite(eIsBps) ? eIsBps + feeTaxBps : null;
        const allInVnd =
          allInBps !== null ? (allInBps / 1e4) * (qty * mid) : null;

        return {
          session: sessionDate,
          hasBook: true,
          stats,
          execution: {
            matchedTs: matchedSnap.ts,
            matchedTimeLabel: formatVnTimeOfDayLabel(vnTimeOfDaySec(matchedSnap.ts_ms)),
            mid,
            qty,
            spreadBps: matchedSnap.spread_bps,
            depthBidB:
              matchedSnap.depth_bid_vnd !== null ? matchedSnap.depth_bid_vnd / 1e9 : null,
            depthAskB:
              matchedSnap.depth_ask_vnd !== null ? matchedSnap.depth_ask_vnd / 1e9 : null,
            obi: matchedSnap.obi,
            coveragePct: feat.ladder.coverage * 100,
            visCostBps: detCostBps,
            eIsBps: Number.isFinite(eIsBps) ? eIsBps : null,
            loBps: hasFoldModel && Number.isFinite(preds.full.lo) ? preds.full.lo : null,
            hiBps: hasFoldModel && Number.isFinite(preds.full.hi) ? preds.full.hi : null,
            feeTaxBps,
            allInBps,
            allInVnd,
            slice4TotalBps: slice4Row?.totalBps ?? null,
            hasFoldModel,
            costCurve,
          },
        };
      };

      const [resA, resB] = await Promise.all([
        evaluateSession(cleanSessionA),
        evaluateSession(cleanSessionB),
      ]);

      const unifiedSlots15m = mergeUnifiedSlots15m(
        resA.stats.slots15m,
        resB.stats.slots15m,
      );
      const verdict = buildSessionComparisonVerdict({
        symbol: cleanSymbol,
        sessionA: cleanSessionA,
        sessionB: cleanSessionB,
        statsA: resA.stats,
        statsB: resB.stats,
        allInBpsA: resA.execution?.allInBps ?? null,
        allInBpsB: resB.execution?.allInBps ?? null,
        notionalVnd: cleanNotional,
      });

      res.json({
        symbol: cleanSymbol,
        side: cleanSide,
        notional: cleanNotional,
        targetTimeOfDayLabel: formatVnTimeOfDayLabel(targetTimeOfDaySec),
        sessionA: resA,
        sessionB: resB,
        unifiedSlots15m,
        verdict,
      });
    } catch (err: any) {
      console.error('[execution compare-sessions error]', err);
      res.status(500).json({ error: err?.message || 'Không thể so sánh hai phiên giao dịch.' });
    }
  });

  app.post('/api/execution/simulate', async (req, res) => {
    try {
      const { dataset, session: sessionDate, symbol, side, qty, ts_ms } = req.body as {
        dataset?: string;
        session: string;
        symbol: string;
        side: 1 | -1;
        qty: number;
        ts_ms: number;
      };
      const cleanSession = String(sessionDate ?? '').trim();
      const cleanSymbol = String(symbol ?? '').trim();
      const cleanSide: 1 | -1 | null =
        Number(side) === 1 ? 1 : Number(side) === -1 ? -1 : null;
      const cleanQty = Number(qty);
      const cleanTsMs = Number(ts_ms);
      if (
        !cleanSession ||
        !cleanSymbol ||
        cleanSide === null ||
        !Number.isFinite(cleanQty) ||
        cleanQty <= 0 ||
        !Number.isFinite(cleanTsMs) ||
        cleanTsMs < 0
      ) {
        return res.status(400).json({ error: 'Thông tin lệnh không hợp lệ.' });
      }
      const settings = loadSettings(dataset);
      const snapsAll = await dataCache.getSnaps(settings, cleanSession);
      const snapsSym = snapsAll.filter((s) => s.symbol === cleanSymbol);
      const sim = simulateOrder({
        snapsSym,
        ts0Ms: cleanTsMs,
        side: cleanSide,
        qty: Math.round(cleanQty),
        rho: settings.execution.participation_rate,
        horizon_s: settings.execution.horizon_s,
        fee_rate: settings.execution.fee_rate,
        sell_tax_rate: settings.execution.sell_tax_rate,
      });
      res.json(sim);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.post('/api/execution/twap-replay', async (req, res) => {
    try {
      const {
        dataset,
        session: sessionDate,
        symbol,
        side,
        qty,
        ts_ms,
        intervalS,
        feeRate,
        participationRate,
        idealizedRows,
        sliceCounts,
      } = req.body as {
        dataset?: string;
        session: string;
        symbol: string;
        side: 1 | -1;
        qty: number;
        ts_ms: number;
        intervalS?: number;
        feeRate?: number;
        participationRate?: number;
        idealizedRows?: { slices: number; estIsBps: number | null; totalBps: number | null }[];
        sliceCounts?: number[];
      };
      const cleanSession = String(sessionDate ?? '').trim();
      const cleanSymbol = String(symbol ?? '').trim();
      const cleanSide: 1 | -1 | null =
        Number(side) === 1 ? 1 : Number(side) === -1 ? -1 : null;
      const cleanQty = Number(qty);
      const cleanTsMs = Number(ts_ms);
      if (
        !cleanSession ||
        !cleanSymbol ||
        cleanSide === null ||
        !Number.isFinite(cleanQty) ||
        cleanQty <= 0 ||
        !Number.isFinite(cleanTsMs) ||
        cleanTsMs < 0
      ) {
        return res.status(400).json({ error: 'Thông tin lệnh không hợp lệ.' });
      }
      const settings = loadSettings(dataset);
      const snapsAll = await dataCache.getSnaps(settings, cleanSession);
      const snapsSym = snapsAll.filter((s) => s.symbol === cleanSymbol);
      const effectiveFeeRate =
        typeof feeRate === 'number' && Number.isFinite(feeRate)
          ? Math.max(0.0005, Math.min(0.01, feeRate))
          : settings.execution.fee_rate;
      const effectiveRho =
        typeof participationRate === 'number' && Number.isFinite(participationRate)
          ? Math.max(0.01, Math.min(0.5, participationRate))
          : settings.execution.participation_rate;
      const twapReplay = runTwapSequentialReplay({
        symbol: cleanSymbol,
        snapsSym,
        ts0Ms: cleanTsMs,
        side: cleanSide,
        qty: Math.round(cleanQty),
        rho: effectiveRho,
        horizonS: settings.execution.horizon_s,
        feeRate: effectiveFeeRate,
        sellTaxRate: settings.execution.sell_tax_rate,
        intervalS: typeof intervalS === 'number' && Number.isFinite(intervalS) ? intervalS : 30,
        idealizedRows: Array.isArray(idealizedRows) ? idealizedRows : [],
        sliceCounts: Array.isArray(sliceCounts) && sliceCounts.length ? sliceCounts : [1, 2, 4, 8, 12],
      });
      if (!twapReplay) {
        return res.status(400).json({ error: 'Không đủ snapshot sổ lệnh để chạy TWAP Replay.' });
      }
      res.json(twapReplay);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.post('/api/execution/twap-batch', async (req, res) => {
    try {
      const {
        dataset,
        session: sessionDate,
        symbols: reqSymbols,
        side,
        notionalVnd,
        intervalS,
        sampleCount,
        feeRate,
        participationRate,
        replenishmentRate,
        riskAversion,
        sliceCounts,
      } = req.body as {
        dataset?: string;
        session: string;
        symbols?: string[];
        side: 1 | -1;
        notionalVnd: number;
        intervalS?: number;
        sampleCount?: number;
        feeRate?: number;
        participationRate?: number;
        replenishmentRate?: number;
        riskAversion?: number;
        sliceCounts?: number[];
      };

      const cleanSession = String(sessionDate ?? '').trim();
      const cleanSide: 1 | -1 = Number(side) === -1 ? -1 : 1;
      const cleanNotional = Number(notionalVnd);
      if (!cleanSession || !Number.isFinite(cleanNotional) || cleanNotional <= 0) {
        return res.status(400).json({ error: 'Thông số Batch TWAP không hợp lệ.' });
      }

      const settings = loadSettings(dataset);
      const [snapsAll, barsAll, foldParams, summary] = await Promise.all([
        dataCache.getSnaps(settings, cleanSession),
        dataCache.getBars(settings, cleanSession),
        dataCache.getResult(settings, 'fold_params'),
        Promise.resolve(dataCache.getSummary(settings)),
      ]);

      const hasBookSnaps = snapsAll.some(
        (s) =>
          (s.session === 'LO_AM' || s.session === 'LO_PM') &&
          s.mid !== null &&
          Number.isFinite(s.mid) &&
          s.bid1 !== null &&
          s.ask1 !== null,
      );
      if (!hasBookSnaps) {
        const suggestedSessions = dataCache
          .getSessionCapabilities(settings)
          .filter((c) => c.hasBookSnapshots)
          .map((c) => c.date);
        return res.status(400).json({
          error: `Phiên ${cleanSession} (${settings.dataset_mode}) chưa có snapshots sổ lệnh 3 mức để chạy Batch TWAP.${suggestedSessions.length ? ` Hãy chọn phiên có sổ lệnh: ${suggestedSessions.join(', ')}.` : ''}`,
          suggestedSessions,
        });
      }

      const targetSymbols =
        Array.isArray(reqSymbols) && reqSymbols.length > 0
          ? reqSymbols.map((s) => String(s).trim().toUpperCase()).filter((s) => settings.allSymbols.includes(s))
          : settings.allSymbols;
      const symbolsToRun = targetSymbols.length > 0 ? targetSymbols : settings.allSymbols;

      const effectiveFeeRate =
        typeof feeRate === 'number' && Number.isFinite(feeRate)
          ? Math.max(0.0005, Math.min(0.01, feeRate))
          : settings.execution.fee_rate;
      const effectiveRho =
        typeof participationRate === 'number' && Number.isFinite(participationRate)
          ? Math.max(0.01, Math.min(0.5, participationRate))
          : settings.execution.participation_rate;
      const effectiveReplenishment =
        typeof replenishmentRate === 'number' && Number.isFinite(replenishmentRate)
          ? Math.max(0.25, Math.min(1.0, replenishmentRate))
          : 1.0;
      const effectiveRiskAversion =
        typeof riskAversion === 'number' && Number.isFinite(riskAversion)
          ? Math.max(0, Math.min(1.5, riskAversion))
          : 0.0;
      const effectiveIntervalS =
        typeof intervalS === 'number' && Number.isFinite(intervalS) ? intervalS : 30;
      const effectiveSampleCount =
        typeof sampleCount === 'number' && Number.isFinite(sampleCount) ? sampleCount : 36;

      const result = runTwapBatchBenchmark({
        sessionDate: cleanSession,
        settings,
        symbols: symbolsToRun,
        groupOf: (sym) => groupOf(settings, sym),
        snapsAll,
        barsAll,
        foldParams,
        testDates: Array.isArray(summary?.test_dates) ? summary.test_dates : [],
        side: cleanSide,
        notionalVnd: cleanNotional,
        intervalS: effectiveIntervalS,
        sampleCount: effectiveSampleCount,
        rho: effectiveRho,
        feeRate: effectiveFeeRate,
        replenishmentRate: effectiveReplenishment,
        riskAversion: effectiveRiskAversion,
        sliceCounts:
          Array.isArray(sliceCounts) && sliceCounts.length ? sliceCounts : [1, 2, 4, 8, 12],
      });

      res.json(result);
    } catch (err: any) {
      console.error('[twap-batch error]', err);
      res.status(500).json({ error: err?.message || 'Batch TWAP benchmark failed' });
    }
  });

  app.post('/api/alerts/custom-eval', async (req, res) => {
    try {
      const { dataset, session: reqSession, rules, symbols } = req.body as {
        dataset?: string;
        session?: string;
        rules: CustomAlertRule[];
        symbols?: string[];
      };
      const settings = loadSettings(dataset);
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      if (!sessions.length) {
        return res.status(400).json({ error: 'Chưa có phiên curated để kiểm tra cảnh báo tùy chỉnh.' });
      }
      const targetSession =
        reqSession && sessions.includes(reqSession) ? reqSession : sessions[sessions.length - 1];
      const safeRules = Array.isArray(rules) ? rules : [];
      const [snaps, bars, barsLhsAll] = await Promise.all([
        dataCache.getSnaps(settings, targetSession),
        dataCache.getBars(settings, targetSession),
        dataCache.getResult(settings, 'bars_lhs'),
      ]);
      const lhsLookup = new Map<string, number>();
      for (const r of barsLhsAll) {
        if (r.session_date === targetSession && r.lhs !== null && Number.isFinite(Number(r.lhs))) {
          lhsLookup.set(`${String(r.symbol).toUpperCase()}|${Number(r.bar_ts_ms)}`, Number(r.lhs));
        }
      }
      const mergedBars = bars.map((b) => ({
        bar_ts: b.bar_ts,
        bar_ts_ms: b.bar_ts_ms,
        symbol: b.symbol,
        ret_bps: b.ret_bps,
        lhs: lhsLookup.get(`${String(b.symbol).toUpperCase()}|${Number(b.bar_ts_ms)}`) ?? null,
      }));
      const violations = evaluateCustomAlertRules({
        rules: safeRules,
        snaps,
        bars: mergedBars,
        symbols: Array.isArray(symbols) && symbols.length ? symbols : settings.allSymbols,
      });

      if (violations.length > 0) {
        const top = violations[0];
        void emailAlertService
          .maybeNotifyAlert({
            symbol: top.symbol,
            type: 'CUSTOM_RULE',
            priority: top.priority,
            ts: top.ts,
            ts_ms: top.ts_ms,
            observed: top.observedValue,
            median: top.threshold,
            session_date: targetSession,
            message: `${top.ruleName}: ${top.deviationText}`,
          })
          .catch(() => {});
      }

      res.json({
        session: targetSession,
        totalEvaluatedRules: safeRules.filter((r) => r.enabled).length,
        violations,
      });
    } catch (err: any) {
      console.error('[alerts custom-eval error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/alerts/email-config', (_req, res) => {
    res.json(emailAlertService.getState());
  });

  app.put('/api/alerts/email-config', (req, res) => {
    try {
      const state = emailAlertService.updateConfig(req.body || {});
      res.json({ ok: true, ...state });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Cấu hình email không hợp lệ.' });
    }
  });

  app.post('/api/alerts/email-test', async (req, res) => {
    try {
      const { recipientEmail, recipientEmails, symbol, alertType, priority } = (req.body || {}) as {
        recipientEmail?: string;
        recipientEmails?: string[] | string;
        symbol?: string;
        alertType?: string;
        priority?: 'P1' | 'P2' | 'P3';
      };
      const result = await emailAlertService.sendTestEmail({
        recipientEmail,
        recipientEmails,
        symbol,
        alertType,
        priority,
      });
      res.json({ ok: result.record.status !== 'FAILED', ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Không thể gửi email test.' });
    }
  });

  app.post('/api/alerts/email-preview', (req, res) => {
    try {
      const { symbol, alertType, priority } = (req.body || {}) as {
        symbol?: string;
        alertType?: string;
        priority?: 'P1' | 'P2' | 'P3';
      };
      const preview = emailAlertService.getPreview({ symbol, alertType, priority });
      res.json({ ok: true, preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Không thể tạo bản xem trước email.' });
    }
  });

  app.post('/api/alerts/email-verify', async (_req, res) => {
    try {
      const result = await emailAlertService.verifySmtpConnection();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ ok: false, configured: false, latencyMs: null, message: err?.message || 'Lỗi kiểm tra SMTP.' });
    }
  });

  app.delete('/api/alerts/email-logs', (_req, res) => {
    try {
      const state = emailAlertService.clearLogs();
      res.json({ ok: true, ...state });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Không thể xóa nhật ký email.' });
    }
  });

  app.get('/api/stream/replay', async (req, res) => {
    let closed = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    req.on('close', () => {
      closed = true;
      if (timer) clearInterval(timer);
    });
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const reqSession = req.query.session ? String(req.query.session) : '';
      const symbol = req.query.symbol ? String(req.query.symbol).trim().toUpperCase() : 'ALL';
      const speedRaw = Number(req.query.speed || 20);
      const speed = speedRaw === 5 || speedRaw === 50 ? speedRaw : 20;
      const startPhaseRaw = String(req.query.startPhase || 'ALL').toUpperCase();
      const startPhase: 'ALL' | 'LO_AM' | 'LO_PM' =
        startPhaseRaw === 'LO_AM' || startPhaseRaw === 'LO_PM' ? startPhaseRaw : 'ALL';

      const settings = loadSettings(dataset);
      const dirs = listSessionDirs(settings.dataset_mode);
      const dir = (reqSession ? dirs.find((d) => d.date === reqSession) : undefined) || dirs[dirs.length - 1];
      if (!dir) {
        return res.status(404).json({ error: 'Không tìm thấy thư mục dữ liệu RAW để phát lại SSE.' });
      }

      const records = await readRawStockRecords({
        rawSessionDir: dir.rawDir,
        symbol,
        startPhase,
        maxRecords: 480,
      });
      if (closed) return;

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const sendEvent = (event: string, data: any) => {
        if (closed || res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      sendEvent('meta', {
        session: dir.date,
        sessionDir: dir.name,
        symbol,
        speed,
        startPhase,
        totalQueued: records.length,
      });

      if (!records.length) {
        sendEvent('done', { completed: true, totalFrames: 0 });
        res.end();
        return;
      }

      const normalizer = new StreamingRawNormalizer();
      let idx = 0;
      const intervalMs = speed === 50 ? 25 : speed === 20 ? 60 : 180;

      timer = setInterval(() => {
        if (closed || res.writableEnded) {
          if (timer) clearInterval(timer);
          return;
        }
        while (idx < records.length) {
          const rec = records[idx++];
          const frame = normalizer.processRecord(rec);
          if (frame) {
            sendEvent('tick', frame);
            break;
          }
        }
        if (idx >= records.length) {
          if (timer) clearInterval(timer);
          sendEvent('done', { completed: true, totalFrames: records.length });
          res.end();
        }
      }, intervalMs);
    } catch (err: any) {
      if (!closed && !res.headersSent) {
        res.status(500).json({ error: err?.message || 'SSE replay error' });
      } else if (!closed && !res.writableEnded) {
        res.write(`event: error\ndata: ${JSON.stringify({ message: err?.message || 'SSE error' })}\n\n`);
        res.end();
      }
    }
  });

  app.get('/api/alerts/context', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const sessionDate = String(req.query.session || '');
      const symbol = String(req.query.symbol || '');
      const tsMs = Number(req.query.ts_ms || 0);
      const windowMs = 10 * 60 * 1000;

      const snapsAll = await dataCache.getSnaps(settings, sessionDate);
      const windowRows = snapsAll
        .filter((s) => s.symbol === symbol && s.ts_ms >= tsMs - windowMs && s.ts_ms <= tsMs + windowMs)
        .map((s) => ({
          ts: s.ts,
          ts_ms: s.ts_ms,
          mid: s.mid,
          last_price: s.last_price,
          depth_bid_vnd: s.depth_bid_vnd,
          d_vol: s.d_vol,
        }));

      const truthEvents = dataCache.getTruthEvents(settings, sessionDate, symbol);
      res.json({ rows: windowRows, truthEvents });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/liquidity/profile', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const allSessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      const reqSession = req.query.session ? String(req.query.session) : 'ALL';
      const targetSessions =
        reqSession !== 'ALL' && allSessions.includes(reqSession) ? [reqSession] : allSessions;

      const hasSymbolsParam = req.query.symbols !== undefined;
      const symbolsParam = String(req.query.symbols || '');
      const selectedSymbols = hasSymbolsParam
        ? symbolsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : settings.allSymbols;
      const symSet = new Set(selectedSymbols);
      const cacheKey = `${settings.dataset_mode}|${reqSession}|${targetSessions.join(',')}|${Array.from(symSet).sort().join(',')}`;
      if (liquidityProfileCache.has(cacheKey)) {
        return res.json(liquidityProfileCache.get(cacheKey));
      }

      const loaded = await Promise.all(
        targetSessions.map(async (sDate) => {
          const [sn, br] = await Promise.all([
            dataCache.getSnaps(settings, sDate),
            dataCache.getBars(settings, sDate),
          ]);
          return { sn, br };
        }),
      );
      const snapsAll = [];
      const barsAll = [];
      for (const { sn, br } of loaded) {
        for (let i = 0; i < sn.length; i++) snapsAll.push(sn[i]);
        for (let i = 0; i < br.length; i++) barsAll.push(br[i]);
      }

      const uShape = computeIntradayUShape(snapsAll, settings, symSet);
      const liquidityBeta = computeLiquidityBeta(
        barsAll.filter((b) => symSet.size === 0 || symSet.has(b.symbol)),
        settings,
      );

      const payload = {
        sessionsAnalyzed: targetSessions.length,
        uShape,
        liquidityBeta,
      };
      if (liquidityProfileCache.size > 40) liquidityProfileCache.clear();
      liquidityProfileCache.set(cacheKey, payload);
      res.json(payload);
    } catch (err: any) {
      console.error('[liquidity profile error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/liquidity/price-tiers', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      const reqSession = req.query.session ? String(req.query.session) : '';
      const targetSession =
        reqSession && sessions.includes(reqSession) ? reqSession : sessions[sessions.length - 1];
      if (!targetSession) {
        return res.status(400).json({ error: 'Chưa có phiên curated để dựng bản đồ nhiệt khoảng giá.' });
      }
      const symbol = String(req.query.symbol || settings.allSymbols[0] || '').trim().toUpperCase();
      if (!symbol) {
        return res.status(400).json({ error: 'Thiếu mã cổ phiếu.' });
      }
      const bins = req.query.bins ? Number(req.query.bins) : 16;
      const snaps = await dataCache.getSnaps(settings, targetSession);
      const result = buildPriceTierLiquidityHeatmap({
        symbol,
        session: targetSession,
        snaps,
        bins: Number.isFinite(bins) ? bins : 16,
      });
      res.json(result);
    } catch (err: any) {
      console.error('[liquidity price-tiers error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/liquidity/lhs-history', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      const symbol = String(req.query.symbol || settings.allSymbols[0] || '')
        .trim()
        .toUpperCase();
      if (!symbol) {
        return res.status(400).json({ error: 'Thiếu mã cổ phiếu.' });
      }
      const limitRaw = req.query.limit ? Number(req.query.limit) : 10;
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(30, limitRaw)) : 10;
      const symbolsParam = String(req.query.symbols || '');
      const watchlistSymbols = symbolsParam
        ? symbolsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : settings.allSymbols;

      const barsLhs = await dataCache.getResult(settings, 'bars_lhs');
      const result = buildSymbolLhsHistory({
        symbol,
        sessions,
        barsLhs,
        watchlistSymbols,
        limit,
      });
      res.json(result);
    } catch (err: any) {
      console.error('[liquidity lhs-history error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/foreign/history', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      const limitRaw = req.query.limit ? Number(req.query.limit) : 10;
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(30, limitRaw)) : 10;
      const targetSessions = sessions.slice(-limit);
      const symbol = String(req.query.symbol || settings.allSymbols[0] || '')
        .trim()
        .toUpperCase();
      if (!symbol) {
        return res.status(400).json({ error: 'Thiếu mã cổ phiếu.' });
      }
      const symbolsParam = String(req.query.symbols || '');
      const watchlistSymbols = symbolsParam
        ? symbolsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : settings.allSymbols;

      const cacheKey = `${settings.dataset_mode}|${settings.provider}|${targetSessions.join(',')}|${symbol}|${watchlistSymbols.join(',')}`;
      if (foreignHistoryCache.has(cacheKey)) {
        return res.json(foreignHistoryCache.get(cacheKey));
      }

      const sessionsData = await Promise.all(
        targetSessions.map(async (sDate) => ({
          session: sDate,
          snaps: await dataCache.getSnaps(settings, sDate),
        })),
      );

      const out = buildForeignMultiSessionHistory({
        symbol,
        sessionsData,
        watchlistSymbols,
        provider: settings.provider,
        limit,
      });
      if (foreignHistoryCache.size > 40) foreignHistoryCache.clear();
      foreignHistoryCache.set(cacheKey, out);
      res.json(out);
    } catch (err: any) {
      console.error('[foreign history error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.post('/api/portfolio/stress', async (req, res) => {
    try {
      const { dataset, session: sessionDate, totalVnd, side, holdings } = req.body as {
        dataset?: string;
        session: string;
        totalVnd: number;
        side: 1 | -1;
        holdings: { symbol: string; weightPct: number }[];
      };
      const settings = loadSettings(dataset);
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      const targetSession = sessionDate && sessions.includes(sessionDate) ? sessionDate : sessions[sessions.length - 1];
      if (!targetSession) {
        return res.status(400).json({ error: 'Không tìm thấy phiên curated để chạy stress danh mục.' });
      }
      if (!Array.isArray(holdings) || !holdings.length) {
        return res.status(400).json({ error: 'Danh mục phải có ít nhất 1 mã cổ phiếu.' });
      }
      const cleanSide: 1 | -1 = Number(side) === 1 ? 1 : -1;
      const [snaps, barsLhs] = await Promise.all([
        dataCache.getSnaps(settings, targetSession),
        dataCache.getResult(settings, 'bars_lhs'),
      ]);
      const dayLhs = barsLhs.filter((b) => b.session_date === targetSession);
      const out = computePortfolioStress({
        holdings,
        totalVnd: Number(totalVnd || 1_000_000_000),
        side: cleanSide,
        snaps,
        barsLhs: dayLhs,
        settings,
      });
      res.json({ session: targetSession, ...out });
    } catch (err: any) {
      console.error('[portfolio stress error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.post('/api/alerts/lab', async (req, res) => {
    try {
      const { dataset, zThreshold, pctThreshold, persistenceN, cooldownS } = req.body as {
        dataset?: string;
        zThreshold?: number;
        pctThreshold?: number;
        persistenceN?: number;
        cooldownS?: number;
      };
      const settings = loadSettings(dataset);
      const sessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      if (!sessions.length) {
        return res.status(400).json({ error: 'Chưa có phiên curated để chạy Threshold Lab.' });
      }
      const snapsBySession = await Promise.all(
        sessions.map(async (s) => ({
          session: s,
          snaps: await dataCache.getSnaps(settings, s),
        })),
      );
      const truthEvents: TruthEventInput[] = [];
      if (settings.mode === 'SYNTHETIC') {
        for (const s of sessions) {
          for (const sym of settings.allSymbols) {
            const evs = dataCache.getTruthEvents(settings, s, sym);
            for (const ev of evs) {
              truthEvents.push({
                session_date: s,
                type: String(ev.type),
                symbol: String(ev.symbol),
                start_ts: String(ev.start_ts),
                end_ts: String(ev.end_ts),
              });
            }
          }
        }
      }
      const result = evaluateAlertThresholdLab(snapsBySession, truthEvents, {
        zThreshold,
        pctThreshold,
        persistenceN,
        cooldownS,
      });
      res.json({ mode: settings.mode, sessionsCount: sessions.length, ...result });
    } catch (err: any) {
      console.error('[alerts lab error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/alerts/spread-2sigma', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const allSessions = listSessionDirs(settings.dataset_mode).map((d) => d.date);
      if (!allSessions.length) {
        return res.status(400).json({ error: 'Chưa có phiên curated để tính cảnh báo spread +2σ.' });
      }
      const reqSession = req.query.session ? String(req.query.session) : '';
      const targetSession =
        reqSession && allSessions.includes(reqSession)
          ? reqSession
          : allSessions[allSessions.length - 1];
      const targetIdx = allSessions.indexOf(targetSession);
      const windowSessions = allSessions.slice(Math.max(0, targetIdx - 9), targetIdx + 1);

      const hasSymbolsParam = req.query.symbols !== undefined;
      const symbolsParam = String(req.query.symbols || '');
      const selectedSymbols = hasSymbolsParam
        ? symbolsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : settings.allSymbols;
      const symbols = selectedSymbols.length ? selectedSymbols : settings.allSymbols;

      const sigmaRaw = req.query.sigma ? Number(req.query.sigma) : 2.0;
      const sigmaMultiplier = Number.isFinite(sigmaRaw) && sigmaRaw > 0 ? sigmaRaw : 2.0;

      const sessionsData = await Promise.all(
        windowSessions.map(async (sDate) => ({
          session: sDate,
          snaps: await dataCache.getSnaps(settings, sDate),
        })),
      );

      const groupMap: Record<string, 'large' | 'thin'> = {};
      for (const sym of settings.allSymbols) {
        groupMap[sym] = groupOf(settings, sym);
      }

      const result = computeSpread2SigmaAlerts({
        sessionsData,
        targetSession,
        symbols,
        groupMap,
        sigmaMultiplier,
      });
      res.json(result);
    } catch (err: any) {
      console.error('[alerts spread-2sigma error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  const eventStudyCache = new Map<string, any>();

  app.get('/api/alerts/event-study', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const alertType = req.query.type ? String(req.query.type) : 'ALL';
      const symbolsParam = req.query.symbols ? String(req.query.symbols) : '';
      const filterSyms = symbolsParam
        ? new Set(symbolsParam.split(',').map((s) => s.trim()).filter(Boolean))
        : null;

      const settings = loadSettings(dataset);
      const symsKey = filterSyms ? Array.from(filterSyms).sort().join(',') : 'ALL_SYMS';
      const cacheKey = `${settings.dataset_mode}|${settings.config_hash}|${alertType}|${symsKey}`;
      if (eventStudyCache.has(cacheKey)) {
        return res.json(eventStudyCache.get(cacheKey));
      }

      const alertsAll = await dataCache.getAlerts(settings);
      const availableSessions = new Set(listSessionDirs(settings.dataset_mode).map((d) => d.date));
      const targetAlerts = alertsAll.filter(
        (a) =>
          availableSessions.has(a.session_date) &&
          (!filterSyms || filterSyms.size === 0 || filterSyms.has(a.symbol)),
      );

      const alertSessions = Array.from(new Set(targetAlerts.map((a) => a.session_date))).sort();
      const snapsBySession = new Map<string, any[]>();
      await Promise.all(
        alertSessions.map(async (sDate) => {
          snapsBySession.set(sDate, await dataCache.getSnaps(settings, sDate));
        }),
      );

      const study = computeAlertEventStudy({
        alerts: targetAlerts,
        snapsBySession,
        alertType,
      });

      const payload = {
        dataset: settings.dataset_mode,
        mode: settings.mode,
        sessionsEvaluated: alertSessions.length,
        ...study,
      };
      if (eventStudyCache.size > 40) eventStudyCache.clear();
      eventStudyCache.set(cacheKey, payload);
      res.json(payload);
    } catch (err: any) {
      console.error('[alerts event-study error]', err);
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/validation/extra', async (req, res) => {
    try {
      const dataset = req.query.dataset ? String(req.query.dataset) : undefined;
      const settings = loadSettings(dataset);
      const [predictions, resilience] = await Promise.all([
        dataCache.getResult(settings, 'predictions'),
        dataCache.getResult(settings, 'resilience'),
      ]);

      const fullPreds = predictions
        .filter((p) => p.model === 'full')
        .map((p) => ({
          realized_is_bps: p.realized_is_bps,
          e_is_bps: p.e_is_bps,
          coverage: p.coverage,
        }));

      const resRows = resilience
        .filter((r) => r.recover_s !== null && Number.isFinite(r.recover_s))
        .map((r) => ({
          group: r.group,
          recover_s: r.recover_s,
        }));

      const failureCases = buildTopFailureCases(
        predictions,
        settings.execution.horizon_s,
        10,
      );

      const calibrationCurve = computeCalibrationCurve(predictions, 'beyond_book');
      const calibrationCurveAll = computeCalibrationCurve(predictions, 'all');

      const extractBenchmarkRow = (id: string, label: string, sessions: number, s: Record<string, any>) => {
        const metricsArr = Array.isArray(s?.metrics) ? s.metrics : [];
        const fullMetric = metricsArr.find((m: any) => m.model === 'full' && m.group === 'ALL') || null;
        const ladderMetric = metricsArr.find((m: any) => m.model === 'ladder_only' && m.group === 'ALL') || null;
        const naiveMetric = metricsArr.find((m: any) => m.model === 'naive_mid' && m.group === 'ALL') || null;
        const covArr = Array.isArray(s?.coverage)
          ? s.coverage
          : Array.isArray(s?.pi_coverage)
            ? s.pi_coverage
            : [];
        const covBeyond = covArr.find((c: any) => c.group === 'ALL:beyond_book') || null;
        const testFolds = Array.isArray(s?.dataset?.test_dates) ? s.dataset.test_dates.length : 0;
        const obiArr = Array.isArray(s?.obi_direction) ? s.obi_direction : [];
        const obiQ1 = obiArr.find((o: any) => Number(o.quintile) === 1);
        const obiQ5 = obiArr.find((o: any) => Number(o.quintile) === 5);
        const computedObiSpread =
          s?.obi_q5_minus_q1_bps ??
          (obiQ1 && obiQ5 ? Number(obiQ5.mean_ret_bps) - Number(obiQ1.mean_ret_bps) : null);
        return {
          id,
          label,
          sessions,
          testFolds,
          hasSummary: Boolean(s && Object.keys(s).length > 0),
          hasFullValidation: Boolean(fullMetric && (s?.orders?.n ?? 0) > 0),
          nOrders: s?.orders?.n ?? 0,
          maeFullBps: fullMetric?.mae_bps ?? null,
          maeLadderBps: ladderMetric?.mae_bps ?? null,
          maeNaiveBps: naiveMetric?.mae_bps ?? null,
          deltaMaeBeyondBookBps: s?.bootstrap_full_vs_ladder_beyond_book?.delta_mae_bps ?? null,
          pi90BeyondBookCovPct: covBeyond?.coverage != null ? Number(covBeyond.coverage) * 100 : null,
          pi90BeyondBookWilsonHiPct: covBeyond?.wilson_hi != null ? Number(covBeyond.wilson_hi) * 100 : null,
          obiQ5MinusQ1Bps: computedObiSpread,
          lhsIcOverall: s?.lhs_ic_overall ?? null,
        };
      };

      const datasetsInfo = listAvailableDatasets();
      const synthInfo = datasetsInfo.find((d) => d.id === 'SYNTHETIC');
      const synthSummary = dataCache.getSummary(loadSettings('SYNTHETIC'));
      const syntheticBenchmark = extractBenchmarkRow(
        'SYNTHETIC',
        synthInfo?.label || 'SYNTHETIC (Kiểm chứng cơ chế)',
        Number(synthSummary?.dataset?.n_sessions ?? synthInfo?.sessions ?? 10),
        synthSummary,
      );

      const liveSummaries = datasetsInfo
        .filter((d) => d.id !== 'SYNTHETIC')
        .map((d) => {
          const liveSettings = loadSettings(d.id);
          const s = dataCache.getSummary(liveSettings);
          return extractBenchmarkRow(d.id, d.label, d.sessions, s);
        });

      res.json({
        fullPreds,
        resilience: resRows,
        failureCases,
        calibrationCurve,
        calibrationCurveAll,
        liveBenchmark: {
          hasLiveSessions: liveSummaries.some((x) => x.sessions > 0),
          synthetic: syntheticBenchmark,
          providers: liveSummaries,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.get('/api/docs/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!ALLOWED_DOCS.has(filename)) {
      return res.status(404).json({ error: 'Document not found' });
    }
    const p = path.join(REPO_ROOT, 'docs', filename);
    if (!fs.existsSync(p)) {
      return res.status(404).json({ error: `Thiếu docs/${filename}.` });
    }
    const markdown = fs.readFileSync(p, 'utf-8');
    const html = marked.parse(markdown, { async: false }) as string;
    res.json({ filename, markdown, html });
  });

  // --- Server-Authoritative Real-Time Surveillance Engine (SSE + Control + Live Estimate) ---
  app.get('/api/realtime/state', (_req, res) => {
    res.json(realtimeEngine.getSnapshot());
  });

  app.get('/api/realtime/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent('snapshot', realtimeEngine.getSnapshot());

    const unsubscribe = realtimeEngine.subscribe((delta) => {
      writeEvent('tick_batch', delta);
    });

    const onLiveSync = (payload: LiveSyncBroadcastPayload) => {
      writeEvent('live_sync', payload);
    };
    liveSyncListeners.add(onLiveSync);

    const heartbeat = setInterval(() => {
      writeEvent('heartbeat', { ts: Date.now(), seq: realtimeEngine.getSnapshot().seq });
    }, 15_000);
    heartbeat.unref?.();

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      liveSyncListeners.delete(onLiveSync);
      if (!res.writableEnded) res.end();
    });
  });

  app.post('/api/realtime/control', async (req, res) => {
    try {
      const { action, speed } = req.body as { action?: string; speed?: number };
      const allowedActions = new Set(['pause', 'resume', 'set_speed', 'probe_live', 'reset']);
      if (!action || !allowedActions.has(action)) {
        return res.status(400).json({ error: 'Hành động điều khiển không hợp lệ.' });
      }
      if (action === 'pause') {
        realtimeEngine.pause();
      } else if (action === 'resume') {
        realtimeEngine.resume();
      } else if (action === 'reset') {
        realtimeEngine.reset();
      } else if (action === 'set_speed') {
        if (speed !== 1 && speed !== 5 && speed !== 20) {
          return res.status(400).json({ error: 'Tốc độ stream phải là 1, 5 hoặc 20.' });
        }
        realtimeEngine.setSpeed(speed as RealtimeSpeed);
      } else if (action === 'probe_live') {
        await realtimeEngine.probeLiveProviders();
      }
      const snap = realtimeEngine.getSnapshot();
      res.json({
        ok: true,
        running: snap.running,
        speed: snap.speed,
        sourceMode: snap.sourceMode,
        apiConnected: snap.apiConnected,
        apiNote: snap.apiNote,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.post('/api/execution/estimate-live', (req, res) => {
    try {
      const {
        dataset,
        symbol,
        side,
        notional,
        feeRate,
        participationRate,
        replenishmentRate,
        riskAversion,
        sliceCounts,
      } = req.body as {
        dataset?: string;
        symbol: string;
        side: 1 | -1;
        notional: number;
        feeRate?: number;
        participationRate?: number;
        replenishmentRate?: number;
        riskAversion?: number;
        sliceCounts?: number[];
      };

      const settings = loadSettings(dataset);
      const tick = realtimeEngine.getLatestTick(String(symbol || ''));
      if (!tick || tick.mid === null || !Number.isFinite(tick.mid) || tick.mid <= 0) {
        return res.status(400).json({
          error: 'Luồng live hiện chưa có sổ lệnh 3 mức hợp lệ cho mã này (có thể đang ATO/ATC hoặc NO_BOOK).',
        });
      }

      const effectiveFeeRate =
        typeof feeRate === 'number' && Number.isFinite(feeRate)
          ? Math.max(0.0005, Math.min(0.01, feeRate))
          : settings.execution.fee_rate;
      const effectiveRho =
        typeof participationRate === 'number' && Number.isFinite(participationRate)
          ? Math.max(0.01, Math.min(0.5, participationRate))
          : settings.execution.participation_rate;
      const effectiveReplenishment =
        typeof replenishmentRate === 'number' && Number.isFinite(replenishmentRate)
          ? Math.max(0.1, Math.min(1.0, replenishmentRate))
          : 0.75;
      const effectiveRiskAversion =
        typeof riskAversion === 'number' && Number.isFinite(riskAversion)
          ? Math.max(0, Math.min(3.0, riskAversion))
          : 0.45;
      const effectiveSliceCounts =
        Array.isArray(sliceCounts) && sliceCounts.length > 0
          ? sliceCounts.map((v) => Math.max(1, Math.min(24, Math.round(Number(v)))))
          : [1, 2, 4, 8, 12];

      const mid = tick.mid;
      const qty = Math.max(Math.round(Number(notional || 500e6) / mid / 100) * 100, 100);
      const orderBook = buildOrderBookFromSnap(tick as any);
      if (!orderBook) {
        return res.status(400).json({ error: 'Không dựng được sổ lệnh 3 mức live hợp lệ.' });
      }

      const prices =
        side === 1
          ? [tick.ask1, tick.ask2, tick.ask3]
          : [tick.bid1, tick.bid2, tick.bid3];
      const vols =
        side === 1
          ? [tick.askvol1, tick.askvol2, tick.askvol3]
          : [tick.bidvol1, tick.bidvol2, tick.bidvol3];

      const lad = ladderWalk(side, qty, prices, vols, mid);
      const hs_bps = tick.spread_bps != null && Number.isFinite(tick.spread_bps) ? tick.spread_bps / 2 : 0;
      const obi_now = tick.obi != null && Number.isFinite(tick.obi) ? tick.obi : 0;
      const costs = tradingCostsBps(qty * mid, side, effectiveFeeRate, settings.execution.sell_tax_rate);
      const ladderPayload = {
        ...lad,
        prices,
        vols,
        fills: lad.fills.map((f) => ({
          ...f,
          cost_bps: ((side * (f.price - mid)) / mid) * 10_000,
        })),
      };
      const foreignRoomCheck = checkForeignRoomFeasibility({
        side,
        orderQtyShares: qty,
        fRemainShares: tick.f_remain ?? null,
        fRoomShares: tick.f_room ?? null,
      });
      const costCurve = buildCostCurve({
        mid,
        side,
        prices,
        vols,
        hs_bps,
        obi_now,
        v_rate: null,
        sigma: null,
        kappa: 0,
        y_risk: 1.0,
        settings,
        hasFoldModel: false,
        rhoOverride: effectiveRho,
      });
      const slicingComparison = buildOrderSlicingComparison({
        mid,
        side,
        qty,
        prices,
        vols,
        hs_bps,
        obi_now,
        v_rate: null,
        sigma: null,
        kappa: 0,
        y_risk: 1.0,
        settings,
        hasFoldModel: false,
        sliceCounts: effectiveSliceCounts,
        feeRateOverride: effectiveFeeRate,
        participationRateOverride: effectiveRho,
        replenishmentRate: effectiveReplenishment,
        riskAversion: effectiveRiskAversion,
      });

      res.json({
        liveSource: true,
        liveTs: tick.ts,
        liveTsMs: tick.ts_ms,
        hasFoldModel: false,
        foldNote: 'Chế độ Sổ lệnh Live Streaming: tính toán tất định tức thời trên DOM 3 mức vừa nhận qua SSE.',
        mid,
        qty,
        side,
        effectiveFeeRate,
        effectiveRho,
        orderBook,
        costs,
        foreignRoomCheck,
        ladder: ladderPayload,
        costCurve,
        slicingComparison,
        twapReplay: null,
        full: null,
        waterfallParts: null,
        benchmarks: [],
        transparency: {
          mode: 'LIVE_STREAMING_DOM',
          ts_vn: formatVnTimestamp(tick.ts),
          mid_arrival_vnd: mid,
          half_spread_bps: hs_bps,
          OBI_now: obi_now,
          effective_fee_rate: effectiveFeeRate,
          participation_rho: effectiveRho,
        },
        nOos: 0,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Internal server error' });
    }
  });

  app.use('/api/news', createNewsRouter());
  startNewsScheduler();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const [, vite] = await Promise.all([
      realtimeStartPromise,
      createViteServer({
        server: { middlewareMode: true, hmr: false },
        appType: 'spa',
      }),
    ]);
    app.use(vite.middlewares);
  } else {
    await realtimeStartPromise;
    const distDir = path.join(REPO_ROOT, 'dist');
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        return res.sendFile(path.join(distDir, 'index.html'));
      }
      return next();
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`NeoScope server listening on http://${HOST}:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start NeoScope server:', err);
  process.exit(1);
});
