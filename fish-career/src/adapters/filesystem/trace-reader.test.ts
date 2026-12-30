import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TraceRecord } from '../../ports/trace-sink.js';
import { jsonlTraceReader } from './trace-reader.js';

const record = (runId: string, postingId: string): TraceRecord => ({
  at: '2026-09-25T12:00:00.000Z',
  runId,
  postingId,
  status: 'ok',
  latencyMs: 1,
  inputTokens: 0,
  outputTokens: 0,
  profileHash: 'abc',
  rubric: 1,
});

const file = (lines: string[]): string => {
  const path = join(mkdtempSync(join(tmpdir(), 'fish-traces-')), 'traces.jsonl');
  writeFileSync(path, lines.join('\n'));
  return path;
};

describe('jsonlTraceReader', () => {
  it('is empty when the trace file is missing or a limit is non-positive', async () => {
    expect(await jsonlTraceReader('/nope/traces.jsonl').recent(10)).toEqual([]);
    expect(await jsonlTraceReader(file(['{}'])).recent(0)).toEqual([]);
  });

  it('returns the tail and skips malformed lines', async () => {
    const reader = jsonlTraceReader(
      file([JSON.stringify(record('r1', 'a')), 'not json', JSON.stringify(record('r2', 'b'))]),
    );
    const recent = await reader.recent(1);
    expect(recent.map((r) => r.postingId)).toEqual(['b']);
  });

  it('filters one run and finds the latest run', async () => {
    const reader = jsonlTraceReader(
      file([
        JSON.stringify(record('r1', 'a')),
        JSON.stringify(record('r1', 'b')),
        JSON.stringify(record('r2', 'c')),
      ]),
    );
    expect((await reader.byRun('r1')).map((r) => r.postingId)).toEqual(['a', 'b']);
    const latest = await reader.latestRun();
    expect(latest?.runId).toBe('r2');
    expect(latest?.records.map((r) => r.postingId)).toEqual(['c']);
  });

  it('reads the whole file, skipping a line that is not a record', async () => {
    const reader = jsonlTraceReader(
      file([
        JSON.stringify(record('r1', 'a')),
        'null',
        JSON.stringify(record('r2', 'b')),
        '{"at":"2026-09-2',
      ]),
    );
    const { ok, records } = await reader.read();
    expect(ok).toBe(true);
    expect(records.map((r) => r.postingId)).toEqual(['a', 'b']);
  });

  it('calls only a missing or empty file empty; anything else is unreadable', async () => {
    const empty = { ok: true, records: [] };
    expect(await jsonlTraceReader('/nope/traces.jsonl').read()).toEqual(empty);
    expect(await jsonlTraceReader(file([])).read()).toEqual(empty);

    const unreadable = { ok: false, records: [] };
    expect(await jsonlTraceReader(tmpdir()).read()).toEqual(unreadable);
    expect(await jsonlTraceReader(file(['not json', 'null'])).read()).toEqual(unreadable);
  });

  it('returns null for the latest run when there are no traces', async () => {
    expect(await jsonlTraceReader(file([])).latestRun()).toBeNull();
  });

  it('reports a log it cannot read to every reader, instead of saying no run was made', async () => {
    const reader = jsonlTraceReader(file(['not json']));
    expect((await reader.read()).ok).toBe(false);
    for (const read of [reader.recent(5), reader.byRun('r1'), reader.latestRun()]) {
      await expect(read).rejects.toMatchObject({ code: 'TRACES_UNREADABLE' });
    }
  });
});
