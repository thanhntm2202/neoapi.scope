import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendUniqueString,
  mergePortfolioWeights,
  resolveFocusedAlertDisposition,
  resolveSecondaryComparisonSymbol,
  reuseArrayIfEqual,
  sameStringArray,
} from './effectStateGuards';

test('sameStringArray and reuseArrayIfEqual preserve reference when contents match', () => {
  const prev = ['FPT', 'HPG'];
  assert.equal(sameStringArray(prev, ['FPT', 'HPG']), true);
  assert.equal(reuseArrayIfEqual(prev, ['FPT', 'HPG']), prev);
  assert.notEqual(reuseArrayIfEqual(prev, ['FPT', 'SSI']), prev);
  assert.equal(appendUniqueString(prev, 'FPT'), prev);
  assert.deepEqual(appendUniqueString(prev, 'SSI'), ['FPT', 'HPG', 'SSI']);
});

test('mergePortfolioWeights returns previous object reference when keys and values match', () => {
  const prev = { FPT: 50, HPG: 50 };
  const merged = mergePortfolioWeights(prev, ['FPT', 'HPG']);
  assert.equal(merged, prev);

  const added = mergePortfolioWeights(prev, ['FPT', 'HPG', 'SSI']);
  assert.deepEqual(added, { FPT: 50, HPG: 50, SSI: 33.3 });
});

test('resolveSecondaryComparisonSymbol handles single-symbol watchlists without self-conflict', () => {
  assert.equal(resolveSecondaryComparisonSymbol([], 'FPT', 'HPG'), '');
  assert.equal(resolveSecondaryComparisonSymbol(['FPT'], 'FPT', 'FPT'), 'FPT');
  assert.equal(resolveSecondaryComparisonSymbol(['FPT', 'HPG'], 'FPT', 'FPT'), 'HPG');
  assert.equal(resolveSecondaryComparisonSymbol(['FPT', 'HPG', 'SSI'], 'FPT', 'SSI'), 'SSI');
});

test('resolveFocusedAlertDisposition handles missing live alerts cleanly without stalling', () => {
  const hist = [
    { session_date: '2026-11-16', symbol: 'FPT', ts_ms: 1000, type: 'SPREAD_SPIKE' },
    { session_date: '2026-11-16', symbol: 'HPG', ts_ms: 2000, type: 'DEPTH_DROP' },
  ];

  // Matched in current filtered list
  assert.deepEqual(
    resolveFocusedAlertDisposition(
      { session_date: '2026-11-16', symbol: 'HPG', ts_ms: 2000, type: 'DEPTH_DROP' },
      hist,
      hist,
    ),
    { action: 'match', matchIdx: 1 },
  );

  // Exists in allAlerts, waiting for filter expansion
  assert.deepEqual(
    resolveFocusedAlertDisposition(
      { session_date: '2026-11-16', symbol: 'HPG', ts_ms: 2000, type: 'DEPTH_DROP' },
      hist,
      [hist[0]],
    ),
    { action: 'wait_filters', matchIdx: -1 },
  );

  // Live SSE alert absent from static history -> consume immediately instead of looping
  assert.deepEqual(
    resolveFocusedAlertDisposition(
      { session_date: '2026-11-27', symbol: 'SSI', ts_ms: 9999, type: 'OBI_EXTREME' },
      hist,
      hist,
    ),
    { action: 'missing_consume', matchIdx: -1 },
  );
});
