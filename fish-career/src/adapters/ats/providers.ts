// The four public ATS APIs and the speedrun talent network's listing, mapped
// to one flat posting shape. Board verification lives in the application
// (probeCompany) so the adapters stay pure translations of a provider's wire
// format.

import { type Posting, printable } from '../../domain/posting.js';
import type { AtsProvider } from '../../ports/ats-provider.js';

export const REQUEST_TIMEOUT_MS = 20_000;

const get = async (url: string): Promise<unknown> => {
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return res.json();
};

// The parse edge for every board: narrow the unknown JSON to the few
// fields a Posting is built from, tolerating absence with defaults rather
// than crashing. A schema change upstream degrades one field to empty, not
// the whole poll to a mystery failure. Every string a board sends passes here,
// so this is also where control characters stop.
const str = (v: unknown): string => (typeof v === 'string' ? printable(v) : '');
// A one-line field: a line break in a title would start a line of its own
// wherever fish prints it.
const line = (v: unknown): string => str(v).replace(/\s+/g, ' ').trim();

const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};

const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);

// Lever sends salaryRange as {min, max, currency}; the other boards send a
// string or nothing. One formatter so a structured range is not dropped.
export const formatComp = (v: unknown): string => {
  if (typeof v === 'string') return line(v);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  const range = rec(v);
  const min = typeof range.min === 'number' ? range.min : null;
  const max = typeof range.max === 'number' ? range.max : null;
  if (min === null && max === null) return '';
  const span = [min, max].filter((n) => n !== null).join(' – ');
  const currency = line(range.currency);
  return currency ? `${span} ${currency}` : span;
};

// Pay-transparency text often states a range the structured field omits:
// 14 cached Ashby postings had an empty compensation object and a band in
// the body. When a provider sends nothing structured, lift the first stated
// range from the body, verbatim, so the header shows the posting's own words.
// A lone figure is never lifted ("$400M in ARR" is not a salary), and a range
// below the annual floor is skipped ("$10,000 to $20,000 stipend" is not
// either). This is adapter-side translation of the wire text, not scoring:
// the judge reads the body regardless.
const AMOUNT = String.raw`\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?[Kk]`;
const CURRENCY = String.raw`US\$|\$|USD|CAD|EUR|GBP|€|£`;
const RANGE = new RegExp(
  String.raw`(?:${CURRENCY})\s?(${AMOUNT})(?:\s?(?:${CURRENCY}))?\s?(?:-|–|—|to|and)\s?(?:${CURRENCY})?\s?(${AMOUNT})(?:\s?(?:${CURRENCY}))?`,
  'g',
);
const ANNUAL_FLOOR = 20_000;

const amount = (s: string): number =>
  /[Kk]$/.test(s) ? Number(s.slice(0, -1)) * 1000 : Number(s.replace(/,/g, ''));

export const compFromText = (text: string): string => {
  for (const m of text.matchAll(RANGE)) {
    if (amount(m[1] ?? '') >= ANNUAL_FLOOR) return m[0].trim();
  }
  return '';
};

// Greenhouse ships content entity-escaped TWICE, so entities decode in a
// loop until stable before tags are stripped; one pass leaves "&amp;".
const decodeEntities = (s: string): string => {
  let prev: string;
  do {
    prev = s;
    s = s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;|&rsquo;/gi, "'")
      .replace(/&ndash;/gi, '-')
      .replace(/&mdash;/gi, '-')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');
  } while (s !== prev);
  return s;
};

export const htmlToText = (s: string | null | undefined): string =>
  decodeEntities(String(s ?? ''))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/(p|div|li|ul|ol|h[1-6]|tr|section)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

// Without a stated workplace type, the location text decides: "Remote" on
// most boards, "Distributed" on Cloudflare's, which defines it as anywhere
// in the country of employment.
const REMOTE_LOCATION = /remote|distributed/i;

const ashby: AtsProvider = {
  id: 'ashby',
  async list(slug: string): Promise<Posting[]> {
    const b = rec(
      await get(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`),
    );
    return arr(b.jobs).map((j) => {
      const jobUrl = str(j.jobUrl);
      const title = line(j.title);
      // workplaceType is the stated policy. isRemote is set on hybrid
      // postings too (all 518 of OpenAI's on 2026-10-03), so it decides only
      // when the policy is absent.
      const workplace = str(j.workplaceType);
      const text = str(j.descriptionPlain) || htmlToText(str(j.descriptionHtml));
      return {
        key: `ashby:${slug}:${jobUrl.split('/').pop() || title}`,
        title,
        location: line(j.location),
        workplace,
        remote: workplace ? workplace === 'Remote' : j.isRemote === true,
        comp:
          line(rec(j.compensation).compensationTierSummary) ||
          line(j.compensationTierSummary) ||
          compFromText(text),
        url: jobUrl,
        date: str(j.publishedAt),
        text,
      };
    });
  },
};

const greenhouse: AtsProvider = {
  id: 'greenhouse',
  async list(slug: string): Promise<Posting[]> {
    const b = rec(
      await get(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`),
    );
    return arr(b.jobs).map((j) => {
      const location = line(rec(j.location).name);
      const remote = REMOTE_LOCATION.test(location);
      const text = htmlToText(str(j.content));
      return {
        key: `gh:${slug}:${String(j.id)}`,
        title: line(j.title),
        location,
        workplace: remote ? 'Remote' : '',
        remote,
        comp: compFromText(text),
        url: str(j.absolute_url),
        // first_published is when the posting went up; updated_at moves on
        // every edit, so it would pass month-old postings off as new.
        date: str(j.first_published) || str(j.updated_at),
        text,
      };
    });
  },
};

