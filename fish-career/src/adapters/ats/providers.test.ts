import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchesKey, parsePostingUrl, postingKey } from '../../domain/posting-url.js';
import {
  compFromText,
  formatComp,
  htmlToText,
  PROVIDERS,
  SPEEDRUN_MAX_PAGES,
} from './providers.js';

// Real postings recorded from the public boards, trimmed to the fields each
// adapter reads. Each file names the URL it was recorded from, which is also
// the URL the adapter must call, and the day it was recorded.
interface Recorded {
  source: { url: string; fetchedAt: string; note: string };
  body: unknown;
}

const recorded = (name: string): Recorded =>
  JSON.parse(readFileSync(new URL(`../../fixtures/ats/${name}.json`, import.meta.url), 'utf8'));

// Serve a recorded body in place of the network and hand back the stub, so a
// test can check which endpoint the adapter asked for.
const serve = (body: unknown) => {
  const fetchStub = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal('fetch', fetchStub);
  return fetchStub;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('formatComp', () => {
  it('keeps a string range as written', () => {
    expect(formatComp('$170K – $215K')).toBe('$170K – $215K');
  });

  it('formats a Lever {min, max, currency} object', () => {
    expect(formatComp({ min: 170000, max: 215000, currency: 'USD' })).toBe('170000 – 215000 USD');
  });

  it('is empty for missing or unusable values', () => {
    expect(formatComp(undefined)).toBe('');
    expect(formatComp({})).toBe('');
    expect(formatComp(null)).toBe('');
    expect(formatComp('$200K\u001b[2J\n- $240K')).toBe('$200K[2J - $240K');
    expect(formatComp({ min: 1, max: 2, currency: 'USD\n  Forged: Job' })).not.toContain('\n');
  });
});

describe('control characters in a board answer', () => {
  it('stops them at the parse edge, in every field a board states', async () => {
    serve({
      jobs: [
        {
          id: 7,
          title: 'Staff \u001b]8;;https://evil.test\u0007Engineer\u009b2J',
          location: { name: 'Remote\u202e\n (US)' },
          absolute_url: 'https://boards.greenhouse.io/acme/jobs/7',
          content: 'Body',
        },
      ],
    });
    expect(await PROVIDERS.greenhouse?.list('acme')).toMatchObject([
      { title: 'Staff ]8;;https://evil.testEngineer2J', location: 'Remote (US)' },
    ]);
  });
});

describe('compFromText', () => {
  it('lifts the first stated range verbatim', () => {
    expect(
      compFromText('The annual base salary is between $246,000 USD and $369,000 USD, plus'),
    ).toBe('$246,000 USD and $369,000 USD');
    expect(compFromText('Pay range: $180,200 - $247,700 USD')).toBe('$180,200 - $247,700 USD');
    expect(compFromText('Comp: $170K – $215K + equity')).toBe('$170K – $215K');
    expect(compFromText('Salary USD 150,000 to 200,000 per year')).toBe('USD 150,000 to 200,000');
  });

  it('never lifts a lone figure', () => {
    expect(compFromText("We've surpassed $400M in ARR and we're accelerating")).toBe('');
    expect(compFromText('closing deals with $50k+ ARR')).toBe('');
  });

  it('skips a range below the annual floor and keeps looking', () => {
    expect(
      compFromText('a $1,000 to $5,000 learning stipend; base pay $120,000 - $150,000 USD'),
    ).toBe('$120,000 - $150,000 USD');
    expect(compFromText('a $10,000 to $20,000 relocation bonus')).toBe('');
  });

  it('is empty for empty text', () => {
    expect(compFromText('')).toBe('');
  });
});

describe('the Ashby mapping', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const board = (job: Record<string, unknown>) =>
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ jobs: [job] }) }));

  it('prefers the structured compensation when the board sends one', async () => {
    board({
      title: 'Engineer',
      jobUrl: 'https://jobs.ashbyhq.com/acme/abc',
      workplaceType: 'Remote',
      compensation: { compensationTierSummary: '$200K – $250K' },
      descriptionPlain: 'The range is $100,000 USD and $120,000 USD.',
    });
    const [p] = await PROVIDERS.ashby.list('acme');
    expect(p?.comp).toBe('$200K – $250K');
  });

  it('falls back to the range stated in the body when the structured field is empty', async () => {
    board({
      title: 'Engineer',
      jobUrl: 'https://jobs.ashbyhq.com/acme/abc',
      workplaceType: 'Remote',
      compensation: {},
      descriptionPlain: 'The annual base salary is between $246,000 USD and $369,000 USD.',
    });
    const [p] = await PROVIDERS.ashby.list('acme');
    expect(p?.comp).toBe('$246,000 USD and $369,000 USD');
  });
});

