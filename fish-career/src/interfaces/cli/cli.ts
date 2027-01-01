// The CLI surface: rendering only. Every command calls one application use
// case, so a score means the same thing however it was asked for. The words and
// flags each command takes are in args.ts.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CareerApplication } from '../../application/career-application.js';
import { totalDrops } from '../../application/fetch-postings.js';
import { renderProfileUpdate } from '../../application/postings.js';
import type { SavedRanking } from '../../application/saved-ranking.js';
import { renderProbe } from '../../application/watchlist.js';
import { standInNote } from '../../domain/answers.js';
import {
  renderCalibration,
  renderPrevious,
  renderSlice,
  type SlicePosting,
} from '../../domain/calibration.js';
import { ApplicationError, type ErrorCode } from '../../domain/errors.js';
import { postingIdFromFile } from '../../domain/posting.js';
import { renderEval } from '../../domain/preferences.js';
import {
  collapseVariants,
  renderExplanation,
  renderRunNotes,
  renderTable,
} from '../../domain/ranking.js';
import { dontWantId } from '../../domain/rubric.js';
import { GRADE_SCALE, renderGrade } from '../../domain/verdicts.js';
import { COMMANDS, type Flags, parseCommand, USAGE, wantsHelp } from './args.js';
import { runQuality } from './quality.js';
import { renderRecall } from './recall.js';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

export interface CliDeps {
  app: CareerApplication;
  io?: CliIo;
  evalDir?: string;
}

const defaultEvalDir = (): string =>
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'eval');

// The command that gets past a refusal, printed under it. The refusal itself
// names no command, because the MCP surface says the same words.
const NEXT: Partial<Record<ErrorCode, string>> = {
  NO_PROFILE: 'Write one: fish profile set <path>',
  EMPTY_WATCHLIST: "Add one from any of its postings' links: fish watchlist add <url>",
  NOTHING_TO_SCORE:
    'New postings: fish fetch. If these are scored already, the ranking is free: fish triage --saved. Scoring them again is one paid call each: fish triage --rescore',
  NO_PREFERENCES: 'Write preferences.json in FISH_HOME; posting IDs are in: fish postings list',
  PREFERENCES_NOT_CACHED: 'Posting IDs are in: fish postings list',
  POSTING_NOT_FOUND: 'Posting IDs are in: fish postings list',
  INVALID_RANKING: 'See the slice again: fish calibrate reuse',
  NO_PENDING_CALIBRATION: 'Draw one: fish calibrate start',
  NO_CALIBRATION_HISTORY: 'Start one: fish calibrate start',
};

const nextStep = (code: ErrorCode, command: string, flags: Flags): string | undefined => {
  // Only a plain triage has a saved ranking to offer: a rescore has just been
  // tried, and a slice to rank blind must not start with the scores.
  if (code === 'NOTHING_TO_SCORE' && (command !== 'triage' || flags.rescore)) {
    return 'New postings: fish fetch';
  }
  // Its postings are gone, so no ID in the cache helps.
  if (code === 'POSTING_NOT_FOUND' && command === 'calibrate rescore') {
    return NEXT.NO_PENDING_CALIBRATION;
  }
  return NEXT[code];
};

const READ_ONE =
  '\nRead one: fish postings read <postingId>. Grade it: fish arrivals grade <postingId> <0-3>.';

const fail = (io: CliIo, message: string): number => {
  io.err(message);
  return 1;
};

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

// Number('') is 0, so the text is checked before it is converted.
const integer = (text: string): number => (/^-?\d+$/.test(text) ? Number(text) : Number.NaN);

const printSlice = (io: CliIo, heading: string, slice: SlicePosting[]): void => {
  io.out(
    `${heading} Rank every posting below by YOUR judgment, best first, before any scoring happens.\n`,
  );
  io.out(renderSlice(slice));
  io.out(
    '\nThen: fish calibrate submit <number...> in your order, best first, such as fish calibrate submit 3 1 2. Posting IDs work too.',
  );
};

