CREATE TABLE "milo"."mandate_findings" (
	"mandate_id" uuid NOT NULL,
	"accession" text NOT NULL,
	"filed_on" text NOT NULL,
	"evidence" jsonb NOT NULL,
	CONSTRAINT "mandate_findings_mandate_id_accession_pk" PRIMARY KEY("mandate_id","accession")
);
--> statement-breakpoint
CREATE TABLE "milo"."investment_mandates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cik" text NOT NULL,
	"question" text NOT NULL,
	"cadence" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	"next_check_at" timestamp with time zone DEFAULT now(),
	"last_check_failed" boolean DEFAULT false NOT NULL,
	"latest_accession" text,
	"lease" uuid,
	"lease_expires_at" timestamp with time zone,
	CONSTRAINT "mandate_status" CHECK ("milo"."investment_mandates"."status" in ('active', 'paused', 'stopped')),
	CONSTRAINT "mandate_cadence" CHECK ("milo"."investment_mandates"."cadence" in ('daily', 'weekly'))
);
--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD CONSTRAINT "mandate_findings_mandate_id_investment_mandates_id_fk" FOREIGN KEY ("mandate_id") REFERENCES "milo"."investment_mandates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mandate_recent_findings" ON "milo"."mandate_findings" USING btree ("mandate_id","filed_on","accession");--> statement-breakpoint
CREATE INDEX "mandate_due" ON "milo"."investment_mandates" USING btree ("status","next_check_at");