import type { NewsSource } from './types';

/**
 * RSS công khai — máy chủ tự kéo, không qua proxy bên thứ ba, không CORS.
 * Thêm feed mới: sửa mảng này hoặc đặt biến môi trường NEWS_EXTRA_FEEDS (JSON array).
 */
export const DEFAULT_SOURCES: NewsSource[] = [
  {
    id: 'vnexpress',
    name: 'VnExpress · Kinh doanh',
    url: 'https://vnexpress.net/rss/kinh-doanh.rss',
    domain: 'vnexpress.net',
    hint: 'mixed',
  },
  {
    id: 'cafef',
    name: 'CafeF · Chứng khoán',
    url: 'https://cafef.vn/thi-truong-chung-khoan.rss',
    domain: 'cafef.vn',
    hint: 'market',
  },
  {
    id: 'tuoitre',
    name: 'Tuổi Trẻ · Kinh doanh',
    url: 'https://tuoitre.vn/rss/kinh-doanh.rss',
    domain: 'tuoitre.vn',
    hint: 'mixed',
  },
  {
    id: 'vietnamnet',
    name: 'VietnamNet · Kinh doanh',
    url: 'https://vietnamnet.vn/rss/kinh-doanh.rss',
    domain: 'vietnamnet.vn',
    hint: 'mixed',
  },
];

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // IPv6 mapped IPv4 or unique-local / link-local ranges
  if (host.includes(':')) {
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice('::ffff:'.length);
      return isPrivateOrLoopbackHost(mapped);
    }
    if (/^(fe80|fc00|fd[0-9a-f]{2}|ff00)/i.test(host)) return true;
    return false;
  }

  // IPv4 dotted quad check
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    const nums = parts.map((p) => Number.parseInt(p, 10));
    if (nums.some((n) => n < 0 || n > 255)) return true;
    const [a, b] = nums;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function isAllowedFeedUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return !isPrivateOrLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function readExtra(): NewsSource[] {
  const raw = process.env.NEWS_EXTRA_FEEDS;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: NewsSource[] = [];
    for (const entry of parsed) {
      if (!isRecord(entry)) continue;
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      const url = typeof entry.url === 'string' ? entry.url.trim() : '';
      if (!id || !isAllowedFeedUrl(url)) continue;
      let domain = '';
      try {
        domain = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        continue;
      }
      out.push({
        id,
        url,
        domain,
        name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : domain,
        hint: 'mixed',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function getSources(): NewsSource[] {
  const merged = [...DEFAULT_SOURCES];
  for (const extra of readExtra()) {
    if (!merged.some((s) => s.id === extra.id)) merged.push(extra);
  }
  const disabled = (process.env.NEWS_DISABLED_FEEDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return merged.filter((s) => !disabled.includes(s.id));
}

export function findSource(id: string): NewsSource | undefined {
  return getSources().find((s) => s.id === id);
}