describe('htmlToText', () => {
  it('decodes double-escaped entities fully (the Greenhouse case)', () => {
    // "&amp;amp;" decodes to "&amp;" on one pass and "&" on the second.
    expect(htmlToText('R&amp;amp;D')).toBe('R&D');
    expect(htmlToText('cats &amp; dogs &amp; fish')).toBe('cats & dogs & fish');
  });

  it('strips tags and keeps list items as dashes', () => {
    expect(htmlToText('<p>Hello <b>world</b></p><ul><li>one</li><li>two</li></ul>')).toBe(
      'Hello world\n- one\n- two',
    );
  });

  it('turns <br> into newlines and collapses blank runs', () => {
    expect(htmlToText('a<br/>b<br><br><br>c')).toBe('a\nb\n\nc');
  });

  it('handles null and undefined', () => {
    expect(htmlToText(null)).toBe('');
    expect(htmlToText(undefined)).toBe('');
  });

  it('does not let a decoded entity re-form a tag that strips content', () => {
    // "&lt;b&gt;" decodes to "<b>" and the tag strip then removes it; document
    // the actual behavior so a change is a decision, not a surprise.
    expect(htmlToText('&lt;b&gt;bold&lt;/b&gt;')).toBe('bold');
  });
});

describe('the provider registry', () => {
  it('carries the four public boards and the speedrun network, each identified', () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual([
      'ashby',
      'greenhouse',
      'lever',
      'smartrecruiters',
      'speedrun',
    ]);
    for (const [id, provider] of Object.entries(PROVIDERS)) {
      expect(provider.id).toBe(id);
    }
  });
});

describe('Ashby list()', () => {
  it('takes remote from workplaceType, so a Hybrid posting flagged isRemote is not remote', async () => {
    const fixture = recorded('ashby-openai');
    const fetchStub = serve(fixture.body);
    const [hybrid, remote, unstated] = await PROVIDERS.ashby.list('openai');
    expect(fetchStub).toHaveBeenCalledWith(fixture.source.url, expect.anything());
    expect(hybrid).toMatchObject({
      key: 'ashby:openai:0b428c6d-7c06-4feb-82b6-5bbe5cda2a18',
      title: 'Account Director, Startups',
      workplace: 'Hybrid',
      remote: false,
    });
    expect(remote).toMatchObject({
      workplace: 'Remote',
      remote: true,
      comp: '$165.4K – $285K • Offers Equity • Multiple Ranges',
      date: '2026-06-25T17:30:54.205+00:00',
    });
    expect(unstated).toMatchObject({ workplace: '', remote: false });
  });

  it('falls back to isRemote only when workplaceType is absent', async () => {
    // Derived, not recorded: on the nine boards checked on 2026-10-03, every
    // posting without workplaceType also lacked isRemote. This is the recorded
    // Hybrid posting with its workplaceType removed.
    const { jobs } = recorded('ashby-openai').body as { jobs: Record<string, unknown>[] };
    const { workplaceType: _removed, ...legacy } = jobs[0];
    serve({ jobs: [legacy] });
    const [posting] = await PROVIDERS.ashby.list('openai');
    expect(posting).toMatchObject({ workplace: '', remote: true });
  });
});

describe('Lever list()', () => {
  it('takes remote from workplaceType when the location text omits it', async () => {
    const fixture = recorded('lever-vida');
    const fetchStub = serve(fixture.body);
    const [posting] = await PROVIDERS.lever.list('vida');
    expect(fetchStub).toHaveBeenCalledWith(fixture.source.url, expect.anything());
    expect(posting).toMatchObject({
      key: 'lever:vida:4b9d5f4d-f29f-49a2-be0f-7bd9f99f3415',
      location: 'United States',
      workplace: 'Remote',
      remote: true,
    });
  });

  it('does not call a hybrid posting remote because its location says Remote', async () => {
    serve(recorded('lever-moonpay').body);
    const postings = await PROVIDERS.lever.list('moonpay');
    expect(postings.map((p) => [p.location, p.workplace, p.remote])).toEqual([
      ['Canada - Remote', 'Hybrid', false],
      ['United States (East Coast Time Zone) - Remote', 'Hybrid', false],
    ]);
  });

  it('falls back to the location text when workplaceType is absent', async () => {
    // Derived, not recorded: the first MoonPay posting with its workplaceType
    // removed, leaving only "Canada - Remote" to go on.
    const [first] = recorded('lever-moonpay').body as Record<string, unknown>[];
    const { workplaceType: _removed, ...legacy } = first;
    serve([legacy]);
    const [posting] = await PROVIDERS.lever.list('moonpay');
    expect(posting).toMatchObject({ workplace: 'Remote', remote: true });
  });
});

