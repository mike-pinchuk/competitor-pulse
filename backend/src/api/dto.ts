import type { changes, competitors, listingVersions, polls } from "../db/schema.ts";
import type { FieldChange } from "../listing/evaluate.ts";
import type { ListingField } from "../listing/normalize.ts";

type Competitor = typeof competitors.$inferSelect;
type Poll = typeof polls.$inferSelect;
type Version = typeof listingVersions.$inferSelect;
type Change = typeof changes.$inferSelect;

type CompetitorStatus = "pending" | "not_found" | "ok" | "incomplete" | "not_listed" | "failed";

export type CompetitorDto = {
  id: string;
  status: CompetitorStatus;
  lastCheckedAt: string | null;
  changesLast24h: number;
  lastChangeAt: string | null;
};

type SummaryStatus = "ready" | "pending" | "failed" | "cap_reached" | "not_needed";

export type SnapshotDto = {
  pollId: number;
  fetchedAt: string;
  outcome: "ok" | "incomplete" | "not_listed" | "failed";
  title: string | null;
  tagline: string | null;
  price: string | null;
  description: string | null;
  /** Fields that the source did not send. Their values above are the last known ones. */
  missingFields: ListingField[];
  changed: boolean;
  changes: FieldChange[];
  summary: string | null;
  summaryStatus: SummaryStatus;
  /** Why there is no summary, as a sentence for the user. `null` when there is one. */
  summaryNote: string | null;
};

export function toCompetitorDto(
  competitor: Competitor,
  recentChanges: { total: number; lastAt: Date | null } | null,
): CompetitorDto {
  return {
    id: competitor.slug,
    status: competitorStatus(competitor),
    lastCheckedAt: competitor.lastPolledAt?.toISOString() ?? null,
    changesLast24h: recentChanges?.total ?? 0,
    lastChangeAt: recentChanges?.lastAt?.toISOString() ?? null,
  };
}

function competitorStatus(competitor: Competitor): CompetitorStatus {
  if (competitor.lastOutcome === null) return "pending";
  if (competitor.lastOutcome === "not_listed" && competitor.currentVersionId === null) {
    return "not_found";
  }
  return competitor.lastOutcome;
}

export function toSnapshotDto(
  poll: Poll,
  version: Version | null,
  change: Change | null,
): SnapshotDto {
  return {
    pollId: poll.id,
    fetchedAt: poll.fetchedAt.toISOString(),
    outcome: poll.outcome,
    title: version?.title ?? null,
    tagline: version?.tagline ?? null,
    price: version?.price ?? null,
    description: version?.description ?? null,
    missingFields: poll.missingFields ?? [],
    changed: change !== null,
    changes: change?.diff ?? [],
    summary: change?.summary ?? null,
    summaryStatus: change?.summaryStatus ?? "not_needed",
    summaryNote: summaryNote(poll, change),
  };
}

function summaryNote(poll: Poll, change: Change | null): string | null {
  if (change) {
    switch (change.summaryStatus) {
      case "ready":
        return null;
      case "pending":
        return change.summaryError
          ? `Summary delayed: ${change.summaryError}. Trying again soon.`
          : "The summary is being written.";
      case "failed":
        return `No summary: ${change.summaryError ?? "the AI service failed"}.`;
      case "cap_reached":
        return "No summary: the daily limit of AI summaries was reached.";
    }
  }
  if (poll.outcome === "failed") return `Check failed: ${poll.error ?? "unknown error"}.`;
  if (poll.outcome === "not_listed") return "Not listed at the source.";
  if (poll.isBaseline) return "First snapshot: nothing to compare it with yet.";
  return "No change since previous snapshot.";
}
