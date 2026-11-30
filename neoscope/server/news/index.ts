import { fetchAllNews } from './fetcher';
import { isStale, readCache, ttlMs } from './store';

export { createNewsRouter } from './routes';
export { fetchAllNews, newsEvents } from './fetcher';
export { getSources, isAllowedFeedUrl } from './sources';
export { readCache, writeCache, isStale, ttlMs, newsDataDir } from './store';
export * from './types';

let scheduler: ReturnType<typeof setInterval> | null = null;

/**
 * Cập nhật liên tục theo thời gian thực (mặc định 30 giây dùng ETag/304) và phát SSE tới client.
 * Đặt NEWS_POLL_MS=0 nếu muốn tắt vòng lặp nền.
 */
export function startNewsScheduler(intervalMs?: number): void {
  const envValue = Number.parseInt(process.env.NEWS_POLL_MS ?? '', 10);
  const period = intervalMs ?? (Number.isFinite(envValue) ? envValue : ttlMs());
  if (period <= 0 || scheduler) return;

  void (async () => {
    const cache = await readCache();
    if (isStale(cache, period)) {
      await fetchAllNews().catch(() => null);
    }
  })();

  scheduler = setInterval(() => {
    void fetchAllNews().catch(() => null);
  }, period);
  if (typeof scheduler.unref === 'function') scheduler.unref();
}

export function stopNewsScheduler(): void {
  if (scheduler) {
    clearInterval(scheduler);
    scheduler = null;
  }
}

export { createNewsRouter as newsRouter } from './routes';
