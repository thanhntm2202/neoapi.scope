export interface LiveStatusLike {
  provider?: string;
  state?: string;
  messages?: number;
  queue_depth?: number;
  callback_errors?: number;
  source_mode?: string;
  api_connected?: boolean;
  ws_connected?: boolean;
  session_date?: string;
  updated_at?: string;
}

export interface ProviderStatusLike {
  readyForLiveRest?: boolean;
  neoBackupReady?: boolean;
}

export interface RealtimeConnectionLike {
  provider?: string;
  sourceMode?: string;
  apiConnected?: boolean;
  stats?: { rawCount?: number };
  sessionDate?: string;
  latestEventTsVn?: string;
}

export const OFFLINE_RECONNECT_BASE_DELAY_MS = 15_000;
export const OFFLINE_RECONNECT_MAX_DELAY_MS = 120_000;
export const MANUAL_REFRESH_RECONNECT_COOLDOWN_MS = 5_000;

/**
 * Computes exponential backoff delay (ms) after detecting `liveStatus === 'offline'`,
 * bounded between `baseDelayMs` and `maxDelayMs`.
 */
export function computeOfflineReconnectDelayMs(
  attemptCount: number,
  baseDelayMs = OFFLINE_RECONNECT_BASE_DELAY_MS,
  maxDelayMs = OFFLINE_RECONNECT_MAX_DELAY_MS,
): number {
  const safeAttempt = Math.max(0, Math.floor(Number.isFinite(attemptCount) ? attemptCount : 0));
  const scaled = baseDelayMs * 2 ** Math.min(safeAttempt, 6);
  return Math.min(maxDelayMs, Math.max(baseDelayMs, scaled));
}

/**
 * Determines whether the SSI/LIVE ingestion connection should be treated as offline.
 */
export function isLiveStatusOffline(params: {
  liveStatus?: LiveStatusLike | null;
  realtime?: RealtimeConnectionLike | null;
  providerStatus?: ProviderStatusLike | null;
}): boolean {
  const { liveStatus, realtime, providerStatus } = params;
  const stateNorm = String(liveStatus?.state || '')
    .trim()
    .toLowerCase();

  if (stateNorm === 'offline' || stateNorm === 'disconnected' || stateNorm === 'error') {
    return true;
  }

  if (providerStatus?.readyForLiveRest && realtime) {
    if (!realtime.apiConnected || realtime.sourceMode === 'AUTO_RAW_STREAM') {
      return true;
    }
  }

  return false;
}

/**
 * Guards automatic or manual SSI API re-activation against missing credentials,
 * concurrent in-flight probes, and excessive rate-limit retries.
 */
export function shouldAttemptSsiReconnect(params: {
  isOffline: boolean;
  providerStatus?: ProviderStatusLike | null;
  liveStatus?: LiveStatusLike | null;
  nowMs: number;
  lastAttemptMs: number;
  cooldownMs: number;
  inFlight: boolean;
}): boolean {
  const {
    isOffline,
    providerStatus,
    liveStatus,
    nowMs,
    lastAttemptMs,
    cooldownMs,
    inFlight,
  } = params;

  if (!isOffline || inFlight) return false;
  if (providerStatus && providerStatus.readyForLiveRest === false) {
    // Allow explicit offline liveStatus only if provider is not explicitly disabled without keys
    const isExplicitSsiOffline =
      String(liveStatus?.provider || '').toUpperCase() === 'SSI' &&
      String(liveStatus?.state || '').toLowerCase() === 'offline';
    if (!isExplicitSsiOffline) return false;
  }
  if (lastAttemptMs > 0 && nowMs - lastAttemptMs < cooldownMs) {
    return false;
  }
  return true;
}

/**
 * Keeps `liveStatus` in sync with SSE `realtime` telemetry when server-side
 * disk recorder status is absent or managed directly by RealtimeSurveillanceEngine.
 */
export function mergeLiveStatusWithRealtime(
  current: LiveStatusLike | null,
  realtime: RealtimeConnectionLike | null,
  providerStatus: ProviderStatusLike | null,
): LiveStatusLike | null {
  if (!realtime) return current;

  const isEngineManaged =
    !current ||
    current.source_mode !== undefined ||
    realtime.sourceMode === 'LIVE_SSI_API' ||
    realtime.sourceMode === 'LIVE_NEO_API';

  if (!isEngineManaged) {
    return current;
  }

  if (!providerStatus?.readyForLiveRest && !realtime.apiConnected) {
    return current;
  }

  const nextState = realtime.apiConnected
    ? current?.ws_connected
      ? 'connected'
      : 'polling'
    : 'offline';

  return {
    ...(current || {}),
    provider: realtime.apiConnected
      ? realtime.provider || current?.provider || 'SSI'
      : current?.provider || 'SSI',
    state: nextState,
    messages:
      typeof realtime.stats?.rawCount === 'number'
        ? realtime.stats.rawCount
        : current?.messages ?? 0,
    queue_depth: current?.queue_depth ?? 0,
    callback_errors: realtime.apiConnected ? 0 : current?.callback_errors ?? 0,
    source_mode: realtime.sourceMode || current?.source_mode,
    api_connected: Boolean(realtime.apiConnected),
    session_date: realtime.sessionDate || current?.session_date,
  };
}
