CREATE TYPE "public"."change_kind" AS ENUM('updated', 'delisted', 'relisted');--> statement-breakpoint
CREATE TYPE "public"."poll_outcome" AS ENUM('ok', 'incomplete', 'not_listed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."summary_status" AS ENUM('pending', 'ready', 'failed', 'cap_reached');--> statement-breakpoint
CREATE TABLE "changes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"poll_id" bigint NOT NULL,
	"competitor_id" integer NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"kind" "change_kind" NOT NULL,
	"diff" jsonb NOT NULL,
	"from_version_id" integer,
	"to_version_id" integer,
	"summary_status" "summary_status" NOT NULL,
	"summary" text,
	"summary_error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	CONSTRAINT "changes_poll_id_unique" UNIQUE("poll_id")
);
--> statement-breakpoint
CREATE TABLE "competitors" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "competitors_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"next_poll_at" timestamp with time zone NOT NULL,
	"last_polled_at" timestamp with time zone,
	"last_outcome" "poll_outcome",
	"current_version_id" integer,
	"is_listed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "competitors_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "listing_versions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "listing_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"competitor_id" integer NOT NULL,
	"content_hash" text NOT NULL,
	"title" text,
	"tagline" text,
	"price" text,
	"description" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_usage" (
	"day" date PRIMARY KEY NOT NULL,
	"calls" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "polls" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "polls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"competitor_id" integer NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"outcome" "poll_outcome" NOT NULL,
	"version_id" integer,
	"is_baseline" boolean DEFAULT false NOT NULL,
	"missing_fields" text[],
	"error" text
);
--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_poll_id_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."polls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_competitor_id_competitors_id_fk" FOREIGN KEY ("competitor_id") REFERENCES "public"."competitors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_versions" ADD CONSTRAINT "listing_versions_competitor_id_competitors_id_fk" FOREIGN KEY ("competitor_id") REFERENCES "public"."competitors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "polls" ADD CONSTRAINT "polls_competitor_id_competitors_id_fk" FOREIGN KEY ("competitor_id") REFERENCES "public"."competitors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "polls" ADD CONSTRAINT "polls_version_id_listing_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."listing_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "changes_competitor_idx" ON "changes" USING btree ("competitor_id","detected_at");--> statement-breakpoint
CREATE INDEX "changes_detected_idx" ON "changes" USING btree ("detected_at");--> statement-breakpoint
CREATE INDEX "changes_pending_idx" ON "changes" USING btree ("detected_at") WHERE "changes"."summary_status" = 'pending';--> statement-breakpoint
CREATE INDEX "competitors_queue_idx" ON "competitors" USING btree ("next_poll_at") WHERE "competitors"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "listing_versions_content_idx" ON "listing_versions" USING btree ("competitor_id","content_hash");--> statement-breakpoint
CREATE INDEX "polls_timeline_idx" ON "polls" USING btree ("competitor_id","id");--> statement-breakpoint
CREATE INDEX "polls_retention_idx" ON "polls" USING brin ("fetched_at");