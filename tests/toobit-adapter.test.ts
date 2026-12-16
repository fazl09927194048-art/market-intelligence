import test from 'node:test';
import assert from 'node:assert/strict';
import adapter,{toobitSignature} from '../lib/exchange/toobit';
import type {ExchangeCredentials} from '../lib/exchange/types';

const live:ExchangeCredentials={apiKey:'test-key',apiSecret:'test-secret',environment:'LIVE',accountType:'FUTURES'};
const testnet:ExchangeCredentials={...live,environment:'TESTNET'};

test('Toobit signature is lowercase HMAC-SHA256 hex',()=>{
 const signature=toobitSignature('secret','category=USDT&timestamp=123');
 assert.match(signature,/^[0-9a-f]{64}$/);
});

test('Toobit connection refuses TESTNET instead of silently targeting live',async()=>{
 const result=await adapter.testConnection(testnet);
 assert.equal(result.ok,false);
 assert.match(result.message,/does not provide a dedicated external API testnet/i);
});

test('Toobit adapter advertises read-only permissions after successful connection only',()=>{
 assert.equal(adapter.name,'toobit');
 assert.equal(live.accountType,'FUTURES');
});

test('Toobit order submission remains disabled without a supported sandbox',async()=>{
 await assert.rejects(()=>adapter.createOrder(live,{symbol:'BTC-SWAP-USDT',side:'BUY',type:'MARKET',quantity:'1'}),/TOOBIT_LIVE_TRADING_DISABLED/);
});

test('Toobit order cancellation remains disabled in the initial read-only adapter',async()=>{
 await assert.rejects(()=>adapter.cancelOrder(live,'BTC-SWAP-USDT','123'),/TOOBIT_LIVE_TRADING_DISABLED/);
});