describe('Greenhouse list()', () => {
  it('dates a posting by its first publication, not its last edit', async () => {
    const fixture = recorded('greenhouse-honor');
    const fetchStub = serve(fixture.body);
    const [posting] = await PROVIDERS.greenhouse.list('honor');
    expect(fetchStub).toHaveBeenCalledWith(fixture.source.url, expect.anything());
    expect(posting).toMatchObject({
      key: 'gh:honor:8297124002',
      location: 'Remote Position',
      remote: true,
      date: '2025-12-03T16:04:42-05:00',
    });
  });

  it('falls back to updated_at when first_published is absent', async () => {
    // Derived, not recorded: every posting on the nineteen boards checked on
    // 2026-10-03 carried first_published. This is the recorded one without it.
    const { jobs } = recorded('greenhouse-honor').body as { jobs: Record<string, unknown>[] };
    const { first_published: _removed, ...legacy } = jobs[0];
    serve({ jobs: [legacy] });
    const [posting] = await PROVIDERS.greenhouse.list('honor');
    expect(posting.date).toBe('2026-09-25T15:14:21-04:00');
  });

  it('counts a Distributed posting as remote', async () => {
    // Cloudflare's careers page defines Distributed as "Work from anywhere in
    // your country of employment. No Hub location required." The location
    // names the policy the way "Remote" does on other boards, and a posting
    // that lists Distributed and Hybrid offers either.
    const fixture = recorded('greenhouse-cloudflare');
    const fetchStub = serve(fixture.body);
    const postings = await PROVIDERS.greenhouse.list('cloudflare');
    expect(fetchStub).toHaveBeenCalledWith(fixture.source.url, expect.anything());
    expect(postings.map((p) => [p.location, p.workplace, p.remote])).toEqual([
      ['Distributed', 'Remote', true],
      ['Distributed; Hybrid', 'Remote', true],
      ['Remote', 'Remote', true],
      ['Hybrid', '', false],
      ['In-Office', '', false],
    ]);
    expect(postings[0].key).toBe('gh:cloudflare:7053411');
  });
});

describe('SmartRecruiters list()', () => {
  it('returns every posting with the workplace its location flags state', async () => {
    // Like the other three adapters, it leaves the remote filter to fetch, so
    // a hybrid or on-site posting counts as a not-remote drop and recall can
    // say why it was never fetched.
    const fixture = recorded('smartrecruiters-servicenow');
    const fetchStub = serve(fixture.body);
    const postings = await PROVIDERS.smartrecruiters.list('ServiceNow');
    expect(fetchStub).toHaveBeenCalledWith(fixture.source.url, expect.anything());
    expect(postings.map((p) => [p.title, p.workplace, p.remote])).toEqual([
      ['Sr Mobile Software Engineer (Native Android and Backend)', 'Remote', true],
      ['Director, CRM Sales Manufacturing', 'Hybrid', false],
      ['Sr Software Engineer', 'On-site', false],
    ]);
    expect(postings[0]).toMatchObject({
      key: 'sr:ServiceNow:744000153266480',
      location: 'San Diego, CALIFORNIA, United States',
    });
  });

  it('links a posting to the page a person opens, and reads its text from the API', async () => {
    // The list's ref is the API's JSON for the posting, so it serves only as
    // the detail URL.
    serve(recorded('smartrecruiters-servicenow').body);
    const [posting] = await PROVIDERS.smartrecruiters.list('ServiceNow');
    expect(posting).toMatchObject({
      url: 'https://jobs.smartrecruiters.com/ServiceNow/744000153266480',
      detailUrl: 'https://api.smartrecruiters.com/v1/companies/ServiceNow/postings/744000153266480',
    });
  });
});