export const SMARTRECRUITERS_PAGE = 100;

const smartrecruiters: AtsProvider = {
  id: 'smartrecruiters',
  async list(slug: string): Promise<Posting[]> {
    let offset = 0;
    let total = Infinity;
    const items: Record<string, unknown>[] = [];
    while (offset < total) {
      const page = rec(
        await get(
          `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=${SMARTRECRUITERS_PAGE}&offset=${offset}`,
        ),
      );
      total = typeof page.totalFound === 'number' ? page.totalFound : 0;
      items.push(...arr(page.content));
      offset += SMARTRECRUITERS_PAGE;
    }
    // The location's remote and hybrid flags state the policy; neither set
    // is on-site. Every posting comes back, and fetch keeps the remote ones,
    // the same as the other boards. The list's ref is the API's JSON
    // for the posting, so it serves as the detail URL, and the link a person
    // opens is built from the company and the posting id.
    return items.map((i) => {
      const id = String(i.id);
      const location = rec(i.location);
      const remote = location.remote === true;
      return {
        key: `sr:${slug}:${id}`,
        title: line(i.name),
        location: line(location.fullLocation),
        workplace: remote ? 'Remote' : location.hybrid === true ? 'Hybrid' : 'On-site',
        remote,
        // The body arrives from detail() after admission, so no text
        // fallback here; SmartRecruiters stays "not stated" unless the
        // list payload ever carries compensation.
        comp: '',
        url: `https://jobs.smartrecruiters.com/${slug}/${id}`,
        date: str(i.releasedDate),
        text: '',
        detailUrl: `https://api.smartrecruiters.com/v1/companies/${slug}/postings/${id}`,
      };
    });
  },
  async detail(p: Posting): Promise<string> {
    if (!p.detailUrl) return '';
    const d = rec(await get(p.detailUrl));
    const sections = rec(rec(d.jobAd).sections);
    return ['jobDescription', 'qualifications', 'additionalInformation', 'companyDescription']
      .map((s) => htmlToText(str(rec(sections[s]).text)))
      .filter(Boolean)
      .join('\n\n');
  },
};

// A stated workplace policy, lower-cased, to the three names fish writes.
// Lever spells on-site two ways, and so does speedrun ("OnSite", "Onsite").
const STATED_WORKPLACE: ReadonlyMap<string, string> = new Map([
  ['remote', 'Remote'],
  ['hybrid', 'Hybrid'],
  ['onsite', 'On-site'],
  ['on-site', 'On-site'],
]);

