# Click analytics policy

This page covers what SnapURL-AI records when someone follows a short link, and the limits of those counts. The code is in `server/src/clicks/` (`click-event.ts` and `click-buffer.ts`) and `server/src/routes/redirect.ts`.

## What is recorded
A click is recorded when a `GET /:code` request finds a link and is redirected with a 302. Each click is stored as one row in `clicks`:

| Column | Value |
|---|---|
| `id` | a UUIDv7, assigned when the click enters the buffer |
| `link_id` | the link that was followed |
| `clicked_at` | the server time when the redirect handled the request |
| `user_agent` | the `User-Agent` header, cut to 512 characters, or null when it is missing |
| `referrer` | the **origin only** of the `Referer` header (`scheme://host[:port]`), or null (also when the origin is longer than 2048 characters) |
| `country` | always null for now (deferred) |

- **No IP address is ever read, stored or logged.**
- **Referrer:** the path, query string and fragment are discarded, because they can contain personal data. For example, `https://news.example/path?x=1` is stored as `https://news.example`. A `Referer` that is not a valid `http:` or `https:` URL is stored as null.
- Log lines about clicks contain counts and error labels only, never click contents.

## What is not counted
- **`HEAD` requests are redirected but never counted.** Express sends `HEAD` to the same handler as `GET`, so the redirect checks `req.method`.
- Reserved paths, malformed codes and unknown codes (404) are not counted.
- **Expired links are not counted.** A link whose `expiresAt` is now or earlier answers `410 Gone` before any click is recorded.
- **Until click filtering is added (Milestone 3 T15), every other `GET` is counted.** That includes requests from curl, bots, link-preview crawlers and browser prefetches.

## Counts are best-effort
The redirect never waits for the database. It hands the click to a bounded in-memory buffer and sends the 302 at once. The buffer writes clicks to PostgreSQL in batches in the background: on a timer (`CLICK_FLUSH_INTERVAL_MS`), or as soon as `CLICK_FLUSH_MAX_BATCH` clicks are waiting. A click therefore appears in the database shortly after the redirect, not during it.

**Delivery is not guaranteed.** A click can be lost in these cases. The first four are counted and logged; the last is not:

1. **Buffer full.** Once `CLICK_BUFFER_MAX` clicks are held (waiting, retrying or being written), a new click is dropped (`droppedFull`). The redirect itself still succeeds.
2. **Repeated write failures.** A failed batch is retried with the same ids, so a retry never counts a click twice. After `CLICK_FLUSH_MAX_ATTEMPTS` failed attempts the batch is dropped (`droppedAfterRetries`).
3. **Link deleted before its clicks are written.** The insert fails on the foreign key (P2003). That link's clicks are dropped (`droppedMissingLink`), and the other clicks in the batch are retried.
4. **Shutdown deadline.** On SIGINT or SIGTERM, the buffer writes what it can before the shared `SHUTDOWN_TIMEOUT_MS` deadline. Every click still held at the deadline is counted once as `droppedOnShutdown` and logged as **potentially lost**. "Potentially" because a write still in progress may in fact succeed. If it does, that only produces a log line; no counter changes and nothing is retried, so no click is counted twice. A click recorded after the drain has finished is also counted as `droppedOnShutdown`. Such clicks rarely arrive, because the server stops accepting requests before the drain starts; one can come from a request still in progress when connections are closed at the deadline, and it is then counted after the shutdown summary line has been logged.
5. **Crash.** If the process is killed (for example SIGKILL) or crashes, the clicks held in memory are lost without being counted.

The counters are kept in memory and printed in the shutdown log line. They reset when the process restarts.