describe('speedrun list()', () => {
  const page = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...(recorded('speedrun-jobs').body as Record<string, unknown>),
    ...over,
  });

  it('names each role its own employer, workplace, pay, and detail endpoint', async () => {
    const fixture = recorded('speedrun-jobs');
    const fetchStub = serve(fixture.body);
    const postings = await PROVIDERS.speedrun.list('speedrun');
    expect(fetchStub).toHaveBeenCalledTimes(1);
    // The recorded request named no client; every request now names fish.
    expect(fetchStub).toHaveBeenCalledWith(
      `${fixture.source.url}&source=fish-career`,
      expect.anything(),
    );
    expect(postings.map((p) => [p.company, p.workplace, p.remote, p.comp])).toEqual([
      ['Neon', 'Remote', true, '80000 – 125000 USD'],
      ['Dex', 'Hybrid', false, ''],
      ['FLORA', 'On-site', false, '50 – 125 USD per hour'],
      ['Darwin', 'On-site', false, '150000 – 500000 USD'],
      ['Runware (Picfinder)', '', false, ''],
    ]);
    // The listing carries no description, so the text arrives from detail()
    // after admission, the way a SmartRecruiters posting's does.
    expect(postings[0]).toEqual({
      key: 'speedrun:speedrun:244b2337-7b43-4be7-9ef1-f7659ba7b0af',
      company: 'Neon',
      title: 'Forward Deployed Engineer',
      category: '',
      location: 'Asia | South Korea',
      workplace: 'Remote',
      remote: true,
      comp: '80000 – 125000 USD',
      url: 'https://speedrun-talent-network.com/jobs/forward-deployed-engineer-neon-244b2337',
      date: '2026-07-29T16:09:27.158+00:00',
      text: '',
      detailUrl:
        'https://speedrun-talent-network.com/api/v1/jobs/244b2337-7b43-4be7-9ef1-f7659ba7b0af?source=fish-career',
    });
    expect(postings[4]?.date).toBe('2026-12-17');
  });

  it('keeps the pay on one line, whatever period the network states', async () => {
    const [job] = page().jobs as Record<string, unknown>[];
    serve(page({ jobs: [{ ...job, comp_period: 'month\n  Forged: Job' }] }));
    const [posting] = await PROVIDERS.speedrun.list('speedrun');
    expect(posting?.comp).toContain('Forged');
    expect(posting?.comp).not.toContain('\n');
  });

  it('keeps the plain role URL when the listing stamps tracking parameters on it', async () => {
    // Derived, not recorded: the stamp the listing put on every role URL on
    // 2026-12-26 once the request named its client.
    const { jobs } = recorded('speedrun-jobs').body as { jobs: Record<string, unknown>[] };
    const plain =
      'https://speedrun-talent-network.com/jobs/forward-deployed-engineer-neon-244b2337';
    serve(
      page({
        jobs: [{ ...jobs[0], url: `${plain}?utm_source=fish-career&utm_medium=agent` }, jobs[1]],
      }),
    );
    const [stamped, untouched] = await PROVIDERS.speedrun.list('speedrun');
    expect(stamped?.url).toBe(plain);
    expect(untouched?.url).toBe(jobs[1]?.url);
  });

  it('takes remote from the flag only when the role states no workplace', async () => {
    // Derived, not recorded: none of the 28 roles without a workplace on
    // 2026-12-22 was flagged remote. These are two recorded roles, flagged.
    const { jobs } = recorded('speedrun-jobs').body as { jobs: Record<string, unknown>[] };
    serve(
      page({
        jobs: [
          { ...jobs[4], remote: true },
          { ...jobs[1], remote: true },
        ],
      }),
    );
    const postings = await PROVIDERS.speedrun.list('speedrun');
    expect(postings.map((p) => [p.workplace, p.remote])).toEqual([
      ['', true],
      ['Hybrid', false],
    ]);
  });

  it('keeps the category the network sorted a role into', async () => {
    // Derived, not recorded: the fixture predates the field being read. On
    // 2026-12-26 some roles carried a category and some carried null.
    const { jobs } = recorded('speedrun-jobs').body as { jobs: Record<string, unknown>[] };
    serve(
      page({
        jobs: [
          { ...jobs[0], function: 'engineering' },
          { ...jobs[1], function: null },
        ],
      }),
    );
    const postings = await PROVIDERS.speedrun.list('speedrun');
    expect(postings.map((p) => p.category)).toEqual(['engineering', '']);
  });

  it('reads the scope whatever case the watchlist spells it in', async () => {
    serve(page());
    const [posting] = await PROVIDERS.speedrun.list('Speedrun');
    expect(posting?.key).toBe('speedrun:speedrun:244b2337-7b43-4be7-9ef1-f7659ba7b0af');
  });

  it.each([
    ['speedrun', 'scope=speedrun'],
    ['portfolio', 'scope=portfolio&remote=1'],
    ['everywhere', 'scope=everywhere&remote=1'],
    ['speedrun/engineering', 'scope=speedrun&fn=engineering'],
    ['portfolio/engineering', 'scope=portfolio&remote=1&fn=engineering'],
    ['everywhere/engineering,data', 'scope=everywhere&remote=1&fn=engineering,data'],
  ])('reads %s with the filters the listing takes', async (slug, query) => {
    // Derived, not recorded: the recorded page relabelled for each scope,
    // with the category counts the listing sent on 2026-12-26.
    const facets = {
      fn: [
        { v: 'engineering', n: 3633 },
        { v: 'data', n: 338 },
      ],
    };
    const fetchStub = serve(page({ scope: slug.split('/')[0], facets }));
    const [posting] = await PROVIDERS.speedrun.list(slug);
    expect(fetchStub).toHaveBeenCalledWith(
      `https://speedrun-talent-network.com/api/v1/jobs?${query}&source=fish-career`,
      expect.anything(),
    );
    // One key whichever list the role came from, so it is only one posting.
    expect(posting?.key).toBe('speedrun:speedrun:244b2337-7b43-4be7-9ef1-f7659ba7b0af');
  });

  it.each(['openai', 'portfolio/', 'portfolio/engineering&scope=x', 'portfolio/a/b'])(
    'refuses %s, and asks the network nothing to say so',
    async (slug) => {
      // Observed 2026-12-22: the listing answers a scope it does not know with
      // its default, the 18,662-role a16z portfolio. A probe hands every
      // provider a company slug, so the refusal has to come before the request.
      const fetchStub = serve(page());
      await expect(PROVIDERS.speedrun.list(slug)).rejects.toThrow(`speedrun has no list ${slug}`);
      expect(fetchStub).not.toHaveBeenCalled();
    },
  );

  it('refuses a category the listing does not know, which it answers with no roles', async () => {
    // Observed 2026-12-26: fn=nonsense came back 200 with a total of 0.
    const facets = {
      fn: [
        { v: 'engineering', n: 471 },
        { v: 'sales', n: 448 },
      ],
    };
    serve(page({ scope: 'portfolio', jobs: [], total: 0, facets }));
    await expect(PROVIDERS.speedrun.list('portfolio/enginering')).rejects.toThrow(
      'speedrun lists no enginering roles in portfolio; it lists engineering, sales',
    );
  });

  it('refuses a listing longer than the network serves, and says how to narrow it', async () => {
    // Observed 2026-12-26: remote roles in everywhere were 340 pages, and the
    // cursor ran out at page 200 with has_more false, as a finished list does.
    serve(page({ scope: 'everywhere', total_pages: 340 }));
    await expect(PROVIDERS.speedrun.list('everywhere')).rejects.toThrow('everywhere/engineering');
  });

  it('refuses a page that answers for another scope', async () => {
    // Derived, not recorded: the recorded page relabelled as the fallback.
    serve(page({ scope: 'portfolio' }));
    await expect(PROVIDERS.speedrun.list('speedrun')).rejects.toThrow('portfolio');
  });

  it('follows the cursor until the listing says there is no more', async () => {
    // Derived, not recorded: the five recorded roles split across two pages.
    const { jobs } = recorded('speedrun-jobs').body as { jobs: Record<string, unknown>[] };
    const pages = [
      page({ jobs: jobs.slice(0, 3), has_more: true, next_cursor: 'abc' }),
      page({ jobs: jobs.slice(3) }),
    ];
    const fetchStub = vi.fn(async (_url: string) => new Response(JSON.stringify(pages.shift())));
    vi.stubGlobal('fetch', fetchStub);
    const postings = await PROVIDERS.speedrun.list('speedrun');
    expect(postings.map((p) => p.company)).toEqual([
      'Neon',
      'Dex',
      'FLORA',
      'Darwin',
      'Runware (Picfinder)',
    ]);
    expect(fetchStub.mock.calls.map(([url]) => url)).toEqual([
      'https://speedrun-talent-network.com/api/v1/jobs?scope=speedrun&source=fish-career',
      'https://speedrun-talent-network.com/api/v1/jobs?scope=speedrun&source=fish-career&cursor=abc',
    ]);
  });

  it('refuses a listing that promises another page and names none', async () => {
    // Derived, not recorded: half a listing would read as roles having closed.
    serve(page({ has_more: true, next_cursor: null }));
    await expect(PROVIDERS.speedrun.list('speedrun')).rejects.toThrow('no cursor');
  });

  it('gives up on a listing that never ends', async () => {
    // Derived, not recorded: a page that always promises another.
    const fetchStub = serve(page({ has_more: true, next_cursor: 'abc' }));
    await expect(PROVIDERS.speedrun.list('speedrun')).rejects.toThrow(
      `${SPEEDRUN_MAX_PAGES} pages`,
    );
    expect(fetchStub).toHaveBeenCalledTimes(SPEEDRUN_MAX_PAGES);
  });

  it('leaves out a decoy role', async () => {
    // Derived, not recorded: none of the 241 roles listed on 2026-12-22 was a
    // decoy. The network's robots.txt disallows /jobs/*-ad00000 as one.
    const { jobs } = recorded('speedrun-jobs').body as { jobs: Record<string, unknown>[] };
    const decoy = {
      ...jobs[0],
      url: 'https://speedrun-talent-network.com/jobs/staff-engineer-acme-ad000001',
    };
    serve(page({ jobs: [decoy, jobs[1]] }));
    const postings = await PROVIDERS.speedrun.list('speedrun');
    expect(postings.map((p) => p.company)).toEqual(['Dex']);
  });
});

