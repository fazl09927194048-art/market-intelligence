import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {withSessionAdvisoryLock,ReconciliationLockUnavailableError} from '../lib/exchange/reconciliation-lock';

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}

const connectionString=process.env.TEST_DATABASE_URL;
const integrationOptions={skip:!connectionString};

test('PostgreSQL session lock rejects a concurrent connection and permits retry after release',integrationOptions,async()=>{
 if(!connectionString)return;
 const firstPool=new Pool({connectionString,max:2});
 const secondPool=new Pool({connectionString,max:2});
 const gate=deferred<void>();
 const entered=deferred<void>();
 const userId='dro-lock-integration-user';
 const namespace='dro:trade-reconciliation:integration-exchange';
 try{
  const first=withSessionAdvisoryLock(()=>firstPool.connect(),userId,namespace,async()=>{
   entered.resolve();
   await gate.promise;
   return 'first-completed';
  });
  await entered.promise;
  await assert.rejects(
   ()=>withSessionAdvisoryLock(()=>secondPool.connect(),userId,namespace,async()=>'must-not-run'),
   ReconciliationLockUnavailableError,
  );
  gate.resolve();
  assert.equal(await first,'first-completed');
  assert.equal(
   await withSessionAdvisoryLock(()=>secondPool.connect(),userId,namespace,async()=>'retry-completed'),
   'retry-completed',
  );
 }finally{
  gate.resolve();
  await Promise.all([firstPool.end(),secondPool.end()]);
 }
});

test('PostgreSQL session lock is released after a callback failure',integrationOptions,async()=>{
 if(!connectionString)return;
 const pool=new Pool({connectionString,max:2});
 const userId='dro-lock-error-integration-user';
 const namespace='dro:trade-reconciliation:error-exchange';
 try{
  await assert.rejects(
   ()=>withSessionAdvisoryLock(()=>pool.connect(),userId,namespace,async()=>{throw new Error('simulated reconciliation failure');}),
   /simulated reconciliation failure/,
  );
  assert.equal(
   await withSessionAdvisoryLock(()=>pool.connect(),userId,namespace,async()=>'recovered'),
   'recovered',
  );
 }finally{
  await pool.end();
 }
});
