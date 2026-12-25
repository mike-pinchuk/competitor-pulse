import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { FieldChange } from "../listing/evaluate.ts";
import type { ListingField } from "../listing/normalize.ts";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const pollOutcome = pgEnum("poll_outcome", ["ok", "incomplete", "not_listed", "failed"]);
export const changeKind = pgEnum("change_kind", ["updated", "delisted", "relisted"]);
export const summaryStatus = pgEnum("summary_status", [
  "pending",
  "ready",
  "failed",
  "cap_reached",
]);

/** Current state of each competitor. `next_poll_at` makes this table the polling queue as well. */
export const competitors = pgTable(
  "competitors",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    slug: text("slug").notNull().unique(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    /** Soft delete: the history survives, and continues if the competitor is added again. */
    removedAt: timestamptz("removed_at"),
    nextPollAt: timestamptz("next_poll_at").notNull(),
    lastPolledAt: timestamptz("last_polled_at"),
    lastOutcome: pollOutcome("last_outcome"),
    /** Last known listing. It is kept while the competitor is delisted. */
    currentVersionId: integer("current_version_id"),
    isListed: boolean("is_listed").notNull().default(false),
  },
  (t) => [index("competitors_queue_idx").on(t.nextPollAt).where(sql`${t.removedAt} is null`)],
);

/** Each distinct normalised listing, stored once. Polls only point to it. */
export const listingVersions = pgTable(
  "listing_versions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    competitorId: integer("competitor_id")
      .notNull()
      .references(() => competitors.id),
    contentHash: text("content_hash").notNull(),
    title: text("title"),
    tagline: text("tagline"),
    price: text("price"),
    description: text("description"),
    firstSeenAt: timestamptz("first_seen_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("listing_versions_content_idx").on(t.competitorId, t.contentHash)],
);

/** One narrow row per poll, including unchanged and failed ones (~35M rows in 90 days). */
export const polls = pgTable(
  "polls",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    competitorId: integer("competitor_id")
      .notNull()
      .references(() => competitors.id),
    fetchedAt: timestamptz("fetched_at").notNull(),
    outcome: pollOutcome("outcome").notNull(),
    versionId: integer("version_id").references(() => listingVersions.id),
    /** The first listing we ever saw: there was nothing to compare it with. */
    isBaseline: boolean("is_baseline").notNull().default(false),
    missingFields: text("missing_fields").array().$type<ListingField[]>(),
    error: text("error"),
  },
  (t) => [
    index("polls_timeline_idx").on(t.competitorId, t.id),
    // Rows arrive in time order, so a tiny BRIN index is enough for the retention job.
    index("polls_retention_idx").using("brin", t.fetchedAt),
  ],
);

/** A change that matters. Rows with status `pending` are the queue of the summarizer. */
export const changes = pgTable(
  "changes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    pollId: bigint("poll_id", { mode: "number" })
      .notNull()
      .unique()
      .references(() => polls.id, { onDelete: "cascade" }),
    competitorId: integer("competitor_id")
      .notNull()
      .references(() => competitors.id),
    detectedAt: timestamptz("detected_at").notNull(),
    kind: changeKind("kind").notNull(),
    diff: jsonb("diff").$type<FieldChange[]>().notNull(),
    fromVersionId: integer("from_version_id"),
    toVersionId: integer("to_version_id"),
    summaryStatus: summaryStatus("summary_status").notNull(),
    summary: text("summary"),
    summaryError: text("summary_error"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamptz("next_attempt_at").notNull(),
  },
  (t) => [
    index("changes_competitor_idx").on(t.competitorId, t.detectedAt),
    index("changes_detected_idx").on(t.detectedAt),
    index("changes_pending_idx")
      .on(t.detectedAt)
      .where(sql`${t.summaryStatus} = 'pending'`),
  ],
);

/** Number of LLM requests per UTC day. It enforces the daily cap. */
export const llmUsage = pgTable("llm_usage", {
  day: date("day").primaryKey(),
  calls: integer("calls").notNull(),
});
