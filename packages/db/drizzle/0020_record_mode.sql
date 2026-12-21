CREATE TABLE "capability_denials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"surface" text NOT NULL,
	"category" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "capability_denials_at_idx" ON "capability_denials" USING btree ("at");--> statement-breakpoint
-- Default privileges granted all four verbs to wma_app; the audit is insert-and-read only.
REVOKE UPDATE, DELETE, TRUNCATE ON capability_denials FROM wma_app;--> statement-breakpoint
GRANT SELECT, INSERT ON capability_denials TO wma_app;
