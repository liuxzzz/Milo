CREATE TABLE "milo"."ths_month_history" (
	"owner_id" text NOT NULL,
	"month" text NOT NULL,
	"through" date NOT NULL,
	"revision" uuid NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"accounts" jsonb NOT NULL,
	CONSTRAINT "ths_month_history_owner_id_month_revision_pk" PRIMARY KEY("owner_id","month","revision")
);
--> statement-breakpoint
CREATE TABLE "milo"."ths_months" (
	"owner_id" text NOT NULL,
	"month" text NOT NULL,
	"through" date NOT NULL,
	"revision" uuid NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"accounts" jsonb NOT NULL,
	"account_count" integer NOT NULL,
	"transaction_count" integer NOT NULL,
	CONSTRAINT "ths_months_owner_id_month_pk" PRIMARY KEY("owner_id","month"),
	CONSTRAINT "ths_months_period" CHECK ("milo"."ths_months"."month" = to_char("milo"."ths_months"."through", 'YYYY-MM')),
	CONSTRAINT "ths_months_counts" CHECK ("milo"."ths_months"."account_count" = jsonb_array_length("milo"."ths_months"."accounts") and "milo"."ths_months"."transaction_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "milo"."ths_month_history" ADD CONSTRAINT "ths_month_history_owner_id_month_ths_months_owner_id_month_fk" FOREIGN KEY ("owner_id","month") REFERENCES "milo"."ths_months"("owner_id","month") ON DELETE cascade ON UPDATE no action;