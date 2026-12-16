import test from 'node:test';
import assert from 'node:assert/strict';
import {withSessionAdvisoryLock,ReconciliationLockUnavailableError} from '../lib/exchange/reconciliation-lock';

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}

test('serializes competing reconciliation attempts and releases lock after work',async()=>{
 let held=false;let releases=0;
 const connect=async()=>({
  query:async(sql:string)=>({rows:[{locked:sql.includes('pg_try_advisory_lock')?!held:(held=false,true)}]}),
  release:()=>{releases++;},
 });
 const gate=deferred<void>();const entered=deferred<void>();
 const first=withSessionAdvisoryLock(connect,'user-1','exchange-1',async()=>{held=true;entered.resolve();await gate.promise;return 'first';});
 await entered.promise;
 await assert.rejects(()=>withSessionAdvisoryLock(connect,'user-1','exchange-1',async()=>'second'),ReconciliationLockUnavailableError);
 gate.resolve();
 assert.equal(await first,'first');
 assert.equal(held,false);
 assert.equal(releases,2);
});

test('releases the acquired lock when the reconciliation callback throws',async()=>{
 let released=false;
 const connect=async()=>({query:async()=>({rows:[{locked:true}]}),release:()=>{released=true;}});
 await assert.rejects(()=>withSessionAdvisoryLock(connect,'u','e',async()=>{throw new Error('work failed');}),/work failed/);
 assert.equal(released,true);
});

test('destroys the connection if advisory unlock fails',async()=>{
 let releaseArg:unknown;
 const connect=async()=>({query:async(sql:string)=>{if(sql.includes('pg_advisory_unlock'))throw new Error('unlock failed');return {rows:[{locked:true}]};},release:(arg?:Error|boolean)=>{releaseArg=arg;}});
 assert.equal(await withSessionAdvisoryLock(connect,'u','e',async()=>'ok'),'ok');
 assert.equal(releaseArg,true);
});

test('does not run work when the advisory lock is unavailable',async()=>{
 let workCalled=false;let released=false;
 const connect=async()=>({query:async()=>({rows:[{locked:false}]}),release:()=>{released=true;}});
 await assert.rejects(()=>withSessionAdvisoryLock(connect,'u','e',async()=>{workCalled=true;}),ReconciliationLockUnavailableError);
 assert.equal(workCalled,false);
 assert.equal(released,true);
});

test('destroys the connection if PostgreSQL reports that the session lock was not released',async()=>{
 let releaseArg:unknown;
 const connect=async()=>({
  query:async(sql:string)=>({rows:[{locked:sql.includes('pg_try_advisory_lock')?true:false,unlocked:false}]}),
  release:(arg?:Error|boolean)=>{releaseArg=arg;},
 });
 assert.equal(await withSessionAdvisoryLock(connect,'u','e',async()=>'ok'),'ok');
 assert.equal(releaseArg,true);
});
