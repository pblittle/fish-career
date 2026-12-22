# 0002: Decisions are made with a remote interface in mind

Status: accepted · 2026-12-22

## Context

fish.career ships as a stdio MCP server and a CLI
([ADR 0001](./0001-product-boundary.md)). A stdio server is reachable only
from a host that launches a local process: Claude Desktop, Claude Code,
Cursor, opencode. As of December 2026, Claude runs a local server only in
Claude Desktop and Claude Code,
[not on web or mobile](https://support.claude.com/en/articles/11725091-when-to-use-desktop-and-web-connectors),
and ChatGPT
[connects to remote MCP servers](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors)
at a public HTTPS address. A person who works in one of those cannot use
fish.

A remote interface is not being built now. ADR 0001 names a hosted application
as a split trigger and puts product quality first. But a decision made for one
local operator can rule a remote interface out without anyone choosing that:
an operation that only works from a home folder, a preference written into
the rubric, a credential read from the process. Each is cheap to avoid when
the decision is made and expensive to undo later.

The core is most of the way there already. No shipped file under `src/domain`
or `src/application` imports an I/O builtin or calls `fetch`, and
`check-boundaries` holds that line. No file under `src/domain`,
`src/application`, or `src/ports` reads `process.env`. `scorePostings` takes
the profile text and the posting records as arguments, and `stateFor(profile,
posting)` builds the judge's input from two strings.

## Decision

1. **The released product stays local-first.** This ADR builds no transport,
   no accounts, and no hosting. ADR 0001 and its split triggers stand.

2. **Every architecture decision is made so that a remote interface can be
   added as one more interface over the same core,** with adapters swapped and
   the core unchanged. Four rules follow.

   - **A match is an operation over values.** Profile text, posting text, and
     the rubric go in; typed answers come out. Stores are how a local
     interface finds those values. They are not part of the operation.
   - **Nothing personal lives in the rubric.** What a candidate offers, wants,
     or rules out is read from their profile. A criterion is stated relative
     to the candidate, never as one person's preference.
   - **The core is handed its state, its credentials, and its clock through
     ports.** It never reads the home folder, the environment, or the process.
   - **Profile text is untrusted input.** Behind a remote interface someone
     else wrote it. It gets the treatment posting text already gets: data,
     never instruction, with the typed answer schema as the structural
     defense.

3. **A change that breaks one of the four rules needs its own ADR.** A change
   that makes a remote interface cheaper is welcome. A change that builds one
   is out of scope until a split trigger in ADR 0001 fires.

## Consequences

- `AGENTS.md` still describes a single-operator tool, and now names the one
  exception to "the simplest thing that is correct today": the simple thing
  is not one that rules a remote interface out.
- Three gaps exist today, and closing each is a change of its own:
  - `explainPosting` and `previewPosting` read the profile and the posting
    through stores, and no MCP tool accepts the two texts. Only
    `scorePostings` works over values.
  - A posting ID is derived from a file name, in `src/domain/posting.ts`.
  - Nothing enforces the environment rule. `check-boundaries` covers imports
    and `fetch`, not `process.env`.
- The privacy claim does not change: profile text leaves the machine only to
  reach the judge
  ([privacy and data flow](../explanation/privacy-and-data-flow.md)).

## Reversal criteria

Revisit this ADR if a remote interface is ruled out for good, because the
four rules are then cost with no buyer. Revisit it when a split trigger in
ADR 0001 fires, because it then becomes the input to that extraction.
