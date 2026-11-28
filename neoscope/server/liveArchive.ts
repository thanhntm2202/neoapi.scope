import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import type { RawStreamRecord } from './rawReplay.ts';

export interface LiveIndexRow {
  ts: string;
  ts_ms: number;
  session_date: string;
  index_code: string;
  index_value: number | null;
  change: number | null;
  change_pct: number | null;
  advances: number | null;
  declines: number | null;
  no_change: number | null;
  ceilings: number | null;
  floors: number | null;
  total_vol: number | null;
  total_val: number | null;
}

export interface LiveSessionPersistPayload {
  provider: 'SSI' | 'NEO';
  sessionDate: string;
  configHash: string;
  rawStockRecords?: RawStreamRecord[];
  rawIndexRecords?: RawStreamRecord[];
  snapshots: Record<string, any>[];
  bars: Record<string, any>[];
  barsLhs: Record<string, any>[];
  indices: LiveIndexRow[];
  alerts: Record<string, any>[];
  quality: Record<string, any>[];
  qualityMeta: Record<string, any>[];
}

function atomicWriteFile(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

export function writeJsonGz(filePath: string, payload: unknown): void {
  const json = JSON.stringify(payload);
  const gz = zlib.gzipSync(Buffer.from(json, 'utf-8'));
  atomicWriteFile(filePath, gz);
}

export function readJsonGz<T = unknown>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath);
    const unzipped = zlib.gunzipSync(raw).toString('utf-8');
    return JSON.parse(unzipped) as T;
  } catch {
    return null;
  }
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function appendJsonlGz(
  filePath: string,
  metaHeader: Record<string, any>,
  records: RawStreamRecord[],
): void {
  if (!records.length) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const exists = fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
  const lines: string[] = [];
  if (!exists) {
    lines.push(JSON.stringify({ _meta: true, ...metaHeader }));
  }
  for (const r of records) {
    lines.push(JSON.stringify(r));
  }
  const chunk = zlib.gzipSync(Buffer.from(lines.join('\n') + '\n', 'utf-8'));
  fs.appendFileSync(filePath, chunk);
}

async function countJsonlGzDataRecords(filePath: string): Promise<number> {
  if (!fs.existsSync(filePath)) return 0;
  let count = 0;
  const stream = fs.createReadStream(filePath).pipe(zlib.createGunzip());
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && !obj._meta) count += 1;
    } catch {
      // skip malformed trailing line
    }
  }
  return count;
}

function mergeBySessionDate(
  existing: Record<string, any>[],
  incoming: Record<string, any>[],
  sessionDate: string,
): Record<string, any>[] {
  const kept = existing.filter((r) => String(r?.session_date || '') !== sessionDate);
  return [...kept, ...incoming];
}

export function liveSessionDirName(provider: 'SSI' | 'NEO', sessionDate: string): string {
  return `LIVE_${provider}_${sessionDate}`;
}

function extractSessionDate(dirName: string): string {
  const parts = dirName.split('_');
  if (parts.length >= 3 && parts[0] === 'LIVE' && (parts[1] === 'SSI' || parts[1] === 'NEO')) {
    return parts[2];
  }
  return dirName;
}

