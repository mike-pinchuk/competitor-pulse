import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Db } from "../db/client.ts";
import { changes, competitors, listingVersions, polls } from "../db/schema.ts";
import { evaluatePoll, type Evaluation, type PollResult } from "../listing/evaluate.ts";
import { hashListing, type Listing } from "../listing/normalize.ts";

export type ClaimedCompetitor = { id: number; slug: string };

/** A due time in the distant past puts a competitor at the front of the queue. */
export const FRONT_OF_QUEUE = new Date(0);
/** Ids that the source has never known (probably typos) are polled this many times less often. */
const UNKNOWN_ID_INTERVAL_FACTOR = 4;

/**
 * Takes the most overdue competitor. When there is more work than the rate limit allows, this
 * order makes everybody equally late and starves nobody.
 */
export async function claimNext(
  db: Db,
  config: Config,
  now = new Date(),
): Promise<ClaimedCompetitor | null> {
  const mostOverdue = db
    .select({ id: competitors.id })
    .from(competitors)
    .where(and(isNull(competitors.removedAt), lte(competitors.nextPollAt, now)))
    .orderBy(asc(competitors.nextPollAt))
    .limit(1);
  const [claimed] = await db
    .update(competitors)
    // Hidden until the request must be over. If we crash, it comes back into the queue by itself.
    .set({ nextPollAt: new Date(now.getTime() + config.SOURCE_TIMEOUT_MS + 5000) })
    .where(inArray(competitors.id, mostOverdue))
    .returning({ id: competitors.id, slug: competitors.slug });
  return claimed ?? null;
}

/** Puts a claimed competitor back at the front of the queue, without a history row. */
export async function postponePoll(db: Db, competitorId: number): Promise<void> {
  await db
    .update(competitors)
    .set({ nextPollAt: FRONT_OF_QUEUE })
    .where(eq(competitors.id, competitorId));
}

/** Stores the poll, the change and the new state together. No LLM call happens here. */
export async function savePoll(
  db: Db,
  config: Config,
  competitorId: number,
  startedAt: Date,
  result: PollResult,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [competitor] = await tx
      .select()
      .from(competitors)
      .where(eq(competitors.id, competitorId))
      .for("update");
    // Removed while the request was in flight.
    if (!competitor || competitor.removedAt) return;

    const previousVersionId = competitor.currentVersionId;
    const [previousListing] =
      previousVersionId === null
        ? []
        : await tx.select().from(listingVersions).where(eq(listingVersions.id, previousVersionId));
    const evaluation = evaluatePoll(
      { listing: previousListing ?? null, isListed: competitor.isListed },
      result,
    );

    const fetchedAt = new Date();
    const versionId = evaluation.listing
      ? await saveVersion(tx, competitorId, evaluation.listing)
      : null;
    const [poll] = await tx
      .insert(polls)
      .values({
        competitorId,
        fetchedAt,
        outcome: evaluation.outcome,
        versionId,
        isBaseline: evaluation.isBaseline,
        missingFields: evaluation.missingFields.length > 0 ? evaluation.missingFields : null,
        error: evaluation.error,
      })
      .returning({ id: polls.id });
    if (!poll) throw new Error("Poll was not inserted");

    if (evaluation.change) {
      const summary = fixedSummary(evaluation.change);
      await tx.insert(changes).values({
        pollId: poll.id,
        competitorId,
        detectedAt: fetchedAt,
        kind: evaluation.change.kind,
        diff: evaluation.change.diff,
        fromVersionId: previousVersionId,
        toVersionId: versionId,
        summaryStatus: summary === null ? "pending" : "ready",
        summary,
        nextAttemptAt: fetchedAt,
      });
    }

    const neverSeen = previousVersionId === null && evaluation.outcome === "not_listed";
    const intervalMs =
      config.POLL_INTERVAL_SECONDS * 1000 * (neverSeen ? UNKNOWN_ID_INTERVAL_FACTOR : 1);
    await tx
      .update(competitors)
      .set({
        nextPollAt: new Date(startedAt.getTime() + intervalMs),
        lastPolledAt: fetchedAt,
        lastOutcome: evaluation.outcome,
        currentVersionId: versionId ?? previousVersionId,
        // A failed poll does not tell us whether the competitor is listed.
        ...(evaluation.outcome !== "failed" && { isListed: versionId !== null }),
      })
      .where(eq(competitors.id, competitorId));
  });
}

/** Leaving and coming back unchanged leave nothing for an LLM to explain, so we save the call. */
function fixedSummary(change: NonNullable<Evaluation["change"]>): string | null {
  if (change.kind === "delisted") return "No longer listed at the source.";
  if (change.kind === "relisted" && change.diff.length === 0) {
    return "Listed again, with no differences from before.";
  }
  return null;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function saveVersion(tx: Tx, competitorId: number, listing: Listing): Promise<number> {
  const { title, tagline, price, description } = listing;
  const contentHash = hashListing(listing);
  const sameContent = and(
    eq(listingVersions.competitorId, competitorId),
    eq(listingVersions.contentHash, contentHash),
  );
  const [existing] = await tx
    .select({ id: listingVersions.id })
    .from(listingVersions)
    .where(sameContent);
  if (existing) return existing.id;

  // No race: the caller holds the lock on the competitor row.
  const [created] = await tx
    .insert(listingVersions)
    .values({ competitorId, contentHash, title, tagline, price, description })
    .returning({ id: listingVersions.id });
  if (!created) throw new Error("Listing version was not inserted");
  return created.id;
}
