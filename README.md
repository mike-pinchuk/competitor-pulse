# CompetitorPulse

Tracks competitor listings over time and uses an LLM to explain what changed.

**Stack:** TypeScript on Node.js 24, Fastify, PostgreSQL 17, Drizzle (ORM and migrations), React, Vite.

## Run it

```bash
docker compose up --build
```

Open http://localhost:3000 and track `acme-crm`, `north-analytics`, `ferry-pay`, `lumen-docs` or `orbit-hr`.
This starts the database, the migrations, the API, the worker, the web app, the provided listing source and the mock LLM.
Compose polls every **30 seconds**, because the provided source changes every 2 minutes. The default in the code is 15 minutes.

### Configuration

Copy `.env.example` to `.env`, or set the variables in your shell, and run `docker compose up -d` again.

| Variable | Compose default | Meaning |
| --- | --- | --- |
| `LISTING_SOURCE_URL` | the provided source | Base URL of the data source |
| `POLL_INTERVAL_SECONDS` | `30` | Time between two polls of one competitor |
| `SOURCE_REQUESTS_PER_SECOND` | `4.5` | Our own limit, a little below the 5/s of the source |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | the mock LLM | Any API with the OpenAI Chat Completions shape |
| `LLM_DAILY_CAP` | `2000` | Maximum LLM requests per UTC day |

[`backend/src/config.ts`](backend/src/config.ts) lists the rest (timeouts, retries, retention).

**A different data source.** For one that runs on your machine:

```bash
LISTING_SOURCE_URL=http://host.docker.internal:5000 docker compose up -d
```

If yours needs port 4002, move the provided one with `LISTING_SOURCE_PORT=4003`.

**A different LLM.** I used the provided **mock LLM**. To use a real one, set the three `LLM_*` variables,
for example `LLM_BASE_URL=https://api.openai.com/v1`, or `http://host.docker.internal:11434/v1` for Ollama.
It has not been tested with a real provider.

### Development and tests

Needs Node.js 24. The tests use a real Postgres, in a separate `pulse_test` database.

```bash
docker compose up -d db
cd backend && npm ci && npm run typecheck && npm test
npm run migrate          # sets up the database
npm run db:generate      # creates a migration after a change in src/db/schema.ts
```

For frontend work, keep `docker compose up -d` running and run `npm ci && npm run dev` in `frontend/`.
The dev server (http://localhost:5173) uses the API from Docker on port 3001.

## How it works

```
React ──> API ──> Postgres <── worker ──> listing source   (poller)
                                  └─────> LLM              (summarizer)
```

- The **poller** takes the most overdue competitor, makes one request, and saves the poll, the change and the new state in one transaction.
- The **summarizer** is a separate loop. It picks up saved changes, calls the LLM and stores the text. An LLM problem can never lose a poll.
- The **API** only uses the database. It never waits for the source or the LLM.

```
backend/src/
  api/        routes, queries, response format
  polling/    poller, rate limiter, queue and history, source client, retention
  listing/    what counts as a change (pure functions, no I/O)
  summaries/  summarizer, LLM client, daily cap
  db/         schema and migrations runner
```

| Table | Content |
| --- | --- |
| `competitors` | Current state. `next_poll_at` makes it the polling queue too |
| `listing_versions` | Each distinct listing, stored once |
| `polls` | One small row per poll, including unchanged and failed ones |
| `changes` | What changed, and its summary. Also the queue of the summarizer |
| `llm_usage` | LLM requests per UTC day |

## The numbers do not fit together

- **Polling:** 6,000 competitors every 15 minutes need 6.7 requests/s, but only 5 are allowed. At a safe 4.5, a full round takes about **22 minutes**. The most overdue competitor goes first, so all are equally late and none starves. The UI shows the real time of the last check.
- **What I would propose:** ask the source for a higher limit or a bulk endpoint. Otherwise use two tiers: about 2,100 active competitors every 15 minutes and 3,900 every 30 minutes fit into 4.5 requests/s.
- **LLM:** 2,000 calls a day are one per competitor every 3 days. We call it only for changes that matter. Above the cap there is no AI summary, but the user still sees the old and new values.
- **History:** 90 days are about 35M polls. A poll row only points to a listing and takes 136 bytes with indexes (measured with 1M rows), so this is about 5 GB.

## Main decisions

| Topic | Decision | Instead of |
| --- | --- | --- |
| **What is a change** | A different title, tagline, price or description after normalising. HTML entities, whitespace and price formats (`$39/mo` = `USD 39 per month`) are ignored. Delisting and relisting count too | Comparing the raw response |
| **Missing field** | It means "unknown": keep the last known value, mark the poll as incomplete, compare the other fields. Downside: a price that is really removed is shown as missing, never as a change | Treating it as removed, which gives false changes |
| **Failed poll** | Saved in the history. The next scheduled poll is the retry | Immediate retries, which take requests from other competitors |
| **Rate limit** | Evenly spaced requests from one active worker, guaranteed by a Postgres lock. A 429 pauses all polling for `Retry-After` | A limiter shared between workers: more workers cannot be faster than the source |
| **Queue** | An indexed column in Postgres | BullMQ and Redis: one more system for 5 requests/s |
| **LLM cap** | One atomic counter, increased before each request, including retries. Plain `fetch`, because the OpenAI client retries by itself and would not be counted | Counting after the call, which can exceed the cap |
| **Above the cap** | The change stays without a summary | Summarising it the next day, which uses up the budget of newer changes |
| **Repeated change** | If a listing flips A → B → A → B, the earlier summary is reused | One LLM call per flip |
| **Unknown id** | Accepted, shown as "Not found at the source", polled 4 times less often | Rejecting it: a 404 can also mean "not listed at the moment" |
| **Remove** | Hides the competitor. Its history continues if it is added again | Deleting the history |

**When there is no summary**, the user sees the old and new values and the reason. If the LLM is slow (over 15 s), fails, or returns something empty, cut off or too long, we try 3 times and then say why it failed.

**API additions.** Snapshots also have `outcome`, `missingFields`, `changes`, `summaryStatus` and `summaryNote`. The timeline returns the newest 100 by default and accepts `limit`, `before` (a `pollId`) and `changedOnly`. The listing fields are `null` for failed and not listed polls. Adding an id that is already tracked returns 200.

## Left out on purpose

- Polling tiers: a product decision.
- Partitioning of `polls`: an hourly job deletes old rows in batches. Partitions are the next step if that is not enough.
- Authentication, monitoring, frontend tests, styling and cloud deployment.

## AI tools

I used Claude Code (Claude Opus 5.6) for the analysis, the code, the tests and this README. I set the direction, tested the app by hand and reviewed the result.

**What I changed in the AI's proposal:**

- **Simpler design.** The first design was more complex than the task needs. I asked the AI to apply Occam's Razor, and it removed the next-day retry of summaries above the daily cap, the separate retries for failed polls, and the row locking for multiple workers. One worker is enough for 5 requests per second, and yesterday's changes should not use up today's LLM budget.
- **Better tests.** The first tests covered the main cases and failures, but not most of the exact limits. I asked for Boundary Value Analysis, and the AI added 17 tests, most of them for values on and around each limit, such as the daily cap, the 90-day retention and the input lengths.