const printSaved = (io: CliIo, { rows, unanswered, offTarget }: SavedRanking): void => {
  if (rows.length === 0) {
    io.out(
      'No saved ranking: no cached posting has an answer from a real judge under the current rubric.',
    );
  } else {
    io.out(renderTable(rows));
    io.out(READ_ONE);
  }
  const stale = rows.filter((r) => r.stale);
  if (stale.length > 0) {
    const which =
      stale.length === rows.length ? '' : `: ${stale.map((r) => `[${r.postingId}]`).join(', ')}`;
    io.out(
      `\n${stale.length} of ${plural(rows.length, 'row')} scored under an earlier profile, which fish triage scores again${which}.`,
    );
  }
  if (unanswered > 0) {
    io.out(
      `\n${plural(unanswered, 'cached posting')} not in the table, with no saved answer: fish triage scores what is new, and fish triage <postingId...> any it says is already scored.`,
    );
  }
  if (offTarget > 0) {
    io.out(`\nSet aside ${plural(offTarget, 'cached posting')} with a title on skip-titles.txt.`);
  }
};

export const runCli = async (argv: string[], deps: CliDeps): Promise<number> => {
  const io = deps.io ?? { out: console.log, err: console.error };
  const app = deps.app;
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return 0;
  }
  const parsed = parseCommand(argv);
  if (!parsed.ok) return fail(io, parsed.message);
  const { command, words, flags } = parsed;
  const [first = ''] = words;
  try {
    switch (command) {
      case 'fetch': {
        const days = flags.all ? null : flags.days === undefined ? undefined : Number(flags.days);
        if (typeof days === 'number' && !(Number.isFinite(days) && days > 0)) {
          return fail(io, '--days needs a positive number.');
        }
        const outcome = await app.fetchPostings({ companies: flags.company ?? [], days });
        for (const c of outcome.perCompany) {
          io.out(`${c.name}: ${c.total} postings, ${c.remote} remote, ${c.written} new`);
        }
        io.out(`\n${plural(outcome.arrivals.length, 'new posting')} written to the cache.`);
        for (const a of outcome.arrivals) {
          io.out(`  ${a.company}: ${a.title} (${a.comp || 'not stated'}) [${a.postingId}]`);
        }
        const drops = totalDrops(outcome.perCompany);
        io.out(
          `Dropped before writing: ${drops.notRemote} not remote, ${drops.offTarget} off target, ${drops.thinText} too thin to score, ${drops.outOfWindow} out of window.`,
        );
        if (outcome.firstRun) {
          io.out(
            days === null
              ? 'First run: no recency window applied.'
              : `First run: only postings newer than ${days ?? 14} days were written.`,
          );
        }
        if (outcome.failures.length > 0) {
          io.out(`Could not read: ${outcome.failures.join(', ')}`);
        }
        if (outcome.arrivals.length > 0) io.out('Rank them with: fish triage');
        // A poll that read no board at all is a failure, whatever it printed.
        return outcome.failures.length > 0 && outcome.perCompany.length === 0 ? 1 : 0;
      }

      case 'recall': {
        for (const line of renderRecall(await app.recallPostings({ urls: words }))) io.out(line);
        return 0;
      }

      case 'arrivals': {
        const listing = await app.listArrivals();
        if (listing.arrivals.length === 0 && listing.setAside === 0) {
          io.out('No postings yet. Run: fish fetch');
          return 0;
        }
        for (const a of listing.arrivals) {
          if (a.label !== null) continue;
          const pay = a.comp === 'not stated' ? '' : a.comp;
          const facts = [pay, a.published.slice(0, 10)].filter(Boolean).map((f) => `, ${f}`);
          io.out(`${a.company}: ${a.title}${facts.join('')}   [${a.postingId}]`);
        }
        io.out(`${plural(listing.ungraded, 'ungraded arrival')}.`);
        if (listing.setAside > 0) {
          io.out(`${listing.setAside} more left out: titles on skip-titles.txt.`);
        }
        if (listing.ungraded > 0) {
          io.out(`Grade one: fish arrivals grade <postingId> <0-3>. ${GRADE_SCALE}.`);
        }
        return 0;
      }

      case 'arrivals grade': {
        // Validate the raw token before any coercion: Number('') is 0,
        // and recording a grade 0 the operator never typed would write
        // over irreplaceable ground truth.
        const labelRaw = words[1] ?? '';
        if (!/^[0-3]$/.test(labelRaw)) {
          return fail(io, `A grade is 0, 1, 2, or 3. ${GRADE_SCALE}.`);
        }
        const label = Number(labelRaw);
        io.out(
          renderGrade(await app.recordVerdict({ postingId: postingIdFromFile(first), label })),
        );
        return 0;
      }

      case 'arrivals summary': {
        const summary = await app.verdictSummary();
        const cov = summary.coverage === null ? 'n/a' : `${(summary.coverage * 100).toFixed(1)}%`;
        io.out(`${summary.graded} graded of ${summary.cached} to grade (coverage ${cov})`);
        const { precision } = summary;
        if (precision.value === null || precision.wilson === null) {
          io.out(`precision@arrival   no read: ${precision.n} graded, needs ${precision.floor}`);
        } else {
          io.out(
            `precision@arrival   ${(precision.value * 100).toFixed(1)}%    (label >= 2 of ${precision.n} graded)`,
          );
          io.out(
            `wilson 95%          [${(precision.wilson.low * 100).toFixed(1)}%, ${(precision.wilson.high * 100).toFixed(1)}%]`,
          );
        }
        return 0;
      }

      case 'triage': {
        if (flags.saved) {
          if (flags.rescore || words.length > 0) {
            return fail(io, '--saved prints every saved row, so it takes no other flag or ID.');
          }
          printSaved(io, await app.savedRanking());
          return 0;
        }
        const ids = words.map(postingIdFromFile);
        const outcome = await app.rankPostings({
          ...(ids.length > 0 ? { postingIds: ids } : {}),
          rescore: flags.rescore ?? false,
          // A long run prints its table at the end, so say it has begun.
          onStart: (count) => io.err(`Scoring ${plural(count, 'posting')}...`),
        });
        io.out(renderTable(collapseVariants(outcome.rows)));
        if (outcome.rows.length > 0) io.out(READ_ONE);
        const readSaved = 'The whole ranking so far: fish triage --saved.';
        for (const note of renderRunNotes(outcome, readSaved)) io.out(`\n${note}`);
        if (outcome.errors.length > 0) {
          io.out(`\nRun ${outcome.runId} in state/traces.jsonl has every call.`);
        }
        return 0;
      }

      case 'evaluate': {
        const { evaluation, errors, model } = await app.evaluateRanking();
        io.out(renderEval(evaluation, model));
        if (errors.length > 0) io.out(`Failed: ${errors.join('; ')}`);
        return 0;
      }

      case 'quality': {
        const k = integer(flags.k ?? '5');
        if (!(k >= 1 && k <= 50)) return fail(io, '--k needs an integer between 1 and 50.');
        const { text } = await runQuality({
          dir: deps.evalDir ?? defaultEvalDir(),
          k,
          json: flags.json ?? false,
        });
        io.out(text);
        return 0;
      }

      case 'calibrate start': {
        const count = flags.count === undefined ? undefined : integer(flags.count);
        if (count !== undefined && !(count >= 2 && count <= 30)) {
          return fail(io, '--count needs an integer between 2 and 30.');
        }
        const seed = flags.seed === undefined ? undefined : integer(flags.seed);
        if (Number.isNaN(seed)) return fail(io, '--seed needs an integer.');
        const started = await app.startCalibration({
          ...(count !== undefined ? { count } : {}),
          ...(seed !== undefined ? { seed } : {}),
        });
        printSlice(io, `Calibration slice drawn (seed ${started.seed}).`, started.slice);
        return 0;
      }

      case 'calibrate submit': {
        // A bare number is the posting's place in the printed slice, unless
        // the slice holds a posting with that ID.
        const slice = (await app.pendingCalibration())?.postingIds ?? [];
        const ranking = words.map((w) =>
          /^\d+$/.test(w) && !slice.includes(w)
            ? (slice[Number(w) - 1] ?? w)
            : postingIdFromFile(w),
        );
        const { record, errors } = await app.submitCalibration({ ranking });
        io.out(renderCalibration(record));
        if (errors.length > 0) io.out(`Failed: ${errors.join('; ')}`);
        if (record.rows.length > 0) return 0;
        io.out('Then: fish calibrate rescore');
        return 1;
      }

      case 'calibrate rescore': {
        const { record, errors, previous } = await app.rescoreCalibration();
        if (previous) io.out(renderPrevious(previous, record));
        io.out(renderCalibration(record));
        if (errors.length > 0) io.out(`Failed: ${errors.join('; ')}`);
        return 0;
      }

      case 'calibrate reuse': {
        const pending = await app.pendingCalibration();
        if (!pending) {
          return fail(io, 'No saved calibration slice to reuse. Run: fish calibrate start');
        }
        printSlice(io, `The saved slice (seed ${pending.seed}).`, pending.slice);
        return 0;
      }

      case 'watchlist list': {
        const entries = await app.listWatchlist();
        io.out(
          entries.length === 0
            ? `The watchlist is empty. ${NEXT.EMPTY_WATCHLIST}`
            : entries.map((e) => `${e.name} (${e.provider}/${e.slug})`).join('\n'),
        );
        return 0;
      }

      case 'watchlist probe': {
        const probe = await app.probeCompany({ slug: first });
        io.out(renderProbe(probe));
        io.out(
          probe.samples.length > 0
            ? '\nThen: fish watchlist add <name> <provider> <slug>'
            : '\nFrom a link: fish watchlist add <url>',
        );
        return 0;
      }

      case 'watchlist add': {
        // A URL, then a name of any number of words; or a name of any number
        // of words, then a provider and a slug. With three words or more, a
        // first word such as Fish.co is a name, and only a host and a path is
        // a URL.
        const byUrl =
          words.length <= 2
            ? /[./]/.test(first)
            : /^(?:https?:\/\/)?[^\s/]+\.[^\s/]+\//i.test(first);
        if (!byUrl && words.length < 3) {
          return fail(io, `Usage: ${COMMANDS['watchlist add']?.usage}`);
        }
        const [provider = '', slug = ''] = words.slice(-2);
        const { added, entry } = byUrl
          ? await app.addCompanyFromUrl({ url: first, name: words.slice(1).join(' ') || undefined })
          : await app.addCompany({ name: words.slice(0, -2).join(' '), provider, slug });
        const board = `${entry.name} (${entry.provider}/${entry.slug})`;
        io.out(added ? `Added ${board}.` : `${board} is already on the watchlist.`);
        return 0;
      }

      case 'watchlist remove': {
        const { removed, name } = await app.removeCompany({ name: words.join(' ') });
        io.out(removed ? `Removed ${name}.` : `${name} was not on the watchlist.`);
        return 0;
      }

      case 'profile get': {
        const profile = await app.getProfile();
        io.out(profile || 'No profile yet. Write one with: fish profile set <path>');
        return 0;
      }

      case 'profile set': {
        io.out(renderProfileUpdate(await app.updateProfile(readFileSync(first, 'utf8'))));
        return 0;
      }

      case 'postings list': {
        const postings = await app.listPostings();
        io.out(
          postings.length === 0
            ? 'The posting cache is empty. Run: fish fetch'
            : postings.map((p) => `${p.postingId}\t${p.company}: ${p.title}`).join('\n'),
        );
        return 0;
      }

      case 'postings read': {
        io.out((await app.readPosting({ postingId: postingIdFromFile(first) })).text);
        return 0;
      }

      case 'postings explain': {
        const postingId = postingIdFromFile(first);
        if (flags['dry-run']) {
          const { state, model, questions } = await app.previewPosting({ postingId });
          io.out(`Dry run: the request for ${postingId}, not sent.\n`);
          io.out(JSON.stringify({ state, model, questions }, null, 2));
          return 0;
        }
        const explanation = await app.explainPosting({ postingId });
        io.out(renderTable([explanation.row]));
        io.out(`\n${renderExplanation(explanation.row)}`);
        const practice = standInNote(explanation.model);
        if (practice) io.out(`\n${practice}`);
        io.out(`\nFull answers for ${postingId}:`);
        io.out(JSON.stringify(explanation.answers, null, 2));
        explanation.row.dontWant?.forEach((w, i) => {
          io.out(`${dontWantId(i)}: ${w.item}`);
        });
        io.out(
          `\ncost: ${explanation.inputTokens} in / ${explanation.outputTokens} out tokens, ${explanation.latencyMs}ms (${explanation.model})`,
        );
        return 0;
      }

      default:
        return fail(io, USAGE);
    }
  } catch (err) {
    if (err instanceof ApplicationError) {
      io.err(err.message);
      const next = nextStep(err.code, command, flags);
      if (next) io.err(next);
      return err.code === 'NOTHING_TO_SCORE' ? 0 : 1;
    }
    io.err(String((err as Error).message ?? err));
    return 1;
  }
};
