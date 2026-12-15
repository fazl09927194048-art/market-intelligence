import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePredictionCandlePath } from '../lib/dro-prediction-outcome';

const candle = (openTime:number, high:number, low:number, close:number) => ({
  openTime, closeTime:openTime+59_999, high, low, close,
});

test('scores the first target touch as a win for LONG', () => {
  const result=evaluatePredictionCandlePath({
    candles:[candle(0,105,98,103),candle(60_000,111,102,109)],
    direction:'LONG',entry:100,target:110,stopLoss:90,
  });
  assert.deepEqual(result,{outcome:'WIN',actualDirection:'LONG'});
});

test('scores the first stop touch as a loss for LONG', () => {
  const result=evaluatePredictionCandlePath({
    candles:[candle(0,105,89,95),candle(60_000,112,94,108)],
    direction:'LONG',entry:100,target:110,stopLoss:90,
  });
  assert.deepEqual(result,{outcome:'LOSS',actualDirection:'SHORT'});
});

test('marks same-candle target and stop touches ambiguous instead of guessing', () => {
  const result=evaluatePredictionCandlePath({
    candles:[candle(0,112,88,101)],
    direction:'LONG',entry:100,target:110,stopLoss:90,
  });
  assert.deepEqual(result,{outcome:'NEUTRAL',actualDirection:'AMBIGUOUS'});
});

test('uses the horizon close when neither target nor stop was touched', () => {
  const result=evaluatePredictionCandlePath({
    candles:[candle(0,104,99,102)],
    direction:'LONG',entry:100,target:110,stopLoss:90,
  });
  assert.deepEqual(result,{outcome:'WIN',actualDirection:'LONG'});
});

test('returns neutral for insignificant movement and rejects gaps', () => {
  const flat=evaluatePredictionCandlePath({
    candles:[candle(0,100.05,99.95,100.05)],
    direction:'LONG',entry:100,target:null,stopLoss:null,
  });
  assert.deepEqual(flat,{outcome:'NEUTRAL',actualDirection:'NEUTRAL'});
  const gap=evaluatePredictionCandlePath({
    candles:[candle(0,101,99,100),candle(120_000,102,100,101)],
    direction:'LONG',entry:100,target:null,stopLoss:null,
  });
  assert.equal(gap,null);
});

test('rejects reversed or entry-crossing LONG and SHORT risk levels', () => {
  const candles=[candle(0,102,98,101)];
  for (const bad of [
    {direction:'LONG',target:95,stopLoss:90},
    {direction:'LONG',target:110,stopLoss:101},
    {direction:'SHORT',target:105,stopLoss:110},
    {direction:'SHORT',target:90,stopLoss:99},
  ]) {
    assert.equal(evaluatePredictionCandlePath({
      candles, entry:100, ...bad,
    } as Parameters<typeof evaluatePredictionCandlePath>[0]), null);
  }
});

test('accepts valid SHORT target and stop placement', () => {
  const result=evaluatePredictionCandlePath({
    candles:[candle(0,101,89,92)],
    direction:'SHORT',entry:100,target:90,stopLoss:110,
  });
  assert.deepEqual(result,{outcome:'WIN',actualDirection:'SHORT'});
});
