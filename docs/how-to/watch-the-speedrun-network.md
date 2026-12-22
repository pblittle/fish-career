# How to watch the speedrun talent network

Rank the open roles at the companies in the a16z speedrun talent network
against your profile. The network is one board that lists every company on
it, so one watchlist entry covers them all.

## Prerequisites

- A `FISH_HOME` with a profile.
- A judge ([How to configure the judge](./configure-the-judge.md)).

## Steps

1. **Add the network.** Its provider and its only slug are both `speedrun`:

   ```bash
   fish watchlist add speedrun speedrun speedrun
   ```

   Any link from the network works too: `fish watchlist add <role-url>`.

2. **Fetch every listed role.** The first fetch into a new home keeps the
   last 14 days; `--all` lifts that window, and `--company` keeps it to the
   network:

   ```bash
   fish fetch --company speedrun --all
   ```

   fish reads the listing, keeps the remote roles, and asks the network for
   the description of each role it keeps. Each posting is filed under the
   employer it names.

3. **Rank them.**

   ```bash
   fish triage
   ```

## Verification

`fish fetch` prints one line for the network with the roles listed, the
remote ones, and the new ones. Run it again and it reports 0 new.

## Troubleshooting

- **Most roles are not remote.** On 2026-12-22 the network listed 241 roles
  at 48 companies, and 50 were remote. fish keeps remote postings only, on
  every board.
- **A role you saw on the network is missing.** `fish recall <role-url>`
  says how far it got
  ([How to find out why fish missed a posting](./find-a-missed-posting.md)).
- **`fish watchlist probe <company>` does not find a company on the
  network.** A probe asks each provider for a board by that slug, and the
  network has one board, not one per company.

Related: [`fish watchlist`](../reference/cli.md#fish-watchlist),
[Privacy and data flow](../explanation/privacy-and-data-flow.md).
