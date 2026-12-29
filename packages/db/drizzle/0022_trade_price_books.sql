CREATE TABLE "milo"."trade_price_books" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"revision" uuid NOT NULL,
	"imported_at" timestamp (3) with time zone NOT NULL,
	"rows" jsonb NOT NULL,
	CONSTRAINT "trade_price_rows" CHECK (jsonb_typeof("milo"."trade_price_books"."rows") = 'array' AND jsonb_array_length("milo"."trade_price_books"."rows") <= 2000)
);
