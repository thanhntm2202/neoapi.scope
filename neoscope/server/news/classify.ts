import { createHash } from 'node:crypto';
import type { NewsCategory, NewsItem, NewsSentiment, NewsSource, RawEntry } from './types';

const MACRO = [
  'lãi suất', 'fed', 'nhnn', 'ngân hàng nhà nước', 'tỷ giá', 'cpi', 'lạm phát', 'gdp',
  'tín dụng', 'đầu tư công', 'fomc', 'dxy', 'trái phiếu', 'chính sách', 'thuế', 'xuất khẩu',
  'nhập khẩu', 'fdi', 'opec', 'brent', 'vàng thế giới', 'hải quan', 'kho bạc', 'vĩ mô',
  'chính phủ', 'quốc hội', 'bộ tài chính', 'tăng trưởng kinh tế', 'cán cân',
];

const CORP = [
  'cổ tức', 'chốt quyền', 'đhđcđ', 'hđqt', 'phát hành', 'esop', 'mua lại', 'cổ phiếu quỹ',
  'lợi nhuận sau thuế', 'doanh thu', 'ký hợp đồng', 'backlog', 'giải chấp', 'novaland',
  'vinamilk', 'fpt', 'hoà phát', 'hòa phát', 'masan', 'vingroup', 'vietjet', 'sabeco',
  'petrolimex', 'đức giang', 'thế giới di động', 'techcombank', 'vietcombank', 'sacombank',
  'vietinbank', 'bidv', 'mbbank', 'nam long', 'khang điền', 'đất xanh', 'phát đạt',
  'coteccons', 'hòa bình', 'lọc hóa dầu', 'điện quang', 'trung nam',
];

const MARKET = [
  'vn-index', 'vnindex', 'vn30', 'hnx', 'upcom', 'khối ngoại', 'mua ròng', 'bán ròng',
  'tự doanh', 'thanh khoản', 'khớp lệnh', 'atc', 'ato', 'margin', 'chứng khoán',
  'phái sinh', 'hợp đồng tương lai', 'etf', 'nav', 'phiên', 'thị trường', 'cổ phiếu',
  'trần', 'sàn', 'room ngoại', 'đáo hạn', 'cơ cấu quỹ', 'định giá',
];

const TICKER_STOP = new Set([
  'USD', 'GDP', 'CPI', 'FED', 'NHNN', 'ETF', 'ATC', 'ATO', 'OPEC', 'DXY', 'VND', 'HOSE',
  'HNX', 'RSS', 'CEO', 'CFO', 'IPO', 'ESOP', 'FDI', 'ODA', 'WTO', 'IMF', 'ADB', 'EU',
  'AI', 'VN', 'TP', 'HCM', 'HN', 'UBCK', 'SBV', 'MOF', 'BTC', 'GTT', 'VAT',
  'PPI', 'PMI', 'FTA', 'EVFTA', 'RCEP', 'WB', 'UK', 'US', 'JP', 'KR', 'CN',
]);

const POS = [
  'tăng', 'lãi', 'kỷ lục', 'mua ròng', 'vượt', 'hồi phục', 'tích cực', 'tăng trưởng',
  'cổ tức', 'thắng', 'ký được', 'mở rộng', 'nâng hạng', 'khởi sắc', 'bứt phá', 'lập đỉnh',
  'phục hồi', 'thuận lợi', 'khả quan', 'vươn',
];

const NEG = [
  'giảm', 'lỗ', 'bán ròng', 'giải chấp', 'bán tháo', 'cảnh báo', 'rủi ro', 'sụt',
  'phá sản', 'đình chỉ', 'phạt', 'chậm trả', 'thao túng', 'lao dốc', 'suy giảm',
  'điều tra', 'khởi tố', 'vi phạm', 'khiếu nại', 'thua lỗ', 'ế', 'sa thải',
];

function countOccurrences(haystack: string, words: string[]): number {
  let total = 0;
  for (const word of words) {
    let idx = haystack.indexOf(word);
    while (idx >= 0) {
      total += 1;
      idx = haystack.indexOf(word, idx + word.length);
    }
  }
  return total;
}

