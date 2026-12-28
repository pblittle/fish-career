import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  corruptLedger,
  corruptSeenStore,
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
import { memoryProvider } from '../adapters/fake/providers.js';
import { fakeJudge } from '../adapters/judge/fake.js';
import type { Posting } from '../domain/posting.js';
import type { Judge } from '../ports/judge.js';
import { type CareerApplication, createApplication } from './career-application.js';
import type { CareerDependencies } from './dependencies.js';

const PROFILE = [
  'Remote US only; not open to relocation.',
  'Compensation floor: $180,000.',
  'Core skills: TypeScript, Node.js, Postgres, AWS, distributed systems.',
  'Domains I want: developer tools, AI infrastructure.',
].join('\n');

const body = (extra = '') =>
  `TypeScript, Node.js, Postgres, AWS, and distributed systems. ${extra}`.padEnd(120, ' ');

const posting = (key: string, title: string, over: Partial<Posting> = {}): Posting => ({
  key,
  title,
  location: 'Remote (US)',
  workplace: 'Remote',
  remote: true,
  comp: '$200,000 – $240,000',
  url: `https://example.com/${key}`,
  date: '2026-09-20T00:00:00Z',
  text: body(),
  ...over,
});

const board = (): Record<string, Posting[]> => ({
  acme: [
    posting('fixture:acme:1', 'Senior Backend Engineer'),
    posting('fixture:acme:2', 'Junior Backend Engineer', {
      comp: '$110,000 – $130,000',
      text: body('Junior role.'),
    }),
  ],
  beta: [
    posting('fixture:beta:1', 'Platform Engineer', { text: body('Developer tooling.') }),
    posting('fixture:beta:2', 'Onsite Engineer', {
      location: 'Austin, TX',
      workplace: '',
      text: body('This role is on-site in Austin; there is no remote option.'),
    }),
  ],
});

interface Harness {
  app: CareerApplication;
  deps: CareerDependencies;
  ledger: ReturnType<typeof memoryLedger>;
  calibrations: ReturnType<typeof memoryCalibrationStore>;
}

const harness = (over: Partial<CareerDependencies> = {}): Harness => {
  const ledger = memoryLedger();
  const calibrations = memoryCalibrationStore();
  const traces = memoryTraceSink();
  const deps: CareerDependencies = {
    providers: { fixture: memoryProvider('fixture', board()) },
    judge: fakeJudge,
    postings: memoryPostingRepository(),
    seen: memorySeenStore(),
    verdicts: memoryVerdictStore(),
    ledger,
    traces,
    traceReader: memoryTraceReader(traces.records),
    profile: memoryProfileStore(PROFILE),
    watchlist: memoryWatchlistStore([
      { name: 'Acme', provider: 'fixture', slug: 'acme' },
      { name: 'Beta', provider: 'fixture', slug: 'beta' },
    ]),
    preferences: memoryPreferencesStore([
      {
        better: 'acme-1',
        worse: 'acme-2',
        source: 'fixture profile: compensation floor',
      },
    ]),
    calibrations,
    clock: fixedClock('2026-09-25T12:00:00.000Z'),
    random: { int: () => 0, shuffle: (xs) => [...xs] },
    ...over,
  };
  return { app: createApplication(deps), deps, ledger, calibrations };
};

const fetchAndRank = async (h: Harness) => {
  const fetched = await h.app.fetchPostings();
  const ranked = await h.app.rankPostings();
  return { fetched, ranked };
};

