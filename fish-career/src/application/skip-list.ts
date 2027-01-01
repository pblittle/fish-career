// The operator's skip list over the cache. A title the operator never wants is
// set aside everywhere a posting would cost a judge call or ask for a grade,
// so every use case splits the cache the same way.

import type { PostingRecord } from '../domain/posting.js';
import { offTargetPhrase } from '../domain/skip-titles.js';
import type { CareerDependencies } from './dependencies.js';

export interface SkipSplit {
  onTarget: PostingRecord[];
  setAside: PostingRecord[];
}

export const splitBySkipList = async (
  deps: CareerDependencies,
  records: PostingRecord[],
): Promise<SkipSplit> => {
  const phrases = (await deps.skipTitles?.read()) ?? [];
  const setAside = records.filter((r) => offTargetPhrase(r.title, phrases));
  return { onTarget: records.filter((r) => !setAside.includes(r)), setAside };
};
