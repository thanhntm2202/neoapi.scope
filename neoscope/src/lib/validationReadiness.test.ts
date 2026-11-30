import assert from 'node:assert/strict';
import test from 'node:test';
import { assessPiCoverage } from './validationReadiness';

test('marks PI coverage under target when the Wilson upper bound is also below target', () => {
  assert.equal(assessPiCoverage(0.839, 0.884), 'undercovered');
});

test('keeps below-target coverage inconclusive when its interval includes the target', () => {
  assert.equal(assessPiCoverage(0.88, 0.92), 'below-target-inconclusive');
});

test('does not warn when empirical coverage reaches the target', () => {
  assert.equal(assessPiCoverage(0.9, 0.94), 'at-or-above-target');
});

test('treats missing or invalid coverage as unavailable', () => {
  assert.equal(assessPiCoverage(null, 0.94), 'unavailable');
  assert.equal(assessPiCoverage(0.9, 0.94, 1), 'unavailable');
});
