CREATE TABLE "milo"."chat_mandate_receipts" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"command_digest" text NOT NULL,
	"outcome" text NOT NULL,
	"mandate_id" uuid
);
--> statement-breakpoint
ALTER TABLE "milo"."chat_mandate_receipts" ADD CONSTRAINT "chat_mandate_receipts_mandate_id_investment_mandates_id_fk" FOREIGN KEY ("mandate_id") REFERENCES "milo"."investment_mandates"("id") ON DELETE set null ON UPDATE no action;