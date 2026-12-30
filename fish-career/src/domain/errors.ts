// A stable, machine-readable failure. Use cases throw these; interfaces map
// them to protocol-level error codes and recovery hints instead of parsing
// message text.

export type ErrorCode =
  | 'NO_JUDGE'
  | 'JUDGE_FAILED'
  | 'NO_PROFILE'
  | 'EMPTY_WATCHLIST'
  | 'NOTHING_TO_SCORE'
  | 'NO_PREFERENCES'
  | 'PREFERENCES_UNREADABLE'
  | 'PREFERENCES_NOT_CACHED'
  | 'POSTING_NOT_FOUND'
  | 'INVALID_RANKING'
  | 'NO_PENDING_CALIBRATION'
  | 'NO_CALIBRATION_HISTORY'
  | 'CALIBRATIONS_UNREADABLE'
  | 'LEDGER_UNREADABLE'
  | 'INVALID_COMPANY'
  | 'WATCHLIST_UNREADABLE'
  | 'INVALID_GRADE'
  | 'VERDICTS_UNREADABLE'
  | 'SEEN_UNREADABLE'
  | 'TRACES_UNREADABLE'
  | 'UNKNOWN';

// Two use cases refuse without a judge; they must say the same thing.
export const NO_JUDGE_MESSAGE =
  'No judge is configured. Put a TypeSafe API key in FISH_HOME/.env, or set FISH_JUDGE=fake for the stand-in judge. A secret reference such as op://... counts as no key until the tool that resolves it runs fish.';

// A run that scored nothing. A dead key fails every posting the same way, so
// the first few failures say what a hundred would.
export const judgeFailedMessage = (errors: string[], runId: string): string => {
  const more = errors.length > 3 ? `; and ${errors.length - 3} more` : '';
  return `The judge scored nothing. Failed: ${errors.slice(0, 3).join('; ')}${more}. Run ${runId} in state/traces.jsonl has every call.`;
};

export class ApplicationError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'ApplicationError';
    this.code = code;
  }
}

export const isApplicationError = (err: unknown): err is ApplicationError =>
  err instanceof ApplicationError;
