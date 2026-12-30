import { admitPostings } from '../domain/admission.js';
import { ApplicationError } from '../domain/errors.js';
import { type Posting, type PostingId, postingFileFromId } from '../domain/posting.js';
import { offTargetPhrase } from '../domain/skip-titles.js';
import type { SeenEntry } from '../ports/stores.js';
import type { CareerDependencies } from './dependencies.js';

export interface Arrival {
  company: string;
  title: string;
  comp: string;
  postingId: PostingId;
  location: string;
  url: string;
}

// Why a posting never reached the cache. notRemote and offTarget are counted
// before admission: the poll keeps remote postings only, then sets aside the
// unseen ones whose title matches a skip-titles phrase. Neither is marked
// seen, so both are counted again on every poll they are listed.
// thinText and outOfWindow come out of the admission table. The outOfWindow
// bucket is degenerate after the first poll: the default window is null then,
// so it only fires on the first run or when the caller passes an explicit
// window, which also reconsiders the postings earlier polls dropped for their
// date.
export interface DropCounts {
  notRemote: number;
  offTarget: number;
  thinText: number;
  outOfWindow: number;
}

export interface FetchOutcome {
  arrivals: Arrival[];
  failures: string[];
  perCompany: {
    name: string;
    total: number;
    remote: number;
    written: number;
    drops: DropCounts;
  }[];
  firstRun: boolean;
}

export interface FetchInput {
  companies?: string[];
  days?: number | null;
}

// The drops summed over every board a poll read.
export const totalDrops = (perCompany: FetchOutcome['perCompany']): DropCounts =>
  perCompany.reduce(
    (sum, c) => ({
      notRemote: sum.notRemote + c.drops.notRemote,
      offTarget: sum.offTarget + c.drops.offTarget,
      thinText: sum.thinText + c.drops.thinText,
      outOfWindow: sum.outOfWindow + c.drops.outOfWindow,
    }),
    { notRemote: 0, offTarget: 0, thinText: 0, outOfWindow: 0 },
  );

const MS_PER_DAY = 86_400_000;

