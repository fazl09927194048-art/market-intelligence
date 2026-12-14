import {
  chmodSync, closeSync, existsSync, fsyncSync, mkdirSync,
  openSync, readFileSync, renameSync, statSync, writeFileSync, writeSync,
} from 'node:fs';
import { dirname } from 'node:path';

/**
 * Optional append-only disk spool for collector events.
 * Use only on a persistent mounted volume; ephemeral disks do not survive restarts.
 *
 * This implementation fsyncs each append and the replacement file/directory
 * during acknowledgement. It assumes a single collector process owns the file.
 */
export class JsonlLiquidationSpool {
  private entryCount = 0;
  private fileBytes = 0;

  constructor(private readonly filePath: string, private readonly maxEntries = 20_000) {
    if (!filePath || !filePath.startsWith('/') || filePath.endsWith('/')) {
      throw new Error('Spool file path must be an absolute file path.');
    }
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 20_000) {
      throw new Error('Spool maxEntries must be between 1 and 20,000.');
    }
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    if (!existsSync(filePath)) writeFileSync(filePath, '', { mode: 0o600, flag: 'wx' });
    chmodSync(filePath, 0o600);
    this.entryCount = this.load().length;
    this.fileBytes = statSync(this.filePath).size;
    if (this.fileBytes > 64 * 1024 * 1024) {
      throw new Error('Persistent liquidation spool exceeds its 64 MiB safety limit.');
    }
  }

  load(): unknown[] {
    const raw = readFileSync(this.filePath, 'utf8');
    if (!raw.trim()) return [];
    const lines = raw.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    if (lines.some(line => !line.trim())) throw new Error('Persistent liquidation spool contains an empty record; refusing to discard it.');
    if (lines.length > this.maxEntries) throw new Error('Persistent liquidation spool exceeds configured capacity.');
    const parsed = lines.map((line, index) => {
      try { return JSON.parse(line) as unknown; }
      catch { throw new Error(`Persistent liquidation spool has a malformed record at line ${index + 1}; refusing to discard it.`); }
    });
    this.entryCount = parsed.length;
    return parsed;
  }

  append(value: unknown): void {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') throw new Error('Spool record is not JSON-serializable.');
    const line = serialized + '\\n';
    const addedBytes = Buffer.byteLength(line);
    if (this.fileBytes + addedBytes > 64 * 1024 * 1024) {
      throw new Error('Persistent liquidation spool reached its 64 MiB safety limit.');
    }
    if (this.entryCount >= this.maxEntries) throw new Error('Persistent liquidation spool reached its event capacity.');

    const fd = openSync(this.filePath, 'a', 0o600);
    try {
      const buffer = Buffer.from(line, 'utf8');
      let offset = 0;
      while (offset < buffer.length) {
        offset += writeSync(fd, buffer, offset, buffer.length - offset, null);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.entryCount++;
    this.fileBytes += addedBytes;
  }

  acknowledge(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid spool acknowledgement count.');
    const current = this.load();
    if (count > current.length) throw new Error('Spool acknowledgement exceeds queued event count.');
    const remaining = current.slice(count);
    const serialized = remaining.map(value => {
      const line = JSON.stringify(value);
      if (typeof line !== 'string') throw new Error('Spool contains a non-serializable record.');
      return line;
    }).join('\\n') + (remaining.length ? '\\n' : '');
    const temporary = this.filePath + '.tmp';
    const fd = openSync(temporary, 'w', 0o600);
    try {
      writeFileSync(fd, serialized, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, this.filePath);
    const directoryFd = openSync(dirname(this.filePath), 'r');
    try { fsyncSync(directoryFd); }
    finally { closeSync(directoryFd); }
    this.entryCount = remaining.length;
    this.fileBytes = statSync(this.filePath).size;
  }
}
