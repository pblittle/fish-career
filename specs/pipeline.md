# The posting pipeline: fetch, triage, and the application core

Status: accepted

## Problem

Job postings originate on public, official, no-auth ATS feeds (Greenhouse,
Ashby, SmartRecruiters, Lever) that any client may poll. LinkedIn is a
middleman that hides compensation and can restrict the account; watching the
feeds directly yields a daily diff of exactly the companies worth watching,
with the comp data included. A talent network that publishes its companies'
open roles through a public, no-auth API (the a16z speedrun talent network)
is read the same way.

The scarce resource is the operator's attention. The pipeline's job is to
convert an unbounded stream of postings into a small ranked table with the
reasons attached, and to prove measurably that the ranking tracks the
operator's own judgment rather than a model's taste.

Two surfaces over one workflow drift apart unless they share the decisions:
a server whose handlers read directories and orchestrate scoring, beside a
CLI that reimplements slices of the same logic, scores differently depending
on how it was asked. A storage filename in the contract makes the layout
impossible to change, and a workflow that needs a filesystem, a clock, or the
network can only be tested in pieces. The core, the ports, and the runtime
boundary below are the answer.

## Contract

### fetch: watchlist to postings cache

- Four public ATS APIs and one talent network's listing, one flat posting
  shape: `TITLE`, `COMPANY`,
  `LOCATION`, `COMPENSATION`, `URL`, `PUBLISHED`, plus the full body.
  `COMPENSATION` is the provider's structured field; when that is empty, the
  adapter lifts the first salary range the body states, verbatim, and
  otherwise writes `not stated`. A lone figure is never lifted. `URL` is the
  page a person opens, never the API's JSON: a SmartRecruiters list entry
  carries only its API link, so its `URL` is built from the company and the
  posting id. A board that sorts its postings by kind of work, today only the
  speedrun network, adds a `CATEGORY` line, which the judge reads with the
  rest.
- The speedrun talent network is one board that lists many employers.
  `COMPANY` is the employer each role names, not the watchlist entry, and the
  poll's summary counts the network as one board.
  The slug is how much of the board to read, in the listing's own filters: a
  scope (`speedrun`, `portfolio`, or `everywhere`), then optionally one or
  more job categories, as in `portfolio/engineering`. The two wider scopes
  are asked for remote roles only. Every slug is the same board, so one is
  watched at a time.
- The network's listing answers some mistakes as if they were results, so the
  adapter refuses them. On 2026-12-22 an unknown scope returned the whole
  a16z portfolio, 18,662 roles: any other scope is refused before the
  request, and so is a page that answers for another one. On 2026-12-26 an
  unknown category returned no roles, so a category the listing does not name
  is refused; and a list of 340 pages ended at page 200 as if it were
  complete, so one longer than 200 pages is refused with advice to name a
  category. A page that promises another and names none is refused too.
- A speedrun role's key is its whole id and leaves the scope and category
  out, so a role is one posting whichever list it came from, and its text is
  read once. Its page URL ends in the first eight digits of that id, which is
  what recall matches. A role outside the list watched reads as not listed,
  hybrid and on-site ones included in the wider scopes. The listing carries no
  description, so a role's text comes from its own endpoint after admission,
  one request for each role fish keeps. `COMPENSATION` is the listing's
  posted range, with its period when one is stated; nothing is lifted from
  the body. The requests carry the scope, the category, a role's id, and the
  client name `fish-career`, which the network asks integrations to send and
  which is the same for every install. The listing then stamps tracking
  parameters on each role URL, and the adapter removes them, so a posting
  keeps the plain URL.
- A board's strings are untrusted. Control characters, terminal escape
  sequences and bidirectional overrides among them, are removed where a board's
  answer is parsed and where a cached file is read; newlines and tabs stay. A
  header field is one line, whatever the board sent, and is read only from
  above the first blank line, so neither a title nor the body can write
  another field.
- The watchlist changes in one step, read to write, so overlapping adds and
  removes in one fish process each take effect; two processes writing at the
  same moment can still lose one. A `watchlist.json` that does not parse, or holds no
  valid entry, refuses with `WATCHLIST_UNREADABLE`; it is never an empty
  watchlist.
- Remote postings only. Every observed remote posting is marked seen, written
  or not, unless its title is on the skip list; later polls deliver arrivals
  only. The seen index is guarded like the verdict store: a corrupt
  `state/seen.json` refuses the poll and recall with `SEEN_UNREADABLE`
  instead of silently resetting — an unnoticed reset would re-arrive every
  posting and lose the record of why anything was dropped. A recency window
  applies on the first poll (or an explicit `--days`).
  An explicit window (`--days N`, or `--all` for none) also reconsiders every
  posting a poll observed and never wrote, except one too thin to score: those
  dropped out of window, and those with no recorded reason. Each keeps
  its first-observation time.
