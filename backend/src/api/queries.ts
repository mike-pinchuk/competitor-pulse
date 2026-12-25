import { and, asc, count, desc, eq, gt, isNotNull, isNull, lt, max } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { changes, competitors, listingVersions, polls } from "../db/schema.ts";
import { FRONT_OF_QUEUE } from "../polling/poll-store.ts";
import { toCompetitorDto, toSnapshotDto, type CompetitorDto, type SnapshotDto } from "./dto.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function listCompetitors(db: Db): Promise<CompetitorDto[]> {
  const recent = db
    .select({
      competitorId: changes.competitorId,
      total: count().as("total"),
      lastAt: max(changes.detectedAt).as("last_at"),
    })
    .from(changes)
    .where(gt(changes.detectedAt, new Date(Date.now() - DAY_MS)))
    .groupBy(changes.competitorId)
    .as("recent");
  const rows = await db
    .select({ competitor: competitors, recent: { total: recent.total, lastAt: recent.lastAt } })
    .from(competitors)
    .leftJoin(recent, eq(recent.competitorId, competitors.id))
    .where(isNull(competitors.removedAt))
    .orderBy(asc(competitors.id));
  return rows.map((row) => toCompetitorDto(row.competitor, row.recent));
}

/** Returns false if the competitor is tracked already. A removed one gets its history back. */
export async function trackCompetitor(db: Db, slug: string): Promise<boolean> {
  const added = await db
    .insert(competitors)
    .values({ slug, nextPollAt: FRONT_OF_QUEUE })
    .onConflictDoUpdate({
      target: competitors.slug,
      set: { removedAt: null, nextPollAt: FRONT_OF_QUEUE },
      setWhere: isNotNull(competitors.removedAt),
    })
    .returning({ id: competitors.id });
  return added.length > 0;
}

/** Returns false if the competitor is not tracked. */
export async function removeCompetitor(db: Db, slug: string): Promise<boolean> {
  const removed = await db
    .update(competitors)
    .set({ removedAt: new Date() })
    .where(and(eq(competitors.slug, slug), isNull(competitors.removedAt)))
    .returning({ id: competitors.id });
  return removed.length > 0;
}

/** Newest first. Returns null if the competitor is not tracked. */
export async function listSnapshots(
  db: Db,
  slug: string,
  options: { limit: number; before?: number | undefined; changedOnly: boolean },
): Promise<SnapshotDto[] | null> {
  const [competitor] = await db
    .select({ id: competitors.id })
    .from(competitors)
    .where(and(eq(competitors.slug, slug), isNull(competitors.removedAt)));
  if (!competitor) return null;

  const rows = await db
    .select({ poll: polls, version: listingVersions, change: changes })
    .from(polls)
    .leftJoin(listingVersions, eq(listingVersions.id, polls.versionId))
    .leftJoin(changes, eq(changes.pollId, polls.id))
    .where(
      and(
        eq(polls.competitorId, competitor.id),
        options.before === undefined ? undefined : lt(polls.id, options.before),
        options.changedOnly ? isNotNull(changes.id) : undefined,
      ),
    )
    .orderBy(desc(polls.id))
    .limit(options.limit);
  return rows.map(({ poll, version, change }) => toSnapshotDto(poll, version, change));
}
