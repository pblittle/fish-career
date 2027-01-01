// Pairwise preferences measured against the current ranking, each carrying
// the profile line it came from. Spearman over a hand-ranked slice (the
// calibrate use cases) is the gold standard when an operator will rank one;
// these constraints are what the operator ALREADY said, written down, so the
// rubric can be held to its own evidence on every run.

import { standInNote, type TriageRow } from './answers.js';
import { rankRows } from './ranking.js';

export interface Preference {
  better: string;
  worse: string;
  source: string;
}

export interface PreferenceViolation {
  preference: Preference;
  betterRank: number;
  worseRank: number;
  betterRow: TriageRow;
  worseRow: TriageRow;
}

export interface EvalOutcome {
  satisfied: number;
  // The pairs judged: satisfied plus violated.
  total: number;
  violations: PreferenceViolation[];
  // The pairs with a posting this run has no row for, and which posting.
  unjudged: { preference: Preference; missing: string[] }[];
}

// A preference is judged only when both postings were scored in this run; the
// rest are not silently counted as passes or failures.
export const evaluatePreferences = (rows: TriageRow[], prefs: Preference[]): EvalOutcome => {
  const order = rankRows(rows);
  const rank = new Map(order.map((r, i) => [r.postingId, i]));
  const violations: PreferenceViolation[] = [];
  const unjudged: EvalOutcome['unjudged'] = [];
  let satisfied = 0;
  for (const preference of prefs) {
    const better = rank.get(preference.better);
    const worse = rank.get(preference.worse);
    const betterRow = better === undefined ? undefined : order[better];
    const worseRow = worse === undefined ? undefined : order[worse];
    if (better === undefined || worse === undefined || !betterRow || !worseRow) {
      const missing = [preference.better, preference.worse].filter((id) => !rank.has(id));
      unjudged.push({ preference, missing });
      continue;
    }
    if (better < worse) {
      satisfied += 1;
      continue;
    }
    violations.push({
      preference,
      betterRank: better + 1,
      worseRank: worse + 1,
      betterRow,
      worseRow,
    });
  }
  return { satisfied, total: satisfied + violations.length, violations, unjudged };
};

const named = (r: TriageRow): string => `${r.company}: ${r.title} [${r.postingId}]`;

export const renderEval = (outcome: EvalOutcome, model?: string): string => {
  const lines = [`operator-revealed preferences: ${outcome.satisfied}/${outcome.total} satisfied`];
  for (const v of outcome.violations) {
    lines.push(
      '',
      `VIOLATED: ${named(v.betterRow)} ranks ${v.betterRank}, below ${named(v.worseRow)} at ${v.worseRank}`,
      `  source: ${v.preference.source}`,
    );
  }
  if (outcome.unjudged.length > 0) {
    const missing = [...new Set(outcome.unjudged.flatMap((u) => u.missing))];
    lines.push(
      '',
      `${outcome.unjudged.length} of ${outcome.total + outcome.unjudged.length} pairs not judged. Not cached, or not scored in this run: ${missing.join(', ')}.`,
    );
  }
  const practice = standInNote(model);
  if (practice) lines.push('', practice);
  return lines.join('\n');
};
