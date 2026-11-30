import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalLink, classify, dedupe, sentimentOf, toItems } from './news/classify';
import { decodeEntities, parseFeed, stripHtml } from './news/rss';
import { selectItems } from './news/routes';
import { isAllowedFeedUrl } from './news/sources';
import type { NewsCache, NewsQuery, NewsSource } from './news/types';

const SOURCE: NewsSource = {
  id: 'test',
  name: 'Test Feed',
  url: 'https://example.com/rss',
  domain: 'example.com',
  hint: 'mixed',
};

const RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title><![CDATA[Kinh doanh]]></title>
<item>
  <title><![CDATA[FPT ký hợp đồng 120 triệu USD &amp; mở rộng backlog]]></title>
  <link>https://example.com/fpt-hop-dong-123.html?utm_source=rss&amp;fbclid=abc</link>
  <guid>abc-123</guid>
  <pubDate>Sat, 28 Nov 2026 08:15:00 +0700</pubDate>
  <description><![CDATA[<a href="x"><img src="y.jpg"></a><p>Hợp đồng 3 năm, biên lợi nhuận gộp 38&#8211;40%.</p>]]></description>
</item>
<item>
  <title>Khối ngoại mua ròng 412 tỷ trên HOSE, VN-Index tăng</title>
  <link>https://example.com/khoi-ngoai-456.html</link>
  <pubDate>Sat, 28 Nov 2026 07:40:00 +0700</pubDate>
  <description>Thanh khoản phiên ATC cải thiện.</description>
</item>
<item><title>Bỏ qua vì thiếu link</title></item>
<item>
  <title>Bỏ qua link không an toàn</title>
  <link>javascript:alert(1)</link>
</item>
</channel></rss>`;

const ATOM_FIXTURE = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry>
  <title>NHNN giữ nguyên lãi suất điều hành</title>
  <link rel="alternate" href="https://example.com/nhnn-lai-suat"/>
  <updated>2026-11-28T01:15:00Z</updated>
  <summary>Tín dụng tăng 11,2% so với đầu năm.</summary>
</entry>
</feed>`;

test('decodeEntities xử lý named + numeric + hex', () => {
  assert.equal(decodeEntities('A &amp; B &#8211; C &#x2026;'), 'A & B – C …');
});

test('stripHtml bỏ thẻ, ảnh và rút gọn khoảng trắng', () => {
  assert.equal(stripHtml('<a href="x"><img src="y"></a><p>Xin  chào</p>'), 'Xin chào');
});

test('parseFeed đọc RSS CDATA, bỏ item thiếu/unsafe link, đặt guid theo sourceId', () => {
  const entries = parseFeed(RSS_FIXTURE, SOURCE, Date.parse('2026-11-28T00:00:00Z'));
  assert.equal(entries.length, 2);
  assert.match(entries[0].title, /FPT ký hợp đồng 120 triệu USD & mở rộng backlog/);
  assert.equal(entries[0].summary, 'Hợp đồng 3 năm, biên lợi nhuận gộp 38–40%.');
  assert.equal(entries[0].publishedAt, Date.parse('Sat, 28 Nov 2026 08:15:00 +0700'));
  assert.equal(entries[0].guid, 'test:abc-123');
});

test('parseFeed hỗ trợ Atom link rel=alternate', () => {
  const entries = parseFeed(ATOM_FIXTURE, SOURCE);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].link, 'https://example.com/nhnn-lai-suat');
});

test('parseFeed trả về mảng rỗng với XML rác', () => {
  assert.deepEqual(parseFeed('not xml at all', SOURCE), []);
});

test('classify phân biệt doanh nghiệp / vĩ mô / thị trường', () => {
  assert.equal(classify('FPT ký hợp đồng 120 triệu USD', 'backlog kỷ lục').category, 'corp');
  assert.equal(classify('NHNN giữ nguyên lãi suất điều hành', 'tín dụng tăng').category, 'macro');
  assert.equal(classify('Khối ngoại mua ròng 412 tỷ trên HOSE', 'VN-Index tăng').category, 'market');
});

test('classify trích mã CK và loại từ viết tắt vĩ mô', () => {
  const result = classify('HPG và VCB dẫn dắt VN-Index', 'thanh khoản tăng');
  assert.deepEqual(result.tickers, ['HPG', 'VCB']);
});

