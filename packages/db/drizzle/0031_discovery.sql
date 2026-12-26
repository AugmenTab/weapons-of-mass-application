CREATE TABLE "discovery_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"ledger_key" text NOT NULL,
	"board" text,
	"source_id" uuid NOT NULL,
	"state" text NOT NULL,
	"content_sha256" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "discovery_aliases_key" UNIQUE("tenant_id","user_id","key"),
	CONSTRAINT "discovery_aliases_state_check" CHECK ("discovery_aliases"."state" in ('listed','missing','unresolved'))
);
--> statement-breakpoint
CREATE TABLE "discovery_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"detail" text,
	"counts" jsonb NOT NULL,
	"items" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_outcomes_source_key" UNIQUE("tenant_id","run_id","source"),
	CONSTRAINT "discovery_outcomes_status_check" CHECK ("discovery_outcomes"."status" in ('ok','partial','failed','stale','missing'))
);
--> statement-breakpoint
CREATE TABLE "discovery_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"run_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_receipts_digest_key" UNIQUE("tenant_id","user_id","digest")
);
--> statement-breakpoint
CREATE TABLE "discovery_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"slot" text,
	"status" text DEFAULT 'running' NOT NULL,
	"lease_token" uuid NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "discovery_runs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "discovery_runs_status_check" CHECK ("discovery_runs"."status" in ('running','finished','partial','stopped','failed','abandoned'))
);
--> statement-breakpoint
ALTER TABLE "discovery_aliases" ADD CONSTRAINT "discovery_aliases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_aliases" ADD CONSTRAINT "discovery_aliases_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_aliases" ADD CONSTRAINT "discovery_aliases_tenant_id_source_id_lead_sources_tenant_id_id_fk" FOREIGN KEY ("tenant_id","source_id") REFERENCES "public"."lead_sources"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_outcomes" ADD CONSTRAINT "discovery_outcomes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_outcomes" ADD CONSTRAINT "discovery_outcomes_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_outcomes" ADD CONSTRAINT "discovery_outcomes_tenant_id_run_id_discovery_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."discovery_runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_receipts" ADD CONSTRAINT "discovery_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_receipts" ADD CONSTRAINT "discovery_receipts_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_receipts" ADD CONSTRAINT "discovery_receipts_tenant_id_run_id_discovery_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."discovery_runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "discovery_runs_one_running" ON "discovery_runs" USING btree ("tenant_id","user_id") WHERE "discovery_runs"."status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "discovery_runs_slot_done" ON "discovery_runs" USING btree ("tenant_id","user_id","slot") WHERE "discovery_runs"."status" in ('finished','partial');--> statement-breakpoint
ALTER TABLE discovery_runs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE discovery_runs FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON discovery_runs FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON discovery_runs FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON discovery_runs FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON discovery_runs FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE discovery_outcomes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE discovery_outcomes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON discovery_outcomes FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON discovery_outcomes FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON discovery_outcomes FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON discovery_outcomes FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE discovery_aliases ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE discovery_aliases FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON discovery_aliases FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON discovery_aliases FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON discovery_aliases FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON discovery_aliases FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE discovery_receipts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE discovery_receipts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON discovery_receipts FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON discovery_receipts FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON discovery_receipts FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON discovery_receipts FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON discovery_runs, discovery_outcomes, discovery_aliases, discovery_receipts FROM wma_app;--> statement-breakpoint
GRANT UPDATE (status, lease_until, finished_at) ON discovery_runs TO wma_app;--> statement-breakpoint
GRANT UPDATE (state, board, content_sha256, last_seen_at) ON discovery_aliases TO wma_app;
