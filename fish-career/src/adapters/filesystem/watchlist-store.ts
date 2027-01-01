import { readFileSync } from 'node:fs';
import { ApplicationError } from '../../domain/errors.js';
import type { WatchlistEntry, WatchlistStore } from '../../ports/stores.js';
import { type HomePaths, writeFileAtomic } from './home.js';

const isEntry = (v: unknown): v is WatchlistEntry => {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.name === 'string' &&
    typeof e.provider === 'string' &&
    typeof e.slug === 'string' &&
    e.name.trim().length > 0
  );
};

interface Loaded {
  entries: WatchlistEntry[];
  // The file exists but is not a watchlist: unparseable, or `companies` is
  // not an array. Distinct from a missing file, which is a true empty.
  unreadable: boolean;
  // Entries present in the file that isEntry rejected.
  dropped: number;
}

// The watchlist is hand-edited as often as fish writes it, so a malformed
// entry is a typo to fix, not data to discard. read() skips what it cannot
// trust, and says so, so a poll still runs over the valid entries. A file with
// no valid entry in it is reported rather than read as empty: "add companies
// first" is the wrong advice for a typo. update() refuses while anything would
// be dropped, so an add or remove never deletes the operator's own line behind
// their back.
const load = (path: string): Loaded => {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { entries: [], unreadable: false, dropped: 0 };
    }
    return { entries: [], unreadable: true, dropped: 0 };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const companies =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as { companies?: unknown }).companies
        : undefined;
    if (!Array.isArray(companies)) return { entries: [], unreadable: true, dropped: 0 };
    const entries = companies.filter(isEntry);
    return { entries, unreadable: false, dropped: companies.length - entries.length };
  } catch {
    return { entries: [], unreadable: true, dropped: 0 };
  }
};

export const fileWatchlistStore = (
  paths: HomePaths,
  onSkipped: (message: string) => void = () => {},
): WatchlistStore => {
  const malformed = (n: number): string =>
    `The watchlist at ${paths.watchlist} has ${n} malformed ${n === 1 ? 'entry' : 'entries'}`;
  const readable = (): Loaded => {
    const loaded = load(paths.watchlist);
    if (loaded.unreadable) {
      throw new ApplicationError(
        'WATCHLIST_UNREADABLE',
        `The watchlist at ${paths.watchlist} could not be read. Fix the file first.`,
      );
    }
    if (loaded.dropped > 0 && loaded.entries.length === 0) {
      throw new ApplicationError(
        'WATCHLIST_UNREADABLE',
        `${malformed(loaded.dropped)} and no valid one. Each needs a name, a provider, and a slug.`,
      );
    }
    return loaded;
  };
  return {
    async read(): Promise<WatchlistEntry[]> {
      const { entries, dropped } = readable();
      if (dropped > 0) onSkipped(`${malformed(dropped)}, skipped.`);
      return entries;
    },
    // No await between the read and the write, so overlapping calls each see
    // the one before.
    async update(change): Promise<WatchlistEntry[]> {
      const { entries, dropped } = readable();
      const next = change(entries);
      if (next === entries) return entries;
      if (dropped > 0) {
        throw new ApplicationError(
          'WATCHLIST_UNREADABLE',
          `${malformed(dropped)}; refusing to write over the file. Fix it first.`,
        );
      }
      writeFileAtomic(paths.watchlist, JSON.stringify({ companies: next }, null, 2));
      return entries;
    },
  };
};
