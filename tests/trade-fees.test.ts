import test from 'node:test';
import assert from 'node:assert/strict';
import {convertFillsToQuoteFees,splitTradingSymbol,calculateEntryFeeAllocation,calculateUnallocatedEntryFees,calculateTargetEntryFeeAllocation} from '../lib/trade-fees';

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


test('recomputes cumulative entry-fee allocation as partial closes accumulate',()=>{
 assert.equal(calculateTargetEntryFeeAllocation(1,0.4,1),0.4);
 assert.equal(calculateTargetEntryFeeAllocation(1,0.7,1),0.7);
 assert.equal(calculateTargetEntryFeeAllocation(1,2,1),1);
});
