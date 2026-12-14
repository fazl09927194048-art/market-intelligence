import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Optional append-only disk spool for collector events.
 * Use only on a persistent mounted volume; ephemeral disks do not survive restarts.
 */
export class JsonlLiquidationSpool {
  private entryCount = 0;
  private fileBytes = 0;

  constructor(private readonly filePath: string, private readonly maxEntries = 20_000) {
    if (!filePath || !filePath.startsWith('/')) throw new Error('Spool file path must be absolute.');
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    if (!existsSync(filePath)) writeFileSync(filePath, '', { mode: 0o600 });
    this.entryCount = this.load().length;
    this.fileBytes = statSync(this.filePath).size;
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
    const line = JSON.stringify(value);
    const addedBytes = Buffer.byteLength(line) + 1;
    if (this.fileBytes + addedBytes > 64 * 1024 * 1024) {
      throw new Error('Persistent liquidation spool reached its 64 MiB safety limit.');
    }
    if (this.entryCount >= this.maxEntries) throw new Error('Persistent liquidation spool reached its event capacity.');
    appendFileSync(this.filePath, line + '\n', { mode: 0o600 });
    this.entryCount++;
    this.fileBytes += addedBytes;
  }

  acknowledge(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid spool acknowledgement count.');
    const current = this.load();
    if (count > current.length) throw new Error('Spool acknowledgement exceeds queued event count.');
    const remaining = current.slice(count);
    const temporary = this.filePath + '.tmp';
    writeFileSync(temporary, remaining.map(value => JSON.stringify(value)).join('\n') + (remaining.length ? '\n' : ''), { mode: 0o600 });
    renameSync(temporary, this.filePath);
    this.entryCount = remaining.length;
    this.fileBytes = statSync(this.filePath).size;
  }
}
