import type { PostingId } from '../domain/posting.js';
import {
  type ArrivalPrecision,
  coverage,
  type Grade,
  precisionAtArrival,
} from '../domain/verdicts.js';
import type { CareerDependencies } from './dependencies.js';
import { gradable, requireVerdicts } from './record-verdict.js';

export interface ArrivalRow {
  postingId: PostingId;
  company: string;
  title: string;
  comp: string;
  published: string;
  location: string;
  url: string;
  label: Grade | null;
  // Null when ungraded, and for a grade stored without its time.
  gradedAt: string | null;
}

export interface ArrivalListing {
  arrivals: ArrivalRow[];
  graded: number;
  ungraded: number;
  // Ungraded postings left out because their titles are on the skip list.
  setAside: number;
}

// The arrivals are what fetch wrote to the cache; a verdict takes one out of
// the pending list. Ungraded is a state, not a miss.
export const listArrivals = (deps: CareerDependencies) => async (): Promise<ArrivalListing> => {
  const verdicts = await requireVerdicts(deps);
  const { records, setAside } = await gradable(deps, verdicts);
  const arrivals = records
    .map((r) => ({
      postingId: r.id,
      company: r.company,
      title: r.title,
      comp: r.compensation,
      published: r.published,
      location: r.location,
      url: r.url,
      label: verdicts[r.id]?.label ?? null,
      gradedAt: verdicts[r.id]?.at || null,
    }))
    .sort((a, b) => a.company.localeCompare(b.company) || a.title.localeCompare(b.title));
  const graded = arrivals.filter((a) => a.label !== null).length;
  return { arrivals, graded, ungraded: arrivals.length - graded, setAside };
};

export interface VerdictSummary {
  cached: number;
  graded: number;
  coverage: number | null;
  precision: ArrivalPrecision;
}

// Coverage is graded over gradable; precision@arrival is label >= 2 over
// graded arrivals. Both are defined in domain/verdicts.ts, including the
// floor below which the precision line reads "no read" rather than a number.
export const verdictSummary = (deps: CareerDependencies) => async (): Promise<VerdictSummary> => {
  const verdicts = await requireVerdicts(deps);
  const { records } = await gradable(deps, verdicts);
  const ids = records.map((r) => r.id);
  const graded = ids.filter((id) => verdicts[id] !== undefined).length;
  return {
    cached: ids.length,
    graded,
    coverage: coverage(graded, ids.length),
    precision: precisionAtArrival(ids, verdicts),
  };
};
