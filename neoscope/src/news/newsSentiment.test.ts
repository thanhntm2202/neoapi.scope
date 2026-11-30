import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildDailySentimentTrend7d,
  computeHeadlineIntensity,
  summarizeHeadlineSentiment,
  toVietnamDateKey,
} from './newsSentiment';

test('computeHeadlineIntensity weights strong positive and negative financial headline keywords', () => {
  const pos = computeHeadlineIntensity({
    title: 'FPT lập đỉnh kỷ lục, khối ngoại mua ròng mạnh',
    summary: 'Lợi nhuận tăng trưởng tích cực.',
  });
  assert.equal(pos.sentiment, 'pos');
  assert.ok(pos.score >= 5);

  const neg = computeHeadlineIntensity({
    title: 'Cổ phiếu bị giải chấp, bán tháo lao dốc',
    summary: 'Áp lực rủi ro suy giảm.',
  });
  assert.equal(neg.sentiment, 'neg');
  assert.ok(neg.score <= -5);
});

test('summarizeHeadlineSentiment aggregates latest N headlines by publishedAt descending', () => {
  const summary = summarizeHeadlineSentiment(
    [
      { title: 'Tin cũ giảm sâu bán tháo', summary: '', publishedAt: 100, sentimentScore: -8, sentiment: 'neg' },
      { title: 'FPT tăng trưởng kỷ lục', summary: '', publishedAt: 500, sentimentScore: 4, sentiment: 'pos' },
      { title: 'HPG vượt kế hoạch cổ tức', summary: '', publishedAt: 400, sentimentScore: 3, sentiment: 'pos' },
      { title: 'VCB công bố định kỳ', summary: '', publishedAt: 300, sentimentScore: 0, sentiment: 'neu' },
    ],
    3,
  );

  assert.equal(summary.sampleCount, 3);
  assert.equal(summary.posCount, 2);
  assert.equal(summary.neuCount, 1);
  assert.equal(summary.negCount, 0);
  assert.equal(summary.netIntensity, 7);
  assert.equal(summary.dominantSentiment, 'pos');
  assert.equal(summary.tone, 'bullish');
});

test('summarizeHeadlineSentiment classifies bearish and neutral headline batches cleanly', () => {
  const bearish = summarizeHeadlineSentiment([
    { title: 'Lao dốc bán tháo', summary: '', publishedAt: 200, sentimentScore: -6, sentiment: 'neg' },
    { title: 'Cảnh báo giải chấp', summary: '', publishedAt: 100, sentimentScore: -5, sentiment: 'neg' },
  ]);
  assert.equal(bearish.dominantSentiment, 'neg');
  assert.equal(bearish.tone, 'bearish');
  assert.equal(bearish.netIntensity, -11);

  const empty = summarizeHeadlineSentiment([]);
  assert.equal(empty.sampleCount, 0);
  assert.equal(empty.tone, 'neutral');
});

test('buildDailySentimentTrend7d buckets items into 7 VN days and detects optimism shift', () => {
  const anchorMs = Date.parse('2026-11-29T10:00:00+07:00');
  const day = (iso: string) => Date.parse(iso);

  const trend = buildDailySentimentTrend7d(
    [
      { title: 'Bán tháo mạnh', summary: '', publishedAt: day('2026-11-23T09:00:00+07:00'), sentimentScore: -4, sentiment: 'neg' },
      { title: 'Giảm nhẹ', summary: '', publishedAt: day('2026-11-23T14:00:00+07:00'), sentimentScore: -2, sentiment: 'neg' },
      { title: 'Trung tính phiên giữa tuần', summary: '', publishedAt: day('2026-11-26T11:00:00+07:00'), sentimentScore: 0, sentiment: 'neu' },
      { title: 'FPT lập đỉnh kỷ lục', summary: '', publishedAt: day('2026-11-29T08:30:00+07:00') },
      { title: 'VCB tăng trưởng cổ tức', summary: '', publishedAt: day('2026-11-29T09:30:00+07:00'), sentimentScore: 3, sentiment: 'pos' },
      { title: 'Tin quá cũ ngoài 7 ngày', summary: '', publishedAt: day('2026-11-20T09:30:00+07:00'), sentimentScore: -10, sentiment: 'neg' },
    ],
    { anchorMs },
  );

  assert.equal(toVietnamDateKey(anchorMs), '2026-11-29');
  assert.equal(trend.days.length, 7);
  assert.equal(trend.days[0].dateKey, '2026-11-23');
  assert.equal(trend.days[0].avgScore, -3);
  assert.equal(trend.days[0].articleCount, 2);
  assert.equal(trend.days[1].avgScore, null);
  assert.equal(trend.days[3].dateKey, '2026-11-26');
  assert.equal(trend.days[3].avgScore, 0);
  assert.equal(trend.days[6].dateKey, '2026-11-29');
  assert.equal(trend.days[6].articleCount, 2);
  assert.ok((trend.days[6].avgScore ?? 0) > 2);
  assert.equal(trend.totalArticles, 5);
  assert.equal(trend.activeDays, 3);
  assert.equal(trend.shiftDirection, 'improving');
  assert.ok((trend.shiftDelta ?? 0) > 5);
});

