import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { loadConfig } from "./config.ts";
import { connect } from "./db/client.ts";
import { runPoller } from "./polling/poller.ts";
import { runRetention } from "./polling/retention.ts";
import { runSummarizer } from "./summaries/summarizer.ts";

const config = loadConfig();
const stop = new AbortController();
process.once("SIGTERM", () => stop.abort());
process.once("SIGINT", () => stop.abort());

// The rate limiter lives in memory, so only one worker may be active. A second one waits here and
// takes over when the lock is free. If the lock connection breaks we no longer hold it: exit, and
// let the supervisor (Docker) start us again.
const WORKER_LOCK_ID = 727001;
const lock = new pg.Client({ connectionString: config.DATABASE_URL, keepAlive: true });
lock.on("error", (error) => {
  console.error("[worker] lost the worker lock:", error.message);
  process.exit(1);
});
await lock.connect();
while (!stop.signal.aborted) {
  const { rows } = await lock.query<{ locked: boolean }>(
    "select pg_try_advisory_lock($1) as locked",
    [WORKER_LOCK_ID],
  );
  if (rows[0]?.locked) break;
  console.log("[worker] another worker is active, waiting");
  await sleep(5000, undefined, { signal: stop.signal }).catch(() => {});
}

const { db, pool } = connect(config.DATABASE_URL);
console.log(
  `[worker] polling ${config.LISTING_SOURCE_URL} every ${config.POLL_INTERVAL_SECONDS} s,`,
  `at most ${config.SOURCE_REQUESTS_PER_SECOND} requests/s`,
);
await Promise.all([
  runPoller(db, config, stop.signal),
  runSummarizer(db, config, stop.signal),
  runRetention(db, config, stop.signal),
]);
await pool.end();
await lock.end();
