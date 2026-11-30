export type NewsCategory = 'macro' | 'corp' | 'market';
export type NewsSentiment = 'pos' | 'neg' | 'neu';

export interface NewsSource {
  id: string;
  name: string;
  url: string;
  domain: string;
  /** Nhãn gợi ý của feed; phân loại cuối cùng vẫn theo nội dung từng bài. */
  hint: NewsCategory | 'mixed';
}

export interface RawEntry {
  title: string;
  link: string;
  summary: string;
  publishedAt: number;
  guid: string;
}

export interface NewsItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  sourceId: string;
  sourceName: string;
  domain: string;
  publishedAt: number;
  fetchedAt: number;
  category: NewsCategory;
  sentiment: NewsSentiment;
  scores: Record<NewsCategory, number>;
  sentimentScore: number;
  tickers: string[];
}

export interface FeedHealth {
  sourceId: string;
  sourceName: string;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  itemCount: number;
  lastAttemptAt: number;
  lastSuccessAt: number | null;
  notModified: boolean;
  error: string | null;
}

export interface CacheValidators {
  etag?: string;
  lastModified?: string;
}

export interface NewsCache {
  version: 1;
  fetchedAt: number;
  items: NewsItem[];
  health: FeedHealth[];
  bySource: Record<string, NewsItem[]>;
  validators: Record<string, CacheValidators>;
}

export interface NewsQuery {
  category: NewsCategory | 'all';
  categories?: NewsCategory[];
  sentiment: NewsSentiment | 'all';
  sourceId: string;
  q: string;
  sort: 'new' | 'old';
  limit: number;
  offset: number;
  since: number;
}

export interface NewsResponse {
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
  ttlMs: number;
  stale: boolean;
  refreshing: boolean;
  health: FeedHealth[];
  sources: NewsSource[];
  query: NewsQuery;
}

export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  concurrency?: number;
  perSourceCap?: number;
  totalCap?: number;
  maxAgeDays?: number;
  force?: boolean;
}
