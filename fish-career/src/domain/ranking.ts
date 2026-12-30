// Ranking policy: what order the rows appear in, and how the table reads.
// Demotion comes before composite; region-labelled variants of one vacancy
// collapse to one row.

import { standInNote, type TriageRow } from './answers.js';
import { BLOCKER_FLAG, DIMENSIONS, DONT_WANT_FLAG, LOW_CONFIDENCE } from './rubric.js';
import { words } from './skip-titles.js';

// What the job likely includes that the profile does not want, as text; empty
// when there is nothing.
export const unwantedIn = (row: TriageRow): string =>
  (row.dontWant ?? [])
    .filter((w) => w.probability >= DONT_WANT_FLAG)
    .map((w) => `${w.item} (${Math.round(w.probability * 100)}%)`)
    .join(', ');

export const demoted = (row: TriageRow): boolean =>
  row.blocker >= BLOCKER_FLAG || unwantedIn(row) !== '';

// A posting naming a hard requirement the candidate cannot meet, or including
// something they do not want, is not the best row in the table no matter its
// scores. Sorting by composite alone left
// 0.86-blocker rows above clean fits and leaned on a footnote to explain it.
export const rankRows = (rows: TriageRow[]): TriageRow[] =>
  [...rows].sort((a, b) => Number(demoted(a)) - Number(demoted(b)) || b.composite - a.composite);

// Boards post one remote role once per office ("(Remote)", "(Dallas)",
// "(Austin)"), and three top rows for one vacancy is a table that lies about
// choice. The highest row stands; the others keep their office labels.
//
// Only titles that end in their own posting's location collapse. "Engineer
// (Backend)" and "Engineer (Frontend)" are two jobs, and so are two postings
// with the same bare title, or with the same office: hiding a distinct role is
// worse than showing a possible duplicate.
const LABEL = /\s*\(([^)]*)\)\s*$/;

export const roleKey = (title: string): string => title.replace(LABEL, '').trim().toLowerCase();

const regionOf = (row: TriageRow): string | null => {
  const label = row.title.match(LABEL)?.[1] ?? '';
  const place = new Set([...words(row.location ?? ''), 'remote']);
  const named = words(label);
  return named.length > 0 && named.every((w) => place.has(w)) ? label : null;
};

export const variantGroups = (rows: TriageRow[]): TriageRow[][] => {
  const groups = new Map<string, TriageRow[]>();
  for (const r of rankRows(rows)) {
    const office = regionOf(r)?.toLowerCase();
    const role = `role::${r.company.toLowerCase()}::${roleKey(r.title)}`;
    const group = groups.get(role) ?? [];
    const another =
      office !== undefined && !group.some((g) => regionOf(g)?.toLowerCase() === office);
    if (another) groups.set(role, [...group, r]);
    else groups.set(`posting::${r.postingId}`, [r]);
  }
  return [...groups.values()];
};

export const collapseGroup = ([primary, ...rest]: TriageRow[]): TriageRow =>
  rest.length === 0
    ? primary
    : {
        ...primary,
        variants: rest.map((r) => regionOf(r) ?? r.title),
        foldedIds: rest.map((r) => r.postingId),
      };

export const collapseVariants = (rows: TriageRow[]): TriageRow[] =>
  variantGroups(rows).map(collapseGroup);

const label = (r: TriageRow): string => `${r.company}: ${r.title} [${r.postingId}]`;

const whyDemoted = (r: TriageRow): string =>
  [
    r.blocker >= BLOCKER_FLAG ? 'likely blocker' : '',
    unwantedIn(r) === '' ? '' : "includes something you don't want",
  ]
    .filter(Boolean)
    .join(', ');

// The table's columns: the heading, and the dimension under it.
const COLUMNS = [
  ['skills', 'skills'],
  ['level', 'level'],
  ['loc', 'location'],
  ['comp', 'comp'],
  ['domain', 'domain'],
  ['track', 'track'],
] as const;

const percent = (value: number): string => `${Math.round(value * 100)}%`;

// One line of the table. Every number is padded to its column and the posting
// comes last, so a long title is never cut and never moves a column.
const line = (rank: string, cells: string[], blocker: string, posting: string): string =>
  [rank.padStart(4), ...cells.map((c) => c.padStart(8)), blocker.padStart(9), `  ${posting}`].join(
    '',
  );

