import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifySpreadCostTier, computeThreeLevelSpreads } from './spreadLevels';

describe('computeThreeLevelSpreads', () => {
  it('computes L1, L2, L3 spreads and widening gap accurately in bps', () => {
    const res = computeThreeLevelSpreads({
      bid1: 99_950,
      ask1: 100_050,
      bid2: 99_900,
      ask2: 100_100,
      bid3: 99_800,
      ask3: 100_200,
    });
    assert.equal(res.midRef, 100_000);
    assert.ok(res.spreadL1Bps !== null && Math.abs(res.spreadL1Bps - 10) < 1e-6);
    assert.ok(res.spreadL2Bps !== null && Math.abs(res.spreadL2Bps - 20) < 1e-6);
    assert.ok(res.spreadL3Bps !== null && Math.abs(res.spreadL3Bps - 40) < 1e-6);
    assert.ok(res.spreadStepBps !== null && Math.abs(res.spreadStepBps - 30) < 1e-6);
    assert.ok(res.tierGapL1L2Bps !== null && Math.abs(res.tierGapL1L2Bps - 10) < 1e-6);
    assert.ok(res.tierGapL2L3Bps !== null && Math.abs(res.tierGapL2L3Bps - 20) < 1e-6);
    assert.ok(res.halfSpreadL1Bps !== null && Math.abs(res.halfSpreadL1Bps - 5) < 1e-6);
    assert.ok(res.halfSpreadL3Bps !== null && Math.abs(res.halfSpreadL3Bps - 20) < 1e-6);
  });

  it('handles partial order book levels and crossed/empty books safely', () => {
    const partial = computeThreeLevelSpreads({
      bid1: 25_000,
      ask1: 25_100,
      bid2: 24_950,
      ask2: 25_150,
      bid3: null,
      ask3: null,
    });
    assert.ok(partial.spreadL1Bps !== null && partial.spreadL2Bps !== null);
    assert.equal(partial.spreadL3Bps, null);
    assert.equal(partial.spreadStepBps, null);

    const empty = computeThreeLevelSpreads({ bid1: null, ask1: null });
    assert.equal(empty.spreadL1Bps, null);
    assert.equal(empty.spreadL2Bps, null);
    assert.equal(empty.spreadL3Bps, null);

    const crossed = computeThreeLevelSpreads({ bid1: 30_100, ask1: 30_000 });
    assert.equal(crossed.spreadL1Bps, null);
  });

  it('classifies execution spread tiers accurately', () => {
    assert.equal(classifySpreadCostTier({ spreadL1Bps: 8, spreadL3Bps: 25 }).code, 'TIGHT');
    assert.equal(classifySpreadCostTier({ spreadL1Bps: 20, spreadL3Bps: 50 }).code, 'MODERATE');
    assert.equal(classifySpreadCostTier({ spreadL1Bps: 45, spreadL3Bps: 90 }).code, 'WIDE_SLIPPAGE');
    assert.equal(classifySpreadCostTier({ spreadL1Bps: null, spreadL3Bps: null }).code, 'NO_BOOK');
  });
});