export function extractTickers(title: string): string[] {
  const found = title.match(/\b[A-Z]{3}\b/g) ?? [];
  const unique: string[] = [];
  for (const token of found) {
    if (TICKER_STOP.has(token)) continue;
    if (!unique.includes(token)) unique.push(token);
  }
  return unique.slice(0, 6);
}

export function classify(
  title: string,
  summary: string,
): { category: NewsCategory; scores: Record<NewsCategory, number>; tickers: string[] } {
  const lowerTitle = title.toLowerCase();
  const lowerSummary = summary.toLowerCase();
  const haystack = `${lowerTitle} ${lowerTitle} ${lowerSummary}`;
  const tickers = extractTickers(title);

  const scores: Record<NewsCategory, number> = {
    macro: countOccurrences(haystack, MACRO),
    corp: countOccurrences(haystack, CORP) + tickers.length * 3,
    market: countOccurrences(haystack, MARKET),
  };

  let category: NewsCategory = 'market';
  let best = -1;
  (['corp', 'macro', 'market'] as NewsCategory[]).forEach((key) => {
    if (scores[key] > best) {
      best = scores[key];
      category = key;
    }
  });
  if (best === 0) category = 'market';
  return { category, scores, tickers };
}

export function sentimentOf(title: string, summary: string): { sentiment: NewsSentiment; score: number } {
  const haystack = `${title.toLowerCase()} ${title.toLowerCase()} ${summary.toLowerCase()}`;
  const score = countOccurrences(haystack, POS) - countOccurrences(haystack, NEG);
  const sentiment: NewsSentiment = score > 0 ? 'pos' : score < 0 ? 'neg' : 'neu';
  return { sentiment, score };
}

export function canonicalLink(link: string): string {
  try {
    const url = new URL(link);
    url.hash = '';
    const drop: string[] = [];
    url.searchParams.forEach((_value, key) => {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || ['fbclid', 'gclid', 'ref', 'source', 'spm'].includes(lower)) {
        drop.push(key);
      }
    });
    drop.forEach((key) => url.searchParams.delete(key));
    url.hostname = url.hostname.replace(/^www\./, '').toLowerCase();
    let out = url.toString();
    if (out.endsWith('/')) out = out.slice(0, -1);
    return out;
  } catch {
    return link.trim();
  }
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function toItems(entries: RawEntry[], source: NewsSource, fetchedAt: number): NewsItem[] {
  return entries.map((entry) => {
    const { category, scores, tickers } = classify(entry.title, entry.summary);
    const { sentiment, score } = sentimentOf(entry.title, entry.summary);
    const link = canonicalLink(entry.link);
    const digest = createHash('sha256').update(link || entry.guid).digest('base64url').slice(0, 24);
    return {
      id: `${source.id}:${digest}`,
      title: entry.title,
      link: entry.link,
      summary: entry.summary,
      sourceId: source.id,
      sourceName: source.name,
      domain: source.domain,
      publishedAt: entry.publishedAt,
      fetchedAt,
      category,
      sentiment,
      scores,
      sentimentScore: score,
      tickers,
    };
  });
}

export function dedupe(items: NewsItem[]): { items: NewsItem[]; removed: number } {
  const seenLinks = new Set<string>();
  const seenTitles = new Set<string>();
  const kept: NewsItem[] = [];
  let removed = 0;
  const sorted = [...items].sort((a, b) => b.publishedAt - a.publishedAt);
  for (const item of sorted) {
    const linkKey = canonicalLink(item.link);
    const titleKey = normalizeTitle(item.title);
    if ((!linkKey && !titleKey) || (linkKey && seenLinks.has(linkKey)) || (titleKey && seenTitles.has(titleKey))) {
      removed += 1;
      continue;
    }
    if (linkKey) seenLinks.add(linkKey);
    if (titleKey) seenTitles.add(titleKey);
    kept.push(item);
  }
  return { items: kept, removed };
}