- Remote is the provider's stated workplace type where it has one (Ashby and
  Lever `workplaceType`, SmartRecruiters `location.remote` and
  `location.hybrid`, speedrun `workplace_type`). Without one, a Greenhouse or
  Lever posting falls back to its location text, where "Remote" or
  "Distributed" (Cloudflare's term for anywhere in the country of employment)
  counts as remote, an Ashby posting to its `isRemote` flag, and a speedrun
  role to its `remote` flag. Every adapter returns every posting with its
  workplace; fetch keeps the remote ones, so a hybrid or on-site posting is
  counted as a not-remote drop on every board. `PUBLISHED` is first
  publication (Greenhouse `first_published`), not the last edit, so the
  recency window measures when a posting went up.
- Titles the operator never wants fetched are phrases in
  `$FISH_HOME/skip-titles.txt`, one per line, with `#` comments. A phrase
  matches when its words appear in the title side by side and in order, whole
  words in any case (`offTargetPhrase` in `src/domain/skip-titles.ts`). After
  the remote check and before admission, fetch sets aside an unseen posting
  whose title matches: it costs no detail fetch, counts as an off-target drop,
  and is never marked seen, so deleting the phrase lets the next poll admit
  it. A posting already in the cache stays there; triage and the calibration
  draw set it aside too, and so does the arrivals list unless it was already
  graded. Triage names the titles it set aside. A missing file skips nothing; a
  file that cannot be read fails whatever reads it.
- A body too thin to score is resolved through the provider's detail
  endpoint, or dropped as thin text if it stays thin; the split drop reasons
  are in [`specs/quality.md`](./quality.md). A detail read that fails costs
  that one posting for this poll: it is reported as a failure and left
  unmarked, so the next poll asks for it again.

### triage: postings to ranked rows

- By default triage scores the cached postings not yet scored under the
  current profile and rubric (`--rescore`: all of them), setting aside any
  whose title is on the skip list, counted as off target. A posting named by
  ID is scored whatever its title.
- One judge call per posting: six Score dimensions, one Noul hard-blocker,
  and one Noul for each item of the profile's "Don't want" list. Weights,
  criteria, and the blocker and "Don't want" instructions are data in
  `src/domain/rubric.ts`, versioned by `RUBRIC_VERSION`, where they can be
  argued with.
- The "Don't want" list is what the operator does not want to do, whether or
  not they can. `dontWant()` reads it from the list items under a heading that
  says "don't want" or "do not want", up to the next heading. Each item is
  its own question, so a yes names the item. A profile without the list is
  asked what it was before the list existed, and its hash is the same.
- Judge calls retry with backoff on 429, 5xx, and dropped connections; a 4xx
  throws at once. Every call writes a trace: latency, token usage, raw
  answers, the "Don't want" items as asked, profile hash, rubric version.
- Every row a whole-cache run scores checkpoints to the ledger immediately; a
  crash loses at most the row in flight. A run over named postings is a spot
  check: it scores and traces but leaves the ledger alone, so it neither
  settles nor refreshes those entries. So does a score from the stand-in judge,
  which is not a judgment: switching the real judge on scores everything the
  stand-in answered. A mark a stand-in run left before this rule stays until
  a rescore or a profile change; naming the posting gives it a real answer and
  leaves the mark.
- A triage or an evaluation stops before its next judge call when its caller has
  gone, such as an MCP request that was cancelled or timed out. The rows a
  triage already scored stay in the ledger, so the next run asks only about the
  rest. A calibration runs to the end, at most 30 calls: nothing marks its
  progress, so a stopped one would be paid for again in full.
- A run in which every posting failed throws `JUDGE_FAILED` with the first
  failures in the message.
- Ranking: a blocker at 0.5 or above demotes a row below every clean row,
  regardless of composite, and so does a "Don't want" item at 0.75 or above.
  The table names each such item. Neither changes the composite.
  Titles that differ only in a trailing `(office)` collapse to one row that
  names the other offices and their posting IDs. The words in the brackets must
  be "Remote" or part of that posting's own location, so "Engineer (Backend)"
  and "Engineer (Frontend)" stay two rows, and so do two postings
  with the same bare title or the same office: hiding a distinct posting is worse than showing a duplicate.
- Each row carries the posting's location, pay, link, and publication date, so
  a reader can act on it without a second lookup.
- The ledger records score plus provenance (profile hash, rubric version). A
  profile or rubric change re-scores stale entries on the next run; the
  operator never babysits invalidation.
- A run with nothing to score throws `NOTHING_TO_SCORE`. Its message says
  whether the cache is empty, every posting is already scored under the current
  profile and rubric, or every title is on the skip list, because each calls for
  a different next step.

### saved ranking: the last judgment, read back

- `savedRanking()` rebuilds the ranked, collapsed rows from the answers in
  `state/traces.jsonl`. It asks no judge, needs no key, and writes nothing.
- Each cached posting uses its newest answer from the current rubric version,
  whichever run asked for it, and one made under the profile in use outranks a
  newer one made under another: a profile tried and taken back does not leave
  its scores in the table. A failed call, another rubric's answer, and the
  stand-in judge's answer (`fake-judge`) are passed over, so none of them
  replaces a real one.
- `stale` marks a row whose answer was made under another profile. The row
  stays, because an old score still orders the list; a reader says it is old.
- A row names its "Don't want" items as they were when it was judged, not as
  the profile lists them now. An answer from before the list was asked about
  has no `dontWant`: not asked is not a no.
- `foldedIds` names the postings a row stands for besides its own, so a grade
  on any of them can be found. A triage row carries it only when it folded
  something.
- `unanswered` counts the cached postings with no answer to build a row from,
  and `offTarget` those set aside by the skip list, as in triage. `due` counts
  the postings a plain triage would score, from the ledger as triage counts
  them, so a price quoted before a run is the price of the run.
- No profile refuses with `NO_PROFILE`. A trace file that exists and cannot be
  read, or that holds no readable record, refuses with `TRACES_UNREADABLE`
  rather than reading as an empty ranking. A broken line beside good ones is
  skipped, because a run cut off mid-write leaves one.
- `fish triage --saved` prints it, so a run that was interrupted, or that
  scored only what was new, never hides the rest of the table behind a paid
  rescore. With no real judge's answer it says so instead of printing an empty
  table.

### evaluate and calibrate: the measurements

- A profile write replaces the whole text and keeps the previous one as
  `fish.md.bak`: a profile written in a chat has no other copy, and a grade or
  score names it only by hash. The write answers with the "Don't want" items it
  read and the number of saved scores it made stale, because both decide what
  the next triage asks and costs.
- `evaluate`: pairwise preferences in `preferences.json`, each quoting the
  profile line it came from. The ranking must satisfy all of them. A pair with a
  posting that is not cached or did not score is counted apart and named, never
  as satisfied.
- A golden fixture of recorded judge answers runs the same eval in CI with no
  network and no key.
- `calibrate`: optional and stronger. Spearman agreement against a hand-ranked
  slice, for when an operator will rank one. The submitted ranking must be a
  permutation of the slice — every posting exactly once, nothing from outside
  it; anything else fails with `INVALID_RANKING` and the IDs that are wrong. A
  slice is drawn only when a profile and a judge are there to measure it.
- A calibration record keeps the whole human order, even for postings the judge
  failed on: the correlation leaves those out, and the next rescore can measure
  them. It also keeps the profile hash, rubric version, and model, so a rescore
  says what changed since. A rescore that scores nothing saves nothing.

### Layout: the application core, ports, and adapters

```text
src/domain        pure policy: posting, posting URLs, rubric, answers,
                  ranking, preferences, calibration, ledger, admission,
                  skip titles, verdicts, metrics, quality, random, errors
src/ports         interfaces: ats-provider, judge, posting-repository, ledger,
                  trace-sink, trace-reader, stores, clock
src/application   use cases over a dependencies object
src/adapters      ats (five boards), judge (jev, fake), filesystem (stores,
                  ledger, JSONL traces), fake (in-memory), trace (LangSmith,
                  multi-sink fan-out)
src/interfaces    mcp (server, tools, resources, prompts, schemas),
                  cli (commands)
src/bootstrap     createApplicationFromHome, createServerFromHome
```

### Use cases

- `fetchPostings({ companies?, days? })`
- `rankPostings({ postingIds?, rescore? })`, `savedRanking()`
- `evaluateRanking()`
- `startCalibration({ count?, seed? })`, `submitCalibration({ ranking })`,
  `rescoreCalibration()`
- `listArrivals()`, `recordVerdict({ postingId, label })`, `verdictSummary()`,
  `recallPostings({ urls })`
- `explainPosting({ postingId })`, `previewPosting({ postingId })`
- `probeCompany`, `addCompany`, `addCompanyFromUrl`, `removeCompany`,
  `listWatchlist`
- `getProfile`, `updateProfile`, `listPostings`, `readPosting`, `rubric()`

MCP handlers and CLI commands call these and render; neither reads a
directory, builds a judge prompt, or decides an order.

### Stable posting IDs

A posting's ID is its cache filename stem (`langchain-0a5dd30c-...`), not the
filename. Ledger entries, traces, calibrations, preferences, the MCP tools,
and the CLI all speak IDs. The filesystem adapter maps ID to file. A filename in a
ledger or preferences entry is normalized to its ID on read. On input, a `.txt` suffix is accepted and
stripped. On read, an ID is checked against the cache-ID alphabet
(`^-?[a-z0-9]+(?:-[a-z0-9]+)*$`) before any filesystem access; anything else is
a miss and cannot name a file outside the postings directory.

### Posting URLs

`parsePostingUrl` (`src/domain/posting-url.ts`) reads a pasted URL offline
and says what it names:

- A posting or a board on one of the five providers, in the forms their
  boards, embeds, and APIs use. A posting carries the key its adapter writes.
- Any page on the speedrun talent network names its one board. A listing's
  address names the scope and category it states, and any other page the
  network's default scope, `portfolio`. A role's page or API address names
  the role as well.
- A Greenhouse job on the employer's own site (`?gh_jid=`). Greenhouse job
  IDs are global, so it matches that job on any watched Greenhouse board, but
  the URL does not name the board.
- A system fish has no adapter for (Workday, iCIMS, and the rest of
  `OTHER_SYSTEMS`), a job search site (`AGGREGATORS`), or nothing it knows.

A slug keeps the spelling its URL gives it. Slugs compare URL-decoded, and
case-blind on every provider but Lever: on 2026-10-03 Lever answered
"Document not found" for `Vida` and listed 14 postings for `vida`, while
Ashby, Greenhouse, and SmartRecruiters answered either case alike.
`src/fixtures/posting-urls.json` holds real URLs with the parse each must
get, and the adapter tests parse every URL an adapter writes back to the key
it wrote, so the parser and the key formats cannot drift apart.

The watchlist takes a posting or board URL as well as a provider and slug,
and a name defaults to the slug. One name is one entry and one board is one
entry, so adding either again is a no-op that returns the entry already
watched.

### Boundaries validated at runtime

- Judge responses: a runtime schema requires an answer to every question that
  was asked: a probability in 0..1 for the hard blocker and each "Don't want"
  item, and for each dimension a score on that dimension's criteria ladder (0
  to the last rung) and a confidence in 0..1. A malformed answer fails that
  posting loudly rather than being clamped.
