import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NewsCache } from './types';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(MODULE_DIR, '..', '..', 'data', 'news');

export function newsDataDir(): string {
  return process.env.NEWS_DATA_DIR
    ? path.resolve(process.env.NEWS_DATA_DIR)
    : DEFAULT_DATA_DIR;
}

export function cacheFile(): string {
  return path.join(newsDataDir(), 'cache.json');
}

export function emptyCache(): NewsCache {
  return { version: 1, fetchedAt: 0, items: [], health: [], bySource: {}, validators: {} };
}

export async function readCache(): Promise<NewsCache> {
  try {
    const raw = await readFile(cacheFile(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return emptyCache();
    const cache = parsed as Partial<NewsCache>;
    if (cache.version !== 1 || !Array.isArray(cache.items)) return emptyCache();
    return {
      version: 1,
      fetchedAt: typeof cache.fetchedAt === 'number' ? cache.fetchedAt : 0,
      items: cache.items,
      health: Array.isArray(cache.health) ? cache.health : [],
      bySource: cache.bySource ?? {},
      validators: cache.validators ?? {},
    };
  } catch {
    return emptyCache();
  }
}

export async function writeCache(cache: NewsCache): Promise<void> {
  const dir = newsDataDir();
  await mkdir(dir, { recursive: true });
  const target = cacheFile();
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(cache, null, 2), 'utf8');
  await rename(tmp, target);
}

export function ttlMs(): number {
  const raw = Number.parseInt(process.env.NEWS_TTL_MS ?? '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 30 * 1000;
}

export function isStale(cache: NewsCache, ttl: number = ttlMs()): boolean {
  return cache.fetchedAt === 0 || Date.now() - cache.fetchedAt > ttl;
}
