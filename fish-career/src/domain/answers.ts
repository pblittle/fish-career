// Judge answers and the table row they become. The judge is untrusted: the
// API returns whatever the model emitted, so every probability is clamped at
// this boundary before it can reach the composite, the ledger, or the table.

import type { PostingId, PostingRecord } from './posting.js';
import { DIMENSIONS, dontWantId } from './rubric.js';

export interface JevAnswers {
  hard_blocker: { noul: number };
  [dimensionId: string]: {
    score?: number;
    confidence?: number;
    noul?: number;
  } & Record<string, unknown>;
}

// What a reader needs to act on a row without a second lookup. Absent on a row
// rebuilt from answers that were saved without the posting.
export type RowPosting = Partial<
  Pick<PostingRecord, 'location' | 'compensation' | 'url' | 'published'>
>;

export interface TriageRow extends RowPosting {
  postingId: PostingId;
  title: string;
  company: string;
  composite: number;
  dims: Record<string, { value: number; confidence: number }>;
  blocker: number;
  // How likely the job includes each thing the profile does not want. Absent
  // when the judge was not asked, which is not the same as a no.
  dontWant?: { item: string; probability: number }[];
  // The offices of the other postings this row stands for, and their IDs.
  variants?: string[];
  foldedIds?: PostingId[];
}

// The model the stand-in judge names, so its answers can be told from real ones.
export const FAKE_JUDGE_MODEL = 'fake-judge';

// Said wherever a run's scores are shown, so practice is never read as advice.
export const standInNote = (model: string | undefined): string =>
  model === FAKE_JUDGE_MODEL
    ? 'Scored by the stand-in judge (FISH_JUDGE=fake): keyword rules for practice only, not a judgment of these postings. Nothing was marked as scored.'
    : '';

const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const probability = (v: unknown): number => Math.min(1, Math.max(0, finite(v)));

export const normalized = (answers: JevAnswers, id: string): number => {
  const dim = DIMENSIONS.find((d) => d.id === id);
  if (!dim) return 0;
  return Math.min(1, Math.max(0, finite(answers[id]?.score) / (dim.criteria.length - 1)));
};

export const composite = (answers: JevAnswers): number =>
  DIMENSIONS.reduce((sum, d) => sum + d.weight * normalized(answers, d.id), 0);

// One table row from judge answers. Split out so the eval slice can be
// rebuilt from recorded answers with no network and no second copy of the
// scoring math.
export const rowFromAnswers = (
  postingId: PostingId,
  answers: JevAnswers,
  meta: { title: string; company: string; dontWant?: string[] } & RowPosting,
): TriageRow => {
  const dims: TriageRow['dims'] = {};
  for (const d of DIMENSIONS) {
    dims[d.id] = {
      value: normalized(answers, d.id),
      confidence: Math.min(1, Math.max(0, answers[d.id]?.confidence ?? 0)),
    };
  }
  return {
    postingId,
    title: meta.title,
    company: meta.company,
    ...(meta.location !== undefined && { location: meta.location }),
    ...(meta.compensation !== undefined && { compensation: meta.compensation }),
    ...(meta.url !== undefined && { url: meta.url }),
    ...(meta.published !== undefined && { published: meta.published }),
    composite: composite(answers),
    dims,
    blocker: probability(answers.hard_blocker?.noul),
    ...(meta.dontWant?.length && {
      dontWant: meta.dontWant.map((item, i) => ({
        item,
        probability: probability(answers[dontWantId(i)]?.noul),
      })),
    }),
  };
};
