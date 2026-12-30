# Command line

Every `fish` command, with its flags, defaults, and exit codes. Each command
calls the same application use case as the matching MCP tool
([MCP surface](./mcp.md)), so a score means the same thing on both.

The package installs two names for one entry point, `fish` and
`fish-career`. From a source checkout without a global install, run
`node fish-career/dist/index.js` in place of `fish`. Every command reads
`FISH_HOME` ([configuration](./configuration.md)).

Flags go anywhere after the command, as `--flag value` or `--flag=value`; a
negative number needs the `=` form, and an old posting ID that starts with `-`
goes last, after `--`. An unknown flag, a flag without its value,
or a word the command does not take is refused, and nothing runs. `--help` or
`-h` anywhere prints the usage and runs nothing.

## Exit codes

| Code | When |
|---|---|
| 0 | The command ran, including a partial `triage` or `fetch` whose failures are printed, and `NOTHING_TO_SCORE` |
| 1 | A usage error, an unknown command (usage goes to stderr), any other refusal, a `triage`, `evaluate`, or `calibrate` in which every posting failed to score, or a `fetch` that could read no board |

A refusal prints its message to stderr, with the command that gets past it
where there is one. The stable codes behind the messages
are in [the MCP error table](./mcp.md#error-codes).

## Server and help

```bash
fish            # start the MCP server over stdio
fish mcp        # the same; anything after it is ignored
fish --help     # or -h, or help: print usage
fish --version  # or -v: print the package version
```

Started by hand in a terminal, the server says on stderr that it is waiting for
a host.

## `fish fetch`

```bash
fish fetch [--company X]... [--days N | --all]
```

Polls every watched board, keeps remote postings, writes the ones never seen,
and prints one line per board it read, each arrival with its pay and posting ID, and
the drops by reason (not remote, off target, too thin to score, out of window).

| Flag | Effect |
|---|---|
| `--company X` | Poll only watched companies whose name contains `X`, case-insensitive; repeatable. No match is a refusal |
| `--days N` | Write only postings published in the last `N` days (positive number), and reconsider postings earlier polls dropped for their date |
| `--all` | No window, and the same reconsideration |

With neither window flag, the first poll uses 14 days and later polls none.
A posting dropped as too thin to score is never reconsidered.

## `fish triage`

```bash
fish triage [--rescore] [postingId...]
fish triage --saved
```

Scores postings with the judge and prints the ranked table, then what the run
skipped, asked again, set aside, or failed on. How many it is scoring goes to
stderr first. After a failure it names the run, whose calls are in
`state/traces.jsonl`.
With no IDs it scores the cached postings not yet scored under the current
profile and rubric, setting aside titles on the skip list. Named IDs are
scored whatever their title, and the ledger is neither read nor written. The
stand-in judge's scores are for practice and never settle a posting.
`--rescore` scores every cached posting again, except titles on the skip list.
`--saved` prints the whole ranking from the answers already on disk, asks the
judge nothing, and says which rows an earlier profile scored and how many
postings have no answer yet. Answers from the stand-in judge are not in it. A `?` marks a dimension the
judge answered below 0.5 confidence; a blocker at 0.5 or above sorts the row
below every clean row and prints `<- likely blocker`. Anything on the
profile's "Don't want" list the job likely includes, at 0.75 or above, sorts
it down too and prints `<- includes something you don't want`; a note under the
table names it. The posting ID in brackets is what `postings read` and
`arrivals grade` take.

## `fish arrivals`

```bash
fish arrivals                          # list ungraded postings: pay, date, ID
fish arrivals grade <postingId> <0|1|2|3>
fish arrivals summary
```

A grade is the operator's verdict: 3 act on it now, 2 worth a look, 1 a miss,
0 should not surface. Any other token is refused before anything is written,
and so is a grade made before there is a profile, since a grade records the
profile it was made under.
A second grade replaces the first. An ungraded posting whose title is on the
skip list is left out. `summary` prints coverage (graded over the rest of the
cache) and precision@arrival (the share of graded postings at 2 or above)
with a Wilson 95% interval, or `no read` with the count below 45 graded. No
score is shown here, so the list does not suggest the grade.

## `fish recall`

```bash
fish recall <url...>
```

For each URL of a posting found elsewhere, prints the furthest stage it
reached in fish (written, dropped, not fetched, off target, not remote, not
listed, unreadable, not watched, board URL, other system, job site, unknown),
then the stages counted. A written posting shows its match, marked when an
earlier profile or rubric made it, and says when its file is gone. A posting
dropped for its date names the `fish fetch --company X --days N` that
reconsiders it, and first any phrase in `skip-titles.txt` that would keep it
out. Only a posting fish never
saw costs a read, at most one per watched board per run.

## `fish evaluate`

```bash
fish evaluate
```

Scores the postings named in `preferences.json` and prints how many pairs the
ranking satisfies, quoting the source line of each violation and naming the
postings of any pair it could not judge.

## `fish quality`

```bash
fish quality [--k N] [--json]
```

Prints ranking quality against the bundled labeled dataset and its recorded
judge run: pairwise accuracy, Kendall tau, Spearman, precision@k, nDCG@k,
blocker ordering, the ranked table, and weight sensitivity. Offline, no key,
no state. `--k` is an integer from 1 to 50, default 5. `--json` prints the
report as JSON.

## `fish calibrate`

```bash
fish calibrate start [--count N] [--seed N]
fish calibrate submit <number or postingId...>
fish calibrate reuse
fish calibrate rescore
```

| Command | Effect |
|---|---|
| `start` | Draws a slice (`--count` 2 to 30, default 10) with a recorded seed (`--seed` any integer) and prints it numbered, with each posting's location, pay, and link. Needs a profile and a judge |
| `submit` | Takes every posting in your order, best first, by its number in the slice or its ID; saves your order; scores the slice; prints Spearman rho and the biggest disagreements |
| `reuse` | Prints the pending slice again, exactly as it was drawn |
| `rescore` | Re-scores the latest calibration under the current rubric and prints the previous and new rho, and what changed between them |

## `fish watchlist`

```bash
fish watchlist list                       # the default
fish watchlist probe <slug>
fish watchlist add <url> [name]
fish watchlist add <name> <provider> <slug>
fish watchlist remove <name>
```

`probe` prints each board's posting count and three titles, and why every other
provider had nothing. `add` reads a URL, then the name to give it; or a name,
a provider, and a slug. A name of several words needs no quotes. Providers are `ashby`,
`greenhouse`, `lever`, `smartrecruiters`, and `speedrun`. Adding a name or
board already watched prints that it is already there. `remove` matches the
name case-insensitively and keeps the cached postings.

`speedrun` is the a16z speedrun talent network: one board that lists the open
roles at every company on it, so each posting is filed under the employer it
names. Its slug is the list to read, a scope and optionally a job category:

| Slug | Roles listed |
|---|---|
| `speedrun` | Companies in the speedrun program, remote or not |
| `portfolio` | Remote roles across the a16z portfolio, and some at other companies the network adds |
| `everywhere/<category>` | Remote roles at every company on the network; without a category the list is too long to read |
| `<scope>/<category>` | One category, as in `portfolio/engineering`; separate several with commas |

Only one of these can be watched at a time.
[Watch the speedrun talent network](../how-to/watch-the-speedrun-network.md)
walks through it.

## `fish profile`

```bash
fish profile get         # the default
fish profile set <path>  # replace the profile with the file at <path>
```

`set` keeps the profile it replaces as `fish.md.bak`, lists the "Don't want"
items the judge will be asked about, and says how many saved scores the change
made stale.

## `fish postings`

```bash
fish postings list                         # the default: ID, company, title
fish postings read <postingId>
fish postings explain <postingId> [--dry-run]
```

`explain` spends one judge call and prints the row, what each number means by
the nearest step of the rubric, the link, the raw typed answers, and the token
and latency cost. `--dry-run` prints the request it would send
(the state text, the model, the questions) and sends nothing. A `.txt` or
`.md` suffix on an ID is stripped.
