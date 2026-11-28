import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRawFrameViewModel,
  formatSessionPhaseLabel,
  mapTrapBadge,
} from './rawFrameDisplay';
import type { RawReplayFrame } from '../../server/rawReplay';

test('formatSessionPhaseLabel maps HOSE phases into readable Vietnamese labels', () => {
  assert.equal(formatSessionPhaseLabel('LO_AM'), 'Liên tục sáng');
  assert.equal(formatSessionPhaseLabel('POST'), 'Sau giờ khớp lệnh');
  assert.equal(formatSessionPhaseLabel('ATO'), 'Khớp mở cửa (ATO)');
});

test('mapTrapBadge maps raw trap codes into human labels and severities', () => {
  const noBook = mapTrapBadge('NO_BOOK');
  assert.equal(noBook.label, 'Chưa có sổ lệnh 3 mức');
  assert.equal(noBook.severity, 'warn');

  const crossed = mapTrapBadge('CROSSED_BOOK');
  assert.equal(crossed.label, 'Sổ lệnh chéo (Bid ≥ Ask)');
  assert.equal(crossed.severity, 'critical');
});

test('buildRawFrameViewModel builds structured metrics for REST-only and L1-L3 frames', () => {
  const restFrame: RawReplayFrame = {
    frameIndex: 1,
    seq: 248,
    symbol: 'SSI',
    sessionPhase: 'POST',
    arrivalTs: '2026-11-23T07:46:00.000Z',
    arrivalTsVn: '14:46:00',
    droppedDuplicate: false,
    traps: ['NO_BOOK'],
    rawSnippet: {
      seq: 248,
      symbol: 'SSI',
      refPrice: 28200,
      closePrice: 28550,
      totalTradingVolume: 14_250_000,
    },
    normalized: {
      mid: null,
      refPrice: 28200,
      spreadBps: null,
      depthBidVnd: null,
      depthAskVnd: null,
      obi: null,
      lastPrice: 28550,
      dVol: 12000,
      cumVol: 14_250_000,
      totalTradingValue: 405_000_000_000,
      foreignRemain: 45_000_000,
      foreignRoom: 100_000_000,
      foreignRemainPct: 45.0,
      dForeignNetVal: 2_500_000_000,
    },
    dom: {
      asks: [],
      bids: [],
      maxVol: 1,
    },
    madAlert: null,
    stats: {
      rawCount: 248,
      curatedCount: 248,
      duplicateCount: 0,
      trapCount: 12,
      alertCount: 0,
    },
  };

  const vm = buildRawFrameViewModel(restFrame);
  assert.equal(vm.phaseLabel, 'Sau giờ khớp lệnh');
  assert.equal(vm.traps[0].label, 'Chưa có sổ lệnh 3 mức');
  assert.equal(vm.displayPrice, 28550);
  assert.ok(vm.changePctVsRef !== null && vm.changePctVsRef > 1.2);
  assert.equal(vm.summaryRows.length, 6);
  assert.equal(vm.summaryRows[0].value, '28,550 đ');
  assert.equal(vm.summaryRows[1].value, 'Chưa mở sổ');
  assert.equal(vm.summaryRows[3].value, '14.25 tr cp');
  assert.equal(vm.summaryRows[4].value, '45.00% còn lại');
});
