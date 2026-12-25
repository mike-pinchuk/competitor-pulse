import { and, desc, eq, isNull, lte } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Db } from "../db/client.ts";
import { changes, competitors } from "../db/schema.ts";
import { runLoop } from "../loop.ts";
import { reserveLlmCall } from "./daily-cap.ts";
import { requestSummary } from "./llm-client.ts";

/** Handles the newest pending change. Returns false when there is nothing to do. */
export async function summarizeNext(db: Db, config: Config): Promise<boolean> {
  const [row] = await db
    .select({ change: changes, slug: competitors.slug })
    .from(changes)
    .innerJoin(competitors, eq(competitors.id, changes.competitorId))
    .where(
      and(
        eq(changes.summaryStatus, "pending"),
        lte(changes.nextAttemptAt, new Date()),
        isNull(competitors.removedAt),
      ),
    )
    .orderBy(desc(changes.detectedAt))
    .limit(1);
  if (!row) return false;
  const { change, slug } = row;
  const save = (values: Partial<typeof changes.$inferInsert>) =>
    db.update(changes).set(values).where(eq(changes.id, change.id));

  const reused = await findSameChange(db, change);
  if (reused !== null) {
    await save({ summaryStatus: "ready", summary: reused, summaryError: null });
    return true;
  }

  if (!(await reserveLlmCall(db, config.LLM_DAILY_CAP))) {
    await save({ summaryStatus: "cap_reached" });
    return true;
  }

  const attempts = change.attempts + 1;
  try {
    const summary = await requestSummary(config, { slug, kind: change.kind, diff: change.diff });
    await save({ summaryStatus: "ready", summary, summaryError: null, attempts });
  } catch (error) {
    const summaryError = error instanceof Error ? error.message : String(error);
    console.warn(`[summarizer] ${slug}: attempt ${attempts} failed: ${summaryError}`);
    await save({
      attempts,
      summaryError,
      summaryStatus: attempts >= config.LLM_MAX_ATTEMPTS ? "failed" : "pending",
      nextAttemptAt: new Date(Date.now() + config.LLM_RETRY_DELAY_MS * attempts),
    });
  }
  return true;
}

/** A listing that flips A -> B -> A -> B (an A/B test) needs two LLM calls, not one per flip. */
async function findSameChange(
  db: Db,
  change: typeof changes.$inferSelect,
): Promise<string | null> {
  if (change.fromVersionId === null || change.toVersionId === null) return null;
  const [same] = await db
    .select({ summary: changes.summary })
    .from(changes)
    .where(
      and(
        eq(changes.competitorId, change.competitorId),
        eq(changes.kind, change.kind),
        eq(changes.fromVersionId, change.fromVersionId),
        eq(changes.toVersionId, change.toVersionId),
        eq(changes.summaryStatus, "ready"),
      ),
    )
    .limit(1);
  return same?.summary ?? null;
}

/** One call at a time: even at 15 s per call this allows 5,760 a day, far above the cap. */
export function runSummarizer(db: Db, config: Config, signal: AbortSignal): Promise<void> {
  return runLoop("summarizer", signal, async () => ((await summarizeNext(db, config)) ? 0 : 1000));
}
