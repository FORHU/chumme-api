# Community conversations and organizer tools

The API and Flutter app now support an organizer-led loop: curate an external
clip, ask a question, attach a host voice introduction, invite members, and meet
again. Videos remain on YouTube or TikTok; Chumme stores the discussion metadata
and its voice replies.

## Opening the tools

In Flutter, long-press a Circle you own, choose **Community conversations and
tools**, then **Community tools**. Members can open the community home from the
conversation icon in its chat. The home displays published conversations,
distinct-member participation goals, and upcoming gatherings with RSVP controls.

The owner can edit and save conversation drafts, publish them after attaching an
introduction, and archive them. Publishing creates the clip/question message and
a host audio reply in the existing Circle chat. The dedicated conversation view
uses the existing native video previews and audio player, keeps the introduction
visible, paginates older replies, and accepts recorded or clearly labeled AI
voices. AI voices, the host, seeded accounts, and system messages do not advance
member voice goals or the public conversation ranking.

## Deployment

Install the locked dependencies, generate Prisma, and apply migrations before
releasing the API and app together:

```sh
npm ci
npx prisma generate
npx prisma migrate deploy
npm run build
```

The additive migration is `20261204000000_community_growth`. It creates invitation,
application, clip discussion, event, and RSVP tables, plus Circle membership
settings. Existing Circles remain open under their existing access rules. When an
owner first enables membership requirements, existing room members receive grants
inside the settings transaction. Removed grants cannot be bypassed by an old room
membership. This migration has not been applied to the deployed database as part
of this implementation.

Configure:

| Variable | Purpose |
| --- | --- |
| `PUBLIC_API_URL` | Public HTTPS API origin, without `/api`, for web invitation pages. Without it, invitations use the `chumme://` app link. |
| `CHUMME_APP_DOWNLOAD_URL` | Optional HTTPS download page shown to invitees who need the app. |
| `YOUTUBE_API_KEY` | Existing YouTube search integration. Pasted video links do not require discovery search. |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | Approved TikTok application credentials; server only. |
| `TIKTOK_REDIRECT_URI` | Registered HTTPS callback, exactly `https://<api-host>/api/v1/community/tiktok/callback`. |
| `ACCESS_TOKEN_SECRET` | Existing signing secret, also used for short-lived, audience-bound creator connection tickets. |

The API also needs its existing PostgreSQL, object storage, and media probing
configuration. Synthetic introductions use the existing Google TTS configuration.
The Flutter app must already register the `chumme` URL scheme, as it does for song
and collaboration links. Invitation links are retained through sign-in by the
existing pending-link flow. Universal links are not introduced here.

## TikTok ingestion

Enable Login Kit and Display API scopes `user.info.basic` and `video.list` in the
TikTok application. **Connect your TikTok creator account** opens the browser,
validates an expiring state ticket against a secure browser cookie, and stores
provider tokens on the authenticated account. The callback rechecks Circle
ownership. Sync imports up to 20 of that authorized creator's public videos per
page and retains TikTok's cursor. Expired access tokens refresh under a database
row lock, including refresh-token rotation. Provider errors are sanitized.

Public full-length TikTok video URLs can also be imported through the official
oEmbed endpoint. Shortened links must be expanded by the user first. Requests go
only to fixed provider hosts, disable redirects, and never execute returned HTML.
An unavailable/private/deleted video may still fail to embed in the native player.

TikTok keyword search searches **the imported Chumme catalog**. Display API does
not provide general public keyword discovery. YouTube search continues to use its
existing discovery connector. The ranking worker combines bounded external
engagement with distinct member voices and voice replies from published,
unrestricted public Circle discussions; gated and private activity stays out of
public ranking.

Primary references: [TikTok video listing](https://developers.tiktok.com/doc/tiktok-api-v2-video-list/),
[Login Kit for web](https://developers.tiktok.com/doc/login-kit-web/),
[video embeds](https://developers.tiktok.com/doc/embed-videos/).

## Welcoming an existing Facebook community

Use the membership settings to record the existing community URL, explain the
rules, add up to three questions, and optionally require owner approval. Create a
named invitation campaign and copy its announcement into the existing group.
Members choose to join Chumme and answer the questions; there is no automatic
Facebook member/content import. Facebook removed its Groups API in Graph API
v19 ([official changelog](https://developers.facebook.com/docs/graph-api/changelog/version19.0)).

Each campaign has an expiry, optional join cap, and revocation. Only its hash is
stored. Copy the link when it is created: the original token cannot be retrieved.
An authenticated visit counts once per person per campaign; an approved join
consumes a use. Pending applications do not reserve capacity. Approval can fail
if the invite has expired, been revoked, or filled in the meantime; the applicant
can reapply using a replacement invitation. Repeated approvals and joins are
idempotent. Answers retain the questions that were asked, even if settings change.
Only owners can inspect applications or invitation metrics.

Owners should publish a first question and schedule a gathering before sharing
the invitation. Local hobby clubs, sports supporter groups, language practice
groups, music communities, and neighborhood organizers fit this voice-first
workflow. This is a product starting point, not evidence that those communities
have already migrated or become active.

## Gathering schedules and measurement

Owners choose an IANA time zone, a local start time, duration, and optional weekly
recurrence. The server rejects nonexistent or ambiguous wall clocks. Weekly
occurrences preserve local time through daylight-saving changes; RSVPs are
unique per person and occurrence. A gathering provides an agenda and entry to
the existing community conversation, rather than a new audio-conferencing room.
Events have RSVP and cancellation; event push reminders are not part of this change.

The owner dashboard measures seven days of member voices, replies, new members,
returning contributors, invitation opens/conversion, and pending applications.
Marked AI messages are separate. Retention compares with the preceding seven
days; a missing denominator displays a dash. Invitation conversion uses the same
seven-day opens cohort. Unmarked audio is called “member voice,” without making
a claim that it has been verified as human.

## Validation and remaining live checks

Automated checks cover URL restrictions, invitation boundaries, owner/auth gates,
membership approval, repeat publishing, recurrence/DST, privacy in ranking,
provider errors, callbacks, repository payloads, consent, routes, and RSVP. Database
queries and provider calls are stubbed in unit tests. Before launch, apply the
migration in staging and exercise invite-capacity contention, approval rollback,
real object storage/audio probing, TikTok approval/consent/refresh, and playback
on Android/iOS with real provider clips. Community geography seeding is a separate
operation; these changes do not prove that millions of communities were seeded.
