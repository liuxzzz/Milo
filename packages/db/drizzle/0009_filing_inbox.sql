-- Earlier versions recorded only the filing date, with no collection or read history.
ALTER TABLE "milo"."mandate_findings" ADD COLUMN "collected_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD COLUMN "is_read" boolean;--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ALTER COLUMN "collected_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ALTER COLUMN "is_read" SET DEFAULT false;--> statement-breakpoint
CREATE INDEX "filing_inbox_order" ON "milo"."mandate_findings" USING btree ("collected_at" DESC NULLS LAST,"filed_on" DESC NULLS LAST,"mandate_id" DESC NULLS LAST,"accession" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "filing_inbox_unread" ON "milo"."mandate_findings" USING btree ("collected_at" DESC NULLS LAST,"filed_on" DESC NULLS LAST,"mandate_id" DESC NULLS LAST,"accession" DESC NULLS LAST) WHERE "milo"."mandate_findings"."is_read" = false;
