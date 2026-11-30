import type { NewsItem, NewsSentiment } from '../../server/news/types';

export type HeadlineSentimentTone =
  | 'bullish'
  | 'tilted_pos'
  | 'neutral'
  | 'tilted_neg'
  | 'bearish';

export interface HeadlineSentimentSummary {
  sampleCount: number;
  posCount: number;
  negCount: number;
  neuCount: number;
  posIntensity: number;
  negIntensity: number;
  netIntensity: number;
  avgIntensity: number;
  posSharePct: number;
  negSharePct: number;
  neuSharePct: number;
  dominantSentiment: NewsSentiment;
  tone: HeadlineSentimentTone;
  label: string;
}

const POS_KEYWORDS: Array<{ term: string; weight: number }> = [
  { term: 'kỷ lục', weight: 2 },
  { term: 'lập đỉnh', weight: 2 },
  { term: 'bứt phá', weight: 2 },
  { term: 'mua ròng', weight: 2 },
  { term: 'tăng trưởng', weight: 1 },
  { term: 'tích cực', weight: 1 },
  { term: 'hồi phục', weight: 1 },
  { term: 'phục hồi', weight: 1 },
  { term: 'nâng hạng', weight: 2 },
  { term: 'khởi sắc', weight: 1 },
  { term: 'cổ tức', weight: 1 },
  { term: 'khả quan', weight: 1 },
  { term: 'thuận lợi', weight: 1 },
  { term: 'vượt', weight: 1 },
  { term: 'tăng', weight: 1 },
  { term: 'lãi', weight: 1 },
];

const NEG_KEYWORDS: Array<{ term: string; weight: number }> = [
  { term: 'bán tháo', weight: 2 },
  { term: 'lao dốc', weight: 2 },
  { term: 'giải chấp', weight: 2 },
  { term: 'phá sản', weight: 2 },
  { term: 'bán ròng', weight: 2 },
  { term: 'thua lỗ', weight: 2 },
  { term: 'đình chỉ', weight: 2 },
  { term: 'cảnh báo', weight: 1 },
  { term: 'rủi ro', weight: 1 },
  { term: 'suy giảm', weight: 1 },
  { term: 'vi phạm', weight: 1 },
  { term: 'điều tra', weight: 1 },
  { term: 'khởi tố', weight: 2 },
  { term: 'chậm trả', weight: 1 },
  { term: 'giảm', weight: 1 },
  { term: 'sụt', weight: 1 },
  { term: 'lỗ', weight: 1 },
];

function scoreKeywordHits(text: string, dictionary: Array<{ term: string; weight: number }>): number {
  const lower = text.toLowerCase();
  let total = 0;
  for (const entry of dictionary) {
    let idx = lower.indexOf(entry.term);
    while (idx >= 0) {
      total += entry.weight;
      idx = lower.indexOf(entry.term, idx + entry.term.length);
    }
  }
  return total;
}

/**
 * Computes headline-level financial keyword intensity.
 * Combines precomputed server sentimentScore with headline financial keyword weighting
 * when sentimentScore is missing or zero on strong headline keywords.
 */
export function computeHeadlineIntensity(
  item: Pick<NewsItem, 'title' | 'summary'> & Partial<Pick<NewsItem, 'sentimentScore' | 'sentiment'>>,
): { score: number; sentiment: NewsSentiment } {
  const titleScore =
    scoreKeywordHits(item.title, POS_KEYWORDS) - scoreKeywordHits(item.title, NEG_KEYWORDS);
  if (typeof item.sentimentScore === 'number' && Number.isFinite(item.sentimentScore)) {
    const score = item.sentimentScore;
    const sentiment: NewsSentiment =
      item.sentiment ?? (score > 0 ? 'pos' : score < 0 ? 'neg' : 'neu');
    return { score, sentiment };
  }
  const summaryScore =
    scoreKeywordHits(item.summary || '', POS_KEYWORDS) -
    scoreKeywordHits(item.summary || '', NEG_KEYWORDS);
  const combined = titleScore * 2 + summaryScore;
  const sentiment: NewsSentiment = combined > 0 ? 'pos' : combined < 0 ? 'neg' : 'neu';
  return { score: combined, sentiment };
}

