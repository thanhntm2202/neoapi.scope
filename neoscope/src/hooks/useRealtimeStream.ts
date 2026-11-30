import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  RealtimeAlertItem,
  RealtimeBarLhsRow,
  RealtimeDeltaPayload,
  RealtimeKpis,
  RealtimeSnapshotPayload,
  RealtimeSourceMode,
  RealtimeSpeed,
  RealtimeTickRow,
  RealtimeTrapEvent,
  RealtimeWatchlistRow,
} from '../../server/realtimeEngine';
import type { RawReplayFrame } from '../../server/rawReplay';
import type { LiveIndexRow } from '../../server/liveArchive';
import type { SymbolSignal } from '../lib/symbolFilter';
import type { SseLiveSyncEventPayload } from '../lib/liveAutoSync';

export interface ClientRealtimeState {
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

const MAX_CLIENT_TICKS = 180;
const MAX_CLIENT_BARS = 2200;

export function useRealtimeStream(enabled = true) {
  const [state, setState] = useState<ClientRealtimeState | null>(null);
  const [connected, setConnected] = useState<boolean>(false);
  const [connecting, setConnecting] = useState<boolean>(enabled);
  const [error, setError] = useState<string>('');
  const [controlBusy, setControlBusy] = useState<boolean>(false);
  const [lastLiveSyncEvent, setLastLiveSyncEvent] = useState<SseLiveSyncEventPayload | null>(null);

  const esRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const backoffRef = useRef<number>(1200);
  const lastSeqRef = useRef<number>(-1);

  useEffect(() => {
    if (!enabled) {
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      setConnected(false);
      setConnecting(false);
      return;
    }

    let disposed = false;

    const connect = () => {
      if (disposed) return;
      setConnecting(true);
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }

      const es = new EventSource('/api/realtime/stream');
      esRef.current = es;

      es.addEventListener('snapshot', (ev: MessageEvent) => {
        if (disposed) return;
        try {
          const snap = JSON.parse(ev.data) as RealtimeSnapshotPayload;
          lastSeqRef.current = snap.seq;
          backoffRef.current = 1200;
          setConnected(true);
          setConnecting(false);
          setError('');
          setState({ ...snap, indices: snap.indices || [] });
        } catch {
          // ignore malformed event
        }
      });

      es.addEventListener('tick_batch', (ev: MessageEvent) => {
        if (disposed) return;
        try {
          const delta = JSON.parse(ev.data) as RealtimeDeltaPayload;
          // Ignore stale/out-of-order seq unless reset lowered seq
          if (delta.seq === lastSeqRef.current && delta.newTicks.length === 0) {
            // Still update control flags (pause/resume/speed/probe)
          } else if (delta.seq < lastSeqRef.current && delta.seq > 1) {
            return;
          }
          lastSeqRef.current = delta.seq;
          setConnected(true);
          setConnecting(false);
          setError('');

          setState((prev) => {
            if (!prev) return null;

            let nextTicksBySymbol = prev.ticksBySymbol;
            if (delta.newTicks.length > 0) {
              nextTicksBySymbol = { ...prev.ticksBySymbol };
              const grouped = new Map<string, RealtimeTickRow[]>();
              for (const t of delta.newTicks) {
                const list = grouped.get(t.symbol) || [];
                list.push(t);
                grouped.set(t.symbol, list);
              }
              for (const [sym, additions] of grouped.entries()) {
                const existing = nextTicksBySymbol[sym] || [];
                const merged = existing.concat(additions);
                nextTicksBySymbol[sym] =
                  merged.length > MAX_CLIENT_TICKS
                    ? merged.slice(merged.length - MAX_CLIENT_TICKS)
                    : merged;
              }
            }

            let nextBars = prev.barsLhs;
            if (delta.latestBars.length > 0) {
              const barMap = new Map<string, RealtimeBarLhsRow>();
              for (const b of prev.barsLhs) {
                barMap.set(`${b.symbol}|${b.bar_ts_ms}`, b);
              }
              for (const b of delta.latestBars) {
                barMap.set(`${b.symbol}|${b.bar_ts_ms}`, b);
              }
              nextBars = Array.from(barMap.values()).sort((a, b) => a.bar_ts_ms - b.bar_ts_ms);
              if (nextBars.length > MAX_CLIENT_BARS) {
                nextBars = nextBars.slice(nextBars.length - MAX_CLIENT_BARS);
              }
            }

            let nextAlerts = prev.recentAlerts;
            if (delta.newAlerts.length > 0) {
              const seen = new Set(prev.recentAlerts.map((a) => a.id));
              const fresh = delta.newAlerts.filter((a) => !seen.has(a.id));
              if (fresh.length) {
                nextAlerts = [...fresh, ...prev.recentAlerts].slice(0, 60);
              }
            }

            let nextTraps = prev.recentTraps;
            if (delta.newTraps.length > 0) {
              nextTraps = [...delta.newTraps, ...prev.recentTraps].slice(0, 25);
            }

            return {
              seq: delta.seq,
              running: delta.running,
              speed: delta.speed,
              sourceMode: delta.sourceMode,
              provider: delta.provider,
              sessionDate: delta.sessionDate,
              serverTimeVn: delta.serverTimeVn,
              latestEventTsVn: delta.latestEventTsVn,
              tickRateMsgPerSec: delta.tickRateMsgPerSec,
              apiConnected: delta.apiConnected,
              apiNote: delta.apiNote,
              cycleCount: delta.cycleCount,
              stats: delta.stats,
              kpis: delta.kpis,
              watchlist: delta.watchlist,
              barsLhs: nextBars,
              indices: delta.indices ?? prev.indices ?? [],
              symbolSignals: delta.symbolSignals,
              recentAlerts: nextAlerts,
              recentTraps: nextTraps,
              latestFrame: delta.latestFrame,
              ticksBySymbol: nextTicksBySymbol,
              latestTickBySymbol: delta.latestTickBySymbol,
            };
          });
        } catch {
          // ignore malformed delta
        }
      });

      es.addEventListener('live_sync', (ev: MessageEvent) => {
        if (disposed) return;
        try {
          const parsed = JSON.parse(ev.data) as SseLiveSyncEventPayload;
          setLastLiveSyncEvent(parsed);
        } catch {
          // ignore malformed live_sync event
        }
      });

      es.addEventListener('heartbeat', () => {
        if (!disposed) {
          setConnected(true);
          setConnecting(false);
        }
      });

      es.onerror = () => {
        if (disposed) return;
        es.close();
        if (esRef.current === es) esRef.current = null;
        setConnected(false);
        setConnecting(true);
        setError('Mất kết nối tạm thời với luồng SSE — đang tự động kết nối lại…');

        const delay = backoffRef.current;
        backoffRef.current = Math.min(8000, Math.round(backoffRef.current * 1.6));
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
        }
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, [enabled]);

  const sendControl = useCallback(
    async (
      action: 'pause' | 'resume' | 'set_speed' | 'probe_live' | 'use_raw_stream' | 'reset',
      speed?: RealtimeSpeed,
    ) => {
      setControlBusy(true);
      try {
        const res = await fetch('/api/realtime/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, speed }),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          setError(d.error || 'Không thể điều khiển luồng realtime.');
          return;
        }
        if (action === 'reset' || action === 'use_raw_stream' || action === 'probe_live') {
          const snapRes = await fetch('/api/realtime/state');
          if (snapRes.ok) {
            const snap = (await snapRes.json()) as RealtimeSnapshotPayload;
            lastSeqRef.current = snap.seq;
            setState({ ...snap, indices: snap.indices || [] });
          }
        }
      } catch {
        setError('Lỗi mạng khi gửi lệnh điều khiển luồng realtime.');
      } finally {
        setControlBusy(false);
      }
    },
    [],
  );

  return {
    realtime: state,
    connected,
    connecting,
    error,
    controlBusy,
    lastLiveSyncEvent,
    sendControl,
  };
}
