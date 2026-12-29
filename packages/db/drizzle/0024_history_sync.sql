CREATE TABLE "milo"."history_syncs" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"plan" jsonb NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"next_at" timestamp (3) with time zone NOT NULL,
	"completed" integer NOT NULL,
	"failure" text,
	"attempt" uuid,
	"tries" integer NOT NULL,
	CONSTRAINT "history_sync_state" CHECK ("milo"."history_syncs"."status" IN ('waiting','running','stopped','failed','completed') AND ("milo"."history_syncs"."status"='running')=("milo"."history_syncs"."attempt" IS NOT NULL) AND ("milo"."history_syncs"."status"='failed')=("milo"."history_syncs"."failure" IS NOT NULL)),
	CONSTRAINT "history_sync_counts" CHECK ("milo"."history_syncs"."completed" BETWEEN 0 AND 13 AND "milo"."history_syncs"."tries" BETWEEN 0 AND 2)
);
