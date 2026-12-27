CREATE TABLE "milo"."periodic_editions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"cadence" text NOT NULL,
	"revision" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"read_at" timestamp (3) with time zone,
	"alert" boolean NOT NULL,
	"body" jsonb NOT NULL,
	CONSTRAINT "periodic_edition_period" UNIQUE("owner_id","cadence","start_date"),
	CONSTRAINT "periodic_range" CHECK ("milo"."periodic_editions"."start_date" <= "milo"."periodic_editions"."end_date"),
	CONSTRAINT "periodic_body" CHECK (coalesce("milo"."periodic_editions"."body"->>'kind' = 'ready' or ("milo"."periodic_editions"."body"->>'kind' = 'missing' and "milo"."periodic_editions"."alert"), false))
);
--> statement-breakpoint
CREATE TABLE "milo"."periodic_plans" (
	"owner_id" text NOT NULL,
	"cadence" text NOT NULL,
	"enabled" boolean NOT NULL,
	"revision" uuid NOT NULL,
	"next_due_at" timestamp (3) with time zone,
	"alert_mode" text NOT NULL,
	CONSTRAINT "periodic_plans_owner_id_cadence_pk" PRIMARY KEY("owner_id","cadence"),
	CONSTRAINT "periodic_cadence" CHECK ("milo"."periodic_plans"."cadence" in ('weekly', 'monthly')),
	CONSTRAINT "periodic_due" CHECK ("milo"."periodic_plans"."enabled" = ("milo"."periodic_plans"."next_due_at" is not null)),
	CONSTRAINT "periodic_alert_mode" CHECK ("milo"."periodic_plans"."alert_mode" in ('all', 'deviations'))
);
--> statement-breakpoint
ALTER TABLE "milo"."periodic_editions" ADD CONSTRAINT "periodic_edition_plan" FOREIGN KEY ("owner_id","cadence") REFERENCES "milo"."periodic_plans"("owner_id","cadence") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "periodic_inbox" ON "milo"."periodic_editions" USING btree ("owner_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "periodic_missing" ON "milo"."periodic_editions" USING btree ("owner_id","cadence","start_date") WHERE "milo"."periodic_editions"."body"->>'kind' = 'missing';
