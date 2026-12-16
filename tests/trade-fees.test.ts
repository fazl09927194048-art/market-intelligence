import test from 'node:test';
import assert from 'node:assert/strict';
import {convertFillsToQuoteFees,splitTradingSymbol,calculateEntryFeeAllocation,calculateUnallocatedEntryFees,calculateTargetEntryFeeAllocation,hasMaterialFeeAdjustment} from '../lib/trade-fees';

test('splits common Binance quote assets without guessing unsupported pairs',()=>{
 assert.deepEqual(splitTradingSymbol('BTCUSDT'),{baseAsset:'BTC',quoteAsset:'USDT'});
 assert.deepEqual(splitTradingSymbol('ETHBTC'),{baseAsset:'ETH',quoteAsset:'BTC'});
 assert.equal(splitTradingSymbol('UNKNOWNPAIR'),null);
});

test('converts quote and base-asset commissions into quote currency',()=>{
 const result=convertFillsToQuoteFees([
  {commission:'0.2',commissionAsset:'USDT',price:'65000'},
  {commission:'0.00001',commissionAsset:'BTC',price:'65000'}
 ],'BTCUSDT');
 assert.equal(result.complete,true);
 assert.ok(Math.abs(result.quoteFees-0.85)<1e-12);
 assert.equal(result.quoteAsset,'USDT');
});

test('converts third-asset commission only with an explicit market price',()=>{
 const incomplete=convertFillsToQuoteFees([{commission:'0.01',commissionAsset:'BNB',price:'65000'}],'BTCUSDT');
 assert.equal(incomplete.complete,false);
 assert.deepEqual(incomplete.unresolvedAssets,['BNB']);
 const complete=convertFillsToQuoteFees([{commission:'0.01',commissionAsset:'BNB'}],'BTCUSDT',{BNB:600});
 assert.equal(complete.complete,true);
 assert.equal(complete.quoteFees,6);
});

test('subtracts maker rebates from commission and preserves net rebates as negative quote fees',()=>{
 const fee=convertFillsToQuoteFees([
  {commission:'0.01',makerRebate:'0.004',commissionAsset:'USDT'},
  {commission:'0.005',makerRebate:'0.02',commissionAsset:'USDT'}
 ],'BTCUSDT');
 assert.equal(fee.complete,true);
 assert.ok(Math.abs(fee.quoteFees-(-0.009))<1e-12);
});

test('converts maker rebates in base and third assets using the same conversion rules',()=>{
 const base=convertFillsToQuoteFees([
  {commission:'0',makerRebate:'0.00001',commissionAsset:'BTC',price:'60000'}
 ],'BTCUSDT');
 assert.equal(base.complete,true);
 assert.ok(Math.abs(base.quoteFees-(-0.6))<1e-12);
 const third=convertFillsToQuoteFees([
  {commission:'0.001',makerRebate:'0.002',commissionAsset:'BNB'}
 ],'BTCUSDT',{BNB:500});
 assert.equal(third.complete,true);
 assert.equal(third.quoteFees,-0.5);
});

test('does not silently treat malformed fee data as zero',()=>{
 const result=convertFillsToQuoteFees([{commission:'not-a-number',commissionAsset:'USDT'}],'BTCUSDT');
 assert.equal(result.complete,false);
 assert.deepEqual(result.unresolvedAssets,['USDT']);
});

test('marks unknown quote assets and unresolved fee currencies as incomplete',()=>{
 const unknownPair=convertFillsToQuoteFees([{commission:'0.01',commissionAsset:'BNB'}],'ODDPAIR');
 assert.equal(unknownPair.complete,false);
 const zeroFee=convertFillsToQuoteFees([{commission:'0',commissionAsset:'BNB'}],'BTCUSDT');
 assert.equal(zeroFee.complete,true);
 assert.equal(zeroFee.quoteFees,0);
});


test('allocates entry fees against actual filled quantity, not original unfilled order size',()=>{
 assert.equal(calculateEntryFeeAllocation(1,0,0.4,0.4),1);
 assert.equal(calculateEntryFeeAllocation(1,0.4,0.3,1),0.3);
});

test('releases remaining entry fees only after fee accounting is complete',()=>{
 assert.equal(calculateUnallocatedEntryFees(1,0.4,false),0);
 assert.equal(calculateUnallocatedEntryFees(1,0.4,true),0.6);
});


test('allocates net maker rebates proportionally as negative fees and preserves remaining credit',()=>{
 assert.equal(calculateEntryFeeAllocation(-1,0,0.25,1),-0.25);
 assert.equal(calculateEntryFeeAllocation(-1,-0.25,0.5,1),-0.5);
 assert.equal(calculateUnallocatedEntryFees(-1,-0.25,true),-0.75);
 assert.equal(calculateTargetEntryFeeAllocation(-1,0.4,1),-0.4);
});


test('preserves negative incremental exit-fee deltas when maker rebates exceed commission',()=>{
 const {calculateIncrementalFeeDelta}=require('../lib/trade-fees') as typeof import('../lib/trade-fees');
 assert.equal(calculateIncrementalFeeDelta(-0.5,0,true),-0.5);
 assert.equal(calculateIncrementalFeeDelta(0.25,0.1,true),0.15);
 assert.equal(calculateIncrementalFeeDelta(-0.5,0,false),0);
});

test('recomputes cumulative entry-fee allocation as partial closes accumulate',()=>{
 assert.equal(calculateTargetEntryFeeAllocation(1,0.4,1),0.4);
 assert.equal(calculateTargetEntryFeeAllocation(1,0.7,1),0.7);
 assert.equal(calculateTargetEntryFeeAllocation(1,2,1),1);
});


test('applies material fee adjustments in either direction, including rebate credits',()=>{
 assert.equal(hasMaterialFeeAdjustment(0.25),true);
 assert.equal(hasMaterialFeeAdjustment(-0.75),true);
 assert.equal(hasMaterialFeeAdjustment(0),false);
 assert.equal(hasMaterialFeeAdjustment(1e-13),false);
});
