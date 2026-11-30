import { EventEmitter } from 'node:events';
import { dedupe, toItems } from './classify';
import { parseFeed } from './rss';
import { getSources, isAllowedFeedUrl } from './sources';
import { emptyCache, readCache, writeCache } from './store';
import type { FeedHealth, FetchOptions, NewsCache, NewsItem, NewsSource } from './types';

export const newsEvents = new EventEmitter();
newsEvents.setMaxListeners(50);

const USER_AGENT = 'NeoScope/1.0 (+research; RSS reader)';

interface FeedResult {
  source: NewsSource;
  items: NewsItem[];
  health: FeedHealth;
  etag?: string;
  lastModified?: string;
}

async function fetchOnce(
  source: NewsSource,
  validators: { etag?: string; lastModified?: string },
  timeoutMs: number,
  force: boolean,
): Promise<FeedResult> {
  const startedAt = Date.now();
  if (!isAllowedFeedUrl(source.url)) {
    return {
      source,
      items: [],
      health: {
        sourceId: source.id,
        sourceName: source.name,
        ok: false,
        httpStatus: null,
        latencyMs: 0,
        itemCount: 0,
        lastAttemptAt: startedAt,
        lastSuccessAt: null,
        notModified: false,
        error: 'URL nguồn không hợp lệ hoặc bị chặn (SSRF guard)',
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
    'Accept-Language': 'vi,en;q=0.8',
  };
  if (!force && validators.etag) headers['If-None-Match'] = validators.etag;
  if (!force && validators.lastModified) headers['If-Modified-Since'] = validators.lastModified;

  try {
    const response = await fetch(source.url, { headers, signal: controller.signal, redirect: 'follow' });
    if (response.url && !isAllowedFeedUrl(response.url)) {
      throw new Error('Redirect tới địa chỉ bị chặn');
    }
    const latencyMs = Date.now() - startedAt;
    const etag = response.headers.get('etag') ?? undefined;
    const lastModified = response.headers.get('last-modified') ?? undefined;

    if (response.status === 304) {
      return {
        source,
        items: [],
        etag,
        lastModified,
        health: {
          sourceId: source.id,
          sourceName: source.name,
          ok: true,
          httpStatus: 304,
          latencyMs,
          itemCount: 0,
          lastAttemptAt: Date.now(),
          lastSuccessAt: Date.now(),
          notModified: true,
          error: null,
        },
      };
    }

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const xml = await response.text();
    const entries = parseFeed(xml, source);
    if (!entries.length) throw new Error('Feed không có item hợp lệ');
    const items = toItems(entries, source, Date.now());

    return {
      source,
      items,
      etag,
      lastModified,
      health: {
        sourceId: source.id,
        sourceName: source.name,
        ok: true,
        httpStatus: response.status,
        latencyMs,
        itemCount: items.length,
        lastAttemptAt: Date.now(),
        lastSuccessAt: Date.now(),
        notModified: false,
        error: null,
      },
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.name === 'AbortError'
          ? `Quá thời gian ${timeoutMs}ms`
          : error.message
        : String(error);
    return {
      source,
      items: [],
      health: {
        sourceId: source.id,
        sourceName: source.name,
        ok: false,
        httpStatus: null,
        latencyMs: Date.now() - startedAt,
        itemCount: 0,
        lastAttemptAt: Date.now(),
        lastSuccessAt: null,
        notModified: false,
        error: message,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFeed(
  source: NewsSource,
  validators: { etag?: string; lastModified?: string },
  opts: Required<Pick<FetchOptions, 'timeoutMs' | 'retries' | 'force'>>,
): Promise<FeedResult> {
  let result = await fetchOnce(source, validators, opts.timeoutMs, opts.force);
  let attempt = 0;
  while (!result.health.ok && attempt < opts.retries) {
    attempt += 1;
    await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    result = await fetchOnce(source, validators, opts.timeoutMs, opts.force);
  }
  return result;
}

async function pool<T, R>(input: T[], size: number, worker: (value: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(size, input.length)) }, async () => {
    while (cursor < input.length) {
      const index = cursor;
      cursor += 1;
      out[index] = await worker(input[index]);
    }
  });
  await Promise.all(runners);
  return out;
}

export interface FetchReport {
  cache: NewsCache;
  added: number;
  newCount: number;
  duplicatesRemoved: number;
  okSources: number;
  failedSources: number;
  durationMs: number;
}

let activeFetch: Promise<FetchReport> | null = null;

/** Kéo toàn bộ feed → chuẩn hoá → phân loại → khử lặp → ghi cache & phát sự kiện realtime. */
export async function fetchAllNews(options: FetchOptions = {}): Promise<FetchReport> {
  if (activeFetch) return activeFetch;

  activeFetch = (async (): Promise<FetchReport> => {
    const startedAt = Date.now();
    const sources = getSources();
    const previous = (await readCache()) ?? emptyCache();
    const previousIds = new Set(previous.items.map((item) => item.id));
    const timeoutMs = options.timeoutMs ?? 12_000;
    const retries = options.retries ?? 2;
    const concurrency = options.concurrency ?? 3;
    const perSourceCap = options.perSourceCap ?? 80;
    const totalCap = options.totalCap ?? 500;
    const maxAgeDays = options.maxAgeDays ?? 14;
    const force = options.force ?? false;

    const results = await pool(sources, concurrency, (source) =>
      fetchFeed(source, previous.validators[source.id] ?? {}, { timeoutMs, retries, force }),
    );

    const bySource: Record<string, NewsItem[]> = { ...previous.bySource };
    const validators = { ...previous.validators };
    const health: FeedHealth[] = [];
    const previousHealth = new Map(previous.health.map((h) => [h.sourceId, h]));

    for (const result of results) {
      const id = result.source.id;
      if (result.health.ok && !result.health.notModified) {
        bySource[id] = result.items.slice(0, perSourceCap);
      } else if (!bySource[id]) {
        bySource[id] = [];
      }
      if (result.etag || result.lastModified) {
        validators[id] = {
          ...(result.etag ? { etag: result.etag } : {}),
          ...(result.lastModified ? { lastModified: result.lastModified } : {}),
        };
      }
      const prior = previousHealth.get(id);
      health.push({
        ...result.health,
        itemCount: bySource[id]?.length ?? 0,
        lastSuccessAt: result.health.ok ? Date.now() : (prior?.lastSuccessAt ?? null),
      });
    }

    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    const merged: NewsItem[] = [];
    for (const source of sources) {
      for (const item of bySource[source.id] ?? []) {
        if (item.publishedAt >= cutoff) merged.push(item);
      }
    }

    const { items, removed } = dedupe(merged);
    const finalItems = items.slice(0, totalCap);
    const newCount = finalItems.filter((item) => !previousIds.has(item.id)).length;
    const okSources = health.filter((h) => h.ok).length;

    const cache: NewsCache = {
      version: 1,
      fetchedAt: okSources > 0 || previous.fetchedAt === 0 ? Date.now() : previous.fetchedAt,
      items: finalItems,
      health,
      bySource,
      validators,
    };
    await writeCache(cache);

    const report: FetchReport = {
      cache,
      added: finalItems.length,
      newCount,
      duplicatesRemoved: removed,
      okSources,
      failedSources: health.length - okSources,
      durationMs: Date.now() - startedAt,
    };
    newsEvents.emit('update', report);
    return report;
  })().finally(() => {
    activeFetch = null;
  });

  return activeFetch;
}
