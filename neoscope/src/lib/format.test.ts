import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtVnHm, fmtVnHms, toVnIsoLocal } from './format.ts';

test('midnight UTC+7 timestamps use 00:xx hourCycle h23 instead of 24:xx', () => {
  // 2026-11-25T17:05:09.000Z is 2026-11-26 00:05:09 in Asia/Ho_Chi_Minh (UTC+7)
  const midnightIso = '2026-11-25T17:05:09.000Z';
  assert.equal(toVnIsoLocal(midnightIso), '2026-11-26T00:05:09');
  assert.equal(fmtVnHm(midnightIso), '00:05');
  assert.equal(fmtVnHms(midnightIso), '00:05:09');
});
