CREATE TABLE "milo"."chat_research_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"issuer_id" text NOT NULL,
	"rationale" text NOT NULL,
	"review_question" text NOT NULL,
	"expected_revision" integer NOT NULL,
	"filing" jsonb,
	"assessment" text,
	"prior_decision_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
