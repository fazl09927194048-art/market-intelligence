import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createEphemeralTurnConfig} from '../lib/turn-credentials';

test('creates short-lived Coturn REST credentials bound to an expiry and user',()=>{
 const now=1_800_000_000_000,secret='s'.repeat(40),subject='user-123';
 const result=createEphemeralTurnConfig(['turn:relay.example.com:3478','turns:relay.example.com:5349'],secret,subject,now,600);
 const expiry=Math.floor(now/1000)+600;
 const username=expiry+':'+subject;
 assert.equal(result.expiresAt,expiry);
 assert.equal(result.servers[0].username,username);
 assert.equal(result.servers[0].credential,createHmac('sha1',secret).update(username).digest('base64'));
 assert.equal(result.servers[0].urls.length,2);
});

test('rejects weak secrets, invalid URLs, subjects and lifetimes',()=>{
 assert.throws(()=>createEphemeralTurnConfig(['turn:relay.example.com'], 'short','user',1_800_000_000_000),/SHARED_SECRET/);
 assert.throws(()=>createEphemeralTurnConfig(['https://example.com'],'s'.repeat(40),'user',1_800_000_000_000),/TURN_URLS/);
 assert.throws(()=>createEphemeralTurnConfig(['turn:relay.example.com'],'s'.repeat(40),'',1_800_000_000_000),/SUBJECT/);
 assert.throws(()=>createEphemeralTurnConfig(['turn:relay.example.com'],'s'.repeat(40),'user',1_800_000_000_000,30),/LIFETIME/);
});
