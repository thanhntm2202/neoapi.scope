import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractTopViewTickers, filterNewsInView } from './newsFilter';

const SAMPLE = [
  {
    title: 'FPT ký hợp đồng chuyển đổi số 120 triệu USD tại Nhật Bản',
    summary: 'Backlog mảng dịch vụ CNTT tiếp tục mở rộng.',
    tickers: ['FPT'],
    sourceName: 'CafeF · Chứng khoán',
    domain: 'cafef.vn',
  },
  {
    title: 'HPG nâng công suất thép cuộn cán nóng Dung Quất 2',
    summary: 'Sản lượng tiêu thụ cải thiện trong quý IV.',
    tickers: ['HPG'],
    sourceName: 'VnExpress · Kinh doanh',
    domain: 'vnexpress.net',
  },
  {
    title: 'NHNN hút ròng tín phiếu để ổn định tỷ giá USD/VND',
    summary: 'Thanh khoản hệ thống liên ngân hàng giữ trạng thái cân bằng.',
    tickers: [],
    sourceName: 'Tuổi Trẻ · Kinh doanh',
    domain: 'tuoitre.vn',
  },
];

test('filterNewsInView filters dynamically by ticker symbol and diacritic-insensitive keyword', () => {
  assert.equal(filterNewsInView(SAMPLE, '').length, 3);
  assert.equal(filterNewsInView(SAMPLE, 'fpt').length, 1);
  assert.equal(filterNewsInView(SAMPLE, 'chuyen doi so').length, 1);
  assert.equal(filterNewsInView(SAMPLE, 'ty gia').length, 1);
  assert.equal(filterNewsInView(SAMPLE, 'HPG, Dung Quat').length, 1);
  assert.equal(filterNewsInView(SAMPLE, 'VCB').length, 0);
});

test('extractTopViewTickers aggregates ticker frequency in descending order', () => {
  const top = extractTopViewTickers([
    { tickers: ['FPT', 'HPG'] },
    { tickers: ['FPT'] },
    { tickers: ['VCB'] },
  ]);
  assert.deepEqual(top, [
    { ticker: 'FPT', count: 2 },
    { ticker: 'HPG', count: 1 },
    { ticker: 'VCB', count: 1 },
  ]);
});
