import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoundedScheduler } from '../lib/dro-analysis-scheduler';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('scheduler never exceeds configured concurrency and drains queued tasks FIFO', async () => {
  const scheduler = createBoundedScheduler({ maxConcurrent: 2, maxQueued: 3 });
  const first = deferred<string>();
  const second = deferred<string>();
  const order: number[] = [];
  const a = scheduler.run(() => { order.push(1); return first.promise; });
  const b = scheduler.run(() => { order.push(2); return second.promise; });
  const c = scheduler.run(() => { order.push(3); return 'third'; });

  await Promise.resolve();
  assert.deepEqual(order, [1, 2]);
  assert.deepEqual(scheduler.getStats(), { active: 2, queued: 1, maxConcurrent: 2, maxQueued: 3 });
  first.resolve('first');
  assert.equal(await a, 'first');
  assert.equal(await c, 'third');
  second.resolve('second');
  assert.equal(await b, 'second');
  assert.deepEqual(order, [1, 2, 3]);
  assert.deepEqual(scheduler.getStats(), { active: 0, queued: 0, maxConcurrent: 2, maxQueued: 3 });
});

test('scheduler rejects overload instead of growing an unbounded queue', async () => {
  const scheduler = createBoundedScheduler({ maxConcurrent: 1, maxQueued: 1 });
  const gate = deferred<void>();
  const active = scheduler.run(() => gate.promise);
  await Promise.resolve();
  const queued = scheduler.run(() => 'queued');
  await assert.rejects(scheduler.run(() => 'overflow'), /DRO_ANALYSIS_QUEUE_FULL/);
  gate.resolve();
  await active;
  assert.equal(await queued, 'queued');
});

test('a rejected task releases its slot and does not block later work', async () => {
  const scheduler = createBoundedScheduler({ maxConcurrent: 1, maxQueued: 2 });
  const failed = scheduler.run(() => { throw new Error('task failed'); });
  const next = scheduler.run(() => 'recovered');
  await assert.rejects(failed, /task failed/);
  assert.equal(await next, 'recovered');
  assert.equal(scheduler.getStats().active, 0);
});

test('scheduler validates its concurrency and queue bounds', () => {
  assert.throws(() => createBoundedScheduler({ maxConcurrent: 0, maxQueued: 1 }), /maxConcurrent/);
  assert.throws(() => createBoundedScheduler({ maxConcurrent: 1, maxQueued: -1 }), /maxQueued/);
});
