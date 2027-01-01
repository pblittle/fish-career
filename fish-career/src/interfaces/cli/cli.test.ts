import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { CareerApplication } from '../../application/career-application.js';
import { ApplicationError } from '../../domain/errors.js';
import { COMMANDS, USAGE } from './args.js';
import { runCli } from './cli.js';

// The CLI is a rendering layer; these tests pin that each command calls the
// application use case and formats what comes back, with no logic of its own.
const stubApp = (over: Partial<CareerApplication> = {}): CareerApplication =>
  ({
    fetchPostings: vi.fn(async () => ({
      arrivals: [],
      failures: [],
      perCompany: [],
      firstRun: false,
    })),
    listArrivals: vi.fn(async () => ({ arrivals: [], graded: 0, ungraded: 0, setAside: 0 })),
    recordVerdict: vi.fn(async () => ({
      verdict: {
        postingId: 'acme-1',
        label: 2 as const,
        profileHash: 'abc123def456',
        rubric: 1,
        at: '2026-09-27T12:00:00.000Z',
      },
      replaced: false,
      graded: 1,
      pending: 1,
    })),
    verdictSummary: vi.fn(async () => ({
      cached: 0,
      graded: 0,
      coverage: null,
      precision: { n: 0, relevant: 0, value: null, wilson: null, floor: 45, belowFloor: true },
    })),
    recallPostings: vi.fn(async () => []),
    rankPostings: vi.fn(async () => ({
      rows: [],
      errors: [],
      scored: [],
      skipped: 0,
      offTarget: 0,
      setAside: [],
      stale: [],
      runId: 'run-1',
    })),
    evaluateRanking: vi.fn(async () => ({
      evaluation: { satisfied: 0, total: 0, violations: [], unjudged: [] },
      preferences: [],
      rows: [],
      errors: [],
    })),
    startCalibration: vi.fn(async () => ({ postingIds: [], seed: 1, startedAt: '', slice: [] })),
    submitCalibration: vi.fn(),
    rescoreCalibration: vi.fn(),
    pendingCalibration: vi.fn(async () => null),
    probeCompany: vi.fn(async () => ({ slug: 'acme', counts: {}, samples: [], misses: {} })),
    addCompany: vi.fn(async () => ({
      added: true,
      entry: { name: 'A', provider: 'ashby', slug: 'a' },
    })),
    addCompanyFromUrl: vi.fn(async () => ({
      added: true,
      entry: { name: 'A', provider: 'ashby', slug: 'a' },
    })),
    removeCompany: vi.fn(async () => ({ removed: true, name: 'A' })),
    listWatchlist: vi.fn(async () => []),
    getProfile: vi.fn(async () => ''),
    updateProfile: vi.fn(async () => ({ dontWant: [], replaced: false, staleScores: 0 })),
    listPostings: vi.fn(async () => []),
    readPosting: vi.fn(),
    explainPosting: vi.fn(),
    previewPosting: vi.fn(),
    rubric: () => ({ version: 1, dimensions: [], blockerInstructions: '' }),
    ...over,
  }) as CareerApplication;

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
};

