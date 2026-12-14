import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Optional append-only disk spool for collector events.
 * Use only on a persistent mounted volume; ephemeral disks do not survive restarts.
 */
export class JsonlLiquidationSpool {
  private entryCount = 0;

  constructor(private readonly filePath: string, private readonly maxEntries = 20_000) {
    if (!filePath || !filePath.startsWith('/')) throw new Error('Spool file path must be absolute.');
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    if (!existsSync(filePath)) writeFileSync(filePath, '', { mode: 0o600 });
    this.entryCount = this.load().length;
  }

  load(): unknown[] {
    const raw = readFileSync(this.filePath, 'utf8');
    if (!raw.trim()) return [];
    const lines = raw.split('\n').filter(Boolean);
    if (lines.length > this.maxEntries) throw new Error('Persistent liquidation spool exceeds configured capacity.');
    const parsed = lines.map((line, index) => {
      try { return JSON.parse(line) as unknown; }
      catch { throw new Error(`Persistent liquidation spool has a malformed record at line ${index + 1}; refusing to discard it.`); }
    });
    this.entryCount = parsed.length;
    return parsed;
  }

  append(value: unknown): void {
    const currentBytes = readFileSync(this.filePath).byteLength;
    const line = JSON.stringify(value);
    if (currentBytes + Buffer.byteLength(line) + 1 > 64 * 1024 * 1024) {
      throw new Error('Persistent liquidation spool reached its 64 MiB safety limit.');
    }
    if (this.entryCount >= this.maxEntries) throw new Error('Persistent liquidation spool reached its event capacity.');
    appendFileSync(this.filePath, line + '\n', { mode: 0o600 });
    this.entryCount++;
  }

  acknowledge(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid spool acknowledgement count.');
    const remaining = this.load().slice(count);
    const temporary = this.filePath + '.tmp';
    writeFileSync(temporary, remaining.map(value => JSON.stringify(value)).join('\n') + (remaining.length ? '\n' : ''), { mode: 0o600 });
    renameSync(temporary, this.filePath);
    this.entryCount = remaining.length;
  }
}
