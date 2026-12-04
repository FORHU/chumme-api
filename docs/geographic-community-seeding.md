# Geographic community seeding

Creates public starter Circles and one chat room per Circle at real settlement
coordinates. Defaults to **2,000,000 Circles**, with **700,000 in the Philippines**
and **1,300,000 elsewhere**. It prioritizes coverage of every source locality
before assigning additional topics. These are Chumme-created starter communities;
their member counts are zero and no messages or personas are manufactured.

## Prepare and preview

From `chumme-api`:

```powershell
python scripts/prepare_geographic_places.py
npm run db:seed:geography -- --dry-run
```

The downloader uses the full GeoNames Philippines country extract, including small
settlements, and the worldwide `cities500` extract. It excludes historical,
abandoned and destroyed settlements. Municipality names from Philippine ADM3
records help distinguish similarly named barangays. GeoNames is incomplete and
does not certify official coverage of every barangay; this is settlement coverage,
not an official Philippine administrative register.

The downloaded input and source manifest live in the gitignored
`prisma/seed-assets/geography/` directory. The manifest records source URLs,
SHA-256 hashes, preparation time, country counts and attribution. Downloads use
only Python's standard library and are cached locally.

## Apply

Apply the project's database migrations through its normal deployment process
first. The geographic browse migration adds country, ordering, name-search and
coordinate indexes; PostgreSQL needs permission to enable `pg_trgm`.

```powershell
npm run db:seed:geography
```

The default owner is the oldest existing ADMIN, SUPER_ADMIN or DEVELOPER account.
Pass `--owner-id UUID` to choose another existing owner. Each Circle creates
three rows: a design, the Circle and its chat room. The default plan therefore
inserts up to six million rows; allow database capacity for their indexes too.

Writes happen in atomic batches of 500. Stable place/topic IDs and
`skipDuplicates` prevent duplicates. Ctrl+C finishes the current batch and saves
progress. Run the same command again to resume. Progress is saved only after the
database commits. A replay after a checkpoint-write failure is also safe.

Options:

```powershell
npm run db:seed:geography -- --total 2000000 --philippines-share 0.35 --batch-size 500
npm run db:seed:geography -- --input C:/data/places.jsonl --checkpoint C:/data/progress.json
```

Checkpoints are tied to the input hash, topic catalogue, plan, owner and a hashed
database connection identity. Use a different checkpoint for another database.
`--restart` replays the plan from its beginning without
deleting anything. No purge operation is provided.

## Discovery and costs

`GET /api/v1/chumme-categories` returns at most 2,000 records (default 1,000).
It accepts `limit`, `after` (the previous page's last category ID), `country`
(ISO-2), `search` (2–100 characters) and `bounds=west,south,east,north`.
Dateline-crossing bounds are supported. Existing visibility rules apply to every
query. Flutter requests a bounded overview, loads bounded map windows after a
debounced camera change and searches the full catalogue on the server.
The map header counts the Circles currently shown, not the entire catalogue.

Generated designs disable AI chat and automatic discovery, have no ingestion
keywords or channel subscriptions, and are excluded from demo chat seeding.
No TTS, social-network crawl or media upload is triggered by this command.

## Attribution

Geographical data from [GeoNames](https://www.geonames.org/), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), filtered and normalized
by Chumme. The input uses
[country extracts and cities500](https://download.geonames.org/export/dump/readme.txt).
Individual records retain a GeoNames source URL in their design metadata.
