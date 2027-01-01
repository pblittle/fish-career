import { ApplicationError } from '../domain/errors.js';
import { type PostingId, postingIdFromFile } from '../domain/posting.js';
import { profileHash, RUBRIC_VERSION } from '../domain/rubric.js';
import { type Grade, isGrade, type Verdict } from '../domain/verdicts.js';
import type { CareerDependencies } from './dependencies.js';
import { splitBySkipList } from './skip-list.js';

export interface RecordVerdictResult {
  verdict: Verdict;
  replaced: boolean;
  // The grade it replaced.
  previousLabel?: Grade;
  graded: number;
  pending: number;
}

// The verdict store is human ground truth, so a corrupt read is a refusal,
// not a reset: recording over it would destroy judgments that no rescore can
// reproduce. The ledger can treat corruption as empty because scores are
// recomputable; verdicts are not.
export const requireVerdicts = async (
  deps: CareerDependencies,
): Promise<Record<PostingId, Verdict>> => {
  const read = await deps.verdicts.read();
  if (!read.ok) {
    throw new ApplicationError(
      'VERDICTS_UNREADABLE',
      'The verdict store could not be read; fix or remove state/verdicts.json. Nothing was recorded or measured.',
    );
  }
  return read.verdicts;
};

// The postings a grade is about: every graded one, and each ungraded one whose
// title is not on the skip list. A title the operator never wants is not
// waiting for a grade, and a grade already given stays.
export const gradable = async (deps: CareerDependencies, verdicts: Record<PostingId, Verdict>) => {
  const { onTarget, setAside } = await splitBySkipList(deps, await deps.postings.list());
  const graded = setAside.filter((r) => verdicts[r.id] !== undefined);
  return { records: [...onTarget, ...graded], setAside: setAside.length - graded.length };
};

export const recordVerdict =
  (deps: CareerDependencies) =>
  async (input: { postingId: PostingId; label: number }): Promise<RecordVerdictResult> => {
    const postingId = postingIdFromFile(input.postingId);
    if (!isGrade(input.label)) {
      throw new ApplicationError(
        'INVALID_GRADE',
        `A verdict label is 0, 1, 2, or 3; got ${String(input.label)}.`,
      );
    }
    const posting = await deps.postings.get(postingId);
    if (!posting) {
      throw new ApplicationError(
        'POSTING_NOT_FOUND',
        `No posting in the cache named ${postingId}.`,
      );
    }
    const verdicts = await requireVerdicts(deps);
    // A grade outlives the profile it was made under, so one stamped with an
    // empty profile could never say what it was made against.
    const profile = await deps.profile.read();
    if (!profile.trim()) {
      throw new ApplicationError(
        'NO_PROFILE',
        'No profile yet. Write one first: every grade records the profile it was made under. Nothing was recorded.',
      );
    }
    const verdict: Verdict = {
      postingId,
      label: input.label,
      profileHash: profileHash(profile),
      rubric: RUBRIC_VERSION,
      at: deps.clock.now().toISOString(),
    };
    const previousLabel = verdicts[postingId]?.label;
    // The counts describe the whole cache: graded is every cached posting with
    // a verdict, pending is what the arrivals list still shows. They are read
    // before the save, so a refusal means no grade was recorded.
    const { records } = await gradable(deps, { ...verdicts, [postingId]: verdict });
    await deps.verdicts.save(verdict);
    const graded = records.filter((r) => verdicts[r.id] !== undefined || r.id === postingId).length;
    return {
      verdict,
      replaced: previousLabel !== undefined,
      previousLabel,
      graded,
      pending: records.length - graded,
    };
  };
