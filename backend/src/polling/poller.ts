import type { Config } from "../config.ts";
import type { Db } from "../db/client.ts";
import { runLoop } from "../loop.ts";
import { claimNext, postponePoll, savePoll, type ClaimedCompetitor } from "./poll-store.ts";
import { RateLimiter } from "./rate-limiter.ts";
import { fetchListing } from "./source-client.ts";

/** One poll = one HTTP request = one history row. The next scheduled poll is the retry. */
export async function pollCompetitor(
  db: Db,
  config: Config,
  limiter: RateLimiter,
  competitor: ClaimedCompetitor,
): Promise<void> {
  const startedAt = new Date();
  const result = await fetchListing(
    config.LISTING_SOURCE_URL,
    competitor.slug,
    config.SOURCE_TIMEOUT_MS,
  );
  if (result.kind === "rate_limited") {
    // We learned nothing about this competitor, so this is a postponed poll and not a failed one.
    limiter.pause(result.retryAfterMs);
    console.warn(`[poller] rate limited, pausing for ${result.retryAfterMs} ms`);
    await postponePoll(db, competitor.id);
    return;
  }
  await savePoll(db, config, competitor.id, startedAt, result);
}

export async function runPoller(db: Db, config: Config, signal: AbortSignal): Promise<void> {
  const limiter = new RateLimiter(config.SOURCE_REQUESTS_PER_SECOND);
  const inFlight = new Set<Promise<void>>();

  await runLoop("poller", signal, async () => {
    const waitMs = limiter.msUntilNext();
    if (waitMs > 0) return waitMs;
    if (inFlight.size >= config.SOURCE_MAX_IN_FLIGHT) return 50;

    const competitor = await claimNext(db, config);
    if (!competitor) return 500;

    limiter.recordStart();
    // Not awaited: one slow response must not hold up the others.
    const poll: Promise<void> = pollCompetitor(db, config, limiter, competitor)
      .catch((error: unknown) => console.error(`[poller] ${competitor.slug}:`, error))
      .finally(() => inFlight.delete(poll));
    inFlight.add(poll);
    return 0;
  });
  await Promise.all(inFlight);
}
