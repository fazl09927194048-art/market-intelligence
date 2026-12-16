import test from 'node:test';
import assert from 'node:assert/strict';
import {checkLearningWriteAccess} from '../lib/learning-auth';

test('accepts the configured Bearer token for learning writes',()=>{
 const request=new Request('https://example.test',{headers:{authorization:'Bearer secret-token'}});
 assert.deepEqual(checkLearningWriteAccess(request,{token:'secret-token',production:true}),{allowed:true,configured:true});
});

test('accepts the dedicated learning token header',()=>{
 const request=new Request('https://example.test',{headers:{'x-dro-learning-token':'secret-token'}});
 assert.deepEqual(checkLearningWriteAccess(request,{token:'secret-token',production:true}),{allowed:true,configured:true});
});

test('rejects missing or incorrect tokens in production',()=>{
 const missing=new Request('https://example.test');
 const wrong=new Request('https://example.test',{headers:{authorization:'Bearer wrong'}});
 assert.deepEqual(checkLearningWriteAccess(missing,{token:'secret-token',production:true}),{allowed:false,configured:true});
 assert.deepEqual(checkLearningWriteAccess(wrong,{token:'secret-token',production:true}),{allowed:false,configured:true});
});

test('fails closed in production when no learning token is configured',()=>{
 const request=new Request('https://example.test');
 assert.deepEqual(checkLearningWriteAccess(request,{token:'',production:true}),{allowed:false,configured:false});
});

test('keeps local development usable without a learning token',()=>{
 const request=new Request('https://example.test');
 assert.deepEqual(checkLearningWriteAccess(request,{token:'',production:false}),{allowed:true,configured:false});
});
