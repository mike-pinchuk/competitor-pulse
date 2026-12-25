import { inArray, lt } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Db } from "../db/client.ts";
import { polls } from "../db/schema.ts";
import { runLoop } from "../loop.ts";

const BATCH_SIZE = 5000;

/** Deletes one batch of polls older than the retention period; their changes go with them. */
export async function deleteOldPolls(db: Db, config: Config, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - config.RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const batch = db
    .select({ id: polls.id })
    .from(polls)
    .where(lt(polls.fetchedAt, cutoff))
    .limit(BATCH_SIZE);
  const result = await db.delete(polls).where(inArray(polls.id, batch));
  return result.rowCount ?? 0;
}

export function runRetention(db: Db, config: Config, signal: AbortSignal): Promise<void> {
  return runLoop("retention", signal, async () =>
    (await deleteOldPolls(db, config)) === BATCH_SIZE ? 100 : 60 * 60 * 1000,
  );
}
