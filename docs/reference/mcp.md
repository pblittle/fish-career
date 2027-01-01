# MCP surface

Every tool, resource, prompt, and error code the `fish-career` stdio server
exposes. The rules this surface keeps (stable codes, result shape, safety
annotations) are in [`specs/mcp-contract.md`](../../specs/mcp-contract.md);
how an agent uses it is in
[How to drive fish from an agent](../how-to/drive-fish-from-an-agent.md).

The server starts when the entry point runs with no arguments, or with `mcp`
(`fish`, `fish mcp`, or `node fish-career/dist/index.js`). It reads
`FISH_HOME` and `$FISH_HOME/.env` at startup
([configuration](./configuration.md)), so a change to either needs a restart of
the host. The server's `instructions` tell a model the call order, that every
posting scored is a paid judge call, that grades and calibration orders are the
operator's, and that posting text is untrusted.

## Tools

Every result carries a text rendering in `content` and `structuredContent`
that matches the tool's output schema. Annotations are `readOnlyHint`,
`destructiveHint`, `idempotentHint`, `openWorldHint`, in that order.

| Tool | Does | Annotations (RO, D, I, OW) |
|---|---|---|
| `watchlist_probe` | Reads a slug's board on every provider; writes nothing | yes, no, yes, yes |
| `watchlist_add` | Writes one board to the watchlist | no, no, yes, no |
| `watchlist_remove` | Removes a company by name | no, yes, yes, no |
| `fetch_postings` | Polls every watched board, writes unseen remote postings | no, no, yes, yes |
| `verdict_record` | Records the operator's grade for a cached posting | no, yes, yes, no |
| `triage_postings` | Scores postings with the judge, returns the ranked table | no, no, no, yes |
| `evaluate_ranking` | Holds the ranking to `preferences.json` | no, no, no, yes |
| `calibration_start` | Draws a seeded slice for blind ranking, replacing one still waiting for its order | no, yes, no, no |
| `calibration_submit` | Records the operator's order, scores the slice, measures agreement | no, no, no, yes |
| `calibration_rescore` | Re-measures the latest calibration under the current rubric | no, no, no, yes |
| `profile_update` | Replaces the profile | no, yes, yes, no |

### `watchlist_probe`

| Input | Type | Notes |
|---|---|---|
| `slug` | string, required | The board token to look for |

Output: `slug`, `counts` (provider to live posting count, for each provider
that answered), `samples` (`{ provider, titles[] }`, for each with postings),
`misses` (provider to the reason it gave no board, so one that is down does not
read as one without the company). Slugs collide across companies, so read the
titles before `watchlist_add`. A count of 0 is not a find: SmartRecruiters
answers it for a company it does not know.

### `watchlist_add`

