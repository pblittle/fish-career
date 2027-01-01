# Configuration and state

Everything fish reads and writes lives under one directory, `FISH_HOME`, and
a few environment variables choose the judge and the trace mirror. The
package itself holds no state. What leaves the machine, and why, is in
[Privacy and data flow](../explanation/privacy-and-data-flow.md).

## `FISH_HOME`

Set `FISH_HOME` to choose the directory. Unset, it is `~/.config/fish`,
which is also the config directory of the fish shell; point `FISH_HOME`
elsewhere if you use that shell. An empty value counts as unset. fish creates `postings/` and `state/` on
first run with your default file permissions, and creates nothing else
until a command writes it.

| Path | Written by | Format |
|---|---|---|
| `fish.md` | `profile set`, `profile_update` | Markdown, sent verbatim to the judge, which is also asked about each item under a `## Don't want` heading |
| `fish.md.bak` | `profile set`, `profile_update` | The profile the last change replaced |
| `watchlist.json` | `watchlist add` and `remove` | `{ "companies": [{ "name", "provider", "slug" }] }` |
| `preferences.json` | you | `{ "preferences": [{ "better", "worse", "source" }] }`, posting IDs and the profile line each pair comes from |
| `skip-titles.txt` | you | One title phrase per line; `#` starts a comment |
| `.env` | you | Environment variables, read at startup |
| `postings/<postingId>.txt` | `fetch` | A posting: header lines, a blank line, the body |
| `state/seen.json` | `fetch` | Every remote posting a poll observed |
| `state/scored.json` | `triage` | The ledger: one score per posting with its provenance |
| `state/traces.jsonl` | every judge call | One JSON record per line |
| `state/verdicts.json` | `arrivals grade`, `verdict_record` | One verdict per posting |
| `state/calibration-pending.json` | `calibrate start` | The slice awaiting your order |
| `state/calibrations/<time>.json` | `calibrate submit` and `rescore` | One calibration record each |

### Hand-edited files

- **`watchlist.json`**: an entry without a non-empty `name`, a `provider`,
  and a `slug` is skipped on read, with a line on stderr, so a poll still runs
  over the valid ones. While any entry is malformed, `add` and `remove` refuse
  to write over it. A file that does not parse, or holds no valid entry, is
  refused by everything that reads it, never taken for an empty watchlist.
- **`preferences.json`**: an entry missing `better`, `worse`, or `source` is
  skipped. A `.txt` suffix on an ID is stripped. A file that does not parse is
  refused, never taken for a missing one.
- **`skip-titles.txt`**: a phrase matches a title when its words appear side
  by side and in order, whole words, in any case. `designer` matches
  "Product Designer II" and not "Director, Product Design". A missing file
  skips nothing; a file that cannot be read fails whatever reads it, before
  anything is written.

### Postings

A posting ID is the cache file's stem: lowercase letters, digits, and single
hyphens (`^-?[a-z0-9]+(?:-[a-z0-9]+)*$`), built from the company name and the
provider's posting key, or from the key alone when the name has no Latin letter
or digit. Anything else is refused before it reaches the
filesystem, and a file named any other way is not listed. Control characters
are dropped on the way in and again on every read, except newlines and tabs.
The file starts with this header, one line per field, up to the first blank
line:

```text
TITLE: <title>
COMPANY: <company>
LOCATION: <location>
COMPENSATION: <the provider's structured range, the first range the body states, or "not stated">
CATEGORY: <the kind of work, only from a board that sorts its postings by one>
URL: <the page a person opens>
PUBLISHED: <first publication time>

<body>
```

### State

- **`seen.json`** keys a posting by the board's own key:
  `ashby:<slug>:<id>`, `gh:<slug>:<id>`, `lever:<slug>:<id>`,
  `sr:<slug>:<id>`, or `speedrun:speedrun:<id>`. A
  written posting records `title`, `date`, `file`, and `observedAt` (first
  observation). One a poll saw and did not write records `observed: true`
  and `dropped`, either `thin-text` or `out-of-window`.
- **`scored.json`** maps a posting ID to `{ score, profileHash, rubric, at }`.
  The profile hash covers the profile text and the rubric itself, so editing
  either makes the entry stale and the next triage scores it again. A ledger
  that does not parse is never overwritten.
- **`traces.jsonl`** records `at`, `runId`, `postingId`, `postingHash`,
  `status`, `latencyMs`, `attempts`, `inputTokens`, `outputTokens`, `model`,
  `profileHash`, `rubric`, `version`, and `answers` with `dontWant` (the
  profile's "Don't want" items as asked), or `error`. One `runId` joins the
  calls of one scoring run. `model` is the version that answered when the
  judge's response names one, otherwise the name the request asked for. This
  file is the source of truth for every score.
- **`calibrations/`** keeps one file per submitted order and one per rescore:
  the slice, your whole order, and, once measured, the judge's rows, `rho`, and
  the `profileHash`, `rubric`, and `model` behind them. A file with no rows is
  an order not measured yet, which `fish calibrate rescore` measures. A damaged
  newest file, or a damaged pending slice, is named and refused rather than
  skipped.
- **`verdicts.json`** maps a posting ID to `{ postingId, label, profileHash,
  rubric, at }`. A verdict never goes stale. A file that does not parse
  refuses every new verdict rather than being overwritten.

## Environment variables

Set these in the environment or in `$FISH_HOME/.env`, which is read once at
startup. `FISH_HOME` itself has to be in the environment: it says where the
`.env` is.

| Variable | Effect |
|---|---|
| `FISH_HOME` | The state directory (above) |
| `TYPESAFE_API_KEY` | The judge key. Empty, the `.env.example` placeholder, or an unresolved reference such as `op://...` counts as no key |
| `FISH_JUDGE` | `fake` uses the deterministic stand-in judge and ignores the key |
| `FISH_TRACE` | `langsmith` mirrors every judge call to LangSmith, when `LANGSMITH_API_KEY` is set |
| `LANGSMITH_API_KEY` | The LangSmith key for the mirror |
| `LANGSMITH_PROJECT` | The LangSmith project; default `fish-career` |

With neither a usable key nor `FISH_JUDGE=fake`, every command that scores
refuses with `NO_JUDGE`; fetching, grading, and reading still work. The
judge is TypeSafe's Jev at `api.typesafe.ai`, asked for by its `jev-latest`
alias, with a 30-second timeout and up to three attempts on a 429, a 5xx,
or a dropped connection.
Setting up each: [How to configure the judge](../how-to/configure-the-judge.md).
