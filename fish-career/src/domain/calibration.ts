// Calibration comparison: the human ranking versus the judge's composite
// ordering, Spearman's rho between them, and the disagreements that carry the
// tuning signal. Every calibration run is persisted by the caller, because
// the accumulated record is the project's evidence about whether the rubric
// tracks a real person.

import { FAKE_JUDGE_MODEL, standInNote, type TriageRow } from './answers.js';
import type { PostingId } from './posting.js';
import { unwantedIn } from './ranking.js';

const averageRanks = (values: number[]): number[] => {
  const indexed = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]?.[0] === indexed[i]?.[0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      const at = indexed[k]?.[1];
      if (at !== undefined) out[at] = avg;
    }
    i = j + 1;
  }
  return out;
};

// Spearman is Pearson over the tie-averaged ranks. The 6Σd² shortcut is
// exact only without ties, and the labeled eval's grades tie (calibration
// slices pass distinct positions, so their rho is unchanged); a constant
// side has no association to measure, so it reads null like every other
// too-thin input.
export const spearman = (a: number[], b: number[]): number | null => {
  if (a.length !== b.length || a.length < 2) return null;
  const ra = averageRanks(a);
  const rb = averageRanks(b);
  const n = a.length;
  const meanA = ra.reduce((s, r) => s + r, 0) / n;
  const meanB = rb.reduce((s, r) => s + r, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i += 1) {
    const x = (ra[i] ?? 0) - meanA;
    const y = (rb[i] ?? 0) - meanB;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  if (da === 0 || db === 0) return null;
  return num / Math.sqrt(da * db);
};

export interface CalibrationRecord {
  at: string;
  postingIds: PostingId[];
  // The whole order the person gave, including postings that failed to score.
  humanRanking: PostingId[];
  rho: number | null;
  rows: TriageRow[];
  // What the judge's side was made against. Absent from older records.
  profileHash?: string;
  rubric?: number;
  model?: string;
}

// One posting to rank blind: enough to judge it by, and no score.
export interface SlicePosting {
  postingId: PostingId;
  company: string;
  title: string;
  location: string;
  compensation: string;
  url: string;
}

export const renderSlice = (slice: SlicePosting[]): string =>
  slice
    .map((s, i) => {
      const facts = [s.location, s.compensation, s.url].filter(Boolean).join(' | ');
      const name = s.title ? `${s.company}: ${s.title}` : 'no longer in the cache';
      return `${i + 1}. ${name} [${s.postingId}]${facts && `\n   ${facts}`}`;
    })
    .join('\n');

const rhoText = (rho: number | null): string => (rho === null ? 'n/a' : rho.toFixed(2));

// The line above a rescore: the earlier number, and what else changed since,
// so a move is read as the profile's, the rubric's, or the judge's.
export const renderPrevious = (previous: CalibrationRecord, now: CalibrationRecord): string => {
  if (previous.rows.length === 0) return 'Previous rho: n/a (nothing was scored then)';
  const changed = [
    previous.profileHash !== now.profileHash && 'profile',
    previous.rubric !== now.rubric && 'rubric',
    previous.model !== now.model && 'judge',
  ].filter(Boolean);
  const since =
    previous.profileHash === undefined
      ? 'its profile, rubric, and judge were not recorded'
      : changed.length === 0
        ? 'same profile, rubric, and judge'
        : `since then the ${changed.join(' and ')} changed`;
  const practice =
    previous.model === FAKE_JUDGE_MODEL ? 'by the stand-in judge, for practice only; ' : '';
  return `Previous rho: ${rhoText(previous.rho)} (${practice}${since})`;
};

// Renders the comparison an agent reads back to the operator. The
// disagreement lines are the tuning loop: they name the dimension cells that
// drove the judge's side of each gap.
export const renderCalibration = ({
  humanRanking,
  rows,
  rho,
  model,
}: Pick<CalibrationRecord, 'humanRanking' | 'rows' | 'rho' | 'model'>): string => {
  if (rows.length === 0) {
    return 'No postings were scored. Your order is saved, so a rescore, one paid judge call per posting, measures it once the judge answers.';
  }
  const judgeOrder = rows.map((r) => r.postingId);
  // Both sides are ranked over the postings that scored, as rho is.
  const human = humanRanking.filter((id) => judgeOrder.includes(id));
  const humanRank = (id: PostingId) => human.indexOf(id) + 1;
  const judgeRank = (id: PostingId) => judgeOrder.indexOf(id) + 1;

  const lines = [
    `Spearman rho: ${rhoText(rho)}`,
    ...[standInNote(model)].filter(Boolean),
    '',
    'you  judge  posting',
  ];
  for (const id of human) {
    const row = rows.find((r) => r.postingId === id);
    if (!row) continue;
    lines.push(
      `${String(humanRank(id)).padStart(3)}  ${String(judgeRank(id)).padStart(5)}  ${row.company}: ${row.title}`,
    );
  }

  const disagreements = human
    .map((id) => ({ id, d: Math.abs(humanRank(id) - judgeRank(id)) }))
    .filter((x) => x.d >= 2)
    .sort((a, b) => b.d - a.d)
    .slice(0, 3);
  if (disagreements.length > 0) {
    lines.push('', 'Biggest disagreements, with the dimensions that drove the judge:');
    for (const { id } of disagreements) {
      const row = rows.find((r) => r.postingId === id);
      if (!row) continue;
      const cells = Object.entries(row.dims)
        .map(
          ([dimId, c]) =>
            `${dimId} ${Math.round(c.value * 100)}% (conf ${c.confidence.toFixed(2)})`,
        )
        .join(', ');
      const unwanted = unwantedIn(row);
      lines.push(
        `  you ${humanRank(id)}, judge ${judgeRank(id)}: ${row.company}: ${row.title} | ${cells} | blocker ${row.blocker.toFixed(2)}${unwanted && ` | don't want: ${unwanted}`}`,
      );
    }
  }

  lines.push(
    '',
    'Reading it: if the judge is unsure of a dimension (conf below 0.50), the profile line it reads is too vague, so sharpen that line and rescore this slice, one paid judge call per posting. If it is sure and still weighs the dimension differently than you do, that is a weight, and changing a weight is a code change.',
  );
  return lines.join('\n');
};