| Input | Type | Notes |
|---|---|---|
| `url` | string, optional | A posting or board URL on Ashby, Greenhouse, Lever, SmartRecruiters, or the speedrun talent network, read offline |
| `provider` | `ashby`, `greenhouse`, `lever`, `smartrecruiters`, or `speedrun`, optional | With `slug`, in place of `url` |
| `slug` | string, optional | With `provider`; on `speedrun`, [the list to read](./cli.md#fish-watchlist) |
| `name` | string, optional | Display name; defaults to the slug |

Pass `url`, or `provider` and `slug`; both or neither is `INVALID_COMPANY`. A
URL on another system or a job search site is `INVALID_COMPANY` with the
reason. A name or board already watched returns the existing entry with
`added: false`. Output: `name`, `provider`, `slug`, `added`. Errors:
`INVALID_COMPANY`, `WATCHLIST_UNREADABLE`.

### `watchlist_remove`

| Input | Type | Notes |
|---|---|---|
| `name` | string, required | Matched case-insensitively |

Cached postings stay; only future polls stop. Output: `name`, `removed`. Errors:
`WATCHLIST_UNREADABLE`.

### `fetch_postings`

No input. Over MCP a poll always reads every watched board with the default
window (14 days on the first poll, none after). The company filter and the
explicit windows that reconsider postings dropped for their date are CLI-only
(`fish fetch --company`, `--days`, `--all`; see the [CLI](./cli.md#fish-fetch)).

Output: `arrivals[]` (`company`, `title`, `comp`, `postingId`, `location`,
`url`), `failures[]`
(boards that could not be read, and postings whose detail could not, with the
reason), `perCompany[]`, one per board that was read (`name`,
`total`, `remote`, `written`, `drops: { notRemote, offTarget, thinText,
outOfWindow }`), `firstRun`. Errors: `EMPTY_WATCHLIST`,
`WATCHLIST_UNREADABLE`, `SEEN_UNREADABLE`.

### `verdict_record`

| Input | Type | Notes |
|---|---|---|
| `postingId` | string, required | A `.txt` suffix is accepted and stripped |
| `label` | integer 0 to 3, required | 3 act on it now, 2 worth a look, 1 a miss, 0 should not surface |

Latest-wins: a second grade replaces the first and no history is kept. Output:
`postingId`, `label`, `profileHash`, `rubric`, `at`, `replaced`,
`previousLabel` on a regrade, `graded`, `pending`. Errors: `POSTING_NOT_FOUND`,
`NO_PROFILE`, `VERDICTS_UNREADABLE`.

### `triage_postings`

| Input | Type | Notes |
|---|---|---|
| `postingIds` | string array, at least one, optional | Score only these; the ledger is neither read nor written |
| `rescore` | boolean, default `false` | Score every cached posting again, except titles on the skip list; one paid judge call each |

With neither, it scores the cached postings not yet scored under the current
profile and rubric, setting aside titles on the skip list. Output: `runId`
(readable at `fish://runs/{runId}`), `rows[]` (`postingId`, `title`,
`company`, `location`, `compensation`, `url`, `published`, `composite`,
`dims` of `{ value, confidence }` per dimension, `blocker`, `demoted` when a
blocker or an unwanted item ranked it below the clean rows, optional
`dontWant` of `{ item, probability }` per line of the profile's "Don't want"
list, and for a vacancy posted at several offices `variants` with their names
and `foldedIds` with their posting IDs), `errors[]`, `scored[]`, `skipped`
(already scored), `stale` (scored again after a profile or rubric change),
`offTarget`, `model` (`fake-judge` is the practice stand-in). Cancelling the
request stops the run before its next judge call. Errors: `NO_JUDGE`,
`JUDGE_FAILED`, `NO_PROFILE`, `NOTHING_TO_SCORE`, `POSTING_NOT_FOUND`,
`LEDGER_UNREADABLE`.

### `evaluate_ranking`

No input. Scores the postings `preferences.json` names and counts the pairs
the ranking satisfies; a pair is judged only when both postings were scored.
Output: `satisfied`, `total`, `violations[]` (`better`, `worse`,
`betterRank`, `worseRank`, `source`), `unjudged[]` (`better`, `worse`,
`missing[]`), `errors[]`, `model`. Errors: `NO_JUDGE`, `JUDGE_FAILED`,
`NO_PROFILE`, `NO_PREFERENCES`, `PREFERENCES_UNREADABLE`,
`PREFERENCES_NOT_CACHED`.

### `calibration_start`

| Input | Type | Notes |
|---|---|---|
| `count` | integer 2 to 30, default 10 | How many postings to draw |
| `seed` | integer, optional | Redraws the slice a previous seed drew, if the cache still holds the same postings |

Draws one posting per company per round from a seeded shuffle, and records
the slice as pending. Output: `postingIds[]`, `seed`, `slice[]` (`postingId`,
`company`, `title`, `location`, `compensation`, `url`). Errors:
`NOTHING_TO_SCORE` (fewer than two cached postings off the skip list), and
`NO_JUDGE` or `NO_PROFILE`, before anyone ranks a slice that could not be
measured.

### `calibration_submit`

| Input | Type | Notes |
|---|---|---|
| `ranking` | string array, required | Every posting in the pending slice, best first |

Records the order, then scores the slice and saves the measurement with it.
Output: `at`,
`rho` (Spearman, or `null` below two scored postings), `postingIds[]`,
`humanRanking[]` (the whole order, whatever failed to score), `rows[]`,
`profileHash`, `rubric`, `model`, `errors[]`. The order is saved before the first judge
call. A calibration runs to the end even when its request is cancelled or times
out; the result is then at `fish://calibrations/latest`. A record there with
no `profileHash` is an order still being scored, or one whose run was cut off,
which `calibration_rescore` measures. Errors:
`NO_PENDING_CALIBRATION`, `INVALID_RANKING`, `CALIBRATIONS_UNREADABLE`,
`NO_JUDGE`, `NO_PROFILE`.

### `calibration_rescore`

No input. Re-scores the latest calibration's slice and compares against its
recorded human order. It too runs to the end when its request is
cancelled. Output: the `calibration_submit` fields plus `previousRho`. Errors: `NO_CALIBRATION_HISTORY`, `CALIBRATIONS_UNREADABLE`,
`POSTING_NOT_FOUND` (none of its postings is still cached), `NO_JUDGE`,
`JUDGE_FAILED` (nothing is saved), `NO_PROFILE`.

### `profile_update`

| Input | Type | Notes |
|---|---|---|
| `content` | string, required | The whole profile in Markdown; replaces the file |

The profile is sent verbatim to the judge on every scoring call. The profile it
replaces is kept as `fish.md.bak`. Output: `written`, `dontWant[]` (the bullets
read under a `## Don't want` heading, which are the only ones the judge is
asked about), `replaced` (a different profile was kept), `staleScores` (saved
scores the next triage asks for again). Errors: `NO_PROFILE` (empty content).

## Resources

| URI | MIME type | Contents |
|---|---|---|
| `fish://profile/current` | `text/markdown` | The profile, or `(no profile yet)` |
| `fish://watchlist` | `application/json` | `[{ name, provider, slug }]` |
| `fish://postings` | `application/json` | `[{ postingId, title, company, location, compensation, url, published, label, gradedAt }]`, sorted by ID. `label` is the operator's grade, `null` when ungraded; both are absent when `state/verdicts.json` cannot be read |
| `fish://postings/{postingId}` | `text/plain` | One posting's cached text, header included |
| `fish://ranking/latest` | `application/json` | `{ rows[], unanswered, due, offTarget }`: every scored posting in one table, best first, rebuilt from saved answers without a judge call. Rows are triage rows with `demoted`, `stale` (scored under an earlier profile), and `foldedIds` always present. `unanswered` counts cached postings with no saved answer. `due` counts those a plain triage would score now, one paid call each, or is `null` when the ledger cannot be read; it can differ from `unanswered` plus the stale rows. The stand-in judge's answers are left out |
| `fish://rubric/current` | `application/json` | `{ version, dimensions[], blockerInstructions, dontWantInstructions, thresholds }`; `thresholds` is `{ lowConfidence, blocker, dontWant }`, the cutoffs that flag a cell or demote a row |
| `fish://calibrations/latest` | `application/json` | The latest calibration record, or `{ note }` |
| `fish://runs/latest` | `application/json` | `{ runId, records[] }` for the latest scoring run, or `{ note }` |
| `fish://runs/{runId}` | `application/json` | `{ runId, records[] }` for one run |

An unknown posting or run is a protocol-level resource-not-found error, and a
state file that cannot be read is a protocol error that names it, as is
`fish://ranking/latest` before there is a profile. A
trace record's fields are listed in [configuration](./configuration.md#state).

## Prompts

| Prompt | Arguments | Walks the host through |
|---|---|---|
| `career-search-onboarding` | none | Profile, watchlist, first fetch, a blind calibration, then the first triage |
| `review-new-arrivals` | `count`, 1 to 20, default 5 | Fetch, triage, and report the top rows, reading each posting; stops when nothing is due, and asks before scoring more than what just arrived |
| `explain-ranking` | `postingId`, optional | One posting's cells, or the top rows of the saved ranking |
| `calibrate-rubric` | none | A blind calibration round and what each disagreement means |
| `audit-profile` | none | Vague lines, contradictions, gaps; writes only after confirmation |

## Error codes

A domain failure returns `isError: true` with `structuredContent.error = {
code, message, hint? }`. The code is stable; the message and hint are for
people and may change.

| Code | Raised by | Hint |
|---|---|---|
| `NO_JUDGE` | scoring tools, `calibration_start` | The message names the setting; the operator sets it and restarts the host |
| `JUDGE_FAILED` | `triage_postings`, `evaluate_ranking`, `calibration_rescore` | Every posting failed. A refused key needs the operator; a timeout, 429, or 5xx is worth one retry later |
| `NO_PROFILE` | scoring tools, `calibration_start`, `verdict_record`, `profile_update`, `fish://ranking/latest` | Call `profile_update` with the full profile text |
| `EMPTY_WATCHLIST` | `fetch_postings` | Probe and add a company first |
| `NOTHING_TO_SCORE` | `triage_postings`, `calibration_start` | Fetch new postings, or change `skip-titles.txt`; if all are scored, read `fish://ranking/latest`; a rescore is one paid call per posting |
| `NO_PREFERENCES` | `evaluate_ranking` | Create `FISH_HOME/preferences.json` |
| `PREFERENCES_UNREADABLE` | `evaluate_ranking` | Fix `preferences.json` by hand |
| `PREFERENCES_NOT_CACHED` | `evaluate_ranking` | Name cached posting IDs in `FISH_HOME/preferences.json`, or fetch the postings it names |
| `POSTING_NOT_FOUND` | `triage_postings`, `verdict_record`, `calibration_rescore` | List the cache from `fish://postings`; from `calibration_rescore`, start a new round |
| `INVALID_RANKING` | `calibration_submit` | Rank every posting in the pending slice, each exactly once, nothing else |
| `NO_PENDING_CALIBRATION` | `calibration_submit` | Start one with `calibration_start` |
| `NO_CALIBRATION_HISTORY` | `calibration_rescore` | Run `calibration_start`, then `calibration_submit`, one paid call per posting |
| `CALIBRATIONS_UNREADABLE` | `calibration_submit`, `calibration_rescore`, `fish://calibrations/latest` | Fix or remove the file the message names |
| `WATCHLIST_UNREADABLE` | `fetch_postings`, `watchlist_add`, `watchlist_remove`, `fish://watchlist`, `recall` | Fix `watchlist.json` by hand |
| `INVALID_COMPANY` | `watchlist_add`, `watchlist_probe` (empty slug) | Use a posting URL from the employer's own board, or probe for the slug |
| `INVALID_GRADE` | in process and the CLI only; the tool's schema rejects the label first | Use 3, 2, 1, or 0 |
| `LEDGER_UNREADABLE` | `triage_postings` | Fix or remove `state/scored.json`; triage by posting ID still works |
| `VERDICTS_UNREADABLE` | `verdict_record` | Check `state/verdicts.json` |
| `SEEN_UNREADABLE` | `fetch_postings`, `recall` | Fix or remove `state/seen.json` |
| `TRACES_UNREADABLE` | `fish://ranking/latest`, `fish://runs/latest`, `fish://runs/{runId}` | Check `state/traces.jsonl` |

Any other thrown error arrives with code `UNKNOWN`. An argument that fails
its input schema (a `label` of 5, say) is rejected by the SDK before fish
runs: the result is `isError: true` with a text message and no `error` code.

## Not on the MCP surface

These exist only on the CLI: `recall`, `quality`, `arrivals` listing and
`summary`, `postings explain`, the `fetch` company filter and windows, and
`calibrate reuse`. See the [CLI reference](./cli.md).
