import { type CalibrationRecord, type SlicePosting, spearman } from '../domain/calibration.js';
import { ApplicationError, judgeFailedMessage, NO_JUDGE_MESSAGE } from '../domain/errors.js';
import type { PostingId } from '../domain/posting.js';
import { createSeededRandom } from '../domain/random.js';
import { profileHash, RUBRIC_VERSION } from '../domain/rubric.js';
import type { CareerDependencies } from './dependencies.js';
import { listPostings, requireProfile } from './postings.js';
import { scorePostings } from './score-postings.js';
import { splitBySkipList } from './skip-list.js';

export interface CalibrationStart {
  postingIds: PostingId[];
  seed: number;
  startedAt: string;
  // The same postings with what a person needs to rank them, and no scores.
  slice: SlicePosting[];
}

export interface CalibrationResult {
  record: CalibrationRecord;
  errors: string[];
  // The calibration a rescore is compared with.
  previous?: CalibrationRecord;
}

const describeSlice = async (
  deps: CareerDependencies,
  postingIds: PostingId[],
): Promise<SlicePosting[]> => {
  const cached = new Map((await listPostings(deps)()).map((p) => [p.postingId, p]));
  return postingIds.map((postingId) => {
    const p = cached.get(postingId);
    return {
      postingId,
      company: p?.company ?? '',
      title: p?.title ?? '',
      location: p?.location ?? '',
      compensation: p?.compensation ?? '',
      url: p?.url ?? '',
    };
  });
};

// The slice waiting for an order, exactly as it was drawn.
export const pendingCalibration =
  (deps: CareerDependencies) => async (): Promise<CalibrationStart | null> => {
    const pending = await deps.calibrations.readPending();
    return pending && { ...pending, slice: await describeSlice(deps, pending.postingIds) };
  };

// Draw a stratified slice: one posting per company per round, shuffled with a
// recorded seed, so the same slice can be redrawn and a disagreement
// re-examined. With fewer companies than the requested count, later rounds
// take a second and third posting from the same company rather than refusing
// to draw.
export const startCalibration =
  (deps: CareerDependencies) =>
  async (input: { count?: number; seed?: number } = {}): Promise<CalibrationStart> => {
    const count = Math.max(2, input.count ?? 10);
    // Submitting needs both, and by then a person has ranked the slice.
    await requireProfile(deps);
    if (!deps.judge) throw new ApplicationError('NO_JUDGE', NO_JUDGE_MESSAGE);
    const { onTarget: records } = await splitBySkipList(deps, await deps.postings.list());
    if (records.length < 2) {
      throw new ApplicationError(
        'NOTHING_TO_SCORE',
        'A calibration needs at least two cached postings with titles not on skip-titles.txt; fetch postings first.',
      );
    }
    const byCompany = new Map<string, typeof records>();
    for (const record of records) {
      byCompany.set(record.company, [...(byCompany.get(record.company) ?? []), record]);
    }
    const seed = input.seed ?? deps.clock.now().getTime();
    const random = createSeededRandom(seed);
    const companies = random.shuffle([...byCompany.keys()]);
    const groups = companies.map((company) => random.shuffle([...(byCompany.get(company) ?? [])]));
    const postingIds: PostingId[] = [];
    for (let round = 0; postingIds.length < count; round += 1) {
      let added = false;
      for (const group of groups) {
        const pick = group[round];
        if (pick === undefined) continue;
        postingIds.push(pick.id);
        added = true;
        if (postingIds.length >= count) break;
      }
      if (!added) break;
    }
    const startedAt = deps.clock.now().toISOString();
    await deps.calibrations.savePending({ postingIds, seed, startedAt });
    return { postingIds, seed, startedAt, slice: await describeSlice(deps, postingIds) };
  };

