ALTER TABLE "milo"."ledger_accounts" ADD COLUMN "source_as_of" text;--> statement-breakpoint
ALTER TABLE "milo"."ledger_accounts" ADD COLUMN "holdings" jsonb;--> statement-breakpoint
ALTER TABLE "milo"."ledger_accounts" ADD CONSTRAINT "ledger_holdings_array" CHECK (jsonb_typeof("milo"."ledger_accounts"."holdings") = 'array');