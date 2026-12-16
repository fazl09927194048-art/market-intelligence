import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateOrderNotional } from '../lib/order-pricing';

test('calculates base-quantity market notional from a valid exchange reference price',()=>{
 assert.equal(calculateOrderNotional({quantity:0.01,referencePrice:65000}),650);
});

test('accepts quote quantity without requiring a reference price',()=>{
 assert.equal(calculateOrderNotional({quoteQuantity:100}),100);
});

test('blocks base quantity when the reference price is missing or invalid',()=>{
 assert.equal(calculateOrderNotional({quantity:0.01}),null);
 assert.equal(calculateOrderNotional({quantity:0.01,referencePrice:0}),null);
 assert.equal(calculateOrderNotional({quantity:0.01,referencePrice:NaN}),null);
});

test('rejects invalid quantities and mixed quantity modes',()=>{
 assert.equal(calculateOrderNotional({quantity:0,referencePrice:100}),null);
 assert.equal(calculateOrderNotional({quantity:1,quoteQuantity:100,referencePrice:100}),null);
});
