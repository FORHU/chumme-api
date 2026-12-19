# Seeding through the API

Adds a demo community, with rooms, posts, comments and reactions, from JSON. No server shell or database access is needed.

Import [`postman/chumme-seed.postman_collection.json`](postman/chumme-seed.postman_collection.json), set `baseUrl`, `email` and `password` in its variables, and run the requests in order. The account must be an `ADMIN`, `SUPER_ADMIN` or `DEVELOPER`.

| Route | Does |
|---|---|
| `GET /api/v1/admin/seed/personas` | Lists the fan accounts posts can be written as |
| `POST /api/v1/admin/seed/community` | Checks the JSON, and adds it when `dryRun` is `false` |

## Rules

- **`dryRun` is `true` unless you send `false`.** A dry run writes nothing and reports what would be added.
- **It only adds.** Existing rows are never edited or deleted, so changing the text of a seeded post and sending it again does nothing. Give the post a new `key` to add it as a new one.
- **`key` is the identity.** Sending the same keys again adds nothing. Add new posts by adding messages with new keys to the same JSON.
- A seeded post that was deleted in the app comes back if you send its key again. Take it out of the JSON first. A deleted community or room is refused instead.
- It can't add to a community it didn't create. A name that's already in use is refused.
- If anything in the JSON is wrong, no community, room or post is written, and `details` lists every problem.

## Fields

- `community`: `key` and `name` are required. `location` (`lat`, `lng`) pins it on the globe. `traits` is `COMMUNITIES` (default) or `ENTERTAINMENT`. `countries` are two-letter codes such as `PH`. Also `note`, `emojiIcon`, `color` (`#RRGGBB`), `tags`, `keywords`.
- `rooms`: 1 to 20, each with `key`, `name`, optional `note`, and `messages`.
- `messages`: `key`, `author`, `text` and `minutesAgo` are required. `replyTo` is the `key` of an earlier message in the same room, which makes this a comment. `reactions` are `{ author, emoji }`.

Up to 500 messages and 100 KB per request. For more, send the same `community` again with the next rooms.

The admin who first sends a community owns it and its rooms.
