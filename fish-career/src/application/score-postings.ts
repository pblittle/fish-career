// Scoring is one loop shared by triage, evaluation, and calibration: read
// each posting, ask the judge once, build the row, checkpoint the ledger
// (when the run is a triage), and leave a trace either way. The only
// differences between callers are which postings they pass and whether the
// ledger is marked. Rows come back ranked, so every caller reads the judge's
// order the same way; callers that need a different grouping (variant
// collapse) re-sort on their own.

import { randomUUID } from 'node:crypto';
import { FAKE_JUDGE_MODEL, rowFromAnswers, type TriageRow } from '../domain/answers.js';
import { ApplicationError, NO_JUDGE_MESSAGE } from '../domain/errors.js';
import { type PostingRecord, postingHash } from '../domain/posting.js';
import { rankRows } from '../domain/ranking.js';
import { dontWant, profileHash, questionsFor, RUBRIC_VERSION, stateFor } from '../domain/rubric.js';
import type { CareerDependencies } from './dependencies.js';

export interface ScoreOptions {
  profile: string;
  markLedger?: boolean;
  runId?: string;
  // Aborted when the caller has gone. A judge call is paid for, so none starts
  // after that; the rows already scored keep their ledger marks.
  signal?: AbortSignal;
}

export interface ScoreResult {
  rows: TriageRow[];
  errors: string[];
  runId: string;
  // The model that answered last; absent when none did.
  model?: string;
}

export const scorePostings =
  (deps: CareerDependencies) =>
  async (records: PostingRecord[], opts: ScoreOptions): Promise<ScoreResult> => {
    const judge = deps.judge;
    if (!judge) {
      throw new ApplicationError('NO_JUDGE', NO_JUDGE_MESSAGE);
    }
    const hash = profileHash(opts.profile);
    const questions = questionsFor(opts.profile);
    const unwanted = dontWant(opts.profile);
    const provenance = { profileHash: hash, rubric: RUBRIC_VERSION };
    // One run ID per scoring call, so every trace can be read back as a run.
    const runId = opts.runId ?? randomUUID();
    const rows: TriageRow[] = [];
    const errors: string[] = [];
    let model: string | undefined;
    for (const record of records) {
      opts.signal?.throwIfAborted();
      const started = Date.now();
      const textHash = postingHash(record.text);
      try {
        const call = await judge.ask(stateFor(opts.profile, record.text), questions);
        const row = rowFromAnswers(record.id, call.answers, {
          ...record,
          dontWant: unwanted,
        });
        rows.push(row);
        model = call.model;
        // The stand-in's score is not a judgment. Marking it would leave the
        // posting looking settled when the real judge is switched on.
        if (opts.markLedger && call.model !== FAKE_JUDGE_MODEL) {
          await deps.ledger.mark({ [record.id]: row.composite }, provenance);
        }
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
          profileHash: hash,
          rubric: RUBRIC_VERSION,
          version: deps.version,
          answers: call.answers,
          dontWant: unwanted,
        });
      } catch (err) {
        errors.push(`${record.id}: ${String((err as Error).message ?? err)}`);
        await deps.traces.write({
          at: deps.clock.now().toISOString(),
          runId,
          postingId: record.id,
          postingHash: textHash,
          status: 'error',
          latencyMs: Date.now() - started,
          inputTokens: 0,
          outputTokens: 0,
          profileHash: hash,
          rubric: RUBRIC_VERSION,
          version: deps.version,
          error: String((err as Error).message ?? err),
        });
      }
    }
    return { rows: rankRows(rows), errors, runId, model };
  };
