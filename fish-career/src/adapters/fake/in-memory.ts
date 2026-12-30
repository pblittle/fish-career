// In-memory adapters. The tests run the complete workflow through these,
// which is the proof that the application core does not depend on the
// filesystem, the network, or the clock.

import type { CalibrationRecord } from '../../domain/calibration.js';
import type { LedgerEntry, LedgerProvenance, LedgerRead } from '../../domain/ledger.js';
import {
  type Posting,
  type PostingId,
  type PostingRecord,
  postingIdOf,
} from '../../domain/posting.js';
import type { Preference } from '../../domain/preferences.js';
import { createSeededRandom, type RandomSource } from '../../domain/random.js';
import type { Verdict, VerdictRead } from '../../domain/verdicts.js';
import type { Clock } from '../../ports/clock.js';
import type { Ledger } from '../../ports/ledger.js';
import type { PostingRepository } from '../../ports/posting-repository.js';
import type {
  CalibrationStore,
  PendingCalibration,
  PreferencesStore,
  ProfileStore,
  SeenEntry,
  SeenRead,
  SeenStore,
  SkipTitlesStore,
  VerdictStore,
  WatchlistEntry,
  WatchlistStore,
} from '../../ports/stores.js';
import type { TraceReader } from '../../ports/trace-reader.js';
import type { TraceRecord, TraceSink } from '../../ports/trace-sink.js';

export const memoryProfileStore = (initial = ''): ProfileStore => {
  let value = initial;
  return {
    async read() {
      return value;
    },
    async write(content) {
      value = content;
    },
  };
};

export const memoryWatchlistStore = (initial: WatchlistEntry[] = []): WatchlistStore => {
  let entries = [...initial];
  return {
    async read() {
      return [...entries];
    },
    async update(change) {
      const before = entries;
      entries = change(before);
      return before;
    },
  };
};

export const memoryPreferencesStore = (initial: Preference[] = []): PreferencesStore => ({
  async read() {
    return [...initial];
  },
});

// Mutable, so a test can delete a phrase between polls.
export const memorySkipTitlesStore = (
  initial: string[] = [],
): SkipTitlesStore & {
  phrases: string[];
} => {
  const store = {
    phrases: [...initial],
    async read() {
      return [...store.phrases];
    },
  };
  return store;
};

export const memoryCalibrationStore = (): CalibrationStore & {
  records: CalibrationRecord[];
} => {
  const records: CalibrationRecord[] = [];
  let pending: PendingCalibration | null = null;
  return {
    records,
    async save(record) {
      // One record per time, as one file per time.
      const same = records.findIndex((r) => r.at === record.at);
      if (same === -1) records.push(record);
      else records[same] = record;
    },
    async latest() {
      return [...records].sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null;
    },
    async savePending(next) {
      pending = next;
    },
    async readPending() {
      return pending;
    },
  };
};

export const memorySeenStore = (initial: Record<string, SeenEntry> = {}): SeenStore => {
  let seen = { ...initial };
  return {
    async read(): Promise<SeenRead> {
      return { ok: true, seen: { ...seen } };
    },
    async write(next) {
      seen = { ...next };
    },
  };
};

export const memoryVerdictStore = (initial: Record<PostingId, Verdict> = {}): VerdictStore => {
  const verdicts: Record<PostingId, Verdict> = { ...initial };
  return {
    async read(): Promise<VerdictRead> {
      return { ok: true, verdicts: { ...verdicts } };
    },
    async save(verdict) {
      // Latest-wins: one record per posting, no history.
      verdicts[verdict.postingId] = verdict;
    },
  };
};

// A ledger whose file cannot be read: read() reports it and mark() refuses,
// exactly as the filesystem adapter does, so use cases can be tested against
// the refusal without a real corrupt file.
export const corruptLedger = (): Ledger => ({
  async read(): Promise<LedgerRead> {
    return { ok: false, entries: {} };
  },
  async mark(): Promise<void> {
    throw new Error('The scored ledger could not be read; refusing to overwrite it.');
  },
});

// The seen-index twin of corruptLedger: read() reports the file as unreadable
// so fetch and recall can be tested against the refusal without a real file.
export const corruptSeenStore = (): SeenStore => ({
  async read(): Promise<SeenRead> {
    return { ok: false, seen: {} };
  },
  async write(): Promise<void> {
    throw new Error('The seen index could not be read; refusing to overwrite it.');
  },
});

export const memoryLedger = (initial: Record<PostingId, LedgerEntry> = {}): Ledger => {
  const entries = { ...initial };
  return {
    async read(): Promise<LedgerRead> {
      return { ok: true, entries: { ...entries } };
    },
    async mark(scores: Record<PostingId, number>, provenance: LedgerProvenance) {
      const at = new Date().toISOString();
      for (const [id, score] of Object.entries(scores)) {
        entries[id] = {
          score: Math.round(score * 1000) / 1000,
          profileHash: provenance.profileHash,
          rubric: provenance.rubric,
          at,
        };
      }
    },
  };
};

export const memoryPostingRepository = (initial: PostingRecord[] = []): PostingRepository => {
  const records = new Map(initial.map((r) => [r.id, r]));
  return {
    async list() {
      return [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
    },
    async get(id) {
      return records.get(id) ?? null;
    },
    async save(company: string, posting: Posting): Promise<PostingId> {
      const id = postingIdOf(company, posting.key);
      // The same header format the filesystem adapter writes, so fakes and the
      // real cache are interchangeable for the judge.
      const text = [
        `TITLE: ${posting.title}`,
        `COMPANY: ${company}`,
        `LOCATION: ${posting.location}${posting.workplace ? ` (${posting.workplace})` : ''}`,
        `COMPENSATION: ${posting.comp || 'not stated'}`,
        ...(posting.category ? [`CATEGORY: ${posting.category}`] : []),
        `URL: ${posting.url}`,
        `PUBLISHED: ${posting.date}`,
        '',
        posting.text,
        '',
      ].join('\n');
      records.set(id, {
        id,
        file: `${id}.txt`,
        title: posting.title,
        company,
        location: posting.location,
        compensation: posting.comp,
        url: posting.url,
        published: posting.date,
        text,
      });
      return id;
    },
  };
};

export const memoryTraceSink = (): TraceSink & { records: TraceRecord[] } => {
  const records: TraceRecord[] = [];
  return {
    records,
    async write(record) {
      records.push(record);
    },
  };
};

export const memoryTraceReader = (
  records: TraceRecord[] = [],
): TraceReader & { records: TraceRecord[] } => ({
  records,
  async read() {
    return { ok: true, records: [...records] };
  },
  async recent(limit: number) {
    if (limit <= 0) return [];
    return records.slice(-limit);
  },
  async byRun(runId: string) {
    return records.filter((record) => record.runId === runId);
  },
  async latestRun() {
    const last = records[records.length - 1];
    if (last === undefined) return null;
    return { runId: last.runId, records: records.filter((r) => r.runId === last.runId) };
  },
});

export const fixedClock = (iso: string): Clock => ({ now: () => new Date(iso) });

export const seededRandom = (seed: number): RandomSource => createSeededRandom(seed);
