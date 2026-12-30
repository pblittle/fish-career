import { describe, expect, it } from 'vitest';
import {
  fixedClock,
  memoryCalibrationStore,
  memoryLedger,
  memoryPostingRepository,
  memoryPreferencesStore,
  memoryProfileStore,
  memorySeenStore,
  memorySkipTitlesStore,
  memoryTraceReader,
  memoryTraceSink,
  memoryVerdictStore,
  memoryWatchlistStore,
} from '../adapters/fake/in-memory.js';
import { fakeJudge } from '../adapters/judge/fake.js';
import type { JevAnswers } from '../domain/answers.js';
import type { Posting } from '../domain/posting.js';
import { collapseVariants } from '../domain/ranking.js';
import { DIMENSIONS, profileHash, RUBRIC_VERSION } from '../domain/rubric.js';
import type { Judge } from '../ports/judge.js';
import type { TraceRecord } from '../ports/trace-sink.js';
import { type CareerApplication, createApplication } from './career-application.js';
import type { CareerDependencies } from './dependencies.js';

const PROFILE = [
  'Remote US only; not open to relocation.',
  'Compensation floor: $180,000.',
  'Core skills: TypeScript, Node.js, Postgres, AWS, distributed systems.',
].join('\n');

const posting = (key: string, title: string, text = 'TypeScript, Node.js, AWS.'): Posting => ({
  key: `fixture:acme:${key}`,
  title,
  location: title.includes('(Dallas)') ? 'Dallas, TX' : 'Remote (US)',
  workplace: 'Remote',
  remote: true,
  comp: '',
  url: `https://example.com/${key}`,
  date: '2026-09-20T00:00:00Z',
  text: `${text} ${title}`.padEnd(120, ' '),
});

// Every dimension on one rung, so the composite is that rung over the last.
const answers = (rung: number): JevAnswers => ({
  hard_blocker: { noul: 0 },
  ...Object.fromEntries(DIMENSIONS.map((d) => [d.id, { score: rung, confidence: 0.9 }])),
});

const trace = (postingId: string, rung: number, over: Partial<TraceRecord> = {}): TraceRecord => ({
  at: '2026-09-25T12:00:00.000Z',
  runId: 'r1',
  postingId,
  status: 'ok',
  latencyMs: 1,
  inputTokens: 1,
  outputTokens: 1,
  model: 'jev-1.0.0',
  profileHash: profileHash(PROFILE),
  rubric: RUBRIC_VERSION,
  answers: answers(rung),
  ...over,
});

const harness = async (
  postings: Posting[],
  records: TraceRecord[] = [],
  over: Partial<CareerDependencies> = {},
): Promise<CareerApplication> => {
  const traces = memoryTraceSink();
  traces.records.push(...records);
  const repository = memoryPostingRepository();
  for (const p of postings) await repository.save('Acme', p);
  return createApplication({
    providers: {},
    // No judge by default: reading saved answers must never need one.
    judge: null,
    postings: repository,
    seen: memorySeenStore(),
    verdicts: memoryVerdictStore(),
    ledger: memoryLedger(),
    traces,
    traceReader: memoryTraceReader(traces.records),
    profile: memoryProfileStore(PROFILE),
    watchlist: memoryWatchlistStore(),
    preferences: memoryPreferencesStore(),
    calibrations: memoryCalibrationStore(),
    clock: fixedClock('2026-09-27T12:00:00.000Z'),
    random: { int: () => 0, shuffle: (xs) => [...xs] },
    ...over,
  });
};

const ids = (ranking: { rows: { postingId: string }[] }): string[] =>
  ranking.rows.map((r) => r.postingId);

