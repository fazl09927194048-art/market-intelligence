import test from 'node:test';
import assert from 'node:assert/strict';

const connectionString=process.env.TEST_DATABASE_URL;

test('exchange schema initializes cleanly on PostgreSQL and includes lifecycle columns',{skip:!connectionString},async()=>{
 if(!connectionString)return;
 process.env.DATABASE_URL=connectionString;
 const {ensureExchangeSchema,db}=await import('../lib/exchange/db');
 await ensureExchangeSchema();
 const result=await db().query(
  "SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='trade_outcomes'"
 );
 const columns=new Set(result.rows.map((row:any)=>String(row.column_name)));
 assert.ok(columns.has('strategy_version'));
 assert.ok(columns.has('prediction'));
 assert.ok(columns.has('execution'));
 await db().end();
});
