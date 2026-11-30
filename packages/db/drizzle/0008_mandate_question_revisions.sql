CREATE TABLE "milo"."mandate_question_revisions" (
	"request_id" uuid,
	"mandate_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"question" text NOT NULL,
	CONSTRAINT "mandate_question_revisions_mandate_id_revision_pk" PRIMARY KEY("mandate_id","revision"),
	CONSTRAINT "mandate_question_revisions_request_id_unique" UNIQUE("request_id"),
	CONSTRAINT "mandate_question_positive_revision" CHECK ("milo"."mandate_question_revisions"."revision" > 0)
);
--> statement-breakpoint
-- Old workers lock the mandate before publishing a finding.
ALTER TABLE "milo"."investment_mandates" ADD COLUMN "question_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "milo"."mandate_findings" ADD COLUMN "question_at_review" text;--> statement-breakpoint
ALTER TABLE "milo"."mandate_question_revisions" ADD CONSTRAINT "mandate_question_revisions_mandate_id_investment_mandates_id_fk" FOREIGN KEY ("mandate_id") REFERENCES "milo"."investment_mandates"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Before this migration, a mandate's main question was immutable.
INSERT INTO milo.mandate_question_revisions (mandate_id, revision, question)
SELECT id, 1, question FROM milo.investment_mandates;
--> statement-breakpoint
UPDATE milo.mandate_findings AS finding SET question_at_review = mandate.question
FROM milo.investment_mandates AS mandate WHERE mandate.id = finding.mandate_id;
--> statement-breakpoint
ALTER TABLE milo.mandate_findings ALTER COLUMN question_at_review SET NOT NULL;
--> statement-breakpoint
-- Both the source checkout and older trial packages can write the same volume.
CREATE FUNCTION milo.save_initial_mandate_question() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO milo.mandate_question_revisions (mandate_id, revision, question)
  VALUES (NEW.id, 1, NEW.question);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER save_initial_mandate_question AFTER INSERT ON milo.investment_mandates
FOR EACH ROW EXECUTE FUNCTION milo.save_initial_mandate_question();
--> statement-breakpoint
CREATE FUNCTION milo.save_legacy_finding_question() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT question INTO STRICT NEW.question_at_review FROM milo.investment_mandates
  WHERE id = NEW.mandate_id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER save_legacy_finding_question BEFORE INSERT ON milo.mandate_findings
FOR EACH ROW WHEN (NEW.question_at_review IS NULL)
EXECUTE FUNCTION milo.save_legacy_finding_question();