- Watchlist entries and preferences: invalid entries are dropped on read, not
  trusted; a file that does not parse is refused, not read as empty. The
  watchlist store never writes over a file that holds entries it dropped or
  could not parse; an add or remove refuses until the file is fixed.
- The ledger: a corrupt ledger refuses the whole-cache run with
  `LEDGER_UNREADABLE` before any judge call and is never overwritten. Triage
  by explicit posting ID neither reads nor marks the ledger, so it still works.

### Determinism

- Calibration draws use a seeded random source; the seed is recorded with the
  pending slice, and `--seed` redraws it while the cache holds the same
  postings.

### Errors

Use cases throw `ApplicationError` with a stable code from `ErrorCode` in
`src/domain/errors.ts`. Surfaces render the message; the MCP server returns
the code in its error envelope ([`specs/mcp-contract.md`](./mcp-contract.md)).
The codes, and which tool raises each:
[`docs/reference/mcp.md`](../docs/reference/mcp.md#error-codes).

### Surfaces

- The `fish` CLI is the blessed interface; every command is in
  [`docs/reference/cli.md`](../docs/reference/cli.md).
- Every command but `mcp`, which only starts the server, declares the words and
  flags it takes in
  `src/interfaces/cli/args.ts`. An unknown flag, a missing value, or a word left
  over is refused before anything runs, and `--help` anywhere only prints the
  usage: a mistyped command must not poll, score, or replace anything.
- `triage`, `evaluate`, and `calibrate` exit non-zero when no posting could be
  scored, and `fetch` when no board could be read; a partial run prints its
  failures and exits zero, because its rows are already persisted.
- `postings explain` returns what each number means by the nearest rubric step,
  the raw typed answers, and the cost for one posting;
  `--dry-run` prints the request without sending it. `calibrate reuse` prints
  the pending slice as it was drawn.
- The MCP server (`fish-career` over stdio) and the CLI are thin surfaces over
  one application core; a score means the same thing however it was asked for.

### Trace record

Every judge call writes one record with:

- `at` (ISO timestamp), `runId`, `postingId`, `postingHash`
- `status`, `latencyMs`, `attempts` (retry count)
- `inputTokens`, `outputTokens`, `model`
- `profileHash`, `rubric`, `version` (application version)
- `answers` on success or `error` on failure

For the TypeSafe judge, `model` is the versioned ID the response names. The
request asks for the `jev-latest` alias, which TypeSafe can repoint, so the
alias alone would not say which version answered. A response that names no
model records the name the request asked for.

One `runId` is generated per scoring call (triage, evaluation, calibration,
explain), so every trace can be read back as a run. The run ID is returned by
`rankPostings` and surfaced by the `triage_postings` tool, and by `fish triage`
when a posting failed.

### Trace readers

`TraceReader` exposes `recent(limit)`, `byRun(runId)`, and `latestRun()`, so a
resource can read a run without knowing the storage format, and `read()`, the
whole file with `ok: false` when it cannot be read.

### Trace sinks

- The JSONL sink is always written; it is the local source of truth and the
  replay format.
- `FISH_TRACE=langsmith` with `LANGSMITH_API_KEY` (and optional
  `LANGSMITH_PROJECT`, default `fish-career`) fans the same records out to
  LangSmith's `/runs` ingestion endpoint with the model, attempts, tokens,
  application version, and run ID as metadata.
- A telemetry sink never fails a scoring run: LangSmith write errors are
  reported through an `onError` callback and swallowed, while the JSONL write
  is allowed to fail loudly.

### Trace resources

`fish://runs/latest` returns the most recent run (`{ runId, records }`) and
`fish://runs/{runId}` returns one run by ID; an unknown run is a
protocol-level not-found. `fish://ranking/latest` returns the saved ranking,
each row with `demoted` beside `stale`, so an agent asked about "the ranking"
reads the whole table rather than whichever run came last.

## Non-goals

- No scraping LinkedIn, no auto-applying, no multi-candidate profiles.
- No MCP App UI; the ranked table is text.
- No LLM-authored prose in the ranking path. Typed answers only.
- No OpenTelemetry adapter; the trace port is where one would attach.
- No sampling or redaction of trace answers; a deployment that needs either
  should wrap the sink.
- No remote trace storage as the source of truth.
- No hosted or multi-user concerns.

## Acceptance

- `npm --prefix fish-career test` green, including the golden eval slice, a
  complete-workflow test over in-memory ports with `fetch` stubbed to throw,
  and the trace tests below.
- `fish evaluate` reports every revealed preference satisfied.
- Every scored row is reproducible from `state/traces.jsonl`.
- The I/O boundary, scoped to shipped source. No non-test file under
  `src/domain` or `src/application` imports an I/O builtin (`node:fs`,
  `node:child_process`, `node:net`, `node:http`, `node:http2`, `node:https`,
  `node:tls`, `node:dns`, `node:dgram`, `node:worker_threads`,
  `node:module`) or calls `fetch`; no non-test file under `src/interfaces`
  calls `fetch`; no non-test file under `src/interfaces/mcp` imports one of
  those builtins; under `src/`, `fetch` appears only in non-test files under
  `src/adapters`. `src/interfaces/cli` is the process edge, and a non-test
  file there may import `node:fs` for a user-named file and bundled package
  data; personal state still travels only through ports.
  `fish-career/scripts/check-boundaries.mjs` enforces this over `.ts`, `.mts`,
  and `.cts` files, and `npm --prefix fish-career run health` runs it.
- Test files are out of scope of that rule and may import those builtins
  freely: they are excluded from the build (`tsconfig.build.json`) and from
  the package (`files`), and the invariant is about the runtime boundary. The
  dependency allowlist in the same check still covers every file, tests
  included.
- Trace acceptance: `score-postings` tests assert one run ID across a run's
  traces and the presence of `postingHash`, `attempts`, `version`, and the
  model; reader tests cover `read`, `recent`, `byRun`, `latestRun`, malformed
  lines, an empty file, and an unreadable one; sink tests assert the LangSmith request shape and that a
  network failure or non-2xx is reported and swallowed; the protocol test
  reads `fish://runs/{runId}` from the run ID the triage returned and rejects
  an unknown run.
