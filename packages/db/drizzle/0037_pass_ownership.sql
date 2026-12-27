ALTER TABLE "application_authorizations" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "application_authorizations" ADD COLUMN "run_token" uuid;--> statement-breakpoint
ALTER TABLE "application_runs" ADD COLUMN "forms_opened" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "application_authorizations" ADD CONSTRAINT "application_authorizations_tenant_id_run_id_application_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."application_runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
GRANT UPDATE (forms_opened) ON application_runs TO wma_app;