export async function flushLiveSessionArchive(
  dataDir: string,
  payload: LiveSessionPersistPayload,
): Promise<{
  sessionDirName: string;
  rawDir: string;
  curatedDir: string;
  resultsDir: string;
}> {
  const dirName = liveSessionDirName(payload.provider, payload.sessionDate);
  const rawDir = path.join(dataDir, 'raw', dirName);
  const curatedDir = path.join(dataDir, 'curated', dirName);
  const resultsDir = path.join(dataDir, 'results', payload.provider);

  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(curatedDir, { recursive: true });
  fs.mkdirSync(resultsDir, { recursive: true });

  const metaHeader = {
    mode: 'LIVE',
    provider: payload.provider === 'SSI' ? 'SSI FastConnect API v3' : 'VPBankS NEO API',
    synthetic: false,
    session_date: payload.sessionDate,
    config_hash: payload.configHash,
    created_at: new Date().toISOString(),
  };

  if (payload.rawStockRecords && payload.rawStockRecords.length > 0) {
    appendJsonlGz(path.join(rawDir, 'stockInfo.jsonl.gz'), metaHeader, payload.rawStockRecords);
  }
  if (payload.rawIndexRecords && payload.rawIndexRecords.length > 0) {
    appendJsonlGz(path.join(rawDir, 'marketInfo.jsonl.gz'), metaHeader, payload.rawIndexRecords);
  }

  const stockGz = path.join(rawDir, 'stockInfo.jsonl.gz');
  const marketGz = path.join(rawDir, 'marketInfo.jsonl.gz');
  const counts: Record<string, number> = {};
  const sha256: Record<string, string> = {};
  if (fs.existsSync(stockGz)) {
    counts.stockInfo = await countJsonlGzDataRecords(stockGz);
    sha256['stockInfo.jsonl.gz'] = sha256File(stockGz);
  }
  if (fs.existsSync(marketGz)) {
    counts.marketInfo = await countJsonlGzDataRecords(marketGz);
    sha256['marketInfo.jsonl.gz'] = sha256File(marketGz);
  }
  const totalMessages = Object.values(counts).reduce((a, b) => a + b, 0);

  const manifest = {
    mode: 'LIVE',
    provider: metaHeader.provider,
    synthetic: false,
    session_date: payload.sessionDate,
    config_hash: payload.configHash,
    counts,
    total_messages: totalMessages,
    updated_at: new Date().toISOString(),
    sha256,
  };
  atomicWriteFile(path.join(rawDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  // Write curated session datasets (JSON.gz readable natively by store.ts DataCache)
  writeJsonGz(path.join(curatedDir, 'snapshots.json.gz'), payload.snapshots);
  writeJsonGz(path.join(curatedDir, 'bars.json.gz'), payload.bars);
  writeJsonGz(path.join(curatedDir, 'indices.json.gz'), payload.indices);
  writeJsonGz(path.join(curatedDir, 'quality.json.gz'), payload.quality);
  writeJsonGz(path.join(curatedDir, 'quality_meta.json.gz'), payload.qualityMeta);

  // Merge multi-day results in data/results/<PROVIDER>/ without wiping pre-existing richer curated bars_lhs/alerts
  const prevBarsLhs = readJsonGz<Record<string, any>[]>(path.join(resultsDir, 'bars_lhs.json.gz')) || [];
  const existingDayBarsCount = prevBarsLhs.filter((r) => String(r?.session_date || '') === payload.sessionDate).length;
  const shouldReplaceBars =
    existingDayBarsCount === 0 || (payload.barsLhs.length > 0 && payload.barsLhs.length >= existingDayBarsCount * 0.5);
  const nextBarsLhs = shouldReplaceBars
    ? mergeBySessionDate(prevBarsLhs, payload.barsLhs, payload.sessionDate)
    : prevBarsLhs;
  writeJsonGz(path.join(resultsDir, 'bars_lhs.json.gz'), nextBarsLhs);

  const prevAlerts = readJsonGz<Record<string, any>[]>(path.join(resultsDir, 'alerts.json.gz')) || [];
  const existingDayAlertsCount = prevAlerts.filter((r) => String(r?.session_date || '') === payload.sessionDate).length;
  const shouldReplaceAlerts =
    existingDayAlertsCount === 0 || (payload.alerts.length > 0 && existingDayAlertsCount < 50);
  const nextAlerts = shouldReplaceAlerts
    ? mergeBySessionDate(prevAlerts, payload.alerts, payload.sessionDate)
    : prevAlerts;
  writeJsonGz(path.join(resultsDir, 'alerts.json.gz'), nextAlerts);

  const curatedBase = path.join(dataDir, 'curated');
  const prefix = `LIVE_${payload.provider}_`;
  const sessionDates = fs.existsSync(curatedBase)
    ? Array.from(
        new Set(
          fs
            .readdirSync(curatedBase, { withFileTypes: true })
            .filter((d) => d.isDirectory() && d.name.startsWith(prefix))
            .map((d) => extractSessionDate(d.name)),
        ),
      ).sort()
    : [payload.sessionDate];

  const symbols = Array.from(
    new Set(payload.snapshots.map((s) => String(s.symbol || '')).filter(Boolean)),
  ).sort();

  const summaryPath = path.join(resultsDir, 'summary.json');
  let prevSummary: Record<string, any> = {};
  if (fs.existsSync(summaryPath)) {
    try {
      prevSummary = JSON.parse(fs.readFileSync(summaryPath, 'utf-8'));
    } catch {
      prevSummary = {};
    }
  }
  const prevSessions = Array.isArray(prevSummary.dataset?.sessions) ? prevSummary.dataset.sessions : [];
  const hasNamedFolders = prevSessions.some((s: unknown) => typeof s === 'string' && s.startsWith('LIVE_'));
  const nextSummary = {
    ...prevSummary,
    mode: 'LIVE',
    provider: payload.provider,
    config_hash: payload.configHash,
    updated_at: new Date().toISOString(),
    dataset: {
      ...(prevSummary.dataset || {}),
      dates: sessionDates,
      sessions: hasNamedFolders ? prevSessions : sessionDates,
      symbols: symbols.length ? symbols : prevSummary.dataset?.symbols || [],
      n_sessions: sessionDates.length,
    },
  };
  atomicWriteFile(summaryPath, JSON.stringify(nextSummary, null, 2));

  return { sessionDirName: dirName, rawDir, curatedDir, resultsDir };
}
