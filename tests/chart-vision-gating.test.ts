import test from 'node:test';
import assert from 'node:assert/strict';
import { isChartVisionDirectionallyEligible, type ChartVisionContext } from '../lib/signal';

const validVision: ChartVisionContext = {
  available: true,
  direction: 'BULLISH',
  confidence: 78,
  visualQuality: 82,
  uncertainty: ['minor annotation ambiguity'],
  evidence: ['Readable rising swing structure'],
};

test('high-confidence, readable semantic vision can contribute directional evidence', () => {
  assert.equal(isChartVisionDirectionallyEligible(validVision), true);
});

test('unavailable vision cannot contribute directional evidence even if direction fields are populated', () => {
  assert.equal(isChartVisionDirectionallyEligible({ ...validVision, available: false }), false);
});

test('low visual quality or low confidence blocks directional evidence', () => {
  assert.equal(isChartVisionDirectionallyEligible({ ...validVision, visualQuality: 49 }), false);
  assert.equal(isChartVisionDirectionallyEligible({ ...validVision, confidence: 54 }), false);
});

test('four or more unresolved visual uncertainties block directional evidence', () => {
  assert.equal(isChartVisionDirectionallyEligible({
    ...validVision,
    uncertainty: ['a', 'b', 'c', 'd'],
  }), false);
});

test('neutral and unknown chart direction never confirms a long or short signal', () => {
  assert.equal(isChartVisionDirectionallyEligible({ ...validVision, direction: 'NEUTRAL' }), false);
  assert.equal(isChartVisionDirectionallyEligible({ ...validVision, direction: 'UNKNOWN' }), false);
});