describe('speedrun detail()', () => {
  const listed = async () => {
    serve(recorded('speedrun-jobs').body);
    const [posting] = await PROVIDERS.speedrun.list('speedrun');
    return posting;
  };

  it("reads a role's description from its own endpoint", async () => {
    const posting = await listed();
    const fixture = recorded('speedrun-job');
    const fetchStub = serve(fixture.body);
    const text = await PROVIDERS.speedrun.detail?.(posting);
    expect(fetchStub).toHaveBeenCalledWith(
      `${fixture.source.url}?source=fish-career`,
      expect.anything(),
    );
    expect(text).toBe((fixture.body as { job: { description_text: string } }).job.description_text);
  });

  it('reads a closed role as having no text', async () => {
    // Derived, not recorded: the network's API description says a closed
    // role keeps its record and loses its description.
    const posting = await listed();
    const { job } = recorded('speedrun-job').body as { job: Record<string, unknown> };
    serve({ job: { ...job, status: 'closed', description_text: null } });
    expect(await PROVIDERS.speedrun.detail?.(posting)).toBe('');
  });
});

describe('posting URLs and adapter keys', () => {
  // The URL parser lives in the domain and the key formats live here, so this
  // is what keeps them from drifting: every URL an adapter writes must parse
  // back to the key that adapter wrote.
  it.each([
    ['ashby', 'openai', 'ashby-openai'],
    ['greenhouse', 'honor', 'greenhouse-honor'],
    ['greenhouse', 'cloudflare', 'greenhouse-cloudflare'],
    ['lever', 'vida', 'lever-vida'],
    ['lever', 'moonpay', 'lever-moonpay'],
    ['smartrecruiters', 'ServiceNow', 'smartrecruiters-servicenow'],
  ])('%s/%s: each posting URL parses back to its key', async (provider, slug, name) => {
    serve(recorded(name).body);
    const postings = await PROVIDERS[provider].list(slug);
    expect(postings.length).toBeGreaterThan(0);
    for (const posting of postings) {
      const target = parsePostingUrl(posting.url);
      expect(target.kind, posting.url).toBe('posting');
      if (target.kind === 'posting') expect(postingKey(target)).toBe(posting.key);
    }
  });

  it('speedrun: each role URL matches its own key and no other', async () => {
    // A role's page carries the first eight digits of the id the key holds.
    serve(recorded('speedrun-jobs').body);
    const postings = await PROVIDERS.speedrun.list('speedrun');
    for (const posting of postings) {
      for (const url of [posting.url, posting.detailUrl ?? '']) {
        const matched = postings.filter((p) => matchesKey(parsePostingUrl(url), p.key));
        expect(matched, url).toEqual([posting]);
      }
    }
  });
});
