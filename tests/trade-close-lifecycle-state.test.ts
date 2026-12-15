import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleState,validTransition} from '../lib/exchange/lifecycle-state';

test('close order moves from CLOSING to PARTIALLY_FILLED and then CLOSED',()=>{
 const partial=lifecycleState('PARTIALLY_FILLED','CLOSING',0.4,1,true);
 assert.equal(partial,'PARTIALLY_FILLED');
 assert.equal(validTransition('CLOSING',partial),true);
 const done=lifecycleState('FILLED','PARTIALLY_FILLED',1,1,true);
 assert.equal(done,'CLOSED');
 assert.equal(validTransition(partial,done),true);
});

test('ordinary entry order remains PARTIALLY_FILLED and does not become CLOSED',()=>{
 assert.equal(lifecycleState('PARTIALLY_FILLED','ACKNOWLEDGED',0.4,1,false),'PARTIALLY_FILLED');
 assert.equal(lifecycleState('FILLED','PARTIALLY_FILLED',1,1,false),'FILLED');
});

test('terminal cancellation of a close order remains terminal without closing the parent position',()=>{
 assert.equal(lifecycleState('CANCELED','PARTIALLY_FILLED',0.4,1,true),'CANCELED');
 assert.equal(validTransition('PARTIALLY_FILLED','CANCELED'),true);
});


test('a filled entry order does not mark an already-closing position closed',()=>{
 assert.equal(lifecycleState('FILLED','CLOSING',1,1,false),'CLOSING');
});

test('remaining quantity tracks open position for entries and order remainder for exits',()=>{
 const {remainingPositionQuantity}=require('../lib/exchange/lifecycle-state');
 assert.equal(remainingPositionQuantity(false,1,1,0.4),0.6);
 assert.equal(remainingPositionQuantity(true,1,0.4,0),0.6);
});
