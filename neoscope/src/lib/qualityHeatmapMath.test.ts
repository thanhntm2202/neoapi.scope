import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildQualityFlagMatrix,
  classifyCellTone,
  formatQualityCellHeadline,
  formatSessionDdMm,
} from './qualityHeatmapMath';

test('formatSessionDdMm converts YYYY-MM-DD to dd/mm', () => {
  assert.equal(formatSessionDdMm('2026-11-17'), '17/11');
  assert.equal(formatSessionDdMm('2026-11-03'), '03/11');
});

test('classifyCellTone highlights critical flags like PARSE_FAIL and STALE_GAP in amber/red', () => {
  assert.deepEqual(classifyCellTone('PARSE_FAIL', 0, 10), { tone: 'empty', intensity: 0 });
  assert.equal(classifyCellTone('PARSE_FAIL', 3, 20).tone, 'amber');
  assert.equal(classifyCellTone('PARSE_FAIL', 18, 20).tone, 'red');
  assert.equal(classifyCellTone('STALE_GAP', 15, 15).tone, 'red');
  assert.equal(classifyCellTone('ATO_ATC', 8, 20).tone, 'cyan');
});

test('buildQualityFlagMatrix aggregates counts per symbol and builds Vietnamese tooltip headline', () => {
  const matrix = buildQualityFlagMatrix(
    [
      { symbol: 'HPG', flags: 'NULL_FIELD', n: 10, session_date: '2026-11-17' },
      { symbol: 'DIG', flags: 'NULL_FIELD', n: 5, session_date: '2026-11-17' },
      { symbol: 'SSI', flags: 'PARSE_FAIL', n: 2, session_date: '2026-11-17' },
      { symbol: 'FPT', flags: 'ATO_ATC', n: 4, session_date: '2026-11-18' },
    ],
    ['2026-11-17', '2026-11-18'],
    {
      NULL_FIELD: 'Giữ NaN, không điền bừa',
      PARSE_FAIL: 'Ép kiểu thất bại — giữ NaN',
    },
  );

  assert.equal(matrix.sessions.length, 2);
  assert.equal(matrix.totalFlaggedRecords, 21);
  assert.equal(matrix.criticalCount, 2);
  assert.equal(matrix.rows[0].flag, 'PARSE_FAIL');

  const nullRow = matrix.rows.find((r) => r.flag === 'NULL_FIELD');
  assert.ok(nullRow);
  assert.equal(nullRow.total, 15);
  assert.equal(
    nullRow.cells[0].tooltipHeadline,
    '15 bản ghi bị null trường quan trọng (totalBidQTTY/totalAskQTTY hoặc sổ lệnh) ở phiên ngày 17/11',
  );
  assert.deepEqual(nullRow.cells[0].bySymbol, [
    { symbol: 'HPG', count: 10 },
    { symbol: 'DIG', count: 5 },
  ]);
  assert.equal(nullRow.cells[0].tone, 'amber');
  assert.equal(formatQualityCellHeadline('STALE_TICK', 0, '2026-11-17'), 'Không có bản ghi STALE_TICK ở phiên ngày 17/11');
});
