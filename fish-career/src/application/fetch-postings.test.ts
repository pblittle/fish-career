import { describe, expect, it, vi } from 'vitest';
import {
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
import type { CareerDependencies } from './dependencies.js';
import { fetchPostings, totalDrops } from './fetch-postings.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-09-27T12:00:00.000Z');

const posting = (key: string, over: Partial<Posting> = {}): Posting => ({
  key,
  title: `Role ${key}`,
  location: 'Remote (US)',
  workplace: 'Remote',
  remote: true,
  comp: '',
  url: `https://example.com/${key}`,
  date: new Date(NOW - DAY).toISOString(),
  text: 'x'.repeat(200),
  ...over,
});

interface Harness {
  deps: CareerDependencies;
  acme: Posting[];
  beta: Posting[];
  seen: ReturnType<typeof memorySeenStore>;
  provider: ReturnType<typeof memoryProvider>;
  clock: { now: () => Date; set: (iso: string) => void };
}

const harness = (): Harness => {
  const acme = [
    posting('fixture:acme:1'),
    posting('fixture:acme:2', { text: 'short' }),
    posting('fixture:acme:3', { date: new Date(NOW - 30 * DAY).toISOString() }),
    posting('fixture:acme:4', { remote: false }),
    posting('fixture:acme:5', { text: '' }),
  ];
  const beta = [posting('fixture:beta:1', { date: new Date(NOW - 30 * DAY).toISOString() })];
  const seen = memorySeenStore();
  let current = new Date(NOW);
  const clock = {
    now: () => current,
    set: (iso: string) => {
      current = new Date(iso);
    },
  };
  const provider = memoryProvider('fixture', { acme, beta }, async (p) =>
    p.key.endsWith(':5') ? 'y'.repeat(200) : 'still short',
  );
  const traces = memoryTraceSink();
  const deps: CareerDependencies = {
    providers: { fixture: provider },
    judge: fakeJudge,
    postings: memoryPostingRepository(),
    seen,
    verdicts: memoryVerdictStore(),
    ledger: memoryLedger(),
    traces,
    traceReader: memoryTraceReader(traces.records),
    profile: memoryProfileStore('Remote US only.'),
    watchlist: memoryWatchlistStore([
      { name: 'Acme', provider: 'fixture', slug: 'acme' },
      { name: 'Beta', provider: 'fixture', slug: 'beta' },
    ]),
    preferences: memoryPreferencesStore(),
    calibrations: memoryCalibrationStore(),
    clock,
    random: { int: () => 0, shuffle: (xs) => [...xs] },
  };
  return { deps, acme, beta, seen, provider, clock };
};

describe('fetchPostings drop accounting', () => {
  it('counts every drop by reason, split out of the old collapsed baseline', async () => {
    const h = harness();
    const outcome = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(outcome.perCompany).toEqual([
      {
        name: 'Acme',
        total: 5,
        remote: 4,
        written: 2,
        drops: { notRemote: 1, offTarget: 0, thinText: 1, outOfWindow: 1 },
      },
    ]);
    expect(outcome.arrivals.map((a) => a.postingId).sort()).toEqual(['acme-1', 'acme-5']);
  });

  it('reports a board that could not be read as a failure, not as an empty board', async () => {
    const h = harness();
    h.deps.providers = {
      fixture: {
        ...h.provider,
        list: async (slug) => {
          if (slug === 'beta') throw new Error('503');
          return h.provider.list(slug);
        },
      },
    };
    const outcome = await fetchPostings(h.deps)({});
    expect(outcome.perCompany.map((c) => c.name)).toEqual(['Acme']);
    expect(outcome.failures).toEqual(['Beta: 503']);
  });

  it('writes observedAt when a posting is first marked seen, and preserves it', async () => {
    const h = harness();
    await fetchPostings(h.deps)({ companies: ['Acme'] });
    const first = (await h.seen.read()).seen;
    expect(first['fixture:acme:1']?.observedAt).toBe('2026-09-27T12:00:00.000Z');
    expect(first['fixture:acme:3']?.observedAt).toBe('2026-09-27T12:00:00.000Z');
    // A non-remote posting is never marked seen at all.
    expect(first['fixture:acme:4']).toBeUndefined();

    h.clock.set('2026-09-29T08:00:00.000Z');
    h.acme.push(posting('fixture:acme:6'));
    const second = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(second.arrivals.map((a) => a.postingId)).toEqual(['acme-6']);
    const after = (await h.seen.read()).seen;
    expect(after['fixture:acme:6']?.observedAt).toBe('2026-09-29T08:00:00.000Z');
    // The first observations are untouched by the later poll.
    expect(after['fixture:acme:1']?.observedAt).toBe('2026-09-27T12:00:00.000Z');
  });

  it('writes an old posting when a later poll carries no explicit window', async () => {
    const h = harness();
    await fetchPostings(h.deps)({ companies: ['Acme'] });
    const later = await fetchPostings(h.deps)({ companies: ['Beta'] });
    // The default window is first-run only: without --days, an unseen old
    // posting is written, so the out-of-window bucket is degenerate here.
    expect(later.perCompany[0]?.drops.outOfWindow).toBe(0);
    expect(later.arrivals.map((a) => a.postingId)).toEqual(['beta-1']);
  });

  it('drops an out-of-window arrival on first contact when --days is explicit', async () => {
    const h = harness();
    const outcome = await fetchPostings(h.deps)({ companies: ['Beta'], days: 14 });
    expect(outcome.perCompany[0]).toEqual({
      name: 'Beta',
      total: 1,
      remote: 1,
      written: 0,
      drops: { notRemote: 0, offTarget: 0, thinText: 0, outOfWindow: 1 },
    });
    expect((await h.seen.read()).seen['fixture:beta:1']?.observedAt).toBe(
      '2026-09-27T12:00:00.000Z',
    );
  });

  it('sums the drops over every board a poll read', async () => {
    const h = harness();
    // Only Beta's one title reads "Role fixture:beta:1".
    h.deps.skipTitles = memorySkipTitlesStore(['beta']);
    const outcome = await fetchPostings(h.deps)({});
    expect(totalDrops(outcome.perCompany)).toEqual({
      notRemote: 1,
      offTarget: 1,
      thinText: 1,
      outOfWindow: 1,
    });
  });

  it('records in the seen index why a posting it observed was not written', async () => {
    const h = harness();
    await fetchPostings(h.deps)({ companies: ['Acme'] });
    const seen = (await h.seen.read()).seen;
    expect(seen['fixture:acme:2']).toMatchObject({ observed: true, dropped: 'thin-text' });
    expect(seen['fixture:acme:3']).toMatchObject({ observed: true, dropped: 'out-of-window' });
    expect(seen['fixture:acme:1']).toMatchObject({ file: 'acme-1.txt' });
    expect(seen['fixture:acme:1']?.dropped).toBeUndefined();
  });
});

