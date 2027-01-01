import { ApplicationError } from '../domain/errors.js';
import { stale } from '../domain/ledger.js';
import { type PostingId, type PostingRecord, postingIdFromFile } from '../domain/posting.js';
import { dontWant, profileHash, RUBRIC_VERSION } from '../domain/rubric.js';
import type { Grade } from '../domain/verdicts.js';
import type { CareerDependencies } from './dependencies.js';
import { splitBySkipList } from './skip-list.js';

export interface PostingSummary {
  postingId: PostingId;
  title: string;
  company: string;
  location: string;
  compensation: string;
  url: string;
  published: string;
  // The operator's grade and when it was given; null when ungraded, and both
  // absent when the grades cannot be read.
  label?: Grade | null;
  gradedAt?: string | null;
}

// Every score is a judgment against the profile, so nothing is scored without
// one. Blank lines are not a profile.
export const requireProfile = async (deps: CareerDependencies): Promise<string> => {
  const profile = await deps.profile.read();
  if (!profile.trim()) {
    throw new ApplicationError(
      'NO_PROFILE',
      'No profile yet. Write one first: every score is a judgment against it.',
    );
  }
  return profile;
};

export const getProfile = (deps: CareerDependencies) => async (): Promise<string> =>
  deps.profile.read();

export interface ProfileUpdate {
  // What the judge will be asked about, one question each: the bullets under
  // the profile's "Don't want" heading. Another heading asks nothing, so the
  // writer needs to see what was read.
  dontWant: string[];
  // A different profile was there, and the store kept it.
  replaced: boolean;
  // Saved scores this profile did not make, which the next triage asks for
  // again.
  staleScores: number;
}

export const updateProfile =
  (deps: CareerDependencies) =>
  async (content: string): Promise<ProfileUpdate> => {
    if (!content.trim()) {
      throw new ApplicationError('NO_PROFILE', 'The profile cannot be empty.');
    }
    const previous = await deps.profile.read();
    // Everything that can refuse is read first, so a failure means nothing was
    // written. The count is over what a triage scores: a posting that is gone
    // or on the skip list costs nothing.
    const { onTarget } = await splitBySkipList(deps, await deps.postings.list());
    const { entries } = await deps.ledger.read();
    const made = { profileHash: profileHash(content), rubric: RUBRIC_VERSION };
    const ids = onTarget.map((r) => r.id);
    await deps.profile.write(content);
    return {
      dontWant: dontWant(content),
      replaced: Boolean(previous.trim()) && previous !== content,
      staleScores: stale(ids, entries, made).length,
    };
  };

// The reply to a profile write, for both surfaces.
export const renderProfileUpdate = (update: ProfileUpdate): string => {
  const lines = ['Profile written.'];
  if (update.replaced) lines.push('The previous one is in fish.md.bak.');
  const n = update.dontWant.length;
  lines.push(
    n > 0
      ? `The judge will ask about ${n} thing${n === 1 ? '' : 's'} you don't want: ${update.dontWant.join('; ')}.`
      : 'It has no "Don\'t want" list: the judge asks about each bullet under a "## Don\'t want" heading, and found none.',
  );
  if (update.staleScores > 0) {
    lines.push(
      `${update.staleScores} saved score${update.staleScores === 1 ? ' was' : 's were'} made under another profile, so the next triage asks the judge again, one paid call each.`,
    );
  }
  return lines.join('\n');
};

export const listPostings = (deps: CareerDependencies) => async (): Promise<PostingSummary[]> => {
  const records = await deps.postings.list();
  const { ok, verdicts } = await deps.verdicts.read();
  return records
    .map((r) => ({
      postingId: r.id,
      title: r.title,
      company: r.company,
      location: r.location,
      compensation: r.compensation,
      url: r.url,
      published: r.published,
      ...(ok && {
        label: verdicts[r.id]?.label ?? null,
        gradedAt: verdicts[r.id]?.at || null,
      }),
    }))
    .sort((a, b) => a.postingId.localeCompare(b.postingId));
};

export const readPosting =
  (deps: CareerDependencies) =>
  async (input: { postingId: PostingId }): Promise<PostingRecord> => {
    const postingId = postingIdFromFile(input.postingId);
    const record = await deps.postings.get(postingId);
    if (!record) {
      throw new ApplicationError(
        'POSTING_NOT_FOUND',
        `No posting in the cache named ${postingId}.`,
      );
    }
    return record;
  };
