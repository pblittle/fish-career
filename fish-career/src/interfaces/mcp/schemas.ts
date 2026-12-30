// The MCP wire contract as data: every composable tool declares an output
// schema, and every result carries structuredContent that matches it plus a
// concise text rendering for conversational hosts. Expected failures come
// back as a machine-readable envelope with isError set, never as a thrown
// protocol error a client cannot classify.

import { z } from 'zod';
import { ApplicationError, type ErrorCode } from '../../domain/errors.js';

export const errorEnvelope = z.object({
  error: z.object({
    code: z.string().describe('Stable machine-readable failure code'),
    message: z.string().describe('Human-readable failure message'),
    hint: z.string().optional().describe('What to do next'),
  }),
});

export const dimensionSchema = z.object({
  value: z
    .number()
    .min(0)
    .max(1)
    .describe('How far up its criteria in fish://rubric/current the posting landed, 0 to 1'),
  confidence: z.number().min(0).max(1).describe('How sure the judge was, 0 to 1'),
});

export const triageRowSchema = z.object({
  postingId: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string().optional(),
  compensation: z.string().optional().describe('The posted pay, or "not stated"'),
  url: z.string().optional().describe('The page a person opens'),
  published: z.string().optional().describe('When the posting first went up'),
  composite: z.number().min(0).max(1).describe('The match: the weighted sum of dims, 0 to 1'),
  dims: z.record(z.string(), dimensionSchema).describe('One entry per rubric dimension, by ID'),
  blocker: z
    .number()
    .min(0)
    .max(1)
    .describe('How likely the posting states a requirement the profile cannot meet, 0 to 1'),
  dontWant: z
    .array(z.object({ item: z.string(), probability: z.number().min(0).max(1) }))
    .optional()
    .describe('Each line of the profile\'s "Don\'t want" list, and how likely the job includes it'),
  variants: z
    .array(z.string())
    .optional()
    .describe('The other offices this vacancy is posted at, folded into this row'),
  foldedIds: z.array(z.string()).optional().describe('The posting IDs of those other offices'),
});

// A row of a ranking a person reads. A calibration's rows are a measurement,
// so they leave the verdict on each row out.
export const rankedRowSchema = triageRowSchema.extend({
  demoted: z
    .boolean()
    .describe('Ranked below every clean row, for its blocker or something the profile rules out'),
});

export const watchlistProbeOutput = z.union([
  z.object({
    slug: z.string(),
    counts: z.record(z.string(), z.number()),
    samples: z.array(z.object({ provider: z.string(), titles: z.array(z.string()) })),
    misses: z
      .record(z.string(), z.string())
      .describe('Why each other provider gave no board: no such company, or it is down'),
  }),
  errorEnvelope,
]);

export const watchlistAddOutput = z.union([
  z.object({
    name: z.string(),
    provider: z.string(),
    slug: z.string(),
    added: z.boolean(),
  }),
  errorEnvelope,
]);

export const watchlistRemoveOutput = z.union([
  z.object({ name: z.string(), removed: z.boolean() }),
  errorEnvelope,
]);

export const fetchPostingsOutput = z.union([
  z.object({
    arrivals: z.array(
      z.object({
        company: z.string(),
        title: z.string(),
        comp: z.string(),
        postingId: z.string(),
        location: z.string(),
        url: z.string().describe('The page a person opens'),
      }),
    ),
    failures: z.array(z.string()),
    perCompany: z.array(
      z.object({
        name: z.string(),
        total: z.number(),
        remote: z.number(),
        written: z.number(),
        drops: z.object({
          notRemote: z.number(),
          offTarget: z.number().describe('Titles matching a phrase in skip-titles.txt'),
          thinText: z.number(),
          outOfWindow: z.number(),
        }),
      }),
    ),
    firstRun: z.boolean(),
  }),
  errorEnvelope,
]);

export const verdictRecordOutput = z.union([
  z.object({
    postingId: z.string(),
    label: z.number().int().min(0).max(3).describe('3 act, 2 look, 1 miss, 0 should not surface'),
    profileHash: z.string().describe('The profile the verdict was made against'),
    rubric: z.number().describe('The rubric version current when the verdict was made'),
    at: z.string().describe('When the operator made the call'),
    replaced: z.boolean().describe('True when a re-grade replaced an earlier verdict'),
    previousLabel: z.number().int().min(0).max(3).optional().describe('The grade it replaced'),
    graded: z.number().describe('Cached arrivals with a verdict'),
    pending: z.number().describe('Cached arrivals still ungraded'),
  }),
  errorEnvelope,
]);

export const triagePostingsOutput = z.union([
  z.object({
    runId: z.string().describe('The run ID, readable at fish://runs/{runId}'),
    rows: z.array(rankedRowSchema),
    errors: z.array(z.string()),
    scored: z.array(z.string()),
    skipped: z.number().describe('Cached postings not scored: a current score is on record'),
    stale: z
      .number()
      .describe('Postings scored again because the profile or rubric changed since their score'),
    offTarget: z
      .number()
      .describe('Cached postings not scored: their titles match a phrase in skip-titles.txt'),
    model: z
      .string()
      .optional()
      .describe('The judge that answered; fake-judge is the practice stand-in, not a judgment'),
  }),
  errorEnvelope,
]);

export const evaluateRankingOutput = z.union([
  z.object({
    satisfied: z.number(),
    total: z.number().describe('Pairs judged: satisfied plus violated'),
    violations: z.array(
      z.object({
        better: z.string(),
        worse: z.string(),
        betterRank: z.number(),
        worseRank: z.number(),
        source: z.string(),
      }),
    ),
    unjudged: z
      .array(z.object({ better: z.string(), worse: z.string(), missing: z.array(z.string()) }))
      .describe('Pairs counted in neither number, and the postings not cached or not scored'),
    errors: z.array(z.string()),
    model: z
      .string()
      .optional()
      .describe('The judge that answered; fake-judge is the practice stand-in, not a judgment'),
  }),
  errorEnvelope,
]);

