CREATE TABLE "lead_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"evaluation_id" uuid NOT NULL,
	"body" jsonb NOT NULL,
	"decided_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"manifest_id" uuid NOT NULL,
	"ruleset" text NOT NULL,
	"input" jsonb NOT NULL,
	"input_sha256" text NOT NULL,
	"result" jsonb NOT NULL,
	"result_sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_evaluations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lead_evaluations_number_key" UNIQUE("tenant_id","lead_id","number")
);
--> statement-breakpoint
CREATE TABLE "lead_extractions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"observation_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"body" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_extractions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lead_extractions_revision_key" UNIQUE("tenant_id","observation_id","revision")
);
--> statement-breakpoint
CREATE TABLE "lead_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"request_key" text NOT NULL,
	"request_sha256" text NOT NULL,
	"kind" text NOT NULL,
	"method" text NOT NULL,
	"observed_at" timestamp (3) with time zone NOT NULL,
	"body" text,
	"sha256" text,
	"outcome" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_observations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lead_observations_sequence_key" UNIQUE("tenant_id","source_id","sequence"),
	CONSTRAINT "lead_observations_request_key" UNIQUE("tenant_id","user_id","request_key"),
	CONSTRAINT "lead_observations_kind_check" CHECK ("lead_observations"."kind" in ('capture','failure')),
	CONSTRAINT "lead_observations_body_check" CHECK (("lead_observations"."kind" = 'capture') = ("lead_observations"."body" is not null and "lead_observations"."sha256" is not null and "lead_observations"."outcome" is null))
);
--> statement-breakpoint
CREATE TABLE "lead_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"role" text NOT NULL,
	"locator_kind" text NOT NULL,
	"locator" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_sources_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lead_sources_locator_key" UNIQUE("tenant_id","lead_id","locator_kind","locator"),
	CONSTRAINT "lead_sources_kind_check" CHECK ("lead_sources"."locator_kind" in ('url','key'))
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"request_key" text NOT NULL,
	"request_sha256" text NOT NULL,
	"label" text NOT NULL,
	"context" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leads_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "leads_request_key" UNIQUE("tenant_id","user_id","request_key")
);
--> statement-breakpoint
ALTER TABLE "lead_decisions" ADD CONSTRAINT "lead_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_decisions" ADD CONSTRAINT "lead_decisions_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_decisions" ADD CONSTRAINT "lead_decisions_tenant_id_evaluation_id_lead_evaluations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","evaluation_id") REFERENCES "public"."lead_evaluations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_evaluations" ADD CONSTRAINT "lead_evaluations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_evaluations" ADD CONSTRAINT "lead_evaluations_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_evaluations" ADD CONSTRAINT "lead_evaluations_tenant_id_lead_id_leads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","lead_id") REFERENCES "public"."leads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_evaluations" ADD CONSTRAINT "lead_evaluations_tenant_id_manifest_id_profile_manifests_tenant_id_id_fk" FOREIGN KEY ("tenant_id","manifest_id") REFERENCES "public"."profile_manifests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_extractions" ADD CONSTRAINT "lead_extractions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_extractions" ADD CONSTRAINT "lead_extractions_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_extractions" ADD CONSTRAINT "lead_extractions_tenant_id_observation_id_lead_observations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","observation_id") REFERENCES "public"."lead_observations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_observations" ADD CONSTRAINT "lead_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_observations" ADD CONSTRAINT "lead_observations_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_observations" ADD CONSTRAINT "lead_observations_tenant_id_source_id_lead_sources_tenant_id_id_fk" FOREIGN KEY ("tenant_id","source_id") REFERENCES "public"."lead_sources"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_sources" ADD CONSTRAINT "lead_sources_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_sources" ADD CONSTRAINT "lead_sources_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_sources" ADD CONSTRAINT "lead_sources_tenant_id_lead_id_leads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","lead_id") REFERENCES "public"."leads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE leads FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON leads FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON leads FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON leads FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON leads FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE lead_sources ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE lead_sources FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON lead_sources FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON lead_sources FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON lead_sources FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON lead_sources FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE lead_observations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE lead_observations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON lead_observations FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON lead_observations FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON lead_observations FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON lead_observations FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE lead_extractions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE lead_extractions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON lead_extractions FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON lead_extractions FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON lead_extractions FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON lead_extractions FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE lead_evaluations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE lead_evaluations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON lead_evaluations FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON lead_evaluations FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON lead_evaluations FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON lead_evaluations FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE lead_decisions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE lead_decisions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON lead_decisions FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON lead_decisions FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON lead_decisions FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON lead_decisions FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- Evidence, readings, evaluations and decisions are history: the application adds, never rewrites.
REVOKE UPDATE, DELETE, TRUNCATE ON leads, lead_sources, lead_observations, lead_extractions, lead_evaluations, lead_decisions FROM wma_app;--> statement-breakpoint
GRANT UPDATE (context, version) ON leads TO wma_app;
