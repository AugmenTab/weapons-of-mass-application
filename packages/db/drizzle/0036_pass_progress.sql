CREATE TABLE "application_visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"opening_id" uuid,
	"packet_id" uuid,
	"result" text NOT NULL,
	"why" text,
	"asks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_runs" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "application_runs" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "application_runs" ADD CONSTRAINT "application_runs_tenant_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "application_visits" ADD CONSTRAINT "application_visits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_visits" ADD CONSTRAINT "application_visits_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_visits" ADD CONSTRAINT "application_visits_tenant_id_run_id_application_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."application_runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_visits" ADD CONSTRAINT "application_visits_tenant_id_lead_id_leads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","lead_id") REFERENCES "public"."leads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_visits" ADD CONSTRAINT "application_visits_tenant_id_opening_id_openings_tenant_id_id_fk" FOREIGN KEY ("tenant_id","opening_id") REFERENCES "public"."openings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_visits" ADD CONSTRAINT "application_visits_tenant_id_packet_id_application_packets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","packet_id") REFERENCES "public"."application_packets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_visits_by_time" ON "application_visits" USING btree ("tenant_id","user_id","at");--> statement-breakpoint
ALTER TABLE application_visits ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE application_visits FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON application_visits FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON application_visits FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON application_visits FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON application_visits FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON application_visits FROM wma_app;--> statement-breakpoint
GRANT UPDATE (lease_token, lease_until) ON application_runs TO wma_app;
