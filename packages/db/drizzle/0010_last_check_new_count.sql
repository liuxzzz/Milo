ALTER TABLE "milo"."investment_mandates" ADD COLUMN "last_check_new_count" integer;--> statement-breakpoint
-- Both old and new workers set checked_at when a check succeeds. Only a new
-- worker can fill in the actual insert count later in the same transaction.
CREATE FUNCTION milo.clear_last_check_new_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.last_check_new_count := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clear_last_check_new_count BEFORE UPDATE OF checked_at ON milo.investment_mandates
FOR EACH ROW EXECUTE FUNCTION milo.clear_last_check_new_count();