export function summarizeHeadlineSentiment(
  items: Array<
    Pick<NewsItem, 'title' | 'summary' | 'publishedAt'> &
      Partial<Pick<NewsItem, 'sentimentScore' | 'sentiment'>>
  >,
  sampleSize = 25,
): HeadlineSentimentSummary {
  if (!items.length || sampleSize <= 0) {
    return {
      sampleCount: 0,
      posCount: 0,
      negCount: 0,
      neuCount: 0,
      posIntensity: 0,
      negIntensity: 0,
      netIntensity: 0,
      avgIntensity: 0,
      posSharePct: 0,
      negSharePct: 0,
      neuSharePct: 0,
      dominantSentiment: 'neu',
      tone: 'neutral',
      label: 'Chưa đủ dữ liệu',
    };
  }

  const latest = [...items]
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .slice(0, sampleSize);

  let posCount = 0;
  let negCount = 0;
  let neuCount = 0;
  let posIntensity = 0;
  let negIntensity = 0;

  for (const item of latest) {
    const { score, sentiment } = computeHeadlineIntensity(item);
    if (sentiment === 'pos') {
      posCount += 1;
      posIntensity += Math.max(1, score);
    } else if (sentiment === 'neg') {
      negCount += 1;
      negIntensity += Math.max(1, Math.abs(score));
    } else {
      neuCount += 1;
    }
  }

  const sampleCount = latest.length;
  const netIntensity = posIntensity - negIntensity;
  const avgIntensity = Number((netIntensity / sampleCount).toFixed(2));
  const posSharePct = Math.round((posCount / sampleCount) * 100);
  const negSharePct = Math.round((negCount / sampleCount) * 100);
  const neuSharePct = Math.max(0, 100 - posSharePct - negSharePct);

  let tone: HeadlineSentimentTone = 'neutral';
  let label = 'Trung tính';
  let dominantSentiment: NewsSentiment = 'neu';

  if (avgIntensity >= 1.2 || (netIntensity >= 8 && posCount >= negCount * 1.5)) {
    tone = 'bullish';
    label = 'Tích cực mạnh';
    dominantSentiment = 'pos';
  } else if (netIntensity > 0 && posCount >= negCount) {
    tone = 'tilted_pos';
    label = 'Nghiêng tích cực';
    dominantSentiment = 'pos';
  } else if (avgIntensity <= -1.2 || (netIntensity <= -8 && negCount >= posCount * 1.5)) {
    tone = 'bearish';
    label = 'Tiêu cực rõ';
    dominantSentiment = 'neg';
  } else if (netIntensity < 0 && negCount >= posCount) {
    tone = 'tilted_neg';
    label = 'Thận trọng';
    dominantSentiment = 'neg';
  }

  return {
    sampleCount,
    posCount,
    negCount,
    neuCount,
    posIntensity,
    negIntensity,
    netIntensity,
    avgIntensity,
    posSharePct,
    negSharePct,
    neuSharePct,
    dominantSentiment,
    tone,
    label,
  };
}

export interface DailySentimentPoint {
  dateKey: string;
  label: string;
  avgScore: number | null;
  articleCount: number;
  posCount: number;
  negCount: number;
  neuCount: number;
  netIntensity: number;
}

export type SentimentShiftDirection = 'improving' | 'worsening' | 'steady' | 'insufficient';

export interface SentimentTrend7dSummary {
  days: DailySentimentPoint[];
  activeDays: number;
  totalArticles: number;
  latestAvgScore: number | null;
  earliestAvgScore: number | null;
  overallAvgScore: number | null;
  shiftDelta: number | null;
  shiftDirection: SentimentShiftDirection;
  shiftLabel: string;
  domain: [number, number];
}