describe('savedRanking', () => {
  it('keeps the words a job was judged by when the list changes afterwards', async () => {
    const profile = memoryProfileStore(
      `${PROFILE}\n\n## Don't want\n- Frequent travel\n- Weekend shifts`,
    );
    const judge: Judge = {
      ask: async (state) => ({ ...(await fakeJudge.ask(state)), model: 'jev-1.0.0' }),
    };
    const app = await harness(
      [
        posting(
          '1',
          'Platform Engineer',
          'TypeScript, Node.js, AWS. Frequent travel to customers.',
        ),
        posting('2', 'Copywriter', 'Copywriting and spreadsheets.'),
      ],
      [],
      { judge, profile },
    );
    const { rows } = await app.rankPostings();
    // The better match goes last, because it includes something the profile does not want.
    expect(rows.map((r) => [r.postingId, r.dontWant?.map((w) => w.probability >= 0.5)])).toEqual([
      ['acme-2', [false, false]],
      ['acme-1', [true, false]],
    ]);

    await profile.write(`${PROFILE}\n\n## Don't want\n- Weekend shifts`);
    const saved = await app.savedRanking();
    expect(saved.rows.at(-1)).toMatchObject({
      postingId: 'acme-1',
      stale: true,
      dontWant: [{ item: 'Frequent travel' }, { item: 'Weekend shifts' }],
    });
  });

  it('rebuilds the rows the triage printed', async () => {
    const judge: Judge = {
      ask: async (state) => ({ ...(await fakeJudge.ask(state)), model: 'jev-1.0.0' }),
    };
    const app = await harness(
      [
        posting('1', 'Copywriter', 'Copywriting and spreadsheets.'),
        posting('2', 'Platform Engineer (Remote)'),
        posting('3', 'Platform Engineer (Dallas)'),
      ],
      [],
      { judge },
    );
    const triaged = collapseVariants((await app.rankPostings()).rows);
    const saved = await app.savedRanking();
    expect(saved.rows).toHaveLength(2);
    expect(saved.rows.map(({ stale, ...row }) => row)).toEqual(
      triaged.map((r) => ({ ...r, foldedIds: r.foldedIds ?? [] })),
    );
  });

  it('uses the newest real answer, whatever was recorded after it', async () => {
    const app = await harness(
      [posting('1', 'Platform Engineer'), posting('2', 'Data Engineer')],
      [
        trace('acme-1', 0),
        trace('acme-2', 2),
        trace('acme-1', 3),
        trace('acme-1', 0, { status: 'error', answers: undefined, error: 'timed out' }),
        trace('acme-1', 0, { model: 'fake-judge' }),
        trace('acme-1', 0, { rubric: RUBRIC_VERSION - 1 }),
        {} as TraceRecord,
      ],
    );
    const { rows } = await app.savedRanking();
    expect(rows.map((r) => [r.postingId, r.composite])).toEqual([
      ['acme-1', expect.closeTo(1)],
      ['acme-2', expect.closeTo(2 / 3)],
    ]);
  });

  it('never ranks an answer from the stand-in judge', async () => {
    const app = await harness([posting('1', 'Platform Engineer')], [], { judge: fakeJudge });
    await app.rankPostings();
    expect(await app.savedRanking()).toEqual({ rows: [], unanswered: 1, due: 1, offTarget: 0 });
  });

  it('marks a row scored under another profile as stale and keeps it', async () => {
    const app = await harness(
      [posting('1', 'Platform Engineer'), posting('2', 'Data Engineer')],
      [trace('acme-1', 3, { profileHash: profileHash('An older profile.') }), trace('acme-2', 2)],
    );
    const { rows } = await app.savedRanking();
    expect(rows.map((r) => [r.postingId, r.stale])).toEqual([
      ['acme-1', true],
      ['acme-2', false],
    ]);
  });

  it('goes back to the answers made under the profile in use when another was tried', async () => {
    const app = await harness(
      [posting('1', 'Engineer')],
      [trace('acme-1', 3), trace('acme-1', 0, { profileHash: 'tried' })],
    );
    expect((await app.savedRanking()).rows).toMatchObject([{ composite: 1, stale: false }]);
  });

  it('counts cached postings with no answer and drops answers for postings not cached', async () => {
    const app = await harness(
      [posting('1', 'Platform Engineer'), posting('2', 'Data Engineer')],
      [trace('acme-1', 3), trace('acme-9', 3)],
    );
    const ranking = await app.savedRanking();
    expect(ids(ranking)).toEqual(['acme-1']);
    expect(ranking.unanswered).toBe(1);
  });

  it('names the postings folded into each row', async () => {
    const app = await harness(
      [
        posting('1', 'Platform Engineer (Dallas)'),
        posting('2', 'Platform Engineer (Remote)'),
        posting('3', 'Data Engineer'),
      ],
      [trace('acme-1', 2), trace('acme-2', 3), trace('acme-3', 1)],
    );
    const { rows } = await app.savedRanking();
    expect(rows.map((r) => [r.postingId, r.variants, r.foldedIds])).toEqual([
      ['acme-2', ['Dallas'], ['acme-1']],
      ['acme-3', undefined, []],
    ]);
  });

  it('sets aside a title on the skip list, as triage does', async () => {
    const app = await harness(
      [posting('1', 'Sales Engineer'), posting('2', 'Data Engineer')],
      [trace('acme-1', 3), trace('acme-2', 2)],
      { skipTitles: memorySkipTitlesStore(['sales engineer']) },
    );
    const ranking = await app.savedRanking();
    expect(ids(ranking)).toEqual(['acme-2']);
    expect(ranking).toMatchObject({ unanswered: 0, offTarget: 1 });
  });

  it('refuses without a profile, and when the saved answers cannot be read', async () => {
    const noProfile = await harness([], [], { profile: memoryProfileStore('') });
    await expect(noProfile.savedRanking()).rejects.toMatchObject({ code: 'NO_PROFILE' });

    const unreadable = await harness([], [], {
      traceReader: { ...memoryTraceReader(), read: async () => ({ ok: false, records: [] }) },
    });
    await expect(unreadable.savedRanking()).rejects.toMatchObject({ code: 'TRACES_UNREADABLE' });
  });
});