export const calibrationStartOutput = z.union([
  z.object({
    postingIds: z.array(z.string()),
    seed: z.number(),
    slice: z.array(
      z.object({
        postingId: z.string(),
        company: z.string(),
        title: z.string(),
        location: z.string(),
        compensation: z.string(),
        url: z.string(),
      }),
    ),
  }),
  errorEnvelope,
]);

// The rho fields are null below two scored postings. Even written as a union,
// the field reaches tools/list as `type: ["number","null"]`, which
// single-type dialects (Gemini function declarations, OpenAPI 3.0) reject or
// drop, and Inspector's portability check warns about it;
// specs/mcp-contract.md records why the warning is accepted.
const nullableNumber = z.union([z.number(), z.null()]);

export const calibrationResultOutput = z.union([
  z.object({
    at: z.string(),
    rho: nullableNumber,
    postingIds: z.array(z.string()),
    humanRanking: z.array(z.string()),
    rows: z.array(triageRowSchema),
    profileHash: z.string().optional().describe('The profile the judge read'),
    rubric: z.number().optional(),
    model: z.string().optional().describe('The judge that answered'),
    previousRho: nullableNumber.optional(),
    errors: z.array(z.string()),
  }),
  errorEnvelope,
]);

export const profileUpdateOutput = z.union([
  z.object({
    written: z.boolean(),
    dontWant: z
      .array(z.string())
      .describe('The bullets read under the "Don\'t want" heading; the judge asks about each'),
    replaced: z.boolean().describe('True when a different profile was kept as fish.md.bak'),
    staleScores: z.number().describe('Saved scores the next triage asks the judge for again'),
  }),
  errorEnvelope,
]);

export interface ToolResult {
  // The SDK's callback return type carries an open index signature; keeping
  // it here lets the helpers satisfy both success and error paths.
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export const ok = (text: string, structured: Record<string, unknown>): ToolResult => ({
  content: [{ type: 'text', text }],
  structuredContent: structured,
});

const HINTS: Partial<Record<ErrorCode, string>> = {
  NO_JUDGE:
    'The operator sets this, then restarts the host: the server reads FISH_HOME/.env once, at startup.',
  JUDGE_FAILED:
    'Nothing was scored or marked. A 401 is a refused key, so stop and tell the operator; a timeout, 429, or 5xx is worth one retry later.',
  NO_PROFILE: 'Call profile_update with the full profile text.',
  EMPTY_WATCHLIST: 'Probe and add a company with watchlist_probe and watchlist_add.',
  NOTHING_TO_SCORE:
    'The message says why: fetch new postings, or change skip-titles.txt. If every posting is already scored, the ranking is free at fish://ranking/latest; triage_postings with rescore=true judges the cache again, one paid call each; ask the operator first.',
  NO_PREFERENCES: 'Create FISH_HOME/preferences.json with the pairs the ranking must respect.',
  PREFERENCES_UNREADABLE:
    'Fix FISH_HOME/preferences.json by hand; the ranking is not measured until it parses.',
  PREFERENCES_NOT_CACHED:
    'Name posting IDs from fish://postings in FISH_HOME/preferences.json, or fetch the postings it names.',
  POSTING_NOT_FOUND:
    'List the cache from the fish://postings resource. If calibration_rescore raised it, start a new round with calibration_start.',
  INVALID_RANKING: 'Rank every posting in the pending slice, each exactly once, nothing else.',
  NO_PENDING_CALIBRATION: 'Start one with calibration_start.',
  NO_CALIBRATION_HISTORY:
    'Run calibration_start, then calibration_submit with the order the operator gives: one paid judge call per posting.',
  CALIBRATIONS_UNREADABLE:
    'Fix or remove the file the message names; no calibration is read past it.',
  WATCHLIST_UNREADABLE:
    'Fix FISH_HOME/watchlist.json by hand; the message says what is wrong with it.',
  INVALID_COMPANY:
    "Use a posting URL from the employer's own board, or find the slug with watchlist_probe.",
  INVALID_GRADE: 'Use 3 act, 2 look, 1 miss, or 0 should not surface.',
  LEDGER_UNREADABLE:
    'Fix or remove FISH_HOME/state/scored.json; nothing is scored over it. Triage by posting ID still works and leaves the ledger alone.',
  VERDICTS_UNREADABLE:
    'Check FISH_HOME/state/verdicts.json; nothing is recorded or measured until it parses.',
  SEEN_UNREADABLE:
    'Fix or remove FISH_HOME/state/seen.json; nothing is fetched, marked seen, or recalled over it.',
  TRACES_UNREADABLE:
    'Check FISH_HOME/state/traces.jsonl; no saved ranking is built until it can be read.',
};

// An expected failure is a result, not a thrown error: the client gets a
// stable code it can branch on and a hint the operator can act on.
export const failure = (err: unknown): ToolResult => {
  const code: ErrorCode = err instanceof ApplicationError ? err.code : 'UNKNOWN';
  const message = String((err as Error).message ?? err);
  const hint = HINTS[code];
  const text = [message, hint ? `Hint: ${hint}` : ''].filter(Boolean).join('\n');
  return {
    content: [{ type: 'text', text }],
    structuredContent: { error: { code, message, ...(hint ? { hint } : {}) } },
    isError: true,
  };
};
