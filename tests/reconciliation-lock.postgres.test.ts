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

test('PostgreSQL session termination releases the lock and allows recovery',integrationOptions,async()=>{
 if(!connectionString)return;
 const ownerPool=new Pool({connectionString,max:2});
 const recoveryPool=new Pool({connectionString,max:2});
 const entered=deferred<void>();
 const gate=deferred<void>();
 const userId='dro-lock-terminated-user';
 const namespace='dro:trade-reconciliation:terminated-exchange';
 let backendPid:number|undefined;
 try{
  const first=withSessionAdvisoryLock(async()=>{
   const client=await ownerPool.connect();
   // A forcibly terminated PostgreSQL backend emits a PoolClient 'error'.
   // Consume that expected socket error so node:test does not report it as
   // an uncaught exception; the lock runner still observes unlock failure.
   client.on('error',()=>{});
   const pid=await client.query('SELECT pg_backend_pid() AS pid');
   backendPid=Number(pid.rows[0]?.pid);
   return client;
  },userId,namespace,async()=>{
   entered.resolve();
   await gate.promise;
   return 'terminated-session-finished';
  });
  await entered.promise;
  assert.ok(backendPid);
  const terminated=await recoveryPool.query('SELECT pg_terminate_backend($1) AS terminated',[backendPid]);
  assert.equal(terminated.rows[0]?.terminated,true);
  gate.resolve();
  assert.equal(await first,'terminated-session-finished');
  assert.equal(
   await withSessionAdvisoryLock(()=>recoveryPool.connect(),userId,namespace,async()=>'recovered-after-termination'),
   'recovered-after-termination',
  );
 }finally{
  gate.resolve();
  await Promise.all([ownerPool.end(),recoveryPool.end()]);
 }
});
