-- The order in which relations, checks and answers are recorded, also inside one transaction.
-- The column is added without its default first: with it, earlier rows would get numbers in the
-- order they happen to lie on disk. They keep none, since their order may not be known.
CREATE SEQUENCE "public"."verification_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
ALTER TABLE "organization_relations" ADD COLUMN "seq" bigint;--> statement-breakpoint
ALTER TABLE "organization_relations" ALTER COLUMN "seq" SET DEFAULT nextval('verification_seq');--> statement-breakpoint
ALTER TABLE "verification_answers" ADD COLUMN "seq" bigint;--> statement-breakpoint
ALTER TABLE "verification_answers" ALTER COLUMN "seq" SET DEFAULT nextval('verification_seq');--> statement-breakpoint
ALTER TABLE "verification_checks" ADD COLUMN "seq" bigint;--> statement-breakpoint
ALTER TABLE "verification_checks" ALTER COLUMN "seq" SET DEFAULT nextval('verification_seq');--> statement-breakpoint
GRANT USAGE ON SEQUENCE verification_seq TO wma_app;
