// The MCP tools: input schema, output schema, safety annotations, and one
// call into the application per handler. Rendering lives here; decisions do
// not.

import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CareerApplication } from '../../application/career-application.js';
import { totalDrops } from '../../application/fetch-postings.js';
import { renderProfileUpdate } from '../../application/postings.js';
import { renderProbe } from '../../application/watchlist.js';
import { renderCalibration, renderPrevious, renderSlice } from '../../domain/calibration.js';
import { ApplicationError } from '../../domain/errors.js';
import { postingIdFromFile } from '../../domain/posting.js';
import { renderEval } from '../../domain/preferences.js';
import { collapseVariants, demoted, renderRunNotes, renderTable } from '../../domain/ranking.js';
import { renderGrade } from '../../domain/verdicts.js';
import {
  calibrationResultOutput,
  calibrationStartOutput,
  evaluateRankingOutput,
  failure,
  fetchPostingsOutput,
  ok,
  profileUpdateOutput,
  triagePostingsOutput,
  verdictRecordOutput,
  watchlistAddOutput,
  watchlistProbeOutput,
  watchlistRemoveOutput,
} from './schemas.js';

const providerEnum = z.enum(['ashby', 'greenhouse', 'lever', 'smartrecruiters', 'speedrun']);

export const registerTools = (server: McpServer, app: CareerApplication): void => {
  server.registerTool(
    'watchlist_probe',
    {
      title: 'Probe the public boards for a company',
      description:
        'Checks every provider fish reads for a board slug and returns live posting counts plus sample titles. Read-only: nothing is written. Read a title or two before calling watchlist_add, because slugs collide (a "gamma" board might not be the company you mean).',
      inputSchema: z.object({
        slug: z
          .string()
          .describe(
            'The board token to look for on each provider: usually the lowercase company name without spaces. On a miss, try another spelling, or ask for a link to one of its postings and call watchlist_add with url',
          ),
      }),
      outputSchema: watchlistProbeOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ slug }) => {
      try {
        const probe = await app.probeCompany({ slug });
        return ok(renderProbe(probe), probe as unknown as Record<string, unknown>);
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'watchlist_add',
    {
      title: 'Add a company to the watchlist',
      description:
        "Writes a company's board to the watchlist. Pass either url, a posting or board URL on Ashby, Greenhouse, Lever, SmartRecruiters, or the speedrun talent network (the provider and slug are read from it, offline), or provider and slug from watchlist_probe; a slug from a guess needs the probe's titles to confirm the board is the company you mean. name defaults to the slug. Adding a name or a board already on the watchlist is a no-op that returns the existing entry. A URL on another system or a job search site fails with INVALID_COMPANY and says why.",
      inputSchema: z.object({
        url: z
          .string()
          .optional()
          .describe('A posting or board URL; use instead of provider and slug'),
        name: z.string().optional().describe('Company display name; defaults to the slug'),
        provider: providerEnum.optional().describe('Provider, from the probe result'),
        slug: z
          .string()
          .optional()
          .describe(
            'The board token on that provider; on speedrun, the list to read: speedrun, portfolio, or everywhere, and optionally a job category, as in portfolio/engineering',
          ),
      }),
      outputSchema: watchlistAddOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ url, name, provider, slug }) => {
      try {
        const byBoard = provider !== undefined || slug !== undefined;
        if (url !== undefined && byBoard) {
          throw new ApplicationError(
            'INVALID_COMPANY',
            'Pass a url, or a provider and slug, not both.',
          );
        }
        if (url === undefined && (provider === undefined || slug === undefined)) {
          throw new ApplicationError('INVALID_COMPANY', 'Pass a url, or a provider and slug.');
        }
        const { added, entry } =
          url !== undefined
            ? await app.addCompanyFromUrl({ url, name })
            : await app.addCompany({ name, provider: provider ?? '', slug: slug ?? '' });
        const board = `${entry.name} (${entry.provider}/${entry.slug})`;
        return ok(added ? `Added ${board}.` : `${board} is already on the watchlist.`, {
          name: entry.name,
          provider: entry.provider,
          slug: entry.slug,
          added,
        });
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'watchlist_remove',
    {
      title: 'Remove a company from the watchlist',
      description:
        'Removes a company by display name (case-insensitive). The postings already fetched stay in the cache; only future polls stop.',
      inputSchema: z.object({ name: z.string().describe('Company display name') }),
      outputSchema: watchlistRemoveOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      try {
        const { removed } = await app.removeCompany({ name });
        return ok(removed ? `Removed ${name}.` : `${name} was not on the watchlist.`, {
          name,
          removed,
        });
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'fetch_postings',
    {
      title: 'Poll watchlist boards for new remote postings',
      description:
        "Polls every watchlist board, keeps remote postings only, skips any whose title matches a phrase in the operator's skip-titles.txt, writes the ones never seen before into the postings cache, and returns the diff. Every remote posting it does not skip is marked seen, written or not, so later polls deliver arrivals only. First-ever poll writes only postings newer than 14 days; a company filter or a wider window, which also reconsiders postings dropped for their date, is the CLI's `fish fetch --company X --days N`. Compensation is the board's structured range where it has one, otherwise the first salary range the posting text states, otherwise \"not stated\".",
      inputSchema: z.object({}),
      outputSchema: fetchPostingsOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        const outcome = await app.fetchPostings();
        const lines = outcome.arrivals.map(
          (a) => `${a.company}: ${a.title} (${a.comp}) -> ${a.postingId}`,
        );
        const drops = totalDrops(outcome.perCompany);
        return ok(
          [
            `${outcome.arrivals.length} new posting${outcome.arrivals.length === 1 ? '' : 's'}.`,
            ...lines,
            `Dropped before writing: ${drops.notRemote} not remote, ${drops.offTarget} off target, ${drops.thinText} too thin to score, ${drops.outOfWindow} out of window.`,
            ...(outcome.failures.length > 0
              ? ['', `Could not read: ${outcome.failures.join('; ')}`]
              : []),
            ...(outcome.firstRun
              ? ['', 'First poll: only postings newer than 14 days were written.']
              : []),
            outcome.arrivals.length > 0
              ? '\ntriage_postings scores them and every earlier posting with no current score, one paid judge call each: due at fish://ranking/latest is the number. Then ask the operator to grade what they read, misses included, and record each with verdict_record.'
              : '\nNo new postings. The ranking so far is free at fish://ranking/latest. Its due counts the cached postings triage_postings would still score, one paid judge call each.',
          ]
            .filter(Boolean)
            .join('\n'),
          outcome as unknown as Record<string, unknown>,
        );
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'verdict_record',
    {
      title: "Record the operator's grade for an arrival",
      description:
        "Records one human verdict on a cached arrival: 3 act on it now, 2 worth a look, 1 a miss, 0 should not surface. Latest-wins: grading the same posting again replaces the earlier verdict and no history is kept. The verdict stores the profile hash, rubric version, and time it was made for reproducibility, but a later profile or rubric change never invalidates it; the human's judgment at a time is the ground truth.",
      inputSchema: z.object({
        postingId: z
          .string()
          .describe('Stable posting ID from the cache; a .txt suffix is accepted'),
        label: z
          .number()
          .int()
          .min(0)
          .max(3)
          .describe('3 act, 2 look, 1 miss, 0 should not surface'),
      }),
      outputSchema: verdictRecordOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ postingId, label }) => {
      try {
        const result = await app.recordVerdict({ postingId, label });
        return ok(renderGrade(result), {
          postingId: result.verdict.postingId,
          label: result.verdict.label,
          profileHash: result.verdict.profileHash,
          rubric: result.verdict.rubric,
          at: result.verdict.at,
          replaced: result.replaced,
          ...(result.previousLabel !== undefined && { previousLabel: result.previousLabel }),
          graded: result.graded,
          pending: result.pending,
        });
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'triage_postings',
    {
      title: 'Score postings against the profile with the judge',
      description:
        'Scores postings and returns the ranked table: per-dimension values and confidences, a composite, a blocker probability, and how likely the job includes each thing on the profile\'s "Don\'t want" list. By default scores only postings never scored before under the current profile and rubric, setting aside any whose title matches a phrase in skip-titles.txt; pass explicit posting IDs to score a chosen slice without touching the ledger, or rescore=true to redo the cache. Each posting scored is one paid judge call. The rows are from this run only; the whole ranking so far is at fish://ranking/latest, at no cost. A "?" marks a low-confidence dimension; a blocker at 0.5+ or an unwanted thing at 0.75+ demotes the row below clean rows whatever the composite. Requires a judge (a TypeSafe key, or FISH_JUDGE=fake).',
      inputSchema: z.object({
        postingIds: z
          .array(z.string())
          .min(1)
          .optional()
          .describe(
            'Explicit posting IDs; overrides the unscored default and never marks the ledger',
          ),
        rescore: z
          .boolean()
          .default(false)
          .describe(
            'Judge every cached posting again, except titles on the skip list: one paid call each, so ask the operator first',
          ),
      }),
      outputSchema: triagePostingsOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ postingIds, rescore }, ctx) => {
      try {
        const outcome = await app.rankPostings({
          ...(postingIds ? { postingIds } : {}),
          rescore,
          signal: ctx.mcpReq.signal,
        });
        const collapsed = collapseVariants(outcome.rows);
        return ok(
          [
            renderTable(collapsed),
            '',
            'Links:',
            ...collapsed.map((r, i) => `${i + 1}. ${r.url || 'none on the posting'}`),
            ...renderRunNotes(outcome, 'The whole ranking so far: fish://ranking/latest.').flatMap(
              (note) => ['', note],
            ),
            '',
            `Run ${outcome.runId} (read it at fish://runs/${outcome.runId}).`,
          ].join('\n'),
          {
            runId: outcome.runId,
            rows: collapsed.map((r) => ({ ...r, demoted: demoted(r) })),
            errors: outcome.errors,
            scored: outcome.scored,
            skipped: outcome.skipped,
            stale: outcome.stale.length,
            offTarget: outcome.offTarget,
            ...(outcome.model !== undefined && { model: outcome.model }),
          },
        );
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'evaluate_ranking',
    {
      title: "Measure the rubric against the operator's written judgment",
      description:
        'Scores the postings named in preferences and reports how often the ranking satisfies the pairwise preferences the profile already states; each violation quotes its source line. This is the eval: run it after any profile or weight change, at one paid judge call per posting named. calibration_submit remains the stronger measurement when the operator will hand-rank a slice.',
      inputSchema: z.object({}),
      outputSchema: evaluateRankingOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (_args, ctx) => {
      try {
        const { evaluation, errors, model } = await app.evaluateRanking({
          signal: ctx.mcpReq.signal,
        });
        return ok(
          [
            renderEval(evaluation, model),
            ...(errors.length > 0 ? ['', `Failed: ${errors.join('; ')}`] : []),
          ].join('\n'),
          {
            satisfied: evaluation.satisfied,
            total: evaluation.total,
            violations: evaluation.violations.map((v) => ({
              better: v.preference.better,
              worse: v.preference.worse,
              betterRank: v.betterRank,
              worseRank: v.worseRank,
              source: v.preference.source,
            })),
            unjudged: evaluation.unjudged.map((u) => ({
              better: u.preference.better,
              worse: u.preference.worse,
              missing: u.missing,
            })),
            errors,
            ...(model !== undefined && { model }),
          },
        );
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'calibration_start',
    {
      title: 'Start a calibration round',
      description:
        'Draws a stratified sample of cached postings with a recorded seed and returns them numbered. The operator ranks them by their own judgment, best opportunity first, BEFORE anything is scored; then calibration_submit records that ranking, scores the same slice, and measures agreement. Starting again replaces a slice still waiting for its order. The seed makes the draw reproducible while the cache holds the same postings.',
      inputSchema: z.object({
        count: z.number().int().min(2).max(30).default(10).describe('How many postings to draw'),
        seed: z
          .number()
          .int()
          .optional()
          .describe('Redraw a previous slice from the same cache by its recorded seed'),
      }),
      outputSchema: calibrationStartOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ count, seed }) => {
      try {
        const started = await app.startCalibration({
          count,
          ...(seed !== undefined ? { seed } : {}),
        });
        return ok(
          [
            `Calibration slice drawn (seed ${started.seed}). Rank every posting below by YOUR judgment, best first, before any scoring happens.`,
            '',
            renderSlice(started.slice),
            '',
            'Then call calibration_submit with ranking: the posting IDs in your order, best first. It scores the slice, one paid judge call per posting.',
          ].join('\n'),
          { postingIds: started.postingIds, seed: started.seed, slice: started.slice },
        );
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'calibration_submit',
    {
      title: 'Submit the human ranking and measure agreement',
      description:
        "Records the operator's ranking of the pending calibration slice, scores the same postings with the judge, and reports Spearman agreement plus the biggest disagreements with the dimension cells that drove them. The order is saved before anything is scored; after a profile change, calibration_rescore re-measures the same slice. One paid judge call per posting, and it runs to the end even if the request times out: read fish://calibrations/latest before submitting the same order again. A record there with this order and no profileHash is still being scored: wait and read it again. If it stays that way, the run was cut off, and calibration_rescore measures it.",
      inputSchema: z.object({
        ranking: z
          .array(z.string())
          .describe("The slice's posting IDs in the operator's order, best first"),
      }),
      outputSchema: calibrationResultOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ ranking }) => {
      try {
        const { record, errors } = await app.submitCalibration({
          ranking: ranking.map(postingIdFromFile),
        });
        return ok(
          [
            renderCalibration(record),
            ...(errors.length > 0 ? ['', `Failed: ${errors.join('; ')}`] : []),
          ].join('\n'),
          { ...record, errors },
        );
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'calibration_rescore',
    {
      title: 'Re-measure the last calibration under the current rubric',
      description:
        'Re-scores the most recent calibration slice with the current weights and profile, and reports the new Spearman agreement against the recorded human ranking. Use after sharpening the profile, or after a code change to a weight, to see whether the ranking moved toward the operator. One paid judge call per posting, and it runs to the end even if the request times out: before calling again, wait for a record with a newer at in fish://calibrations/latest.',
      inputSchema: z.object({}),
      outputSchema: calibrationResultOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        const { record, errors, previous } = await app.rescoreCalibration();
        return ok(
          [
            ...(previous ? [renderPrevious(previous, record)] : []),
            renderCalibration(record),
            ...(errors.length > 0 ? ['', `Failed: ${errors.join('; ')}`] : []),
          ].join('\n'),
          { ...record, previousRho: previous?.rho ?? null, errors },
        );
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    'profile_update',
    {
      title: 'Write the candidate profile',
      description:
        'Replaces the profile wholesale and keeps the previous one as fish.md.bak. The profile is the judgment target and is sent verbatim to the judge on every scoring call, so keep contact details out and role-relevant facts in: target roles, level, location and remote constraint, compensation floor, core skills, domains, hard constraints. Put what the operator does not want as bullets under a "## Don\'t want" heading: the judge asks about each bullet there, and about no other heading. Any change makes every saved score stale, so the next triage pays to score again.',
      inputSchema: z.object({ content: z.string().describe('Full new profile markdown') }),
      outputSchema: profileUpdateOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ content }) => {
      try {
        const update = await app.updateProfile(content);
        return ok(renderProfileUpdate(update), { written: true, ...update });
      } catch (err) {
        return failure(err);
      }
    },
  );
};
