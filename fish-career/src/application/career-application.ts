// The application: one object of use cases over the ports. MCP, the CLI,
// and any future surface call these methods; none of them read a directory,
// build a prompt, or decide a ranking themselves.

import type { CalibrationRecord } from '../domain/calibration.js';
import type { TraceRecord } from '../ports/trace-sink.js';
import { listArrivals, verdictSummary } from './arrivals.js';
import { rescoreCalibration, startCalibration, submitCalibration } from './calibrate-ranking.js';
import type { CareerDependencies } from './dependencies.js';
import { evaluateRanking } from './evaluate-ranking.js';
import { explainPosting, previewPosting } from './explain-posting.js';
import { fetchPostings } from './fetch-postings.js';
import { getProfile, listPostings, readPosting, updateProfile } from './postings.js';
import { rankPostings } from './rank-postings.js';
import { recallPostings } from './recall.js';
import { recordVerdict } from './record-verdict.js';
import { type RubricSummary, rubricSummary } from './rubric-summary.js';
import { savedRanking } from './saved-ranking.js';
import {
  addCompany,
  addCompanyFromUrl,
  listWatchlist,
  probeCompany,
  removeCompany,
} from './watchlist.js';

export interface CareerApplication {
  fetchPostings: ReturnType<typeof fetchPostings>;
  listArrivals: ReturnType<typeof listArrivals>;
  recordVerdict: ReturnType<typeof recordVerdict>;
  verdictSummary: ReturnType<typeof verdictSummary>;
  recallPostings: ReturnType<typeof recallPostings>;
  rankPostings: ReturnType<typeof rankPostings>;
  savedRanking: ReturnType<typeof savedRanking>;
  evaluateRanking: ReturnType<typeof evaluateRanking>;
  startCalibration: ReturnType<typeof startCalibration>;
  submitCalibration: ReturnType<typeof submitCalibration>;
  rescoreCalibration: ReturnType<typeof rescoreCalibration>;
  pendingCalibration: () => ReturnType<CareerDependencies['calibrations']['readPending']>;
  latestCalibration: () => Promise<CalibrationRecord | null>;
  recentTraces: (limit?: number) => Promise<TraceRecord[]>;
  tracesByRun: (runId: string) => Promise<TraceRecord[]>;
  latestRun: () => ReturnType<CareerDependencies['traceReader']['latestRun']>;
  probeCompany: ReturnType<typeof probeCompany>;
  addCompany: ReturnType<typeof addCompany>;
  addCompanyFromUrl: ReturnType<typeof addCompanyFromUrl>;
  removeCompany: ReturnType<typeof removeCompany>;
  listWatchlist: ReturnType<typeof listWatchlist>;
  getProfile: ReturnType<typeof getProfile>;
  updateProfile: ReturnType<typeof updateProfile>;
  listPostings: ReturnType<typeof listPostings>;
  readPosting: ReturnType<typeof readPosting>;
  explainPosting: ReturnType<typeof explainPosting>;
  previewPosting: ReturnType<typeof previewPosting>;
  rubric: () => RubricSummary;
}

export const createApplication = (deps: CareerDependencies): CareerApplication => ({
  fetchPostings: fetchPostings(deps),
  listArrivals: listArrivals(deps),
  recordVerdict: recordVerdict(deps),
  verdictSummary: verdictSummary(deps),
  recallPostings: recallPostings(deps),
  rankPostings: rankPostings(deps),
  savedRanking: savedRanking(deps),
  evaluateRanking: evaluateRanking(deps),
  startCalibration: startCalibration(deps),
  submitCalibration: submitCalibration(deps),
  rescoreCalibration: rescoreCalibration(deps),
  pendingCalibration: () => deps.calibrations.readPending(),
  latestCalibration: () => deps.calibrations.latest(),
  recentTraces: (limit = 100) => deps.traceReader.recent(limit),
  tracesByRun: (runId: string) => deps.traceReader.byRun(runId),
  latestRun: () => deps.traceReader.latestRun(),
  probeCompany: probeCompany(deps),
  addCompany: addCompany(deps),
  addCompanyFromUrl: addCompanyFromUrl(deps),
  removeCompany: removeCompany(deps),
  listWatchlist: listWatchlist(deps),
  getProfile: getProfile(deps),
  updateProfile: updateProfile(deps),
  listPostings: listPostings(deps),
  readPosting: readPosting(deps),
  explainPosting: explainPosting(deps),
  previewPosting: previewPosting(deps),
  rubric: rubricSummary,
});
