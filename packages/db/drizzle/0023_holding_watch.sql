CREATE TABLE "milo"."holding_alerts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"previous" timestamp (3) with time zone NOT NULL,
	"current" timestamp (3) with time zone NOT NULL,
	"source" text NOT NULL,
	"result" jsonb NOT NULL,
	"read_at" timestamp (3) with time zone,
	CONSTRAINT "holding_alert_snapshot" UNIQUE("owner_id","current"),
	CONSTRAINT "holding_alert_order" CHECK ("milo"."holding_alerts"."previous"<"milo"."holding_alerts"."current" AND "milo"."holding_alerts"."source" IN ('ths','csv'))
);
--> statement-breakpoint
CREATE TABLE "milo"."holding_watches" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"revision" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"through" timestamp (3) with time zone,
	"last" jsonb,
	CONSTRAINT "holding_watch_cursor" CHECK (("milo"."holding_watches"."enabled" OR "milo"."holding_watches"."through" IS NULL) AND ("milo"."holding_watches"."last" IS NULL OR "milo"."holding_watches"."through" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "milo"."holding_alerts" ADD CONSTRAINT "holding_alerts_owner_id_holding_watches_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "milo"."holding_watches"("owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "holding_alert_unread" ON "milo"."holding_alerts" USING btree ("owner_id") WHERE "milo"."holding_alerts"."read_at" IS NULL;