const measure = async (
  deps: CareerDependencies,
  postingIds: PostingId[],
  humanRanking: PostingId[],
): Promise<{ record: CalibrationRecord; errors: string[]; runId: string }> => {
  // Stamped when it begins, as a submitted order is, so a rescore that outlives
  // the submit of a newer slice does not become the latest.
  const at = deps.clock.now().toISOString();
  const profile = await requireProfile(deps);
  const records = await deps.postings.list();
  const byId = new Map(records.map((r) => [r.id, r]));
  const { rows, errors, runId, model } = await scorePostings(deps)(
    postingIds
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => r !== undefined)
      // Scored in ID order so composite ties resolve the same way every run,
      // whatever order the slice was drawn in.
      .sort((a, b) => a.id.localeCompare(b.id)),
    { profile },
  );
  // A posting that failed to score cannot be ranked; including it as -1 would
  // silently corrupt the correlation, so it is excluded and reported. The
  // record still keeps the whole order: a person made it, and the next rescore
  // needs all of it.
  const scoredIds = new Set(rows.map((r) => r.postingId));
  const human = humanRanking.filter((id) => scoredIds.has(id));
  const excluded = humanRanking.length - human.length;
  if (excluded > 0 && rows.length > 0) {
    errors.push(
      `${excluded} of the ranked postings could not be scored and were excluded from the correlation.`,
    );
  }
  const rho = spearman(
    human.map((_, i) => i),
    human.map((id) => rows.findIndex((r) => r.postingId === id)),
  );
  return {
    record: {
      at,
      postingIds,
      humanRanking,
      rho,
      rows,
      profileHash: profileHash(profile),
      rubric: RUBRIC_VERSION,
      model,
    },
    errors,
    runId,
  };
};

export const submitCalibration =
  (deps: CareerDependencies) =>
  async (input: { ranking: PostingId[] }): Promise<CalibrationResult> => {
    const pending = await deps.calibrations.readPending();
    if (!pending) {
      throw new ApplicationError(
        'NO_PENDING_CALIBRATION',
        'No calibration is pending; start one first.',
      );
    }
    // The ranking must be a permutation of the slice: a repeated posting or
    // one from outside it would corrupt the stored human ranking, which no
    // rescore can repair. A typo is both outside and missing, so every problem
    // is named at once.
    const slice = new Set(pending.postingIds);
    const { ranking } = input;
    const problems = [
      ['Named twice', ranking.filter((id, i) => ranking.indexOf(id) !== i)],
      ['Not in the slice', ranking.filter((id) => !slice.has(id))],
      ['Missing', pending.postingIds.filter((id) => !ranking.includes(id))],
    ].flatMap(([problem, ids]) =>
      ids.length > 0 ? [`${problem}: ${[...new Set(ids)].join(', ')}.`] : [],
    );
    if (problems.length > 0) {
      throw new ApplicationError(
        'INVALID_RANKING',
        `The ranking must name every posting in the slice exactly once. ${problems.join(' ')}`,
      );
    }
    // The order is on disk before the first paid call: a person made it, and
    // whatever stops the measurement, a rescore can still make it.
    const at = deps.clock.now().toISOString();
    await deps.calibrations.save({
      at,
      postingIds: pending.postingIds,
      humanRanking: ranking,
      rho: null,
      rows: [],
    });
    const { record, errors } = await measure(deps, pending.postingIds, ranking);
    const measured = { ...record, at };
    await deps.calibrations.save(measured);
    return { record: measured, errors };
  };

export const rescoreCalibration =
  (deps: CareerDependencies) => async (): Promise<CalibrationResult> => {
    const latest = await deps.calibrations.latest();
    if (!latest) {
      throw new ApplicationError(
        'NO_CALIBRATION_HISTORY',
        'No calibration on record yet; start one first.',
      );
    }
    const cached = new Set((await deps.postings.list()).map((r) => r.id));
    if (!latest.postingIds.some((id) => cached.has(id))) {
      throw new ApplicationError(
        'POSTING_NOT_FOUND',
        'None of the postings in the latest calibration is still in the cache, so there is nothing to score again. Start a new one.',
      );
    }
    const { record, errors, runId } = await measure(deps, latest.postingIds, latest.humanRanking);
    // Nothing was measured, so the last measurement stays the latest.
    if (record.rows.length === 0) {
      throw new ApplicationError('JUDGE_FAILED', judgeFailedMessage(errors, runId));
    }
    await deps.calibrations.save(record);
    return { record, errors, previous: latest };
  };
