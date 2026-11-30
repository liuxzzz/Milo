ALTER TABLE "milo"."filing_decisions" ADD COLUMN "follow_up_question" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD COLUMN "prior_decision_id" uuid;--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD COLUMN "follow_up_summary" text;--> statement-breakpoint
ALTER TABLE "milo"."investment_mandates" ADD COLUMN "leased_decision_id" uuid;--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD CONSTRAINT "mandate_findings_prior_decision_id_filing_decisions_id_fk" FOREIGN KEY ("prior_decision_id") REFERENCES "milo"."filing_decisions"("id") ON DELETE no action ON UPDATE no action;