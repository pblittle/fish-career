// Protocol-level tests: a real client and a real server over the SDK's
// in-memory transport. These pin the public contract (tool names, schemas,
// annotations, resources, prompts, structured results, error envelopes)
// rather than the application internals.

import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it } from 'vitest';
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
} from '../../adapters/fake/in-memory.js';
import { memoryProvider } from '../../adapters/fake/providers.js';
import { fakeJudge } from '../../adapters/judge/fake.js';
import { type CareerApplication, createApplication } from '../../application/career-application.js';
import type { CareerDependencies } from '../../application/dependencies.js';
import type { Posting } from '../../domain/posting.js';
import { dontWant } from '../../domain/rubric.js';
import { createServer } from './server.js';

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
    posting('fixture:acme:2', 'Junior Backend Engineer', { comp: '$110,000 – $130,000' }),
  ],
});

// The operator's skip list, empty until a test adds a phrase.
let skip: ReturnType<typeof memorySkipTitlesStore>;

const app = (): CareerApplication => {
  const traces = memoryTraceSink();
  skip = memorySkipTitlesStore();
  const deps: CareerDependencies = {
    providers: {
      fixture: memoryProvider('fixture', board()),
      // An empty real provider, so watchlist_add's provider enum is satisfied
      // without polluting the probe counts.
      ashby: memoryProvider('ashby', {}),
    },
    judge: fakeJudge,
    postings: memoryPostingRepository(),
    seen: memorySeenStore(),
    verdicts: memoryVerdictStore(),
    ledger: memoryLedger(),
    traces,
    traceReader: memoryTraceReader(traces.records),
    profile: memoryProfileStore(PROFILE),
    watchlist: memoryWatchlistStore([{ name: 'Acme', provider: 'fixture', slug: 'acme' }]),
    preferences: memoryPreferencesStore([
      { better: 'acme-1', worse: 'acme-2', source: 'fixture profile: compensation floor' },
    ]),
    calibrations: memoryCalibrationStore(),
    clock: fixedClock('2026-09-25T12:00:00.000Z'),
    random: { int: () => 0, shuffle: (xs) => [...xs] },
    skipTitles: skip,
  };
  return createApplication(deps);
};

let client: Client;
let application: CareerApplication;

