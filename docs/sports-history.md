# Sports history and matchday retention

## Why the screen could be empty

Verified against ESPN on 2026-12-07: `site.web.api.espn.com` returned HTTP 400
(`Failed to get events endpoint.`) for an NBA multi-day scoreboard request.
The same host returned games for individual dates. The API sent multi-day
windows, then fell back to the database when those requests failed.

The database backfill previously requested only upcoming games, and an API
request without explicit dates defaulted to only four hours of history. A
successful but empty/partial live response could also replace stored results.
Flutter requested a full week, but opened on Today, which hid earlier results.

## Behavior now

- The API defaults to seven days back and seven days ahead. Explicit query
  windows are bounded to 31 days; at most 1,000 fixtures are returned.
- ESPN windows are assembled from individual calendar-day requests. Requests
  share in-flight work, cache successful days, and use at most six concurrent
  provider requests per process. Partial windows are marked incomplete and retried.
  Requests include the preceding provider calendar day to cover overnight games;
  the fixture response still filters by the exact requested UTC instants.
- Stored results are merged with fresh scores. An empty day or a failed league
  does not remove another league's stored fixtures. Provider IDs deduplicate updates.
- The sports seeder and manual backfill include the past seven days plus the
  requested upcoming days. `SPORTS_BACKFILL_DAYS` still controls the future span
  (0–24 days; default 14).
- The worker starts polling immediately, warms history on its first poll, and
  refreshes that window every six hours. Failed/partial history warm-ups retry
  after five minutes. Normal polls continue at the existing live/idle cadence.
- Backfilling an old score does not generate a new goal/full-time room
  announcement for a game that started more than six hours earlier.
- Flutter opens on **Latest**, showing retained results, live games, and today's
  scheduled games together. Today and Upcoming remain available as filters.
- A viewer/filter-scoped in-memory snapshot protects the displayed matchday
  against empty refreshes. The database retains fixtures across app restarts;
  the app snapshot alone is not an offline disk cache.

The confirmed cycle remains **per league**: show the latest started matchday's
results for up to seven days from kickoff. A scheduled, delayed, or postponed
game does not replace them. When the next matchday actually starts, only that
league's previous matchday disappears from the screen. Matches on the same local
calendar day remain together. This display rule does not delete database records.

## Rollout and verification

Deploy the API and worker together, then release the Flutter update. No new
database migration is required for this fix. On a host with database access:

```sh
npm run db:seed:sports
```

This creates/updates the configured leagues and backfills historical and upcoming
fixtures. Keep the normal sports worker running afterward. If a league reports
an incomplete window, rerun the seed or allow the worker to retry missing days.

The corrected fetcher was exercised against the live provider for
`20261130-20261207`: it returned 44 NBA games and 20 Premier League games, with
no failed days. ESPN's calendar-day responses can contain games kicking off on
the following UTC date; the API still applies the requested instant bounds.

The configured database TCP connection timed out from the development workspace
on 2026-12-07. Consequently, production league counts, stored fixture counts,
database backfill completion, and the deployed API/worker version have not been
verified here. Successful provider fetching does not establish database population.

Automated coverage includes daily range expansion, duplicate events, incomplete
days, request coalescing/concurrency, retained database results, personal filters,
history backfill/retries, seven-day expiry, replacement per league, and the
default screen retaining results across partial/empty refreshes.

Final validation: 47 sports API tests and 55 Flutter sports tests passed.
TypeScript source/new-test checks, Dart analysis, and lint on the changed API
source files also passed.
