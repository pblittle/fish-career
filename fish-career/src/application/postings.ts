import { ApplicationError } from '../domain/errors.js';
import { type PostingId, type PostingRecord, postingIdFromFile } from '../domain/posting.js';
import type { CareerDependencies } from './dependencies.js';

export interface PostingSummary {
  postingId: PostingId;
  title: string;
  company: string;
  location: string;
  compensation: string;
  url: string;
  published: string;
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

export const updateProfile =
  (deps: CareerDependencies) =>
  async (content: string): Promise<void> => {
    if (!content.trim()) {
      throw new ApplicationError('NO_PROFILE', 'The profile cannot be empty.');
    }
    await deps.profile.write(content);
  };

export const listPostings = (deps: CareerDependencies) => async (): Promise<PostingSummary[]> => {
  const records = await deps.postings.list();
  return records
    .map((r) => ({
      postingId: r.id,
      title: r.title,
      company: r.company,
      location: r.location,
      compensation: r.compensation,
      url: r.url,
      published: r.published,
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