// Renders the ranked result as text a host shows the operator. Deliberately
// the same table the CLI prints, so both surfaces read identically.
export const renderTable = (rows: TriageRow[]): string => {
  const header = line(
    'rank',
    ['match ', ...COLUMNS.map(([name]) => `${name} `)],
    'blocker',
    'posting',
  );
  const lines = rows.map((r, i) => {
    const cells = COLUMNS.map(([, id]) => {
      const c = r.dims[id];
      return `${percent(c?.value ?? 0)}${c !== undefined && c.confidence < LOW_CONFIDENCE ? '?' : ' '}`;
    });
    const why = whyDemoted(r);
    return line(
      String(i + 1),
      [`${percent(r.composite)} `, ...cells],
      r.blocker.toFixed(2),
      `${label(r)}${why && `  <- ${why}`}`,
    );
  });
  const notes = [
    `A "?" marks a dimension answered at confidence below ${LOW_CONFIDENCE}: read that posting yourself.`,
    `A blocker at ${BLOCKER_FLAG} or above is a likely hard requirement not met, regardless of match.`,
    'level: about 67% is your level, 100% is below it (overqualified). loc: about 67% means the location is not stated clearly. comp: about 33% means no pay is stated.',
  ];
  for (const r of rows) {
    const unwanted = unwantedIn(r);
    if (unwanted) notes.push(`${label(r)} likely includes what you don't want: ${unwanted}.`);
    if (r.variants && r.variants.length > 0) {
      const others = r.variants.map((v, i) => (r.foldedIds?.[i] ? `${v} [${r.foldedIds[i]}]` : v));
      notes.push(`${label(r)} is one vacancy; also posted at ${others.join(', ')}.`);
    }
  }
  return [header, ...lines, '', ...notes].join('\n');
};

// What one row's numbers mean: the rubric step nearest each answer. The words
// are the rubric's own, not the judge's reasoning, which it does not give.
export const renderExplanation = (r: TriageRow): string => {
  const lines = DIMENSIONS.flatMap((d) => {
    const c = r.dims[d.id];
    if (c === undefined) return [];
    const step = d.criteria[Math.round(c.value * (d.criteria.length - 1))];
    return `${d.id.padEnd(9)}${percent(c.value).padStart(4)}  weight ${percent(d.weight)}, confidence ${c.confidence.toFixed(2)}: ${step}.`;
  });
  const blocker =
    r.blocker >= BLOCKER_FLAG
      ? 'the posting likely states a hard requirement you do not meet'
      : 'no hard requirement is likely to rule you out';
  return [
    'What each number means, by the nearest step of the rubric:',
    ...lines,
    `blocker  ${r.blocker.toFixed(2)}  ${blocker}.`,
    ...(r.dontWant ?? []).map((w) => `don't want: ${w.item}, ${percent(w.probability)} likely.`),
    ...(r.url ? [`Open it: ${r.url}`] : []),
  ].join('\n');
};

// What a triage did besides the rows, for both surfaces. `readSaved` says where
// that surface shows the postings this run did not score again.
export const renderRunNotes = (
  run: {
    errors: string[];
    skipped: number;
    stale: string[];
    setAside: { company: string; title: string }[];
    model?: string;
  },
  readSaved = '',
): string[] => {
  const s = (n: number) => (n === 1 ? '' : 's');
  const notes = [standInNote(run.model)];
  if (run.skipped > 0) {
    notes.push(
      `Skipped ${run.skipped} already-scored posting${s(run.skipped)} from earlier runs. ${readSaved}`.trim(),
    );
  }
  if (run.stale.length > 0) {
    notes.push(
      `${run.stale.length} posting${s(run.stale.length)} had a score from an earlier profile or rubric, so this run asked again.`,
    );
  }
  if (run.setAside.length > 0) {
    const named = run.setAside.slice(0, 10).map((r) => `${r.company}: ${r.title}`);
    const more = run.setAside.length > 10 ? `; and ${run.setAside.length - 10} more` : '';
    notes.push(
      `Set aside ${run.setAside.length} cached posting${s(run.setAside.length)} with a title on skip-titles.txt: ${named.join('; ')}${more}.`,
    );
  }
  if (run.errors.length > 0) notes.push(`Failed: ${run.errors.join('; ')}`);
  return notes.filter(Boolean);
};
