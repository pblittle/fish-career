import type { TriageRow } from '../domain/answers.js';
import { ApplicationError, judgeFailedMessage, NO_JUDGE_MESSAGE } from '../domain/errors.js';
import { stale, unscored } from '../domain/ledger.js';
import { type PostingId, type PostingRecord, postingIdFromFile } from '../domain/posting.js';
import { profileHash, RUBRIC_VERSION } from '../domain/rubric.js';
import type { CareerDependencies } from './dependencies.js';
import { requireProfile } from './postings.js';
import { scorePostings } from './score-postings.js';
import { splitBySkipList } from './skip-list.js';

export interface RankInput {
  postingIds?: PostingId[];
  rescore?: boolean;
  signal?: AbortSignal;
  // Told how many postings are about to be judged, before the first call.
  onStart?: (count: number) => void;
}

export interface RankOutcome {
  rows: TriageRow[];
  errors: string[];
  scored: PostingId[];
  skipped: number;
  // Cached postings not scored because their titles are on the skip list.
  offTarget: number;
  setAside: { postingId: PostingId; company: string; title: string }[];
  // Judged again because their scores were made under an earlier profile or
  // rubric.
  stale: PostingId[];
  runId: string;
  model?: string;
}

export const rankPostings =
  (deps: CareerDependencies) =>
  async (input: RankInput = {}): Promise<RankOutcome> => {
    const profile = await requireProfile(deps);
    const records = await deps.postings.list();
    const byId = new Map(records.map((r) => [r.id, r]));
    const provenance = { profileHash: profileHash(profile), rubric: RUBRIC_VERSION };

    let candidates = records;
    let skipped = 0;
    let setAside: PostingRecord[] = [];
    let staleIds: PostingId[] = [];

    if (input.postingIds !== undefined) {
      const wanted = [...new Set(input.postingIds.map(postingIdFromFile))];
      if (wanted.length === 0) {
        throw new ApplicationError('NOTHING_TO_SCORE', 'No posting IDs were given.');
      }
      const missing = wanted.filter((id) => !byId.has(id));
      if (missing.length > 0) {
        throw new ApplicationError(
          'POSTING_NOT_FOUND',
          `No posting in the cache named ${missing.join(', ')}.`,
        );
      }
      candidates = wanted
        .map((id) => byId.get(id))
        .filter((r): r is NonNullable<typeof r> => r !== undefined);
    } else {
      // The skip list holds here too: a cached posting whose title the
      // operator never wants costs no judge call. Naming it scores it.
      const split = await splitBySkipList(deps, records);
      const { onTarget } = split;
      setAside = split.setAside;
      const ledger = await deps.ledger.read();
      if (!ledger.ok) {
        // A corrupt ledger must not become an empty one: treating it as empty
        // would rescore the whole cache at the operator's expense and then
        // overwrite the file. Refuse before any judge call; an explicit slice
        // still works because it never reads or marks the ledger.
        throw new ApplicationError(
          'LEDGER_UNREADABLE',
          'The scored ledger could not be read; fix or remove state/scored.json. Nothing was scored.',
        );
      }
      const ids = onTarget.map((r) => r.id);
      staleIds = stale(ids, ledger.entries, provenance);
      candidates = onTarget;
      if (!input.rescore) {
        const due = new Set(unscored(ids, ledger.entries, provenance));
        candidates = onTarget.filter((r) => due.has(r.id));
        skipped = onTarget.length - candidates.length;
      }
    }

    if (candidates.length === 0) {
      const listed =
        setAside.length > 0 ? `, or has a title on skip-titles.txt (${setAside.length})` : '';
      throw new ApplicationError(
        'NOTHING_TO_SCORE',
        records.length === 0
          ? 'The posting cache is empty. Fetch first.'
          : setAside.length === records.length
            ? `Every posting in the cache has a title on skip-titles.txt (${setAside.length}), so none is scored. Remove a phrase, or name a posting to score it.`
            : `Every posting in the cache has already been scored under the current profile and rubric${listed}.`,
      );
    }

    const markLedger = input.postingIds === undefined;
    if (!deps.judge) throw new ApplicationError('NO_JUDGE', NO_JUDGE_MESSAGE);
    input.onStart?.(candidates.length);
    const { rows, errors, runId, model } = await scorePostings(deps)(candidates, {
      profile,
      markLedger,
      signal: input.signal,
    });
    if (rows.length === 0) {
      throw new ApplicationError('JUDGE_FAILED', judgeFailedMessage(errors, runId));
    }
    return {
      rows,
      errors,
      scored: rows.map((r) => r.postingId),
      skipped,
      offTarget: setAside.length,
      setAside: setAside.map((r) => ({ postingId: r.id, company: r.company, title: r.title })),
      stale: staleIds,
      runId,
      model,
    };
  };