describe('fetchPostings when a detail read fails', () => {
  it('loses that posting for this poll, not the poll, and asks again on the next', async () => {
    const h = harness();
    let down = true;
    h.deps.providers = {
      fixture: memoryProvider('fixture', { acme: h.acme }, async () => {
        if (down) throw new Error('429 from the detail endpoint');
        return 'y'.repeat(200);
      }),
    };
    const first = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(first.arrivals.map((a) => a.postingId)).toEqual(['acme-1']);
    expect(first.failures).toEqual([
      'Acme: Role fixture:acme:2: 429 from the detail endpoint',
      'Acme: Role fixture:acme:5: 429 from the detail endpoint',
    ]);
    const seen = (await h.seen.read()).seen;
    expect(seen['fixture:acme:1']).toBeDefined();
    expect(seen['fixture:acme:2']).toBeUndefined();
    expect(seen['fixture:acme:5']).toBeUndefined();

    down = false;
    const second = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(second.failures).toEqual([]);
    expect(second.arrivals.map((a) => a.postingId).sort()).toEqual(['acme-2', 'acme-5']);
  });
});

describe('fetchPostings from a board that lists many employers', () => {
  it('files a posting under the employer it names, and counts the board once', async () => {
    const h = harness();
    h.acme.push(posting('fixture:acme:7', { company: 'Neon' }));
    const outcome = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(outcome.arrivals.map((a) => [a.company, a.postingId]).sort()).toEqual([
      ['Acme', 'acme-1'],
      ['Acme', 'acme-5'],
      ['Neon', 'neon-7'],
    ]);
    expect((await h.deps.postings.get('neon-7'))?.company).toBe('Neon');
    expect(outcome.perCompany.map((c) => [c.name, c.written])).toEqual([['Acme', 3]]);
  });

  it('files a posting whose employer came back empty under the board', async () => {
    const h = harness();
    h.acme.push(posting('fixture:acme:7', { company: '' }));
    const outcome = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(outcome.arrivals.map((a) => a.postingId)).toContain('acme-7');
  });
});