beforeEach(async () => {
  application = app();
  const server = createServer(application, { version: 'test' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test-host', version: '0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  // Listing the tools first is what a host does, and it makes the client check
  // every structured result against the published output schema.
  await client.listTools();
});

const structured = (result: unknown): Record<string, unknown> =>
  (result as { structuredContent?: Record<string, unknown> }).structuredContent ?? {};

const textOf = (result: { contents: unknown[] }): string => {
  const first = result.contents[0] as { text?: string } | undefined;
  return first?.text ?? '';
};

describe('the MCP contract', () => {
  it('lists the expected tools, each with input and output schemas and annotations', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'calibration_rescore',
      'calibration_start',
      'calibration_submit',
      'evaluate_ranking',
      'fetch_postings',
      'profile_update',
      'triage_postings',
      'verdict_record',
      'watchlist_add',
      'watchlist_probe',
      'watchlist_remove',
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema, tool.name).toBeDefined();
      expect(tool.outputSchema, tool.name).toBeDefined();
      expect(tool.annotations, tool.name).toBeDefined();
    }
    const probe = tools.find((t) => t.name === 'watchlist_probe');
    expect(probe?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    const add = tools.find((t) => t.name === 'watchlist_add');
    expect(add?.annotations?.readOnlyHint).toBe(false);
    // Two input forms, a URL or a provider and slug, so nothing is required
    // by the schema; the handler enforces exactly one form.
    expect(Object.keys(add?.inputSchema.properties ?? {}).sort()).toEqual([
      'name',
      'provider',
      'slug',
      'url',
    ]);
    expect(add?.inputSchema.required ?? []).toEqual([]);
    const remove = tools.find((t) => t.name === 'watchlist_remove');
    expect(remove?.annotations?.destructiveHint).toBe(true);
    const verdict = tools.find((t) => t.name === 'verdict_record');
    expect(verdict?.annotations?.readOnlyHint).toBe(false);
    expect(verdict?.annotations?.destructiveHint).toBe(true);
    expect(verdict?.annotations?.idempotentHint).toBe(true);
    expect(verdict?.annotations?.openWorldHint).toBe(false);
  });

  it('exposes the passive state as resources and templates', async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([
      'fish://calibrations/latest',
      'fish://postings',
      'fish://profile/current',
      'fish://rubric/current',
      'fish://runs/latest',
      'fish://watchlist',
    ]);
    const { resourceTemplates } = await client.listResourceTemplates();
    const templates = resourceTemplates.map((t) => t.uriTemplate);
    expect(templates).toContain('fish://postings/{postingId}');
    expect(templates).toContain('fish://runs/{runId}');
  });

  it('registers the reusable prompts', async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual([
      'audit-profile',
      'calibrate-rubric',
      'career-search-onboarding',
      'explain-ranking',
      'review-new-arrivals',
    ]);
  });

  it('fetch_postings returns structured arrivals and text', async () => {
    const result = await client.callTool({ name: 'fetch_postings', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(structured(result).arrivals).toMatchObject([
      { postingId: 'acme-1', location: 'Remote (US)', url: 'https://example.com/fixture:acme:1' },
      { postingId: 'acme-2' },
    ]);
    expect(structured(result).perCompany).toMatchObject([
      { drops: { notRemote: 0, offTarget: 0, thinText: 0, outOfWindow: 0 } },
    ]);
    const text = (result.content as { text: string }[])[0]?.text ?? '';
    expect(text).toContain('2 new postings');
    expect(text).toContain(
      'Dropped before writing: 0 not remote, 0 off target, 0 too thin to score, 0 out of window.',
    );
  });

  it('verdict_record records a grade, replaces it latest-wins, and rejects an unknown posting', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const first = await client.callTool({
      name: 'verdict_record',
      arguments: { postingId: 'acme-1.txt', label: 3 },
    });
    expect(first.isError).toBeFalsy();
    expect(structured(first)).toMatchObject({
      postingId: 'acme-1',
      label: 3,
      replaced: false,
      graded: 1,
      pending: 1,
    });
    expect(structured(first).profileHash).toBeTypeOf('string');
    expect(structured(first).rubric).toBe(2);
    expect(structured(first).at).toBeTypeOf('string');

    const regrade = await client.callTool({
      name: 'verdict_record',
      arguments: { postingId: 'acme-1', label: 1 },
    });
    expect(structured(regrade)).toMatchObject({
      label: 1,
      replaced: true,
      previousLabel: 3,
      graded: 1,
      pending: 1,
    });

    const unknown = await client.callTool({
      name: 'verdict_record',
      arguments: { postingId: 'nope', label: 2 },
    });
    expect(unknown.isError).toBe(true);
    expect(structured(unknown).error).toMatchObject({ code: 'POSTING_NOT_FOUND' });
  });

  it('triage_postings returns ranked rows with dimension cells', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const result = await client.callTool({ name: 'triage_postings', arguments: {} });
    expect(result.isError).toBeFalsy();
    const rows = structured(result).rows as { postingId: string; dims: unknown }[];
    expect(rows.map((r) => r.postingId).sort()).toEqual(['acme-1', 'acme-2']);
    expect(rows[0]).toMatchObject({
      postingId: 'acme-1',
      location: 'Remote (US)',
      compensation: '$200,000 – $240,000',
      url: 'https://example.com/fixture:acme:1',
      published: '2026-09-20T00:00:00Z',
      demoted: false,
    });
    expect(rows[0]?.dims).toBeDefined();
    expect(structured(result).offTarget).toBe(0);
    const text = (result.content as { text: string }[])[0]?.text;
    expect(text).toContain('Acme: Senior Backend Engineer [acme-1]');
    expect(text).toContain('1. https://example.com/fixture:acme:1');
  });

  it('triage_postings names what a posting includes that the profile does not want', async () => {
    await application.updateProfile(`${PROFILE}\n\n## Don't want\n- Zeppelin piloting`);
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const result = await client.callTool({ name: 'triage_postings', arguments: {} });
    const rows = structured(result).rows as { dontWant: unknown }[];
    expect(rows[0]?.dontWant).toEqual([{ item: 'Zeppelin piloting', probability: 0.05 }]);
    const { tools } = await client.listTools();
    const declared = tools.find((t) => t.name === 'triage_postings')?.outputSchema;
    expect(JSON.stringify(declared)).toContain('"dontWant"');
  });

  it('triage_postings counts the cached postings the skip list set aside', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    skip.phrases.push('junior');
    const result = await client.callTool({ name: 'triage_postings', arguments: {} });
    expect(structured(result)).toMatchObject({ scored: ['acme-1'], offTarget: 1 });
    expect((result.content as { text: string }[])[0]?.text).toContain(
      'Set aside 1 cached posting with a title on skip-titles.txt: Acme: Junior Backend Engineer.',
    );
  });

  it('triage_postings says when the scores came from the stand-in judge', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const result = await client.callTool({ name: 'triage_postings', arguments: {} });
    expect(structured(result).model).toBe('fake-judge');
    expect((result.content as { text: string }[])[0]?.text).toContain('for practice only');
  });

  it('watchlist_probe returns counts and samples', async () => {
    const result = await client.callTool({ name: 'watchlist_probe', arguments: { slug: 'acme' } });
    expect(structured(result).counts).toEqual({ fixture: 2 });
  });

  it('calibration_start returns a seeded slice with structured IDs', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const result = await client.callTool({
      name: 'calibration_start',
      arguments: { count: 2, seed: 7 },
    });
    expect(structured(result).seed).toBe(7);
    expect(structured(result).postingIds).toHaveLength(2);
    const slice = structured(result).slice as { postingId: string }[];
    expect(slice.find((s) => s.postingId === 'acme-1')).toMatchObject({
      location: 'Remote (US)',
      compensation: '$200,000 – $240,000',
      url: 'https://example.com/fixture:acme:1',
    });
  });

  it('watchlist_add and watchlist_remove return structured outcomes', async () => {
    const added = await client.callTool({
      name: 'watchlist_add',
      arguments: { name: 'Beta', provider: 'ashby', slug: 'beta' },
    });
    expect(structured(added)).toMatchObject({ name: 'Beta', added: true });
    const again = await client.callTool({
      name: 'watchlist_add',
      arguments: { name: 'Beta', provider: 'ashby', slug: 'beta' },
    });
    expect(structured(again).added).toBe(false);
    const removed = await client.callTool({
      name: 'watchlist_remove',
      arguments: { name: 'Acme' },
    });
    expect(structured(removed)).toMatchObject({ name: 'Acme', removed: true });
  });

  it('watchlist_add takes a posting URL in place of provider and slug', async () => {
    const url = 'https://jobs.ashbyhq.com/beta/0b428c6d-7c06-4feb-82b6-5bbe5cda2a18';
    const added = await client.callTool({ name: 'watchlist_add', arguments: { url } });
    expect(added.isError).toBeFalsy();
    expect(structured(added)).toEqual({
      name: 'beta',
      provider: 'ashby',
      slug: 'beta',
      added: true,
    });

    const again = await client.callTool({
      name: 'watchlist_add',
      arguments: { name: 'Beta Corp', provider: 'ashby', slug: 'Beta' },
    });
    expect(structured(again)).toEqual({
      name: 'beta',
      provider: 'ashby',
      slug: 'beta',
      added: false,
    });
  });

  it('watchlist_add refuses a URL it cannot follow, or both forms at once, with a code', async () => {
    const workday = await client.callTool({
      name: 'watchlist_add',
      arguments: { url: 'https://teladoc.wd503.myworkdayjobs.com/en-US/teladochealth_is_hiring' },
    });
    expect(workday.isError).toBe(true);
    expect(structured(workday).error).toMatchObject({
      code: 'INVALID_COMPANY',
      message: expect.stringContaining('Workday'),
    });

    for (const args of [
      { url: 'https://jobs.ashbyhq.com/beta', provider: 'ashby', slug: 'beta' },
      { name: 'Beta' },
      { provider: 'ashby' },
    ]) {
      const refused = await client.callTool({ name: 'watchlist_add', arguments: args });
      expect(refused.isError, JSON.stringify(args)).toBe(true);
      expect(structured(refused).error).toMatchObject({ code: 'INVALID_COMPANY' });
    }
  });

  it('evaluate_ranking returns the satisfied count and violations', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const result = await client.callTool({ name: 'evaluate_ranking', arguments: {} });
    expect(structured(result)).toMatchObject({
      satisfied: 1,
      total: 1,
      violations: [],
      unjudged: [],
      errors: [],
    });
  });

  it('calibration_submit and calibration_rescore return measured records', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const started = await client.callTool({
      name: 'calibration_start',
      arguments: { count: 2, seed: 7 },
    });
    const postingIds = structured(started).postingIds as string[];
    const submitted = await client.callTool({
      name: 'calibration_submit',
      arguments: { ranking: postingIds },
    });
    expect(submitted.isError).toBeFalsy();
    expect(structured(submitted).rho).toBeTypeOf('number');
    expect(structured(submitted).at).toBeTypeOf('string');
    expect(structured(submitted).rows).toHaveLength(2);

    const rescored = await client.callTool({ name: 'calibration_rescore', arguments: {} });
    expect(rescored.isError).toBeFalsy();
    expect(structured(rescored).previousRho).toBeTypeOf('number');
  });

  it('accepts a .txt suffix on posting IDs at every input boundary', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const triaged = await client.callTool({
      name: 'triage_postings',
      arguments: { postingIds: ['acme-1.txt'] },
    });
    expect(triaged.isError).toBeFalsy();
    expect(structured(triaged).rows).toHaveLength(1);
    const read = await client.readResource({ uri: 'fish://postings/acme-1.txt' });
    expect(textOf(read)).toContain('TITLE: Senior Backend Engineer');
  });

  it('returns machine-readable codes with isError for expected failures', async () => {
    const result = await client.callTool({ name: 'profile_update', arguments: { content: '  ' } });
    expect(result.isError).toBe(true);
    expect(structured(result).error).toMatchObject({ code: 'NO_PROFILE' });
  });

  it('reads a posting by URI and reports a miss as a protocol error', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const found = await client.readResource({ uri: 'fish://postings/acme-1' });
    expect(textOf(found)).toContain('TITLE: Senior Backend Engineer');
    await expect(client.readResource({ uri: 'fish://postings/nope' })).rejects.toThrow();
  });

  it('reads the profile, rubric, watchlist, and runs resources', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    await client.callTool({ name: 'triage_postings', arguments: {} });
    const profile = await client.readResource({ uri: 'fish://profile/current' });
    expect(textOf(profile)).toContain('Compensation floor');
    const rubric = await client.readResource({ uri: 'fish://rubric/current' });
    expect(textOf(rubric)).toContain('"version": 2');
    const watchlist = await client.readResource({ uri: 'fish://watchlist' });
    expect(textOf(watchlist)).toContain('Acme');
    const runs = await client.readResource({ uri: 'fish://runs/latest' });
    expect(textOf(runs)).toContain('"records"');
  });

  it('reads one run by the ID the triage returned', async () => {
    await client.callTool({ name: 'fetch_postings', arguments: {} });
    const triaged = await client.callTool({ name: 'triage_postings', arguments: {} });
    const runId = structured(triaged).runId as string;
    expect(runId).toBeTypeOf('string');
    const run = await client.readResource({ uri: `fish://runs/${runId}` });
    const parsed = JSON.parse(textOf(run)) as { runId: string; records: unknown[] };
    expect(parsed.runId).toBe(runId);
    expect(parsed.records.length).toBeGreaterThan(0);
    await expect(client.readResource({ uri: 'fish://runs/nope' })).rejects.toThrow();
  });

  it('asks for what the person does not want, under the heading the judge reads', async () => {
    const result = await client.getPrompt({ name: 'career-search-onboarding' });
    const first = result.messages[0];
    const text = first?.content.type === 'text' ? first.content.text : '';
    const heading = text.match(/"(## [^"]+)"/)?.[1];
    expect(dontWant(`${heading}\n- Frequent travel`)).toEqual(['Frequent travel']);
    const rubric = JSON.parse(textOf(await client.readResource({ uri: 'fish://rubric/current' })));
    expect(rubric.dontWantInstructions).toContain('do not want');
  });

  it('serves a prompt with its arguments rendered', async () => {
    const result = await client.getPrompt({
      name: 'review-new-arrivals',
      arguments: { count: '3' },
    });
    const first = result.messages[0];
    const text = first?.content.type === 'text' ? first.content.text : '';
    expect(text).toContain('top 3 rows');
  });
});
