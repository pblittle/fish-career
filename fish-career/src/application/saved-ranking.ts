// The ranking as it was last judged, rebuilt from the saved answers. It asks
// no judge and writes nothing, so a surface can show the table on every open
// without paying for it. The traces are the source rather than the ledger,
// because the ledger keeps one number and a row needs every dimension.

import {
  FAKE_JUDGE_MODEL,
  type JevAnswers,
  rowFromAnswers,
  type TriageRow,
} from '../domain/answers.js';
import { ApplicationError } from '../domain/errors.js';
import { unscored } from '../domain/ledger.js';
import type { PostingId } from '../domain/posting.js';
import { collapseGroup, variantGroups } from '../domain/ranking.js';
import { profileHash, RUBRIC_VERSION } from '../domain/rubric.js';
import type { CareerDependencies } from './dependencies.js';
import { requireProfile } from './postings.js';
import { splitBySkipList } from './skip-list.js';

export interface SavedRow extends TriageRow {
  // Scored under another profile: the next triage scores this posting again.
  stale: boolean;
  // The postings this row stands for besides its own, named in `variants`.
  foldedIds: PostingId[];
}

export interface SavedRanking {
  rows: SavedRow[];
  // Cached postings with no answer a row can be built from.
  unanswered: number;
  // Cached postings a plain triage would score now, one paid call each. It is
  // counted from the ledger, as triage counts, so it is not `unanswered` plus
  // the stale rows: a calibration answers without settling, and one row can
  // stand for several offices. Null when the ledger cannot be read.
  due: number | null;
  // Cached postings set aside because their titles are on the skip list.
  offTarget: number;
}

export const savedRanking = (deps: CareerDependencies) => async (): Promise<SavedRanking> => {
  const profile = await requireProfile(deps);
  const { ok, records } = await deps.traceReader.read();
  if (!ok) {
    throw new ApplicationError(
      'TRACES_UNREADABLE',
      'The saved answers could not be read; check state/traces.jsonl. Nothing was ranked.',
    );
  }

  // The file is append-only, so the last answer for a posting is its newest.
  // A failed call has no answers, another rubric asked other questions, and
  // the stand-in judge is not a judgment; none of them replaces a real answer.
  // An answer under the profile in use outranks a newer one under another: a
  // profile tried and taken back leaves its answers here too.
  const current = profileHash(profile);
  const newest = new Map<
    PostingId,
    { answers: JevAnswers; dontWant?: string[]; profileHash: string }
  >();
  for (const { answers, ...record } of records) {
    if (!answers || record.rubric !== RUBRIC_VERSION || record.model === FAKE_JUDGE_MODEL) continue;
    const held = newest.get(record.postingId);
    if (held?.profileHash === current && record.profileHash !== current) continue;
    newest.set(record.postingId, {
      answers,
      // Named by the list as it was asked: the profile may have changed since.
      dontWant: record.dontWant,
      profileHash: record.profileHash,
    });
  }

  const { onTarget, setAside } = await splitBySkipList(deps, await deps.postings.list());
  const answered = onTarget.flatMap((r) => {
    const saved = newest.get(r.id);
    return saved ? [rowFromAnswers(r.id, saved.answers, { ...r, dontWant: saved.dontWant })] : [];
  });

  const ledger = await deps.ledger.read();
  const ids = onTarget.map((r) => r.id);
  const made = { profileHash: current, rubric: RUBRIC_VERSION };
  return {
    rows: variantGroups(answered).map((group) => {
      const row = collapseGroup(group);
      return {
        ...row,
        stale: newest.get(row.postingId)?.profileHash !== current,
        foldedIds: row.foldedIds ?? [],
      };
    }),
    unanswered: onTarget.length - answered.length,
    due: ledger.ok ? unscored(ids, ledger.entries, made).length : null,
    offTarget: setAside.length,
  };
};