describe('runCli', () => {
  it('fetch calls the use case, prints the per-company diff, and counts the drops', async () => {
    const app = stubApp({
      fetchPostings: vi.fn(async () => ({
        arrivals: [],
        failures: [],
        perCompany: [
          {
            name: 'Acme',
            total: 3,
            remote: 2,
            written: 1,
            drops: { notRemote: 1, offTarget: 4, thinText: 2, outOfWindow: 3 },
          },
        ],
        firstRun: true,
      })),
    });
    const sink = io();
    const code = await runCli(['fetch'], { app, io: sink.io });
    expect(code).toBe(0);
    expect(app.fetchPostings).toHaveBeenCalled();
    expect(sink.out.join('\n')).toContain('Acme: 3 postings, 2 remote, 1 new');
    expect(sink.out.join('\n')).toContain('First run');
    expect(sink.out.join('\n')).toContain(
      'Dropped before writing: 1 not remote, 4 off target, 2 too thin to score, 3 out of window.',
    );
  });

  it('fetch --all on a first run says no recency window was applied', async () => {
    const app = stubApp({
      fetchPostings: vi.fn(async () => ({
        arrivals: [],
        failures: [],
        perCompany: [],
        firstRun: true,
      })),
    });
    const sink = io();
    expect(await runCli(['fetch', '--all'], { app, io: sink.io })).toBe(0);
    const text = sink.out.join('\n');
    expect(text).toContain('First run: no recency window applied.');
    expect(text).not.toContain('14 days');
  });

  it('arrivals lists the ungraded and counts them', async () => {
    const app = stubApp({
      listArrivals: vi.fn(async () => ({
        arrivals: [
          {
            postingId: 'acme-1',
            company: 'Acme',
            title: 'Senior Backend Engineer',
            comp: '$200,000',
            published: '2026-09-20T08:00:00.000Z',
            location: '',
            url: '',
            label: null,
            gradedAt: null,
          },
          {
            postingId: 'acme-2',
            company: 'Acme',
            title: 'Junior Backend Engineer',
            comp: '',
            published: '',
            location: '',
            url: '',
            label: 2 as const,
            gradedAt: '2026-09-27T12:00:00.000Z',
          },
        ],
        graded: 1,
        ungraded: 1,
        setAside: 0,
      })),
    });
    const sink = io();
    const code = await runCli(['arrivals'], { app, io: sink.io });
    expect(code).toBe(0);
    const text = sink.out.join('\n');
    expect(text).toContain('Acme: Senior Backend Engineer, $200,000, 2026-09-20   [acme-1]');
    expect(text).toContain('fish arrivals grade <postingId> <0-3>. 3: act on it now;');
    expect(text).not.toContain('acme-2');
    expect(text).toContain('1 ungraded arrival.');
  });

  it('arrivals grade records the verdict and prints the counts', async () => {
    const app = stubApp();
    const sink = io();
    const code = await runCli(['arrivals', 'grade', 'acme-1.txt', '2'], { app, io: sink.io });
    expect(code).toBe(0);
    expect(app.recordVerdict).toHaveBeenCalledWith({ postingId: 'acme-1', label: 2 });
    expect(sink.out).toEqual(['Recorded 2 (worth a look) for acme-1. 1 graded, 1 pending.']);
  });

  it('arrivals grade rejects a label outside 0-3 without calling the use case', async () => {
    const app = stubApp();
    const sink = io();
    expect(await runCli(['arrivals', 'grade', 'acme-1', '9'], { app, io: sink.io })).toBe(1);
    expect(sink.err.join('\n')).toContain('A grade is 0, 1, 2, or 3.');
    expect(app.recordVerdict).not.toHaveBeenCalled();
  });

  it('arrivals grade rejects an empty label instead of coercing it to 0', async () => {
    const app = stubApp();
    const sink = io();
    expect(await runCli(['arrivals', 'grade', 'acme-1', ''], { app, io: sink.io })).toBe(1);
    expect(sink.err.join('\n')).toContain('A grade is 0, 1, 2, or 3.');
    expect(app.recordVerdict).not.toHaveBeenCalled();
  });

  it('arrivals summary says no read below the floor', async () => {
    const app = stubApp({
      verdictSummary: vi.fn(async () => ({
        cached: 10,
        graded: 12,
        coverage: 1.2,
        precision: { n: 12, relevant: 8, value: null, wilson: null, floor: 45, belowFloor: true },
      })),
    });
    const sink = io();
    expect(await runCli(['arrivals', 'summary'], { app, io: sink.io })).toBe(0);
    const text = sink.out.join('\n');
    expect(text).toContain('12 graded of 10 to grade (coverage 120.0%)');
    expect(text).toContain('precision@arrival   no read: 12 graded, needs 45');
  });

  it('arrivals summary reports precision and the Wilson interval above the floor', async () => {
    const app = stubApp({
      verdictSummary: vi.fn(async () => ({
        cached: 60,
        graded: 50,
        coverage: 50 / 60,
        precision: {
          n: 50,
          relevant: 30,
          value: 0.6,
          wilson: { low: 0.46, high: 0.73 },
          floor: 45,
          belowFloor: false,
        },
      })),
    });
    const sink = io();
    expect(await runCli(['arrivals', 'summary'], { app, io: sink.io })).toBe(0);
    const text = sink.out.join('\n');
    expect(text).toContain('50 graded of 60 to grade (coverage 83.3%)');
    expect(text).toContain('precision@arrival   60.0%    (label >= 2 of 50 graded)');
    expect(text).toContain('wilson 95%          [46.0%, 73.0%]');
  });

  it('triage passes explicit posting IDs through and prints the table', async () => {
    const app = stubApp({
      rankPostings: vi.fn(async () => ({
        rows: [],
        errors: [],
        scored: [],
        skipped: 2,
        offTarget: 0,
        setAside: [],
        stale: [],
        runId: 'run-1',
      })),
    });
    const sink = io();
    await runCli(['triage', 'acme-1', 'acme-2'], { app, io: sink.io });
    expect(app.rankPostings).toHaveBeenCalledWith({
      postingIds: ['acme-1', 'acme-2'],
      rescore: false,
      onStart: expect.any(Function),
    });
    expect(sink.out.join('\n')).toContain(
      'Skipped 2 already-scored postings from earlier runs. The whole ranking so far: fish triage --saved.',
    );
    expect(sink.out.join('\n')).not.toContain('run-1');
    expect(sink.out.join('\n')).not.toContain('skip-titles.txt');
  });

  it('triage says how many cached postings the skip list set aside', async () => {
    const app = stubApp({
      rankPostings: vi.fn(async () => ({
        rows: [],
        errors: [],
        scored: [],
        skipped: 0,
        offTarget: 3,
        setAside: [1, 2, 3].map((n) => ({
          postingId: `acme-${n}`,
          company: 'Acme',
          title: `Sales ${n}`,
        })),
        stale: ['acme-9'],
        runId: 'run-1',
      })),
    });
    const sink = io();
    await runCli(['triage'], { app, io: sink.io });
    expect(sink.out.join('\n')).toContain(
      'Set aside 3 cached postings with a title on skip-titles.txt: Acme: Sales 1; Acme: Sales 2; Acme: Sales 3.',
    );
    expect(sink.out.join('\n')).toContain(
      '1 posting had a score from an earlier profile or rubric',
    );
  });

  it('reports an application failure with its message and a non-zero exit', async () => {
    const app = stubApp({
      rankPostings: vi.fn(async () => {
        throw new ApplicationError('NO_PROFILE', 'No profile yet.');
      }),
    });
    const sink = io();
    const code = await runCli(['triage'], { app, io: sink.io });
    expect(code).toBe(1);
    expect(sink.err).toEqual(['No profile yet.', 'Write one: fish profile set <path>']);
  });

  it('exits non-zero when every posting failed to score', async () => {
    const app = stubApp({
      rankPostings: vi.fn(async () => {
        throw new ApplicationError(
          'JUDGE_FAILED',
          'The judge scored nothing. Failed: acme-1: 401.',
        );
      }),
    });
    const sink = io();
    expect(await runCli(['triage'], { app, io: sink.io })).toBe(1);
    expect(sink.err.join('\n')).toContain('Failed: acme-1');
  });

  it('treats nothing-to-score as a clean exit', async () => {
    const app = stubApp({
      rankPostings: vi.fn(async () => {
        throw new ApplicationError('NOTHING_TO_SCORE', 'Nothing new.');
      }),
    });
    const sink = io();
    expect(await runCli(['triage'], { app, io: sink.io })).toBe(0);
  });

  it('watchlist add takes a name, provider, and slug, or a URL and an optional name', async () => {
    const app = stubApp({
      addCompanyFromUrl: vi.fn(async () => ({
        added: true,
        entry: { name: 'Vida Health', provider: 'lever', slug: 'vida' },
      })),
    });
    const sink = io();
    const url = 'https://jobs.lever.co/vida/8fd2c844-ad71-4732-8574-2c3a3cc98bdc';
    expect(await runCli(['watchlist', 'add', url, 'Vida Health'], { app, io: sink.io })).toBe(0);
    expect(app.addCompanyFromUrl).toHaveBeenCalledWith({ url, name: 'Vida Health' });
    expect(sink.out).toEqual(['Added Vida Health (lever/vida).']);

    expect(await runCli(['watchlist', 'add', 'A', 'ashby', 'a'], { app, io: sink.io })).toBe(0);
    expect(app.addCompany).toHaveBeenCalledWith({ name: 'A', provider: 'ashby', slug: 'a' });
  });

  it('watchlist add names the entry already watched when nothing is added', async () => {
    const app = stubApp({
      addCompanyFromUrl: vi.fn(async () => ({
        added: false,
        entry: { name: 'Vida', provider: 'lever', slug: 'vida' },
      })),
    });
    const sink = io();
    await runCli(['watchlist', 'add', 'jobs.lever.co/vida'], { app, io: sink.io });
    expect(sink.out).toEqual(['Vida (lever/vida) is already on the watchlist.']);
  });

  it('recall passes every URL to the use case and prints its case log', async () => {
    const urls = [
      'https://jobs.lever.co/vida/00000000-0000-4000-8000-000000000001',
      'https://teladoc.wd503.myworkdayjobs.com/en-US/teladochealth_is_hiring',
    ];
    const app = stubApp({
      recallPostings: vi.fn(async () => [
        { url: urls[0] ?? '', stage: 'not-fetched' as const, company: 'Vida', title: 'Engineer' },
        { url: urls[1] ?? '', stage: 'other-system' as const, names: 'Workday' },
      ]),
    });
    const sink = io();
    expect(await runCli(['recall', ...urls], { app, io: sink.io })).toBe(0);
    expect(app.recallPostings).toHaveBeenCalledWith({ urls });
    expect(sink.out[0]).toBe('not fetched   Vida: Engineer is listed and remote; run fish fetch');
    expect(sink.out.at(-1)).toBe('2 URLs: 1 not fetched, 1 other system.');
  });

  it('recall without a URL prints usage', async () => {
    const sink = io();
    const app = stubApp();
    expect(await runCli(['recall'], { app, io: sink.io })).toBe(1);
    expect(sink.err.join('\n')).toContain('Usage: fish recall <url...>');
    expect(app.recallPostings).not.toHaveBeenCalled();
  });

  it('watchlist add without a URL or all three of name, provider, and slug prints usage', async () => {
    for (const args of [[], ['Acme'], ['Acme', 'ashby']]) {
      const sink = io();
      const app = stubApp();
      expect(
        await runCli(['watchlist', 'add', ...args], { app, io: sink.io }),
        args.join(' '),
      ).toBe(1);
      expect(sink.err.join('\n')).toContain('Usage: fish watchlist add <url> [name]');
      expect(app.addCompany).not.toHaveBeenCalled();
      expect(app.addCompanyFromUrl).not.toHaveBeenCalled();
    }
  });

  it('postings explain --dry-run prints the request without calling the judge', async () => {
    const previewPosting = vi.fn(async () => ({
      state: 'CANDIDATE PROFILE:\n...\n\nJOB POSTING:\n...',
      model: 'jev-latest',
      questions: {},
    }));
    const app = stubApp({ previewPosting, explainPosting: vi.fn() });
    const sink = io();
    const code = await runCli(['postings', 'explain', 'acme-1', '--dry-run'], { app, io: sink.io });
    expect(code).toBe(0);
    expect(previewPosting).toHaveBeenCalledWith({ postingId: 'acme-1' });
    expect(app.explainPosting).not.toHaveBeenCalled();
    expect(sink.out.join('\n')).toContain('not sent');
  });

  it('postings explain prints the raw answers and cost', async () => {
    const app = stubApp({
      explainPosting: vi.fn(async () => ({
        row: {
          postingId: 'acme-1',
          title: 'Role',
          company: 'Acme',
          composite: 0.5,
          dims: {},
          blocker: 0,
        },
        answers: { hard_blocker: { noul: 0 } },
        model: 'fake-judge',
        latencyMs: 5,
        inputTokens: 10,
        outputTokens: 2,
      })),
    });
    const sink = io();
    const code = await runCli(['postings', 'explain', 'acme-1'], { app, io: sink.io });
    expect(code).toBe(0);
    const text = sink.out.join('\n');
    expect(text).toContain('Full answers for acme-1');
    expect(text).toContain('cost: 10 in / 2 out tokens');
  });

  it("postings explain says which line of the don't want list each answer is about", async () => {
    const app = stubApp({
      explainPosting: vi.fn(async () => ({
        row: {
          postingId: 'acme-1',
          title: 'Role',
          company: 'Acme',
          composite: 0.5,
          dims: {},
          blocker: 0,
          dontWant: [{ item: 'Frequent travel', probability: 0.2 }],
        },
        answers: { hard_blocker: { noul: 0 }, dont_want_1: { noul: 0.2 } },
        model: 'fake-judge',
        latencyMs: 5,
        inputTokens: 10,
        outputTokens: 2,
      })),
    });
    const sink = io();
    expect(await runCli(['postings', 'explain', 'acme-1'], { app, io: sink.io })).toBe(0);
    expect(sink.out.join('\n')).toContain('dont_want_1: Frequent travel');
  });

  const slice = ['acme-1', 'beta-1'].map((postingId) => ({
    postingId,
    company: 'Acme',
    title: 'Role',
    location: 'Remote (US)',
    compensation: '$200,000',
    url: `https://example.com/${postingId}`,
  }));
  const pending = { postingIds: ['acme-1', 'beta-1'], seed: 77, startedAt: '', slice };

  it('calibrate reuse prints the saved slice without drawing again, and fails with none', async () => {
    const noPending = stubApp();
    const sinkA = io();
    expect(await runCli(['calibrate', 'reuse'], { app: noPending, io: sinkA.io })).toBe(1);
    expect(sinkA.err.join('\n')).toContain('No saved calibration slice');

    const app = stubApp({ pendingCalibration: vi.fn(async () => pending) });
    const sink = io();
    expect(await runCli(['calibrate', 'reuse'], { app, io: sink.io })).toBe(0);
    expect(app.startCalibration).not.toHaveBeenCalled();
    const text = sink.out.join('\n');
    expect(text).toContain('2. Acme: Role [beta-1]');
    expect(text).toContain('Remote (US) | $200,000 | https://example.com/beta-1');
    expect(text).toContain('Then: fish calibrate submit');
  });

  it('calibrate submit takes the slice numbers or posting IDs, and fails when nothing scored', async () => {
    const submitCalibration = vi.fn(async ({ ranking }: { ranking: string[] }) => ({
      record: { at: '', postingIds: ranking, humanRanking: ranking, rho: null, rows: [] },
      errors: ['acme-1: 401'],
    }));
    const app = stubApp({ pendingCalibration: vi.fn(async () => pending), submitCalibration });
    const sink = io();
    expect(await runCli(['calibrate', 'submit', '2', 'acme-1.txt'], { app, io: sink.io })).toBe(1);
    expect(submitCalibration).toHaveBeenCalledWith({ ranking: ['beta-1', 'acme-1'] });
    expect(sink.out.join('\n')).toContain('Your order is saved');
  });

  it('rejects a non-numeric --days instead of silently fetching nothing', async () => {
    const app = stubApp();
    const sink = io();
    expect(await runCli(['fetch', '--days', 'abc'], { app, io: sink.io })).toBe(1);
    expect(sink.err.join('\n')).toContain('--days needs a positive number');
    expect(app.fetchPostings).not.toHaveBeenCalled();
  });

  it('rejects an out-of-range --count', async () => {
    const app = stubApp();
    const sink = io();
    expect(await runCli(['calibrate', 'start', '--count', 'abc'], { app, io: sink.io })).toBe(1);
    expect(sink.err.join('\n')).toContain('--count needs an integer between 2 and 30');
    expect(await runCli(['calibrate', 'start', '--count', '99'], { app, io: sink.io })).toBe(1);
    expect(app.startCalibration).not.toHaveBeenCalled();
  });

  it('quality prints the report from the bundled dataset', async () => {
    const evalDir = fileURLToPath(new URL('../../../eval', import.meta.url));
    const sink = io();
    const code = await runCli(['quality', '--k', '3'], {
      app: stubApp(),
      io: sink.io,
      evalDir,
    });
    expect(code).toBe(0);
    const text = sink.out.join('\n');
    expect(text).toContain('ranking quality against 17 labeled postings');
    expect(text).toContain('precision@3');
  });

  // Every command that would act, asked for wrongly: none may run.
  it('runs nothing for --help, an unknown flag, a missing value, or a word left over', async () => {
    for (const args of [
      ['triage', '--help'],
      ['fetch', '-h'],
      ['calibrate', 'start', '--help'],
      ['watchlist', 'add', '--help'],
      ['help'],
    ]) {
      const app = stubApp();
      const sink = io();
      expect(await runCli(args, { app, io: sink.io }), args.join(' ')).toBe(0);
      expect(sink.out).toEqual([USAGE]);
      expect(app.rankPostings).not.toHaveBeenCalled();
      expect(app.fetchPostings).not.toHaveBeenCalled();
      expect(app.startCalibration).not.toHaveBeenCalled();
    }
    for (const [args, said] of [
      [['triage', '--rescor'], "Unknown option '--rescor'."],
      [['postings', 'explain', 'acme-1', '--dryrun'], "Unknown option '--dryrun'."],
      [['fetch', '--days'], 'argument missing'],
      [['fetch', 'Beta'], 'Unexpected: Beta.'],
      [['evaluate', 'now'], 'Unexpected: now.'],
      [['calibrate', 'start', '--seed', '-5'], '--seed=-XYZ'],
      [['calibrate'], 'fish calibrate start'],
      [['calibrate', 'again'], 'Unknown command: calibrate again.'],
      [['explain', 'acme-1'], 'Unknown command: explain.'],
      [['watchlist', '--dry-run'], "Unknown option '--dry-run'."],
      [['triage', '--saved', '--rescore'], '--saved prints every saved row'],
      [['watchlist', 'remove', ''], 'Usage: fish watchlist remove'],
      [['postings', 'read', ' '], 'Usage: fish postings read'],
      [['postings', 'read', '-9zz'], 'as in: fish postings read -- -9zz'],
    ] as const) {
      const app = stubApp();
      const sink = io();
      expect(await runCli([...args], { app, io: sink.io }), args.join(' ')).toBe(1);
      expect(sink.err.join('\n')).toContain(said);
      expect(sink.out).toEqual([]);
      for (const use of Object.values(app)) {
        if (vi.isMockFunction(use)) expect(use).not.toHaveBeenCalled();
      }
    }
  });

  it('offers a paid rescore only where one would help', async () => {
    const refuse = async () => {
      throw new ApplicationError('NOTHING_TO_SCORE', 'Nothing.');
    };
    const app = stubApp({
      rankPostings: vi.fn(refuse),
      startCalibration: vi.fn(refuse),
      rescoreCalibration: vi.fn(async () => {
        throw new ApplicationError('POSTING_NOT_FOUND', 'Gone.');
      }),
    });
    const said = async (...args: string[]) => {
      const sink = io();
      await runCli(args, { app, io: sink.io });
      return sink.err.join('\n');
    };
    expect(await said('triage')).toContain('fish triage --rescore');
    expect(await said('triage', '--rescore')).toBe('Nothing.\nNew postings: fish fetch');
    expect(await said('calibrate', 'start')).toBe('Nothing.\nNew postings: fish fetch');
    expect(await said('calibrate', 'rescore')).toBe('Gone.\nDraw one: fish calibrate start');
  });

  it('keeps every description apart from its command in the usage', () => {
    for (const { usage, about } of Object.values(COMMANDS)) {
      if (about) expect(USAGE.split('\n').some((l) => l.startsWith(`  ${usage}  `))).toBe(true);
    }
  });

  it('takes flags in any position, --flag=value, and a negative seed', async () => {
    const app = stubApp({
      previewPosting: vi.fn(async () => ({ state: '', model: '', questions: {} })),
    });
    const sink = io();
    await runCli(['fetch', '--company=Acme', '--company', 'Beta', '--days=3'], {
      app,
      io: sink.io,
    });
    expect(app.fetchPostings).toHaveBeenCalledWith({ companies: ['Acme', 'Beta'], days: 3 });
    await runCli(['calibrate', 'start', '--seed=-5'], { app, io: sink.io });
    expect(app.startCalibration).toHaveBeenCalledWith({ seed: -5 });
    await runCli(['postings', 'explain', '--dry-run', 'acme-1'], { app, io: sink.io });
    expect(app.previewPosting).toHaveBeenCalledWith({ postingId: 'acme-1' });
    expect(await runCli(['calibrate', 'start', '--seed', ''], { app, io: sink.io })).toBe(1);
  });

  it('reads a company name of several words without quotes', async () => {
    const app = stubApp();
    const sink = io();
    const run = (...args: string[]) => runCli(['watchlist', ...args], { app, io: sink.io });
    await run('remove', 'Scale', 'AI');
    expect(app.removeCompany).toHaveBeenCalledWith({ name: 'Scale AI' });
    const url = 'https://boards.greenhouse.io/openai';
    await run('add', url, 'Open', 'AI');
    expect(app.addCompanyFromUrl).toHaveBeenCalledWith({ url, name: 'Open AI' });
    await run('add', 'Scale', 'AI', 'greenhouse', 'scaleai');
    expect(app.addCompany).toHaveBeenCalledWith({
      name: 'Scale AI',
      provider: 'greenhouse',
      slug: 'scaleai',
    });
    await run('add', 'Fish.co', 'ashby', 'fish');
    expect(app.addCompany).toHaveBeenCalledWith({
      name: 'Fish.co',
      provider: 'ashby',
      slug: 'fish',
    });
  });

  it('fetch names each arrival, and exits non-zero only when no board could be read', async () => {
    const drops = { notRemote: 0, offTarget: 0, thinText: 0, outOfWindow: 0 };
    const down = { name: 'Down', total: 0, remote: 0, written: 0, drops };
    const arrival = {
      postingId: 'acme-1',
      company: 'Acme',
      title: 'Engineer',
      comp: '$200,000',
      location: '',
      url: '',
    };
    const fetched = (perCompany: (typeof down)[], arrivals: (typeof arrival)[]) =>
      stubApp({
        fetchPostings: vi.fn(async () => ({
          arrivals,
          failures: ['Down: 503'],
          perCompany,
          firstRun: false,
        })),
      });
    const sink = io();
    const some = fetched([down, { ...down, name: 'Acme', total: 3, written: 1 }], [arrival]);
    expect(await runCli(['fetch'], { app: some, io: sink.io })).toBe(0);
    expect(sink.out.join('\n')).toContain('  Acme: Engineer ($200,000) [acme-1]');
    expect(await runCli(['fetch'], { app: fetched([], []), io: sink.io })).toBe(1);
    // Read, and simply not hiring.
    expect(await runCli(['fetch'], { app: fetched([down], []), io: sink.io })).toBe(0);
  });

  it('triage says how many it is scoring on stderr, before the table', async () => {
    const outcome = await stubApp().rankPostings();
    const app = stubApp({
      rankPostings: vi.fn(async (input) => {
        input?.onStart?.(3);
        return { ...outcome, errors: ['acme-1: 503'] };
      }),
    });
    const sink = io();
    await runCli(['triage'], { app, io: sink.io });
    expect(sink.err).toEqual(['Scoring 3 postings...']);
    expect(sink.out.join('\n')).toContain('Run run-1 in state/traces.jsonl has every call.');
  });

  it('triage --saved prints the whole ranking and scores nothing', async () => {
    const row = {
      postingId: 'acme-1',
      title: 'Role',
      company: 'Acme',
      composite: 0.5,
      dims: {},
      blocker: 0,
      stale: true,
      foldedIds: [],
    };
    const app = stubApp({
      savedRanking: vi.fn(async () => ({
        rows: [row, { ...row, postingId: 'acme-2', stale: false }],
        unanswered: 2,
        due: 3,
        offTarget: 1,
      })),
    });
    const sink = io();
    expect(await runCli(['triage', '--saved'], { app, io: sink.io })).toBe(0);
    expect(app.rankPostings).not.toHaveBeenCalled();
    const text = sink.out.join('\n');
    expect(text).toContain('Acme: Role [acme-2]');
    expect(text).toContain(
      '1 of 2 rows scored under an earlier profile, which fish triage scores again: [acme-1].',
    );
    expect(text).toContain('2 cached postings not in the table');
    expect(text).toContain('Set aside 1 cached posting');

    const empty = stubApp({
      savedRanking: vi.fn(async () => ({ rows: [], unanswered: 3, due: 3, offTarget: 0 })),
    });
    const sinkB = io();
    expect(await runCli(['triage', '--saved'], { app: empty, io: sinkB.io })).toBe(0);
    expect(sinkB.out[0]).toContain('no cached posting has an answer from a real judge');
  });

  it('postings explain says what each number means before the raw answers', async () => {
    const app = stubApp({
      explainPosting: vi.fn(async () => ({
        row: {
          postingId: 'acme-1',
          title: 'Role',
          company: 'Acme',
          composite: 0.5,
          dims: { skills: { value: 0.97, confidence: 0.9 } },
          blocker: 0.8,
          url: 'https://example.com/1',
        },
        answers: { hard_blocker: { noul: 0.8 } },
        model: 'fake-judge',
        latencyMs: 5,
        inputTokens: 10,
        outputTokens: 2,
      })),
    });
    const sink = io();
    await runCli(['postings', 'explain', 'acme-1'], { app, io: sink.io });
    const text = sink.out.join('\n');
    expect(text).toContain(
      "skills    97%  weight 30%, confidence 0.90: The posting's requirements are skills the candidate has used in depth.",
    );
    expect(text).toContain(
      'blocker  0.80  the posting likely states a hard requirement you do not meet.',
    );
    expect(text).toContain('Open it: https://example.com/1');
    expect(text).toContain('for practice only');
    expect(text.indexOf('Open it')).toBeLessThan(text.indexOf('Full answers'));
  });

  it('watchlist probe says why each provider had nothing, and what to try', async () => {
    const app = stubApp({
      probeCompany: vi.fn(async () => ({
        slug: 'acme',
        counts: { smartrecruiters: 0 },
        samples: [],
        misses: { ashby: '503 from https://api.ashbyhq.com' },
      })),
    });
    const sink = io();
    await runCli(['watchlist', 'probe', 'acme'], { app, io: sink.io });
    const text = sink.out.join('\n');
    expect(text).toContain('Try another spelling');
    expect(text).toContain('ashby: 503 from https://api.ashbyhq.com');
    expect(text).toContain('smartrecruiters: no postings');
    expect(text).toContain('fish watchlist add <url>');
  });
});
