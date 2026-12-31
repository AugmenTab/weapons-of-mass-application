CREATE TABLE "posting_rejections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "posting_rejections" ADD CONSTRAINT "posting_rejections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_rejections" ADD CONSTRAINT "posting_rejections_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_rejections" ADD CONSTRAINT "posting_rejections_tenant_id_lead_id_leads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","lead_id") REFERENCES "public"."leads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "posting_rejections_one_held" ON "posting_rejections" USING btree ("tenant_id","user_id","lead_id") WHERE "posting_rejections"."withdrawn_at" is null;--> statement-breakpoint
ALTER TABLE posting_rejections ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE posting_rejections FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON posting_rejections FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON posting_rejections FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON posting_rejections FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON posting_rejections FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- A rejection is ended and not rewritten.
REVOKE UPDATE, DELETE, TRUNCATE ON posting_rejections FROM wma_app;--> statement-breakpoint
GRANT UPDATE (withdrawn_at) ON posting_rejections TO wma_app;