const VN_TZ_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Converts an epoch ms timestamp to YYYY-MM-DD in Asia/Ho_Chi_Minh (UTC+7). */
export function toVietnamDateKey(ts: number): string {
  const vn = new Date(ts + VN_TZ_OFFSET_MS);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const d = String(vn.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDayShortLabel(dateKey: string): string {
  const [, m, d] = dateKey.split('-');
  return `${d}/${m}`;
}

export function buildDailySentimentTrend7d(
  items: Array<
    Pick<NewsItem, 'title' | 'summary' | 'publishedAt'> &
      Partial<Pick<NewsItem, 'sentimentScore' | 'sentiment'>>
  >,
  options: { anchorMs?: number; windowDays?: number } = {},
): SentimentTrend7dSummary {
  const windowDays = Math.max(2, Math.min(30, options.windowDays ?? 7));
  const maxItemTs = items.reduce(
    (max, item) => (Number.isFinite(item.publishedAt) && item.publishedAt > max ? item.publishedAt : max),
    0,
  );
  const anchorMs = options.anchorMs ?? Math.max(Date.now(), maxItemTs);
  const anchorVnMidnight =
    Math.floor((anchorMs + VN_TZ_OFFSET_MS) / DAY_MS) * DAY_MS - VN_TZ_OFFSET_MS;

  const buckets = new Map<
    string,
    {
      dateKey: string;
      label: string;
      sumScore: number;
      articleCount: number;
      posCount: number;
      negCount: number;
      neuCount: number;
    }
  >();
  const orderedKeys: string[] = [];

  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const dayTs = anchorVnMidnight - offset * DAY_MS + 12 * 60 * 60 * 1000;
    const key = toVietnamDateKey(dayTs);
    orderedKeys.push(key);
    buckets.set(key, {
      dateKey: key,
      label: formatDayShortLabel(key),
      sumScore: 0,
      articleCount: 0,
      posCount: 0,
      negCount: 0,
      neuCount: 0,
    });
  }

  for (const item of items) {
    if (!Number.isFinite(item.publishedAt)) continue;
    const key = toVietnamDateKey(item.publishedAt);
    const bucket = buckets.get(key);
    if (!bucket) continue;
    const { score, sentiment } = computeHeadlineIntensity(item);
    bucket.articleCount += 1;
    bucket.sumScore += score;
    if (sentiment === 'pos') bucket.posCount += 1;
    else if (sentiment === 'neg') bucket.negCount += 1;
    else bucket.neuCount += 1;
  }

  const days: DailySentimentPoint[] = orderedKeys.map((key) => {
    const b = buckets.get(key)!;
    return {
      dateKey: b.dateKey,
      label: b.label,
      avgScore: b.articleCount > 0 ? Number((b.sumScore / b.articleCount).toFixed(2)) : null,
      articleCount: b.articleCount,
      posCount: b.posCount,
      negCount: b.negCount,
      neuCount: b.neuCount,
      netIntensity: b.sumScore,
    };
  });

  const populated = days.filter((d) => d.avgScore !== null);
  const activeDays = populated.length;
  const totalArticles = populated.reduce((acc, d) => acc + d.articleCount, 0);
  const totalIntensity = populated.reduce((acc, d) => acc + d.netIntensity, 0);
  const overallAvgScore =
    totalArticles > 0 ? Number((totalIntensity / totalArticles).toFixed(2)) : null;

  const latestAvgScore = populated.length > 0 ? populated[populated.length - 1].avgScore : null;
  const earliestAvgScore = populated.length > 0 ? populated[0].avgScore : null;
  const shiftDelta =
    populated.length >= 2 && latestAvgScore !== null && earliestAvgScore !== null
      ? Number((latestAvgScore - earliestAvgScore).toFixed(2))
      : null;

  let shiftDirection: SentimentShiftDirection = 'insufficient';
  let shiftLabel = 'Chưa đủ dữ liệu';
  if (shiftDelta !== null) {
    if (shiftDelta >= 0.35) {
      shiftDirection = 'improving';
      shiftLabel = 'Xu hướng lạc quan hơn';
    } else if (shiftDelta <= -0.35) {
      shiftDirection = 'worsening';
      shiftLabel = 'Xu hướng thận trọng hơn';
    } else {
      shiftDirection = 'steady';
      shiftLabel = 'Tâm lý ổn định';
    }
  } else if (latestAvgScore !== null) {
    shiftDirection = 'steady';
    shiftLabel = latestAvgScore >= 0 ? 'Nghiêng tích cực' : 'Nghiêng thận trọng';
  }

  const scores = populated.map((d) => d.avgScore as number);
  const rawMin = scores.length > 0 ? Math.min(0, ...scores) : -1;
  const rawMax = scores.length > 0 ? Math.max(0, ...scores) : 1;
  const minBound = Number(Math.min(-0.6, rawMin - 0.35).toFixed(2));
  const maxBound = Number(Math.max(0.6, rawMax + 0.35).toFixed(2));

  return {
    days,
    activeDays,
    totalArticles,
    latestAvgScore,
    earliestAvgScore,
    overallAvgScore,
    shiftDelta,
    shiftDirection,
    shiftLabel,
    domain: [minBound, maxBound],
  };
}

