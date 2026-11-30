/**
 * Chạy một mẻ kéo tin rồi thoát — dùng cho cron / Task Scheduler.
 *   npx tsx scripts/news-fetch.ts
 *   npx tsx scripts/news-fetch.ts --force
 */
import { fetchAllNews } from '../server/news/fetcher';
import { newsDataDir } from '../server/news/store';

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const started = Date.now();
  const report = await fetchAllNews({ force });

  const lines = report.cache.health.map((h) => {
    const status = h.ok ? (h.notModified ? '304' : 'OK ') : 'ERR';
    const detail = h.ok ? `${h.itemCount} tin · ${h.latencyMs}ms` : (h.error ?? 'unknown');
    return `  [${status}] ${h.sourceName.padEnd(26)} ${detail}`;
  });

  console.log(`NeoScope news fetch ${force ? '(force)' : ''}`);
  console.log(lines.join('\n'));
  console.log(
    `Tổng: ${report.cache.items.length} tin · trùng đã loại ${report.duplicatesRemoved} · ` +
      `nguồn OK ${report.okSources}/${report.cache.health.length} · ${Date.now() - started}ms`,
  );
  console.log(`Cache: ${newsDataDir()}`);

  if (report.okSources === 0) {
    console.error('Không nguồn nào kéo được — giữ nguyên cache cũ.');
    process.exitCode = 1;
  }
}

void main();
