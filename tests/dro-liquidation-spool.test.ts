import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonlLiquidationSpool } from '../lib/dro-liquidation-spool';

test('spool replays queued records and acknowledges only persisted prefix', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dro-spool-'));
  try {
    const file = join(dir, 'events.jsonl');
    const spool = new JsonlLiquidationSpool(file, 5);
    spool.append({ id: 1 });
    spool.append({ id: 2 });
    assert.deepEqual(spool.load(), [{ id: 1 }, { id: 2 }]);
    spool.acknowledge(1);
    assert.deepEqual(spool.load(), [{ id: 2 }]);
    spool.acknowledge(1);
    assert.deepEqual(spool.load(), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('spool refuses malformed records and capacity overflow', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dro-spool-'));
  try {
    const file = join(dir, 'events.jsonl');
    const spool = new JsonlLiquidationSpool(file, 1);
    spool.append({ id: 1 });
    assert.throws(() => spool.append({ id: 2 }), /capacity/);
    writeFileSync(file, '{broken\n');
    assert.throws(() => spool.load(), /malformed record/);
    assert.equal(readFileSync(file, 'utf8'), '{broken\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('spool rejects blank records and values that cannot be represented as JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dro-spool-'));
  try {
    const file = join(dir, 'events.jsonl');
    const spool = new JsonlLiquidationSpool(file, 3);
    assert.throws(() => spool.append(undefined), /JSON-serializable/);
    writeFileSync(file, '{"id":1}\\n\\n');
    assert.throws(() => spool.load(), /empty record/);
    assert.equal(readFileSync(file, 'utf8'), '{"id":1}\\n\\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
