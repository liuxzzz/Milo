CREATE SCHEMA "milo";
--> statement-breakpoint
CREATE TABLE "milo"."ledger_accounts" (
	"owner_id" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"currency" text,
	CONSTRAINT "ledger_accounts_owner_id_external_id_pk" PRIMARY KEY("owner_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "milo"."ledger_account_imports" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"imported_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "milo"."ledger_accounts" ADD CONSTRAINT "ledger_accounts_owner_id_ledger_account_imports_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "milo"."ledger_account_imports"("owner_id") ON DELETE cascade ON UPDATE no action;