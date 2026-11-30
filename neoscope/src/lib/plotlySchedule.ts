export interface PlotScheduleState {
  renderedSig: string | null;
  hasDomRendered: boolean;
  hasPendingTimer: boolean;
  lastPlotTimeMs: number;
  nowMs: number;
  minIntervalMs: number;
}

export type PlotScheduleDecision =
  | { action: 'skip' }
  | { action: 'coalesce' }
  | { action: 'raf' }
  | { action: 'delay'; delayMs: number };

/**
 * Pure scheduler for PlotlyChart:
 * - Never skips if the chart has not actually rendered its current signature to the DOM yet.
 * - Never cancels an already-pending timer when newer props arrive (coalesces into the pending flush).
 */
export function decidePlotSchedule(
  nextSig: string,
  state: PlotScheduleState,
): PlotScheduleDecision {
  if (state.renderedSig === nextSig && state.hasDomRendered) {
    return { action: 'skip' };
  }
  if (state.hasPendingTimer) {
    return { action: 'coalesce' };
  }
  const elapsed = state.nowMs - state.lastPlotTimeMs;
  if (state.lastPlotTimeMs === 0 || elapsed >= state.minIntervalMs) {
    return { action: 'raf' };
  }
  return {
    action: 'delay',
    delayMs: Math.max(40, state.minIntervalMs - elapsed),
  };
}
