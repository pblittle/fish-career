# How to watch the speedrun talent network

Rank the open roles at the companies in the a16z speedrun talent network
against your profile. The network is one board that lists every company on
it, so one watchlist entry covers them all.

## Prerequisites

- A `FISH_HOME` with a profile.
- A judge ([How to configure the judge](./configure-the-judge.md)).

## Steps

1. **Choose a list and add it.** The last word is the scope, then the job
   category:

   ```bash
   fish watchlist add speedrun speedrun portfolio/engineering
   ```

   Remote roles listed on 2026-12-26:

   | Scope | Companies | All categories | `engineering` |
   |---|---|---|---|
   | `speedrun` | In the speedrun program | 53 | 16 |
   | `portfolio` | In the a16z portfolio, and some others the network adds | 2,201 | 471 |
   | `everywhere` | Every company on the network | 16,979, too many to read | 3,633 |

   Leave the category off to read all of them, or name several, as in
   `portfolio/engineering,data`. A link to a filtered list on the network
   works too: `fish watchlist add <list-url> speedrun`.

2. **Fetch the roles.** `--days` keeps the first fetch to recent ones, and
   `--company` keeps it to the network:

   ```bash
   fish fetch --company speedrun --days 30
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

## Change the list

Remove the entry and add it again with the new list. A role fish already has
is not fetched or saved a second time.

```bash
fish watchlist remove speedrun
fish watchlist add speedrun speedrun portfolio
```

## Troubleshooting

- **A role you saw on the network is missing.** `fish recall <role-url>`
  says how far it got
  ([How to find out why fish missed a posting](./find-a-missed-posting.md)).
  "Not listed" can mean it is outside the list you watch, or not remote.
- **An engineering role is missing from `engineering`.** The network sorts
  roles itself. On 2026-12-26 it filed some forward deployed engineers and
  solutions engineers under `sales` or `customer`, and gave 182 of the 2,201
  remote portfolio roles no category. Add those categories, or leave the
  category off.
- **`Could not read: speedrun lists no ... roles`.** The category is
  misspelled, or has no open roles today. The message names the ones it has.
- **`fish watchlist probe <company>` does not find a company on the
  network.** A probe asks each provider for a board by that slug, and the
  network has one board, not one per company.

Related: [`fish watchlist`](../reference/cli.md#fish-watchlist),
[Privacy and data flow](../explanation/privacy-and-data-flow.md).
