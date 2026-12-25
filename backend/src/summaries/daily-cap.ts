import { lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { llmUsage } from "../db/schema.ts";

/**
 * Counts a call before it is made, in one atomic statement. A crash or a failed call can only make
 * the counter too high, never too low, so the cap is hard.
 */
export async function reserveLlmCall(db: Db, dailyCap: number, now = new Date()): Promise<boolean> {
  if (dailyCap === 0) return false;
  const reserved = await db
    .insert(llmUsage)
    .values({ day: now.toISOString().slice(0, 10), calls: 1 })
    .onConflictDoUpdate({
      target: llmUsage.day,
      set: { calls: sql`${llmUsage.calls} + 1` },
      setWhere: lt(llmUsage.calls, dailyCap),
    })
    .returning();
  return reserved.length > 0;
}
