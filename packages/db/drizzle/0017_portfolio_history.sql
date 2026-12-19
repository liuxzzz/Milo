CREATE TABLE "milo"."ledger_history" (
	"owner_id" text NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"accounts" jsonb NOT NULL,
	CONSTRAINT "ledger_history_owner_id_imported_at_pk" PRIMARY KEY("owner_id","imported_at"),
	CONSTRAINT "ledger_history_accounts_array" CHECK (jsonb_typeof("milo"."ledger_history"."accounts") = 'array')
);
--> statement-breakpoint
CREATE TABLE "milo"."trade_journals" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"revision" uuid NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"entries" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "milo"."ledger_account_imports" ADD COLUMN "source" text DEFAULT 'ths' NOT NULL;--> statement-breakpoint
ALTER TABLE "milo"."ledger_history" ADD CONSTRAINT "ledger_history_owner_id_ledger_account_imports_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "milo"."ledger_account_imports"("owner_id") ON DELETE cascade ON UPDATE no action;