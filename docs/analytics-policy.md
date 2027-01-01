# Click analytics policy

This page covers what SnapURL-AI records when someone follows a short link, and the limits of those counts. The code is in `server/src/clicks/` (`bot-filter.ts`, `click-event.ts` and `click-buffer.ts`) and `server/src/routes/redirect.ts`. Reports are in `server/src/analytics/` and `server/src/routes/analytics.ts`.

## What is recorded
A click is recorded when a `GET /:code` request finds a live link, is redirected with a 302, and passes the filters in "What is not counted". Each click is stored as one row in `clicks`:

| Column | Value |
|---|---|
| `id` | a UUIDv7, assigned when the click enters the buffer |
| `link_id` | the link that was followed |
| `clicked_at` | the server time when the redirect handled the request |
| `user_agent` | the `User-Agent` header, cut to 512 characters, or null when it is missing |
| `referrer` | the **origin only** of the `Referer` header (`scheme://host[:port]`), or null (also when the origin is longer than 1024 characters) |
| `country` | always null for now (deferred) |

- **No IP address is ever read, stored or logged.**
- **Referrer:** the path, query string and fragment are discarded, because they can contain personal data. For example, `https://news.example/path?x=1` is stored as `https://news.example`. A `Referer` that is not a valid `http:` or `https:` URL is stored as null.
- Log lines about clicks contain counts and error labels only, never click contents.

## What is not counted
These requests still get their normal redirect; they are only left out of the counts. One function, `shouldRecordClick` in `server/src/clicks/bot-filter.ts`, makes the decision.

- **`HEAD` requests are redirected but never counted.** Express sends `HEAD` to the same handler as `GET`, so only `GET` is counted.
- **Prefetches are not counted:** a `Purpose` or `Sec-Purpose` header whose value contains `prefetch`, in any letter case (for example `Sec-Purpose: prefetch;prerender`). Other headers make no difference.
- **A missing or empty `User-Agent` is not counted.**
- **Bots are not counted:** a `User-Agent` that contains any of these, in any letter case:

  ```
  (?<!cu)bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|embedly|preview|headless|curl|wget|python-requests|go-http-client
  ```

  **Cubot phones are counted:** `(?<!cu)bot` means "`bot`, unless it comes right after `cu`", because Cubot is a phone brand.

  **curl is filtered by this list:** plain curl sends `User-Agent: curl/<version>`, which contains `curl`. To count a manual test click, send a browser user agent, for example `curl -A "Mozilla/5.0" http://localhost:5050/<code>`. The list is a simple filter, not bot detection: a bot that sends a browser user agent is still counted.
- Reserved paths, malformed codes and unknown codes (404) are not counted.
- **Expired links are not counted.** A link whose `expiresAt` is now or earlier answers `410 Gone` before any click is recorded.

## Counts are best-effort
The redirect never waits for the database. It hands the click to a bounded in-memory buffer and sends the 302 at once. The buffer writes clicks to PostgreSQL in batches in the background: on a timer (`CLICK_FLUSH_INTERVAL_MS`), or as soon as `CLICK_FLUSH_MAX_BATCH` clicks are waiting. A click therefore appears in the database shortly after the redirect, not during it.

**Delivery is not guaranteed.** A click can be lost in these cases. The first four are counted and logged; the last is not:

1. **Buffer full.** Once `CLICK_BUFFER_MAX` clicks are held (waiting, retrying or being written), a new click is dropped (`droppedFull`). The redirect itself still succeeds.
2. **Repeated write failures.** A failed batch is retried with the same ids, so a retry never counts a click twice. After `CLICK_FLUSH_MAX_ATTEMPTS` failed attempts the batch is dropped (`droppedAfterRetries`).
3. **Link deleted before its clicks are written.** The insert fails on the foreign key (P2003). That link's clicks are dropped (`droppedMissingLink`), and the other clicks in the batch are retried.
4. **Shutdown deadline.** On SIGINT or SIGTERM, the buffer writes what it can before the shared `SHUTDOWN_TIMEOUT_MS` deadline. Every click still held at the deadline is counted once as `droppedOnShutdown` and logged as **potentially lost**. "Potentially" because a write still in progress may in fact succeed. If it does, that only produces a log line; no counter changes and nothing is retried, so no click is counted twice. A click recorded after the drain has finished is also counted as `droppedOnShutdown`. Such clicks rarely arrive, because the server stops accepting requests before the drain starts; one can come from a request still in progress when connections are closed at the deadline, and it is then counted after the shutdown summary line has been logged.
5. **Crash.** If the process is killed (for example SIGKILL) or crashes, the clicks held in memory are lost without being counted.

The counters are kept in memory and printed in the shutdown log line. They reset when the process restarts.

## What reports show
Reports are live counts of the rows in `clicks`, and only for the links of the logged-in user. Everything under "What is not counted" and "Counts are best-effort" applies to them too.

- **Clicks, not people.** There is no unique visitor count: that would mean identifying visitors, and no IP address or visitor id is stored.
- **No countries.** `country` is always null, so reports leave it out.
- **Direct or unknown.** The API returns `null` as the referrer when none was stored, and the frontend can label it "Direct or unknown". It covers typed addresses, apps and sites that send no `Referer`, and values that were invalid or too long to store.
- **Top 10 referrers.** The others are added together in `otherReferrerClicks`.
- **Devices:** Desktop, Mobile, Tablet or Other. **Browsers:** Chrome, Safari, Firefox, Edge, Opera, Samsung Internet or Other.
- **Raw `User-Agent` values are never returned**, only these categories.

The categories are estimates from the `User-Agent`:

- Most iPads identify themselves as Macs, so they count as Desktop.
- Brave identifies itself as Chrome.
- Browsers built into iPhone apps count as Other.
- A missing or unrecognised `User-Agent` counts as Other.
- Each report classifies its 1,000 most common `User-Agent` values. Clicks from any others count as Other.
