CREATE TABLE "profile_drafts" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"section" text NOT NULL,
	"version" integer NOT NULL,
	"items" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "profile_drafts_tenant_id_user_id_section_pk" PRIMARY KEY("tenant_id","user_id","section"),
	CONSTRAINT "profile_drafts_section_check" CHECK ("profile_drafts"."section" in ('facts','preferences','answers','principles','employers','commercial'))
);
--> statement-breakpoint
CREATE TABLE "profile_manifests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"as_of" date NOT NULL,
	"facts_id" uuid,
	"preferences_id" uuid,
	"answers_id" uuid,
	"principles_id" uuid,
	"employers_id" uuid,
	"commercial_id" uuid,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_manifests_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "profile_manifests_content_key" UNIQUE("tenant_id","user_id","sha256")
);
--> statement-breakpoint
CREATE TABLE "profile_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"section" text NOT NULL,
	"number" integer NOT NULL,
	"schema_version" text NOT NULL,
	"items" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"supersedes_id" uuid,
	"approved_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	CONSTRAINT "profile_revisions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "profile_revisions_number_key" UNIQUE("tenant_id","user_id","section","number"),
	CONSTRAINT "profile_revisions_section_check" CHECK ("profile_revisions"."section" in ('facts','preferences','answers','principles','employers','commercial'))
);
--> statement-breakpoint
CREATE TABLE "profile_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"body" text,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_sources_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "profile_sources_content_key" UNIQUE("tenant_id","user_id","kind","sha256"),
	CONSTRAINT "profile_sources_kind_check" CHECK ("profile_sources"."kind" in ('resume','document','statement'))
);
--> statement-breakpoint
ALTER TABLE "profile_drafts" ADD CONSTRAINT "profile_drafts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_drafts" ADD CONSTRAINT "profile_drafts_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_facts_id_profile_revisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","facts_id") REFERENCES "public"."profile_revisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_preferences_id_profile_revisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","preferences_id") REFERENCES "public"."profile_revisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_answers_id_profile_revisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","answers_id") REFERENCES "public"."profile_revisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_principles_id_profile_revisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","principles_id") REFERENCES "public"."profile_revisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_employers_id_profile_revisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","employers_id") REFERENCES "public"."profile_revisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_manifests" ADD CONSTRAINT "profile_manifests_tenant_id_commercial_id_profile_revisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","commercial_id") REFERENCES "public"."profile_revisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD CONSTRAINT "profile_revisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD CONSTRAINT "profile_revisions_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD CONSTRAINT "profile_revisions_tenant_id_supersedes_id_profile_revisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","supersedes_id") REFERENCES "public"."profile_revisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_sources" ADD CONSTRAINT "profile_sources_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_sources" ADD CONSTRAINT "profile_sources_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE profile_sources ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE profile_sources FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON profile_sources FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON profile_sources FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON profile_sources FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON profile_sources FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE profile_drafts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE profile_drafts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON profile_drafts FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON profile_drafts FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON profile_drafts FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON profile_drafts FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE profile_revisions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE profile_revisions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON profile_revisions FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON profile_revisions FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON profile_revisions FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON profile_revisions FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE profile_manifests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE profile_manifests FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON profile_manifests FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON profile_manifests FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON profile_manifests FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON profile_manifests FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- Sources, approved revisions and manifests are history: the application adds, never rewrites.
REVOKE UPDATE, DELETE, TRUNCATE ON profile_sources, profile_revisions, profile_manifests FROM wma_app;--> statement-breakpoint
GRANT UPDATE (revoked_at, revoke_reason) ON profile_revisions TO wma_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON profile_drafts FROM wma_app;
