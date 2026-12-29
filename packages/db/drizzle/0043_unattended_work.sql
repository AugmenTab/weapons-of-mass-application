CREATE TABLE "employer_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name_key" text NOT NULL,
	"name" text NOT NULL,
	"state" text DEFAULT 'wanted' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"posting" text NOT NULL,
	"site" text,
	"domain" text,
	"body" jsonb,
	"looked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_sources_name" UNIQUE("tenant_id","user_id","name_key"),
	CONSTRAINT "employer_sources_state_check" CHECK ("employer_sources"."state" in ('wanted','found','not_found'))
);
--> statement-breakpoint
CREATE TABLE "posting_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"observation_id" uuid NOT NULL,
	"prompt" text NOT NULL,
	"basis" text NOT NULL,
	"recommendation" text,
	"score" integer NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_assessments_once" UNIQUE("tenant_id","observation_id","prompt","basis"),
	CONSTRAINT "posting_assessments_recommendation_check" CHECK ("posting_assessments"."recommendation" in ('pursue','investigate','deprioritize','reject'))
);
--> statement-breakpoint
CREATE TABLE "web_listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"site" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"snippet" text NOT NULL,
	"state" text DEFAULT 'found' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"listing" jsonb,
	"same_as" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "web_listings_key" UNIQUE("tenant_id","user_id","key"),
	CONSTRAINT "web_listings_site_check" CHECK ("web_listings"."site" in ('linkedin','indeed')),
	CONSTRAINT "web_listings_state_check" CHECK ("web_listings"."state" in ('found','read','closed','not_readable','passed_over'))
);
--> statement-breakpoint
CREATE TABLE "work_passes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"scheduled" boolean NOT NULL,
	"steps" jsonb NOT NULL,
	CONSTRAINT "work_passes_status_check" CHECK ("work_passes"."status" in ('running','finished','partial','stopped','failed','abandoned'))
);
--> statement-breakpoint
ALTER TABLE "inference_calls" DROP CONSTRAINT "inference_calls_about_check";--> statement-breakpoint
ALTER TABLE "inference_calls" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "employer_sources" ADD CONSTRAINT "employer_sources_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_sources" ADD CONSTRAINT "employer_sources_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_assessments" ADD CONSTRAINT "posting_assessments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_assessments" ADD CONSTRAINT "posting_assessments_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_assessments" ADD CONSTRAINT "posting_assessments_tenant_id_lead_id_leads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","lead_id") REFERENCES "public"."leads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_assessments" ADD CONSTRAINT "posting_assessments_tenant_id_observation_id_lead_observations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","observation_id") REFERENCES "public"."lead_observations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_listings" ADD CONSTRAINT "web_listings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_listings" ADD CONSTRAINT "web_listings_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_passes" ADD CONSTRAINT "work_passes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_passes" ADD CONSTRAINT "work_passes_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "posting_assessments_lead" ON "posting_assessments" USING btree ("tenant_id","user_id","lead_id");--> statement-breakpoint
CREATE INDEX "web_listings_due" ON "web_listings" USING btree ("tenant_id","user_id","state","next_at");--> statement-breakpoint
CREATE INDEX "work_passes_when" ON "work_passes" USING btree ("tenant_id","user_id","started_at");--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_about_check" CHECK (num_nonnulls("inference_calls"."observation_id", "inference_calls"."dossier_id", "inference_calls"."subject") = 1);--> statement-breakpoint
ALTER TABLE web_listings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE web_listings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON web_listings FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON web_listings FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON web_listings FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON web_listings FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE posting_assessments ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE posting_assessments FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON posting_assessments FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON posting_assessments FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON posting_assessments FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON posting_assessments FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE employer_sources ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE employer_sources FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON employer_sources FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON employer_sources FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON employer_sources FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON employer_sources FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE work_passes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE work_passes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON work_passes FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON work_passes FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON work_passes FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON work_passes FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- An assessment is what was said about one text. Another one is another row.
REVOKE UPDATE, DELETE, TRUNCATE ON posting_assessments FROM wma_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON web_listings, employer_sources, work_passes FROM wma_app;
