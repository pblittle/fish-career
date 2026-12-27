import type { TraceRecord } from './trace-sink.js';

// The whole file, read like the other stores: one that cannot be read is
// REPORTED, not treated as empty, so a saved ranking never reads as "no jobs".
export interface TraceRead {
  ok: boolean;
  records: TraceRecord[];
}

// Reading traces back: the resource layer shows recent judge calls and the
// calls of one run, and a future evaluation report reads runs. Kept separate
// from TraceSink so a write-only destination (an observability API) can
// implement just the sink.
export interface TraceReader {
  read(): Promise<TraceRead>;
  recent(limit: number): Promise<TraceRecord[]>;
  byRun(runId: string): Promise<TraceRecord[]>;
  latestRun(): Promise<{ runId: string; records: TraceRecord[] } | null>;
}
