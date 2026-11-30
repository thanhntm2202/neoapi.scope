import { Router, type Request, type Response } from 'express';
import { fetchAllNews, newsEvents, type FetchReport } from './fetcher';
import { getSources } from './sources';
import { emptyCache, isStale, readCache, ttlMs } from './store';
import type { NewsCache, NewsCategory, NewsQuery, NewsResponse, NewsSentiment } from './types';

function queryString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return fallback;
}

function queryInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(queryString(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normalizeSearch(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export function parseQuery(req: Request): NewsQuery {
  const categoryRaw = queryString(req.query.category ?? req.query.cat, 'all');
  const sentimentRaw = queryString(req.query.sentiment, 'all');
  const validCats: NewsCategory[] = ['macro', 'corp', 'market'];
  const parsedCats = categoryRaw
    .split(',')
    .map((part) => part.trim())
    .filter((part): part is NewsCategory => validCats.includes(part as NewsCategory));
  const uniqueCats = Array.from(new Set(parsedCats));
  const category: NewsCategory | 'all' =
    uniqueCats.length === 1 ? uniqueCats[0] : 'all';
  const sentiments: Array<NewsSentiment | 'all'> = ['all', 'pos', 'neg', 'neu'];
  return {
    category,
    categories: uniqueCats.length > 0 && uniqueCats.length < validCats.length ? uniqueCats : [],
    sentiment: sentiments.includes(sentimentRaw as NewsSentiment | 'all')
      ? (sentimentRaw as NewsSentiment | 'all')
      : 'all',
    sourceId: queryString(req.query.source, 'all'),
    q: queryString(req.query.q).trim(),
    sort: queryString(req.query.sort, 'new') === 'old' ? 'old' : 'new',
    limit: queryInt(req.query.limit, 40, 1, 500),
    offset: queryInt(req.query.offset, 0, 0, 10_000),
    since: queryInt(req.query.since, 0, 0, Number.MAX_SAFE_INTEGER),
  };
}

export function selectItems(cache: NewsCache, query: NewsQuery): { page: NewsResponse['items']; matched: number } {
  const needle = normalizeSearch(query.q);
  const activeCats =
    query.categories && query.categories.length > 0
      ? query.categories
      : query.category !== 'all'
        ? [query.category]
        : [];
  const filtered = cache.items.filter((item) => {
    if (activeCats.length > 0 && !activeCats.includes(item.category)) return false;
    if (query.sentiment !== 'all' && item.sentiment !== query.sentiment) return false;
    if (query.sourceId !== 'all' && item.sourceId !== query.sourceId) return false;
    if (query.since > 0 && item.publishedAt < query.since) return false;
    if (needle && !normalizeSearch(`${item.title} ${item.summary} ${item.tickers.join(' ')}`).includes(needle)) {
      return false;
    }
    return true;
  });
  filtered.sort((a, b) => (query.sort === 'new' ? b.publishedAt - a.publishedAt : a.publishedAt - b.publishedAt));
  return { page: filtered.slice(query.offset, query.offset + query.limit), matched: filtered.length };
}

export interface NewsRouterOptions {
  /** Tự kéo khi cache quá hạn ngay tại request đầu tiên. Mặc định bật. */
  refreshOnStale?: boolean;
  ttlMs?: number;
}

export function createNewsRouter(options: NewsRouterOptions = {}): Router {
  const router = Router();
  const ttl = options.ttlMs ?? ttlMs();
  const refreshOnStale = options.refreshOnStale ?? true;
  let inflight: Promise<unknown> | null = null;

  const ensureFresh = async (force: boolean): Promise<void> => {
    if (inflight) {
      await inflight;
      return;
    }
    const cache = await readCache();
    if (!force && !refreshOnStale) return;
    if (!force && !isStale(cache, ttl)) return;
    inflight = fetchAllNews({ force })
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
    await inflight;
  };

  const buildResponse = async (req: Request): Promise<NewsResponse> => {
    const cache = (await readCache()) ?? emptyCache();
    const query = parseQuery(req);
    const { page, matched } = selectItems(cache, query);
    const baseMatched = selectItems(cache, {
      ...query,
      category: 'all',
      categories: [],
      limit: Number.MAX_SAFE_INTEGER,
      offset: 0,
    }).page;
    const counts = { all: baseMatched.length, macro: 0, corp: 0, market: 0 };
    for (const item of baseMatched) {
      counts[item.category] += 1;
    }
    const ageMs = cache.fetchedAt ? Date.now() - cache.fetchedAt : Number.MAX_SAFE_INTEGER;
    return {
      items: page,
      total: cache.items.length,
      matched,
      counts,
      fetchedAt: cache.fetchedAt,
      ageMs: cache.fetchedAt ? ageMs : 0,
      ttlMs: ttl,
      stale: isStale(cache, ttl),
      refreshing: inflight !== null,
      health: cache.health,
      sources: getSources(),
      query,
    };
  };

  router.get('/', async (req: Request, res: Response) => {
    try {
      await ensureFresh(false);
      res.json(await buildResponse(req));
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.post('/refresh', async (req: Request, res: Response) => {
    try {
      await ensureFresh(true);
      res.json(await buildResponse(req));
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/health', async (_req: Request, res: Response) => {
    const cache = await readCache();
    res.json({
      fetchedAt: cache.fetchedAt,
      stale: isStale(cache, ttl),
      ttlMs: ttl,
      total: cache.items.length,
      refreshing: inflight !== null,
      health: cache.health,
    });
  });

  router.get('/sources', (_req: Request, res: Response) => {
    res.json({ sources: getSources() });
  });

  router.get('/stream', async (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const writeEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const cache = await readCache();
    writeEvent('news_snapshot', {
      fetchedAt: cache.fetchedAt,
      total: cache.items.length,
      ttlMs: ttl,
      health: cache.health,
      newCount: 0,
    });

    const onUpdate = (report: FetchReport) => {
      writeEvent('news_update', {
        fetchedAt: report.cache.fetchedAt,
        total: report.cache.items.length,
        ttlMs: ttl,
        health: report.cache.health,
        newCount: report.newCount,
        okSources: report.okSources,
      });
    };

    newsEvents.on('update', onUpdate);
    const heartbeat = setInterval(() => {
      writeEvent('heartbeat', { ts: Date.now() });
    }, 15_000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    req.on('close', () => {
      clearInterval(heartbeat);
      newsEvents.off('update', onUpdate);
    });
  });

  return router;
}
