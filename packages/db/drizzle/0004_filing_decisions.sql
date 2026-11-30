CREATE TABLE "milo"."filing_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"sequence" bigserial NOT NULL,
	"mandate_id" uuid NOT NULL,
	"accession" text NOT NULL,
	"assessment" text NOT NULL,
	"note" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "filing_decision_assessment" CHECK ("milo"."filing_decisions"."assessment" in ('keep', 'revisit', 'insufficient'))
);
--> statement-breakpoint
ALTER TABLE "milo"."filing_decisions" ADD CONSTRAINT "filing_decisions_mandate_id_accession_mandate_findings_mandate_id_accession_fk" FOREIGN KEY ("mandate_id","accession") REFERENCES "milo"."mandate_findings"("mandate_id","accession") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_timeline" ON "milo"."filing_decisions" USING btree ("mandate_id","sequence");--> statement-breakpoint
CREATE INDEX "filing_latest_decision" ON "milo"."filing_decisions" USING btree ("mandate_id","accession","sequence");