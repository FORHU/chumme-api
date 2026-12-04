# Sports participation

Sports now supports account-based team follows, a personalized fixture view,
kickoff reminders, fan predictions and match-phase voice prompts.

## User experience

- **Sports → star button:** choose a league, search for teams and follow them.
  **My teams** shows fixtures involving saved clubs, filtered before the server's
  result limit. Follows are stored against the account and survive reinstalling.
- **Match room → Predictions, reminders & teams:** follow either club, make a
  prediction, see aggregate picks, and manage a kickoff reminder.
- Predictions can be changed until kickoff. One pick per account/match is
  enforced by the database. Draw picks are offered for soccer. Picks are locked
  after kickoff, including if ingestion changes the fixture while a vote is
  being submitted. This is an opinion poll with no betting or prizes.
- Reminder choices are 5, 10 or 30 minutes before kickoff. The app checks device
  notification permission and token registration before saving one. Disabled
  notifications or unavailable server delivery produce an explanation rather
  than a false success state. A lead time already reached is handled by the next
  worker tick while the match is still scheduled in the future.
- Tap a kickoff notification to open that match room. A notification for a room
  already on screen is suppressed in the foreground.
- The recorder keeps its recording instructions and duration limit, and adds a
  question for pregame, live play, halftime, final results or a schedule change.

## Deployment

Apply `20261203000000_sports_engagement` using the normal migration deployment
process, regenerate the Prisma client, and deploy the API, worker and Flutter
changes together. No existing data is rewritten or deleted by this migration.

The background worker runs reminder delivery every 30 seconds independently of
ESPN ingestion. Existing Firebase Admin credentials and the app's FCM integration
must be configured. Reminders do not require a new notification provider.

Current database connectivity was unavailable during implementation, so the
migration and live notification delivery have not been verified on that database.
Automated tests use isolated repository/provider stubs and HTTP adapters.

## Delivery behavior

Reminders follow the fixture's current kickoff time. Postponed or delayed matches
wait for a future scheduled time. Live, cancelled and finished matches are not
notified. Pending reads select only due rows, in bounded pages of 500; up to ten
deliveries run concurrently. Each row is conditionally claimed for two minutes
and checked against a fresh fixture before sending. Failed delivery is retried
after a minute, up to three attempts. An absent/invalid device token is not
recorded as successful delivery.

Conditional leases prevent ordinary overlapping delivery across worker replicas.
Only the lease owner may finish an attempt, so an older attempt cannot overwrite
a newly edited reminder. A crash after FCM accepts a push but before the database
records success can result in a retry: notification delivery is at least once,
not exactly once. Notification settings remain authoritative through the existing
device-token registration/unregistration flow.

## API

All endpoints require authentication. Mutation endpoints permit 30 requests per
minute per account; account identity comes from the authenticated session.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/sports/following` | Read the account's followed teams |
| `PUT /api/v1/sports/teams/:teamId/follow` | Follow an active team idempotently |
| `DELETE /api/v1/sports/teams/:teamId/follow` | Unfollow |
| `GET /api/v1/sports/fixtures?followedOnly=true` | Personal fixture window |
| `GET /api/v1/sports/fixtures/:eventId/engagement` | Aggregate picks, own pick and own reminder |
| `PUT /api/v1/sports/fixtures/:eventId/prediction` | Save `{ "choice": "HOME" | "AWAY" | "DRAW" }` |
| `PUT /api/v1/sports/fixtures/:eventId/reminder` | Save `{ "minutesBefore": 5 | 10 | 30 }` |
| `DELETE /api/v1/sports/fixtures/:eventId/reminder` | Cancel the account's reminder |

Other users' predictions are exposed only as totals; individual picks, user IDs
and reminders are not returned. Personalized fixtures use the existing database
poller, retaining the API's `source: "database"` indication.