export const fetchPostings =
  (deps: CareerDependencies) =>
  async (input: FetchInput = {}): Promise<FetchOutcome> => {
    const watchlist = await deps.watchlist.read();
    if (watchlist.length === 0) {
      throw new ApplicationError('EMPTY_WATCHLIST', 'The watchlist is empty; add companies first.');
    }
    const queries = input.companies ?? [];
    const companies =
      queries.length === 0
        ? watchlist
        : watchlist.filter((c) =>
            queries.some((q) => c.name.toLowerCase().includes(q.toLowerCase())),
          );
    if (companies.length === 0) {
      throw new ApplicationError(
        'INVALID_COMPANY',
        `No watchlist company matches ${queries.join(', ')}.`,
      );
    }

    const seenRead = await deps.seen.read();
    if (!seenRead.ok) {
      // A corrupt seen index must not become an empty one: treating it as
      // empty would re-arrive every posting the operator already graded and
      // lose the record of why anything was dropped. Refuse before any poll.
      throw new ApplicationError(
        'SEEN_UNREADABLE',
        'The seen index could not be read; fix or remove state/seen.json. Nothing was fetched or marked seen.',
      );
    }
    const seen = seenRead.seen;
    const phrases = (await deps.skipTitles?.read()) ?? [];
    const firstRun = Object.keys(seen).length === 0;
    const days = input.days !== undefined ? input.days : firstRun ? 14 : null;
    const now = deps.clock.now();
    const cutoff = days === null ? null : now.getTime() - days * MS_PER_DAY;
    // An explicit window (--days N, or --all for none) reconsiders every
    // posting a poll observed and never wrote, except one too thin to score:
    // those dropped out of window, and those from before fish recorded why.
    // Without one, a seen posting stays seen.
    const settled =
      input.days === undefined
        ? seen
        : Object.fromEntries(
            Object.entries(seen).filter(([, e]) => e.file || e.dropped === 'thin-text'),
          );
    // First-observation time, stamped on every posting this poll marks seen
    // for the first time. An entry already in the index keeps its own, and
    // one from before fish recorded the time stays without it.
    const observedAt = now.toISOString();
    const firstSeen = (key: string): { observedAt?: string } => {
      const at = seen[key] ? seen[key].observedAt : observedAt;
      return at ? { observedAt: at } : {};
    };

    const outcome: FetchOutcome = { arrivals: [], failures: [], perCompany: [], firstRun };
    const newSeen: Record<string, SeenEntry> = {};

    for (const c of companies) {
      const provider = deps.providers[c.provider];
      if (!provider) {
        outcome.failures.push(`${c.name}: unknown provider ${c.provider}`);
        outcome.perCompany.push({
          name: c.name,
          total: 0,
          remote: 0,
          written: 0,
          drops: { notRemote: 0, offTarget: 0, thinText: 0, outOfWindow: 0 },
        });
        continue;
      }
      let postings: Posting[];
      try {
        postings = await provider.list(c.slug);
      } catch (err) {
        outcome.failures.push(`${c.name}: ${String((err as Error).message ?? err)}`);
        outcome.perCompany.push({
          name: c.name,
          total: 0,
          remote: 0,
          written: 0,
          drops: { notRemote: 0, offTarget: 0, thinText: 0, outOfWindow: 0 },
        });
        continue;
      }
      const remote = postings.filter((p) => p.remote);
      const prior = { ...settled, ...newSeen };
      // A title on the skip list is set aside before admission, so it costs
      // no detail fetch and is never marked seen: delete the phrase and the
      // next poll admits it. A posting already seen is left to admission,
      // which skips it without counting a drop.
      const onTarget = remote.filter((p) => prior[p.key] || !offTargetPhrase(p.title, phrases));
      const admitted = admitPostings(onTarget, prior, cutoff);

      // Thin texts get one detail fetch each, then re-admission with the
      // resolved text in hand; the decision table lives in admitPostings. A
      // detail fetch that fails costs that one posting this poll: it is left
      // out unmarked, so the next poll asks for it again.
      const resolved: Record<string, string> = {};
      const unread = new Set<string>();
      for (const a of admitted) {
        if (a.decision !== 'needs-detail') continue;
        try {
          resolved[a.posting.key] = provider.detail ? await provider.detail(a.posting) : '';
        } catch (err) {
          unread.add(a.posting.key);
          outcome.failures.push(
            `${c.name}: ${a.posting.title}: ${String((err as Error).message ?? err)}`,
          );
        }
      }
      const decided =
        Object.keys(resolved).length || unread.size
          ? admitPostings(
              onTarget.filter((p) => !unread.has(p.key)),
              prior,
              cutoff,
              { resolved },
            )
          : admitted;

      let written = 0;
      const drops: DropCounts = {
        notRemote: postings.length - remote.length,
        offTarget: remote.length - onTarget.length,
        thinText: 0,
        outOfWindow: 0,
      };
      for (const a of decided) {
        const p = a.posting;
        switch (a.decision) {
          case 'skip':
            continue;
          case 'out-of-window':
            drops.outOfWindow += 1;
            newSeen[p.key] = {
              title: p.title,
              date: p.date,
              observed: true,
              ...firstSeen(p.key),
              dropped: 'out-of-window',
            };
            continue;
          case 'thin-text':
          case 'needs-detail':
            drops.thinText += 1;
            newSeen[p.key] = {
              title: p.title,
              date: p.date,
              observed: true,
              ...firstSeen(p.key),
              dropped: 'thin-text',
            };
            continue;
          case 'write': {
            const company = p.company || c.name;
            const postingId = await deps.postings.save(company, { ...p, text: a.text });
            const file = postingFileFromId(postingId);
            newSeen[p.key] = { title: p.title, file, date: p.date, ...firstSeen(p.key) };
            outcome.arrivals.push({
              company,
              title: p.title,
              comp: p.comp || 'not stated',
              postingId,
              location: p.location,
              url: p.url,
            });
            written += 1;
          }
        }
      }
      outcome.perCompany.push({
        name: c.name,
        total: postings.length,
        remote: remote.length,
        written,
        drops,
      });
    }

    await deps.seen.write({ ...seen, ...newSeen });
    return outcome;
  };