describe('the complete workflow over in-memory ports', () => {
  // The spec's proof: the complete workflow over in-memory ports never
  // touches the network. A regression that adds a call fails here, loudly.
  beforeEach(() => {
    vi.stubGlobal('fetch', () => {
      throw new Error('the workflow must not touch the network');
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches arrivals, scores them, and leaves the cache and ledger consistent', async () => {
    const h = harness();
    const { fetched, ranked } = await fetchAndRank(h);
    expect(fetched.arrivals).toHaveLength(4);
    expect(ranked.rows).toHaveLength(4);
    expect(ranked.scored.sort()).toEqual(['acme-1', 'acme-2', 'beta-1', 'beta-2']);
    expect((await h.ledger.read()).entries['acme-1']?.rubric).toBe(2);
    // A second run has nothing new to score.
    await expect(h.app.rankPostings()).rejects.toMatchObject({ code: 'NOTHING_TO_SCORE' });
    // A rescore does it again.
    const rescored = await h.app.rankPostings({ rescore: true });
    expect(rescored.rows).toHaveLength(4);
  });

  it('reports an empty cache as empty, not as already scored', async () => {
    const h = harness();
    const run = h.app.rankPostings();
    await expect(run).rejects.toMatchObject({ code: 'NOTHING_TO_SCORE' });
    await expect(run).rejects.toThrow('The posting cache is empty');
  });

  it('delivers arrivals only: a second poll returns nothing new', async () => {
    const h = harness();
    await h.app.fetchPostings();
    const second = await h.app.fetchPostings();
    expect(second.arrivals).toEqual([]);
    expect(second.firstRun).toBe(false);
  });

  it('scores an explicit slice without marking the ledger', async () => {
    const h = harness();
    await h.app.fetchPostings();
    const ranked = await h.app.rankPostings({ postingIds: ['acme-1', 'acme-2'] });
    expect(ranked.rows).toHaveLength(2);
    expect((await h.ledger.read()).entries).toEqual({});
  });

  it('refuses a whole-cache run over a corrupt ledger before any judge call', async () => {
    const judge = vi.fn(async () => {
      throw new Error('the judge must not be called');
    });
    const h = harness({ ledger: corruptLedger(), judge: { ask: judge } });
    await h.app.fetchPostings();
    await expect(h.app.rankPostings()).rejects.toMatchObject({ code: 'LEDGER_UNREADABLE' });
    expect(judge).not.toHaveBeenCalled();
  });

  it('still scores an explicit slice over a corrupt ledger, since that never reads or marks it', async () => {
    const h = harness({ ledger: corruptLedger() });
    await h.app.fetchPostings();
    const ranked = await h.app.rankPostings({ postingIds: ['acme-1'] });
    expect(ranked.rows).toHaveLength(1);
  });

  it('refuses to fetch over a corrupt seen index, before any poll', async () => {
    const h = harness({ seen: corruptSeenStore() });
    // Treating it as empty would re-arrive every posting the operator
    // already graded and lose the drop reasons.
    await expect(h.app.fetchPostings()).rejects.toMatchObject({ code: 'SEEN_UNREADABLE' });
    expect((await h.app.listPostings()).length).toBe(0);
  });

  it('holds the ranking to the stated preferences', async () => {
    const h = harness();
    await fetchAndRank(h);
    const { evaluation } = await h.app.evaluateRanking();
    expect(evaluation).toMatchObject({ satisfied: 1, total: 1, violations: [] });
  });

  it('draws a reproducible calibration slice and measures agreement', async () => {
    const h = harness();
    await fetchAndRank(h);
    const first = await h.app.startCalibration({ count: 3, seed: 1234 });
    const second = await h.app.startCalibration({ count: 3, seed: 1234 });
    expect(second.postingIds).toEqual(first.postingIds);
    expect(first.postingIds).toHaveLength(3);

    const scored = await h.app.rankPostings({ postingIds: first.postingIds });
    const human = scored.rows.map((r) => r.postingId);
    const { record } = await h.app.submitCalibration({ ranking: human });
    expect(record.rho).toBe(1);
    expect(h.calibrations.records).toHaveLength(1);

    const rescored = await h.app.rescoreCalibration();
    expect(rescored.record.rho).toBe(1);
    expect(rescored.previousRho).toBe(1);
    expect(h.calibrations.records).toHaveLength(2);
  });

  it('refuses an incomplete human ranking', async () => {
    const h = harness();
    await fetchAndRank(h);
    const { postingIds } = await h.app.startCalibration({ count: 3, seed: 9 });
    await expect(
      h.app.submitCalibration({ ranking: postingIds.slice(0, 1) }),
    ).rejects.toMatchObject({ code: 'INVALID_RANKING' });
  });

  it('refuses a human ranking that repeats a posting', async () => {
    const h = harness();
    await fetchAndRank(h);
    const { postingIds } = await h.app.startCalibration({ count: 3, seed: 9 });
    // A duplicate passes the missing check but would corrupt the stored
    // human ranking, which no rescore can repair.
    await expect(
      h.app.submitCalibration({ ranking: [...postingIds, ...postingIds.slice(0, 1)] }),
    ).rejects.toMatchObject({ code: 'INVALID_RANKING' });
  });

  it('refuses a human ranking that names postings outside the slice', async () => {
    const h = harness();
    await fetchAndRank(h);
    const { postingIds } = await h.app.startCalibration({ count: 3, seed: 9 });
    await expect(
      h.app.submitCalibration({ ranking: [...postingIds, 'not-in-the-slice'] }),
    ).rejects.toMatchObject({ code: 'INVALID_RANKING' });
  });

  it('a human order that disagrees with the judge produces a negative rho', async () => {
    const h = harness();
    await fetchAndRank(h);
    const { postingIds } = await h.app.startCalibration({ count: 3, seed: 3 });
    const judgeOrder = (await h.app.rankPostings({ postingIds })).rows.map((r) => r.postingId);
    const { record } = await h.app.submitCalibration({ ranking: [...judgeOrder].reverse() });
    expect(record.rho).toBe(-1);
    // The record keeps the judge's ranked rows whatever the human order was.
    expect(record.rows.map((r) => r.postingId)).toEqual(judgeOrder);
  });

  it('excludes a posting that failed to score from the correlation, and says so', async () => {
    const judge = {
      ask: async (state: string) => {
        if (state.includes('Junior Backend Engineer')) throw new Error('judge exploded');
        return fakeJudge.ask(state);
      },
    };
    const h = harness({ judge });
    await h.app.fetchPostings();
    const started = await h.app.startCalibration({ count: 4, seed: 1 });
    expect(started.postingIds).toHaveLength(4);
    const { record, errors } = await h.app.submitCalibration({ ranking: started.postingIds });
    expect(record.rows).toHaveLength(3);
    expect(record.humanRanking).toHaveLength(3);
    expect(errors.some((e) => e.includes('excluded from the correlation'))).toBe(true);
  });

  it('traces a failed explain call instead of leaving it invisible', async () => {
    const traces = memoryTraceSink();
    const judge = {
      ask: async () => {
        throw new Error('judge exploded');
      },
    };
    const h = harness({ judge, traces });
    await h.app.fetchPostings();
    await expect(h.app.explainPosting({ postingId: 'acme-1' })).rejects.toThrow('judge exploded');
    expect(traces.records).toHaveLength(1);
    expect(traces.records[0]).toMatchObject({ postingId: 'acme-1', status: 'error' });
  });

  it('probes, adds, and removes companies through the watchlist port', async () => {
    const h = harness();
    const probe = await h.app.probeCompany({ slug: 'acme' });
    expect(probe.counts).toEqual({ fixture: 2 });
    expect(probe.samples[0]?.titles).toEqual([
      'Senior Backend Engineer',
      'Junior Backend Engineer',
    ]);

    const added = await h.app.addCompany({ name: 'Gamma', provider: 'fixture', slug: 'gamma' });
    expect(added.added).toBe(true);
    const again = await h.app.addCompany({ name: 'gamma', provider: 'fixture', slug: 'gamma' });
    expect(again.added).toBe(false);
    await expect(
      h.app.addCompany({ name: 'Nope', provider: 'workday', slug: 'nope' }),
    ).rejects.toMatchObject({ code: 'INVALID_COMPANY' });

    expect((await h.app.listWatchlist()).map((e) => e.name)).toContain('Gamma');
    const removed = await h.app.removeCompany({ name: 'Gamma' });
    expect(removed.removed).toBe(true);
    expect((await h.app.listWatchlist()).map((e) => e.name)).not.toContain('Gamma');
  });

  it('names a company by its slug when no name is given', async () => {
    const h = harness();
    const added = await h.app.addCompany({ provider: 'fixture', slug: 'gamma' });
    expect(added).toEqual({
      added: true,
      entry: { name: 'gamma', provider: 'fixture', slug: 'gamma' },
    });
  });

  it('does not watch one board twice under two names', async () => {
    const h = harness({
      providers: { ashby: memoryProvider('ashby', {}) },
      watchlist: memoryWatchlistStore([
        { name: 'Deepgram Inc', provider: 'ashby', slug: 'deepgram' },
      ]),
    });
    const again = await h.app.addCompany({ name: 'Deepgram', provider: 'ashby', slug: 'Deepgram' });
    expect(again).toEqual({
      added: false,
      entry: { name: 'Deepgram Inc', provider: 'ashby', slug: 'deepgram' },
    });
    expect(await h.app.listWatchlist()).toHaveLength(1);
  });

  it('reads a posting by stable ID and reports a miss with a code', async () => {
    const h = harness();
    await h.app.fetchPostings();
    const record = await h.app.readPosting({ postingId: 'acme-1' });
    expect(record.company).toBe('Acme');
    await expect(h.app.readPosting({ postingId: 'nope' })).rejects.toMatchObject({
      code: 'POSTING_NOT_FOUND',
    });
    await expect(h.app.readPosting({ postingId: '../../canary' })).rejects.toMatchObject({
      code: 'POSTING_NOT_FOUND',
    });
  });

  it('explains one posting with the raw answers and a trace', async () => {
    const traces = memoryTraceSink();
    const h = harness({ traces });
    await h.app.fetchPostings();
    const explanation = await h.app.explainPosting({ postingId: 'acme-1' });
    expect(explanation.model).toBe('fake-judge');
    expect(explanation.answers.hard_blocker.noul).toBeDefined();
    expect(explanation.row.postingId).toBe('acme-1');
    expect(traces.records).toHaveLength(1);
    expect(traces.records[0]).toMatchObject({ postingId: 'acme-1', status: 'ok' });

    const preview = await h.app.previewPosting({ postingId: 'acme-1' });
    expect(preview.state).toContain('JOB POSTING:');
    expect(preview.questions.hard_blocker).toBeDefined();
  });

  it("asks about the don't want list when it scores, explains, and previews", async () => {
    const traces = memoryTraceSink();
    const profile = memoryProfileStore("Senior engineer.\n\n## Don't want\n- Frequent travel");
    const asked: string[] = [];
    const judge: Judge = {
      ask: async (state, questions) => {
        asked.push(String(questions.dont_want_1?.instructions));
        return fakeJudge.ask(state);
      },
    };
    const h = harness({ traces, profile, judge });
    await h.app.fetchPostings();
    await h.app.rankPostings({ postingIds: ['acme-1'] });
    const { row } = await h.app.explainPosting({ postingId: 'acme-1' });
    expect(row.dontWant).toMatchObject([{ item: 'Frequent travel' }]);
    expect(traces.records.map((r) => r.dontWant)).toEqual([
      ['Frequent travel'],
      ['Frequent travel'],
    ]);
    const preview = await h.app.previewPosting({ postingId: 'acme-1' });
    expect([...asked, preview.questions.dont_want_1?.instructions]).toEqual(
      Array(3).fill(expect.stringContaining('Frequent travel')),
    );
  });

  it('reports the pending calibration so a slice can be redrawn', async () => {
    const h = harness();
    await fetchAndRank(h);
    expect(await h.app.pendingCalibration()).toBeNull();
    const started = await h.app.startCalibration({ count: 2, seed: 5 });
    const pending = await h.app.pendingCalibration();
    expect(pending?.seed).toBe(5);
    expect(pending?.postingIds).toEqual(started.postingIds);
  });

  it('refuses to score without a profile, and to triage without a judge', async () => {
    const noProfile = harness({ profile: memoryProfileStore('') });
    await noProfile.app.fetchPostings();
    await expect(noProfile.app.rankPostings()).rejects.toMatchObject({ code: 'NO_PROFILE' });

    const noJudge = harness({ judge: null });
    await noJudge.app.fetchPostings();
    await expect(noJudge.app.rankPostings()).rejects.toMatchObject({ code: 'NO_JUDGE' });
  });
});

describe('triage and the skip list', () => {
  // Fetched before its phrase went on the list, so it is in the cache.
  const cachedThenListed = async (phrase: string) => {
    const skip = memorySkipTitlesStore();
    const h = harness({ skipTitles: skip });
    await h.app.fetchPostings();
    skip.phrases.push(phrase);
    return h;
  };

  it('sets aside a cached posting whose title is on the list, and counts it', async () => {
    const h = await cachedThenListed('junior');
    const ranked = await h.app.rankPostings();
    expect(ranked.scored.sort()).toEqual(['acme-1', 'beta-1', 'beta-2']);
    expect(ranked.offTarget).toBe(1);
    expect((await h.ledger.read()).entries['acme-2']).toBeUndefined();
  });

  it('sets it aside on a rescore too', async () => {
    const h = await cachedThenListed('junior');
    const rescored = await h.app.rankPostings({ rescore: true });
    expect(rescored.scored.sort()).toEqual(['acme-1', 'beta-1', 'beta-2']);
    expect(rescored.offTarget).toBe(1);
  });

  it('scores it when named', async () => {
    const h = await cachedThenListed('junior');
    const named = await h.app.rankPostings({ postingIds: ['acme-2'] });
    expect(named.scored).toEqual(['acme-2']);
    expect(named.offTarget).toBe(0);
  });

  it('says the list is why nothing is left to score', async () => {
    // Every fixture title ends in "Engineer".
    const h = await cachedThenListed('engineer');
    await expect(h.app.rankPostings()).rejects.toMatchObject({
      code: 'NOTHING_TO_SCORE',
      message: expect.stringContaining('or has a title on skip-titles.txt (4)'),
    });
  });
});

describe('adding a company from a URL', () => {
  const withBoards = () =>
    harness({
      providers: {
        ashby: memoryProvider('ashby', {}),
        greenhouse: memoryProvider('greenhouse', {}),
        lever: memoryProvider('lever', {}),
      },
      watchlist: memoryWatchlistStore([]),
    });

  it('reads the provider and slug from a posting URL, naming it by the slug', async () => {
    const h = withBoards();
    const added = await h.app.addCompanyFromUrl({
      url: 'https://jobs.ashbyhq.com/hippocratic%20ai/873d8ad7-9f41-48af-82a9-93ea6ed9139d',
    });
    expect(added).toEqual({
      added: true,
      entry: { name: 'hippocratic ai', provider: 'ashby', slug: 'hippocratic ai' },
    });
  });

  it('takes a board URL and a name, keeping the slug as the URL spells it', async () => {
    const h = withBoards();
    const added = await h.app.addCompanyFromUrl({
      url: 'https://job-boards.greenhouse.io/localitymediallcdbafirstdue',
      name: 'First Due',
    });
    expect(added.entry).toEqual({
      name: 'First Due',
      provider: 'greenhouse',
      slug: 'localitymediallcdbafirstdue',
    });
    const again = await h.app.addCompanyFromUrl({
      url: 'https://job-boards.greenhouse.io/localitymediallcdbafirstdue/jobs/4370009009',
    });
    expect(again).toEqual({ added: false, entry: added.entry });
  });

  it.each([
    [
      'a system fish has no adapter for',
      'https://creditacceptance.wd5.myworkdayjobs.com/en-US/Credit_Acceptance/job/USA---Remote/Director-of-Software-Engineering--Platform-Services_R13969',
      'Workday',
    ],
    [
      'a job search site',
      'https://hiringcafe.com/job/director-of-platform-engineering-first-due-united-states-ag9ecbk39h05mgve',
      "employer's own careers page",
    ],
    [
      'a Greenhouse job on the employer site',
      'https://www.coinbase.com/careers/positions/8124224?gh_jid=8124224',
      'Greenhouse job 8124224',
    ],
    ['an unknown site', 'https://www.atlassian.com/company/careers/details/25780', 'Ashby'],
  ])('refuses %s with INVALID_COMPANY and says why', async (_, url, why) => {
    const h = withBoards();
    const refused = h.app.addCompanyFromUrl({ url });
    await expect(refused).rejects.toMatchObject({ code: 'INVALID_COMPANY' });
    await expect(refused).rejects.toThrow(why);
    expect(await h.app.listWatchlist()).toEqual([]);
  });

  it('refuses a provider the deployment does not run', async () => {
    const h = harness({ providers: { fixture: memoryProvider('fixture', {}) } });
    await expect(
      h.app.addCompanyFromUrl({ url: 'https://jobs.lever.co/vida' }),
    ).rejects.toMatchObject({ code: 'INVALID_COMPANY' });
  });
});
