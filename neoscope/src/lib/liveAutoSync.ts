export interface LiveSyncReloadInput {
  flushedCount?: number | null;
  rebuilt?: boolean | null;
  previousAutoRunIso?: string | null;
  nextAutoRunIso?: string | null;
}

export interface SseLiveSyncEventPayload {
  tsMs: number;
  trigger: string;
  flushedCount: number;
  rebuilt: boolean;
  autoStatus?: {
    running?: boolean;
    lastRunAtIso?: string | null;
    lastRunAtVn?: string | null;
    lastStatus?: string | null;
    sessionsIncluded?: number;
    maeFullBps?: number | null;
  } | null;
}

/**
 * Pure decision helper determining whether `/api/bootstrap` should reload after
 * a Node.js LIVE-SYNC cycle or `live_sync` SSE push, avoiding redundant reloads
 * when `lastStatus === 'completed'` was already loaded on startup.
 */
export function shouldReloadBootstrapAfterLiveSync(input: LiveSyncReloadInput): boolean {
  const flushed = Number(input.flushedCount ?? 0);
  if (Number.isFinite(flushed) && flushed > 0) {
    return true;
  }
  if (input.rebuilt === true) {
    return true;
  }
  const prevIso = input.previousAutoRunIso ? String(input.previousAutoRunIso).trim() : '';
  const nextIso = input.nextAutoRunIso ? String(input.nextAutoRunIso).trim() : '';
  if (nextIso && nextIso !== prevIso) {
    const prevMs = prevIso ? Date.parse(prevIso) : 0;
    const nextMs = Date.parse(nextIso);
    if (!prevIso || (Number.isFinite(nextMs) && Number.isFinite(prevMs) && nextMs > prevMs)) {
      return true;
    }
  }
  return false;
}

export function shouldApplySseLiveSyncEvent(params: {
  autoRefresh: boolean;
  mode?: string | null;
  event: SseLiveSyncEventPayload | null;
  lastAppliedEventTsMs: number;
  previousAutoRunIso?: string | null;
}): boolean {
  const { autoRefresh, mode, event, lastAppliedEventTsMs, previousAutoRunIso } = params;
  if (!autoRefresh || mode !== 'LIVE' || !event) return false;
  if (event.tsMs <= lastAppliedEventTsMs) return false;
  return shouldReloadBootstrapAfterLiveSync({
    flushedCount: event.flushedCount,
    rebuilt: event.rebuilt,
    previousAutoRunIso,
    nextAutoRunIso: event.autoStatus?.lastRunAtIso ?? null,
  });
}