// Lever states the policy in workplaceType. The location is free text that
// often omits it ("United States" on a remote posting) or contradicts it
// ("Canada - Remote" on a hybrid one), so it decides only when the policy is
// absent or unspecified.
const lever: AtsProvider = {
  id: 'lever',
  async list(slug: string): Promise<Posting[]> {
    const b = await get(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    return arr(b).map((j) => {
      const location = line(rec(j.categories).location);
      const stated = STATED_WORKPLACE.get(str(j.workplaceType).toLowerCase()) ?? '';
      const remote = stated ? stated === 'Remote' : REMOTE_LOCATION.test(location);
      const createdAt = typeof j.createdAt === 'number' ? j.createdAt : 0;
      const text = htmlToText(str(j.description));
      return {
        key: `lever:${slug}:${String(j.id)}`,
        title: line(j.text),
        location,
        workplace: stated || (remote ? 'Remote' : ''),
        remote,
        comp: formatComp(j.salaryRange) || compFromText(text),
        url: str(j.hostedUrl),
        date: createdAt ? new Date(createdAt).toISOString() : '',
        text,
      };
    });
  },
};

// The a16z speedrun talent network lists the open roles at its companies:
// one board, many employers, so each posting names its own. The slug is how
// much of the board to read, in the listing's own filters: a scope, then
// optionally its job categories, as in "portfolio/engineering". What was
// observed on 2026-12-22 is recorded in fixtures/ats/speedrun-jobs.json.
const SPEEDRUN_API = 'https://speedrun-talent-network.com/api/v1';
const SPEEDRUN_SLUG = /^(speedrun|portfolio|everywhere)(?:\/([a-z_]+(?:,[a-z_]+)*))?$/;

// The listing stops at page 200 and says there is no more, whatever is left:
// on 2026-12-26 the 340 pages of remote roles in everywhere ended there.
export const SPEEDRUN_MAX_PAGES = 200;

// The network's robots.txt disallows /jobs/*-ad00000 and calls those pages
// decoys for scrapers. A robots pattern matches from the start of the path,
// so this does too. None was in the listing on 2026-12-22; one that turns up
// is not a role.
const SPEEDRUN_DECOY = /\/jobs\/.*-ad00000/;

// The network asks integrations to name themselves with ?source= on every
// call. The name is the package's, the same for every install, so it says
// nothing about who runs it.
const SPEEDRUN_CLIENT = 'fish-career';

// A listing request that names its client gets utm_source and utm_medium
// stamped on every role URL (observed 2026-12-26). The posting keeps the
// plain URL, which is the one recall matches.
const withoutTracking = (raw: string): string => {
  if (!URL.canParse(raw)) return raw;
  const url = new URL(raw);
  url.searchParams.delete('utm_source');
  url.searchParams.delete('utm_medium');
  return url.toString();
};

const speedrun: AtsProvider = {
  id: 'speedrun',
  async list(slug: string): Promise<Posting[]> {
    // The listing answers a scope it does not know with its default, so the
    // scope is checked before the request and again on every page.
    const [, scope, categories] = SPEEDRUN_SLUG.exec(slug.toLowerCase()) ?? [];
    if (!scope) {
      throw new Error(
        `speedrun has no list ${slug}; use speedrun, portfolio, or everywhere, and a category to narrow it, as in portfolio/engineering`,
      );
    }
    // fish keeps remote roles only, and the wider scopes are too long to read
    // whole: remote alone made portfolio 45 pages instead of 370.
    const remote = scope === 'speedrun' ? '' : '&remote=1';
    const category = categories ? `&fn=${categories}` : '';
    const listing = `${SPEEDRUN_API}/jobs?scope=${scope}${remote}${category}&source=${SPEEDRUN_CLIENT}`;
    const jobs: Record<string, unknown>[] = [];
    let url = listing;
    for (let pages = 0; url; pages += 1) {
      if (pages === SPEEDRUN_MAX_PAGES) {
        throw new Error(`speedrun listing did not end after ${SPEEDRUN_MAX_PAGES} pages`);
      }
      const page = rec(await get(url));
      if (page.scope !== scope) {
        throw new Error(`speedrun answered for scope ${str(page.scope) || 'unstated'}`);
      }
      if (Number(page.total_pages) > SPEEDRUN_MAX_PAGES) {
        throw new Error(
          `speedrun lists ${page.total_pages} pages in ${slug} and serves ${SPEEDRUN_MAX_PAGES}; name a category, as in ${scope}/engineering`,
        );
      }
      // A category the listing does not know reads as an empty list.
      const listed = arr(rec(page.facets).fn).map((f) => str(f.v));
      const missing = categories?.split(',').find((c) => !listed.includes(c));
      if (missing) {
        throw new Error(
          `speedrun lists no ${missing} roles in ${scope}; it lists ${listed.join(', ')}`,
        );
      }
      jobs.push(...arr(page.jobs));
      const more = page.has_more === true;
      const cursor = str(page.next_cursor);
      // Half a listing would read as every missing role having closed.
      if (more && !cursor) throw new Error('speedrun promised another page and sent no cursor');
      url = more ? `${listing}&cursor=${encodeURIComponent(cursor)}` : '';
    }
    return jobs
      .filter((j) => !SPEEDRUN_DECOY.test(str(j.url)))
      .map((j) => {
        const id = str(j.id);
        const stated = STATED_WORKPLACE.get(str(j.workplace_type).toLowerCase()) ?? '';
        const pay = formatComp({ min: j.comp_min, max: j.comp_max, currency: j.comp_currency });
        const period = line(j.comp_period);
        return {
          // The lists overlap, so the key leaves the scope and category
          // out: a role is one posting whichever list it was read from.
          key: `speedrun:speedrun:${id}`,
          company: line(j.company),
          title: line(j.title),
          category: line(j.function),
          location: line(j.location),
          workplace: stated,
          remote: stated ? stated === 'Remote' : j.remote === true,
          // Some roles pay by the hour or the month, so a stated period
          // stays with the figures.
          comp: pay && period ? `${pay} per ${period}` : pay,
          url: withoutTracking(str(j.url)),
          date: str(j.published_at),
          // The listing carries no description; it arrives from detail()
          // after admission, so only a role fish will keep costs a request.
          text: '',
          detailUrl: `${SPEEDRUN_API}/jobs/${id}?source=${SPEEDRUN_CLIENT}`,
        };
      });
  },
  async detail(p: Posting): Promise<string> {
    if (!p.detailUrl) return '';
    return str(rec(rec(await get(p.detailUrl)).job).description_text);
  },
};

export const PROVIDERS: Readonly<Record<string, AtsProvider>> = {
  ashby,
  greenhouse,
  smartrecruiters,
  lever,
  speedrun,
} as const;

export type ProviderId = keyof typeof PROVIDERS;

export const providerFor = (id: string): AtsProvider | null => PROVIDERS[id] ?? null;