test('sentimentOf nhận diện tích cực / tiêu cực / trung tính', () => {
  assert.equal(sentimentOf('Lợi nhuận kỷ lục, cổ tức tăng', '').sentiment, 'pos');
  assert.equal(sentimentOf('Bị giải chấp, bán tháo lao dốc', '').sentiment, 'neg');
  assert.equal(sentimentOf('Danh mục quỹ công bố định kỳ', '').sentiment, 'neu');
});

test('canonicalLink bỏ utm/fbclid/hash và www', () => {
  assert.equal(
    canonicalLink('https://www.example.com/a.html?utm_source=rss&fbclid=x&id=7#top'),
    'https://example.com/a.html?id=7',
  );
});

test('toItems tạo id duy nhất ngay cả khi URL chung tiền tố dài và dedupe giữ bản mới nhất', () => {
  const entries = parseFeed(RSS_FIXTURE, SOURCE);
  const items = toItems(entries, SOURCE, Date.now());
  assert.ok(items[0].id.startsWith('test:'));
  assert.notEqual(items[0].id, items[1].id);
  const longPrefixItems = toItems(
    [
      {
        title: 'Giá vàng hôm nay phiên sáng',
        link: 'https://vietnamnet.vn/gia-vang-hom-nay-30-11-2026-tang-manh.html',
        summary: '',
        publishedAt: 1000,
        guid: 'g1',
      },
      {
        title: 'Giá vàng hôm nay phiên chiều',
        link: 'https://vietnamnet.vn/gia-vang-hom-nay-30-11-2026-giam-nhe.html',
        summary: '',
        publishedAt: 2000,
        guid: 'g2',
      },
    ],
    SOURCE,
    Date.now(),
  );
  assert.notEqual(longPrefixItems[0].id, longPrefixItems[1].id);
  const clone = { ...items[0], link: 'https://www.example.com/fpt-hop-dong-123.html?id=9' };
  const result = dedupe([...items, clone]);
  assert.equal(result.items.length, 2);
  assert.equal(result.removed, 1);
});

test('selectItems lọc theo phân loại, từ khoá không dấu và phân trang', () => {
  const items = toItems(parseFeed(RSS_FIXTURE, SOURCE), SOURCE, Date.now());
  const cache: NewsCache = {
    version: 1,
    fetchedAt: Date.now(),
    items,
    health: [],
    bySource: {},
    validators: {},
  };
  const query: NewsQuery = {
    category: 'corp',
    sentiment: 'all',
    sourceId: 'all',
    q: 'ky hop dong',
    sort: 'new',
    limit: 1,
    offset: 0,
    since: 0,
  };
  const result = selectItems(cache, query);
  assert.equal(result.matched, 1);
  assert.match(result.page[0].title, /FPT/);
});

test('isAllowedFeedUrl chặn loopback, metadata IP và scheme không an toàn', () => {
  assert.equal(isAllowedFeedUrl('https://vnexpress.net/rss/kinh-doanh.rss'), true);
  assert.equal(isAllowedFeedUrl('http://127.0.0.1:3000/rss'), false);
  assert.equal(isAllowedFeedUrl('http://localhost/rss'), false);
  assert.equal(isAllowedFeedUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isAllowedFeedUrl('http://192.168.1.10/rss.xml'), false);
  assert.equal(isAllowedFeedUrl('file:///etc/passwd'), false);
});

test('selectItems hỗ trợ lọc kết hợp nhiều chuyên mục (categories array)', () => {
  const items = toItems(parseFeed(RSS_FIXTURE, SOURCE), SOURCE, Date.now());
  const cache: NewsCache = {
    version: 1,
    fetchedAt: Date.now(),
    items,
    health: [],
    bySource: {},
    validators: {},
  };
  const both = selectItems(cache, {
    category: 'all',
    categories: ['corp', 'market'],
    sentiment: 'all',
    sourceId: 'all',
    q: '',
    sort: 'new',
    limit: 10,
    offset: 0,
    since: 0,
  });
  assert.equal(both.matched, 2);
  const macroOnly = selectItems(cache, {
    category: 'all',
    categories: ['macro'],
    sentiment: 'all',
    sourceId: 'all',
    q: '',
    sort: 'new',
    limit: 10,
    offset: 0,
    since: 0,
  });
  assert.equal(macroOnly.matched, 0);
});
