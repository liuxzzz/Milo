CREATE TABLE "milo"."issuer_thesis_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"issuer_id" text NOT NULL,
	"revision" integer NOT NULL,
	"rationale" text NOT NULL,
	"review_question" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issuer_thesis_version" UNIQUE("source","issuer_id","revision"),
	CONSTRAINT "issuer_thesis_key" CHECK (("milo"."issuer_thesis_revisions"."source" = 'sec' and "milo"."issuer_thesis_revisions"."issuer_id" ~ '^[0-9]{10}$' and "milo"."issuer_thesis_revisions"."issuer_id" <> '0000000000') or ("milo"."issuer_thesis_revisions"."source" = 'smic' and "milo"."issuer_thesis_revisions"."issuer_id" = '688981')),
	CONSTRAINT "issuer_thesis_positive_revision" CHECK ("milo"."issuer_thesis_revisions"."revision" > 0),
	CONSTRAINT "issuer_thesis_rationale_length" CHECK (char_length("milo"."issuer_thesis_revisions"."rationale") between 1 and 2000),
	CONSTRAINT "issuer_thesis_question_length" CHECK (char_length("milo"."issuer_thesis_revisions"."review_question") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD COLUMN "thesis_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD CONSTRAINT "mandate_findings_thesis_revision_id_issuer_thesis_revisions_id_fk" FOREIGN KEY ("thesis_revision_id") REFERENCES "milo"."issuer_thesis_revisions"("id") ON DELETE no action ON UPDATE no action;