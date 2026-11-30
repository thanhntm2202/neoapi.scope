import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FeedHealth, NewsCategory, NewsItem, NewsSource } from '../../server/news/types';

export type NewsCategoryFilter = 'all' | NewsCategory;
export type NewsSentimentFilter = 'all' | 'pos' | 'neg' | 'neu';

export interface NewsFilters {
  categories: NewsCategory[];
  sentiment: NewsSentimentFilter;
  source: string;
  q: string;
  sort: 'new' | 'old';
}

export interface NewsPayload {
  items: NewsItem[];
  total: number;
  matched: number;
  counts?: {
    all: number;
    macro: number;
    corp: number;
    market: number;
  };
  fetchedAt: number;
  ageMs: number;
  stale: boolean;
  refreshing: boolean;
  health: FeedHealth[];
  sources: NewsSource[];
}

const EMPTY: NewsPayload = {
  items: [],
  total: 0,
  matched: 0,
  fetchedAt: 0,
  ageMs: 0,
  stale: true,
  refreshing: false,
  health: [],
  sources: [],
};

const ALL_CATEGORIES: NewsCategory[] = ['macro', 'corp', 'market'];

export interface UseNewsOptions {
  endpoint?: string;
  limit?: number;
  /** Bật luồng SSE realtime tự động từ máy chủ (mặc định true). */
  realtime?: boolean;
}

export function useNews(options: UseNewsOptions = {}) {
  const endpoint = options.endpoint ?? '/api/news';
  const limit = options.limit ?? 300;
  const realtime = options.realtime ?? true;

  const [filters, setFilters] = useState<NewsFilters>({
    categories: [],
    sentiment: 'all',
    source: 'all',
    q: '',
    sort: 'new',
  });
  const [data, setData] = useState<NewsPayload>(EMPTY);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [liveConnected, setLiveConnected] = useState<boolean>(false);
  const [lastLiveAt, setLastLiveAt] = useState<number>(0);
  const [lastNewCount, setLastNewCount] = useState<number>(0);
  const [error, setError] = useState<string>('');

  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const backoffRef = useRef<number>(1200);
  const hasLoadedOnceRef = useRef<boolean>(false);

  const serverQueryString = useMemo(() => {
    const params = new URLSearchParams();
    params.set(
      'category',
      filters.categories.length > 0 ? filters.categories.join(',') : 'all',
    );
    params.set('sentiment', filters.sentiment);
    params.set('source', filters.source);
    params.set('sort', filters.sort);
    params.set('limit', String(limit));
    if (filters.q.trim()) params.set('q', filters.q.trim());
    return params.toString();
  }, [filters.categories, filters.sentiment, filters.source, filters.sort, filters.q, limit]);

  const load = useCallback(
    async (mode: 'get' | 'refresh' = 'get', silent = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      if (!silent && !hasLoadedOnceRef.current) setLoading(true);
      else setSyncing(true);

      try {
        const url =
          mode === 'refresh'
            ? `${endpoint}/refresh?${serverQueryString}`
            : `${endpoint}?${serverQueryString}`;
        const response = await fetch(url, {
          method: mode === 'refresh' ? 'POST' : 'GET',
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`Máy chủ trả HTTP ${response.status}`);
        const payload = (await response.json()) as NewsPayload;
        hasLoadedOnceRef.current = true;
        setData(payload);
        setError('');
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setSyncing(false);
        }
      }
    },
    [endpoint, serverQueryString],
  );

  const loadRef = useRef(load);
  loadRef.current = load;

  // Initial + filter-driven sync (debounced when typing search so current view stays instant)
  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    const delay = hasLoadedOnceRef.current && filters.q.trim() ? 220 : 40;
    debounceRef.current = window.setTimeout(() => void load('get', hasLoadedOnceRef.current), delay);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [load, filters.q]);

  // Persistent real-time SSE stream from /api/news/stream
  useEffect(() => {
    if (!realtime || typeof EventSource === 'undefined') {
      setLiveConnected(false);
      return;
    }

    let disposed = false;

    const connect = () => {
      if (disposed) return;
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }

      const es = new EventSource(`${endpoint}/stream`);
      esRef.current = es;

      es.addEventListener('news_snapshot', (ev: MessageEvent) => {
        if (disposed) return;
        backoffRef.current = 1200;
        setLiveConnected(true);
        try {
          const parsed = JSON.parse(ev.data) as { fetchedAt?: number };
          if (parsed.fetchedAt) setLastLiveAt(parsed.fetchedAt);
        } catch {
          // ignore malformed payload
        }
      });

      es.addEventListener('news_update', (ev: MessageEvent) => {
        if (disposed) return;
        backoffRef.current = 1200;
        setLiveConnected(true);
        try {
          const parsed = JSON.parse(ev.data) as { fetchedAt?: number; newCount?: number };
          if (parsed.fetchedAt) setLastLiveAt(parsed.fetchedAt);
          if (typeof parsed.newCount === 'number') setLastNewCount(parsed.newCount);
        } catch {
          // ignore malformed payload
        }
        void loadRef.current('get', true);
      });

      es.addEventListener('heartbeat', () => {
        if (!disposed) setLiveConnected(true);
      });

      es.onerror = () => {
        if (disposed) return;
        es.close();
        if (esRef.current === es) esRef.current = null;
        setLiveConnected(false);
        const delay = backoffRef.current;
        backoffRef.current = Math.min(10_000, Math.round(backoffRef.current * 1.6));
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
  }, [endpoint, realtime]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const patch = useCallback((next: Partial<NewsFilters>) => {
    setFilters((prev) => ({ ...prev, ...next }));
  }, []);

  const toggleCategory = useCallback((cat: NewsCategoryFilter) => {
    setFilters((prev) => {
      if (cat === 'all') {
        return { ...prev, categories: [] };
      }
      const exists = prev.categories.includes(cat);
      const next = exists
        ? prev.categories.filter((c) => c !== cat)
        : [...prev.categories, cat];
      if (next.length === 0 || next.length >= ALL_CATEGORIES.length) {
        return { ...prev, categories: [] };
      }
      return { ...prev, categories: next };
    });
  }, []);

  const counts = useMemo(() => {
    if (data.counts) return data.counts;
    const base = { all: data.total, macro: 0, corp: 0, market: 0 };
    for (const item of data.items) base[item.category] += 1;
    return base;
  }, [data]);

  return {
    data,
    filters,
    patch,
    toggleCategory,
    loading,
    syncing,
    liveConnected,
    lastLiveAt,
    lastNewCount,
    error,
    counts,
    reload: load,
  };
}
