// Explain one posting: ask the judge, return the raw typed answers alongside
// the row they produce. The CLI prints them; a host can too. Preview is the
// same request without the call, for inspecting what would be sent.

import { randomUUID } from 'node:crypto';
import { type JevAnswers, rowFromAnswers, type TriageRow } from '../domain/answers.js';
import { ApplicationError, NO_JUDGE_MESSAGE } from '../domain/errors.js';
import type { PostingId } from '../domain/posting.js';
import { postingHash, postingIdFromFile } from '../domain/posting.js';
import {
  dontWant,
  profileHash,
  type Question,
  questionsFor,
  RUBRIC_VERSION,
  stateFor,
} from '../domain/rubric.js';
import type { CareerDependencies } from './dependencies.js';

export interface Explanation {
  row: TriageRow;
  answers: JevAnswers;
  model: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
}

export interface Preview {
  state: string;
  model: string;
  questions: Record<string, Question>;
}

const requireProfileAndRecord = async (deps: CareerDependencies, postingIdInput: PostingId) => {
  const profile = await deps.profile.read();
  if (!profile) {
    throw new ApplicationError(
      'NO_PROFILE',
      'No profile yet. Write one first: every score is a judgment against it.',
    );
  }
  const postingId = postingIdFromFile(postingIdInput);
  const record = await deps.postings.get(postingId);
  if (!record) {
    throw new ApplicationError('POSTING_NOT_FOUND', `No posting in the cache named ${postingId}.`);
  }
  return { profile, record };
};

export const explainPosting =
  (deps: CareerDependencies) =>
  async (input: { postingId: PostingId }): Promise<Explanation> => {
    const { profile, record } = await requireProfileAndRecord(deps, input.postingId);
    const judge = deps.judge;
    if (!judge) {
      throw new ApplicationError('NO_JUDGE', NO_JUDGE_MESSAGE);
    }
    const runId = randomUUID();
    const textHash = postingHash(record.text);
    const state = stateFor(profile, record.text);
    const call = await judge.ask(state, questionsFor(profile)).catch(async (err) => {
      // Every judge call leaves a trace, successes and failures alike.
      await deps.traces.write({
        at: deps.clock.now().toISOString(),
        runId,
        postingId: record.id,
        postingHash: textHash,
        status: 'error',
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        profileHash: profileHash(profile),
        rubric: RUBRIC_VERSION,
        version: deps.version,
        error: String((err as Error).message ?? err),
      });
      throw err;
    });
    const unwanted = dontWant(profile);
    const row = rowFromAnswers(record.id, call.answers, {
      title: record.title,
      company: record.company,
      dontWant: unwanted,
    });
    await deps.traces.write({
      at: deps.clock.now().toISOString(),
      runId,
      postingId: record.id,
      postingHash: textHash,
      status: 'ok',
      latencyMs: call.latencyMs,
      attempts: call.attempts,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
      model: call.model,
      profileHash: profileHash(profile),
      rubric: RUBRIC_VERSION,
      version: deps.version,
      answers: call.answers,
      dontWant: unwanted,
    });
    return {
      row,
      answers: call.answers,
      model: call.model,
      latencyMs: call.latencyMs,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
    };
  };

export const previewPosting =
  (deps: CareerDependencies) =>
  async (input: { postingId: PostingId }): Promise<Preview> => {
    const { profile, record } = await requireProfileAndRecord(deps, input.postingId);
    return {
      state: stateFor(profile, record.text),
      model: 'jev-latest',
      questions: questionsFor(profile),
    };
  };
