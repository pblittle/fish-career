import { readFileSync } from 'node:fs';
import { ApplicationError } from '../../domain/errors.js';
import type { TraceRead, TraceReader } from '../../ports/trace-reader.js';
import type { TraceRecord } from '../../ports/trace-sink.js';

const parseLines = (raw: string): TraceRecord[] =>
  raw.split('\n').flatMap((line) => {
    try {
      const parsed: unknown = JSON.parse(line);
      return typeof parsed === 'object' && parsed !== null ? [parsed as TraceRecord] : [];
    } catch {
      return [];
    }
  });

// A run cut off mid-write leaves one broken line, which must not lock every
// other answer away, so broken lines are skipped. A file with nothing but
// broken lines is unreadable.
const read = (path: string): TraceRead => {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    return { ok: (err as NodeJS.ErrnoException).code === 'ENOENT', records: [] };
  }
  const records = parseLines(raw);
  return { ok: records.length > 0 || raw.trim() === '', records };
};

// The JSONL file is append-only; reading the tail means reading the whole
// file, which is fine at this scale and keeps the format replayable.
const readAll = (path: string): TraceRecord[] => {
  const { ok, records } = read(path);
  if (!ok) {
    throw new ApplicationError(
      'TRACES_UNREADABLE',
      'The log of judge calls could not be read; check state/traces.jsonl.',
    );
  }
  return records;
};

export const jsonlTraceReader = (path: string): TraceReader => ({
  async read(): Promise<TraceRead> {
    return read(path);
  },
  async recent(limit: number): Promise<TraceRecord[]> {
    if (limit <= 0) return [];
    return readAll(path).slice(-limit);
  },
  async byRun(runId: string): Promise<TraceRecord[]> {
    return readAll(path).filter((record) => record.runId === runId);
  },
  async latestRun(): Promise<{ runId: string; records: TraceRecord[] } | null> {
    const all = readAll(path);
    const last = all[all.length - 1];
    if (last === undefined) return null;
    return { runId: last.runId, records: all.filter((record) => record.runId === last.runId) };
  },
});
