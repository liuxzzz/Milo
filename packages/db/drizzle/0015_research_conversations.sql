CREATE TABLE "milo"."conversation_turns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sequence" bigserial NOT NULL,
	"turn" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "milo"."conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" text DEFAULT '新对话' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_attempt" uuid,
	"busy_until" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "milo"."conversation_turns" ADD CONSTRAINT "conversation_turns_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "milo"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_turn_order" ON "milo"."conversation_turns" USING btree ("conversation_id","sequence");