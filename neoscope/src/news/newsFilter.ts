import type { NewsItem } from '../../server/news/types';

export function normalizeNewsSearchText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractSearchTokens(query: string): string[] {
  const normalized = normalizeNewsSearchText(query);
  if (!normalized) return [];
  return normalized
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Dynamically filters loaded news items within the current view by keywords or tickers.
 * Supports Vietnamese diacritic-insensitive matching and multi-term queries (comma or space separated).
 */
export function filterNewsInView<
  T extends Pick<NewsItem, 'title' | 'summary' | 'tickers' | 'sourceName' | 'domain'>,
>(items: T[], query: string): T[] {
  const normalizedFull = normalizeNewsSearchText(query);
  if (!normalizedFull) return items;

  const tokens = extractSearchTokens(query);
  return items.filter((item) => {
    const tickerBag = item.tickers.map((t) => t.toLowerCase()).join(' ');
    const haystack = normalizeNewsSearchText(
      `${item.title} ${item.summary} ${tickerBag} ${item.sourceName} ${item.domain}`,
    );
    if (haystack.includes(normalizedFull)) return true;
    return tokens.length > 1 && tokens.every((tok) => haystack.includes(tok));
  });
}

/**
 * Extracts top mentioned tickers sorted by frequency across the active view items.
 */
export function extractTopViewTickers(
  items: Array<Pick<NewsItem, 'tickers'>>,
  limit = 8,
): Array<{ ticker: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const raw of item.tickers) {
      const sym = raw.trim().toUpperCase();
      if (!sym) continue;
      counts.set(sym, (counts.get(sym) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([ticker, count]) => ({ ticker, count }))
    .sort((a, b) => b.count - a.count || a.ticker.localeCompare(b.ticker))
    .slice(0, limit);
}
