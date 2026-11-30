CREATE TABLE "milo"."investment_profiles" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"revision" uuid NOT NULL,
	"profile" jsonb
);