describe('fetchPostings with an explicit window', () => {
  // The first poll's 14-day window drops acme:3, which went up 30 days before
  // NOW, and acme:2 stays too thin to score after its detail fetch.
  const firstPollThen = async (iso: string) => {
    const h = harness();
    await fetchPostings(h.deps)({ companies: ['Acme'] });
    h.clock.set(iso);
    return h;
  };

  it('writes a posting an earlier poll dropped for its date once the window reaches it', async () => {
    const h = await firstPollThen('2026-09-29T08:00:00.000Z');
    const wider = await fetchPostings(h.deps)({ companies: ['Acme'], days: 60 });
    expect(wider.arrivals.map((a) => a.postingId)).toEqual(['acme-3']);
    expect(wider.perCompany[0]?.drops).toEqual({
      notRemote: 1,
      offTarget: 0,
      thinText: 0,
      outOfWindow: 0,
    });
    // It keeps the time the first poll observed it.
    expect((await h.seen.read()).seen['fixture:acme:3']).toEqual({
      title: 'Role fixture:acme:3',
      file: 'acme-3.txt',
      date: h.acme[2].date,
      observedAt: '2026-09-27T12:00:00.000Z',
    });
  });

  it('counts it again when the window still falls short, first-seen time kept', async () => {
    const h = await firstPollThen('2026-09-29T08:00:00.000Z');
    const narrow = await fetchPostings(h.deps)({ companies: ['Acme'], days: 20 });
    expect(narrow.arrivals).toEqual([]);
    expect(narrow.perCompany[0]?.drops.outOfWindow).toBe(1);
    expect((await h.seen.read()).seen['fixture:acme:3']).toMatchObject({
      dropped: 'out-of-window',
      observedAt: '2026-09-27T12:00:00.000Z',
    });
  });

  it('leaves it dropped on a poll without a window', async () => {
    const h = await firstPollThen('2026-09-29T08:00:00.000Z');
    const again = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(again.arrivals).toEqual([]);
    expect(again.perCompany[0]?.drops.outOfWindow).toBe(0);
  });

  it('leaves a posting too thin to score alone', async () => {
    const h = await firstPollThen('2026-09-29T08:00:00.000Z');
    const detail = vi.spyOn(h.provider, 'detail');
    const all = await fetchPostings(h.deps)({ companies: ['Acme'], days: null });
    expect(detail).not.toHaveBeenCalled();
    expect(all.perCompany[0]?.drops.thinText).toBe(0);
    expect(all.arrivals.map((a) => a.postingId)).toEqual(['acme-3']);
  });

  it('reconsiders a posting dropped before fish recorded why, inventing no first-seen time', async () => {
    const h = harness();
    // The shape of a seen.json entry for a dropped posting before 2026-09-28.
    await h.seen.write({
      'fixture:beta:1': { title: 'Role fixture:beta:1', date: h.beta[0].date, observed: true },
    });
    const all = await fetchPostings(h.deps)({ companies: ['Beta'], days: null });
    expect(all.arrivals.map((a) => a.postingId)).toEqual(['beta-1']);
    expect((await h.seen.read()).seen['fixture:beta:1']).toEqual({
      title: 'Role fixture:beta:1',
      file: 'beta-1.txt',
      date: h.beta[0].date,
    });
  });
});

describe('fetchPostings skip titles', () => {
  const designer = (n: number, over: Partial<Posting> = {}): Posting =>
    posting(`fixture:acme:${n}`, { title: 'Product Designer II', ...over });

  it('sets aside a remote title on the skip list and never marks it seen', async () => {
    const h = harness();
    h.acme.push(designer(6), designer(7, { remote: false }));
    h.deps.skipTitles = memorySkipTitlesStore(['designer']);
    const outcome = await fetchPostings(h.deps)({ companies: ['Acme'] });
    // The remote check runs first: posting 7 is not remote, whatever its title.
    expect(outcome.perCompany[0]?.drops).toEqual({
      notRemote: 2,
      offTarget: 1,
      thinText: 1,
      outOfWindow: 1,
    });
    expect(outcome.arrivals.map((a) => a.postingId).sort()).toEqual(['acme-1', 'acme-5']);
    expect((await h.seen.read()).seen['fixture:acme:6']).toBeUndefined();
  });

  it('writes the posting on the next poll once the phrase is deleted', async () => {
    const h = harness();
    h.acme.push(designer(6));
    const skip = memorySkipTitlesStore(['designer']);
    h.deps.skipTitles = skip;
    await fetchPostings(h.deps)({ companies: ['Acme'] });
    skip.phrases = [];
    const second = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(second.arrivals.map((a) => a.postingId)).toEqual(['acme-6']);
  });

  it('spends no detail fetch on a skipped title', async () => {
    const h = harness();
    h.acme.push(designer(6, { text: 'short' }));
    h.deps.skipTitles = memorySkipTitlesStore(['designer']);
    const detail = vi.spyOn(h.provider, 'detail');
    await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(detail.mock.calls.map(([p]) => p.key).sort()).toEqual([
      'fixture:acme:2',
      'fixture:acme:5',
    ]);
  });

  it('leaves a posting already seen to admission, uncounted', async () => {
    const h = harness();
    await fetchPostings(h.deps)({ companies: ['Acme'] });
    // Every acme title reads "Role fixture:acme:N".
    h.deps.skipTitles = memorySkipTitlesStore(['role']);
    const second = await fetchPostings(h.deps)({ companies: ['Acme'] });
    expect(second.perCompany[0]?.drops.offTarget).toBe(0);
    expect(second.arrivals).toEqual([]);
  });
});
