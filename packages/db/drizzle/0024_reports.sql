CREATE TABLE "report_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"request_key" text NOT NULL,
	"request" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_exports_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "report_exports_request_key" UNIQUE("tenant_id","user_id","request_key")
);
--> statement-breakpoint
CREATE TABLE "report_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"export_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"format" text NOT NULL,
	"file_name" text NOT NULL,
	"blob_key" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_count" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_files_format_check" CHECK ("report_files"."format" in ('pdf','csv','json','zip')),
	CONSTRAINT "report_files_sha_check" CHECK ("report_files"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "report_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"normalized_title" text NOT NULL,
	"due_date" date NOT NULL,
	"note" text,
	"acknowledged_at" timestamp with time zone,
	"snoozed_until" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_reminders_dedupe_key" UNIQUE("tenant_id","user_id","kind","due_date","normalized_title"),
	CONSTRAINT "report_reminders_kind_check" CHECK ("report_reminders"."kind" in ('filing','payment_request','documentation','retention','other'))
);
--> statement-breakpoint
CREATE TABLE "report_requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"effective_sunday" date NOT NULL,
	"end_sunday" date,
	"status" text NOT NULL,
	"value" integer,
	"note" text,
	"ordinal" bigint GENERATED ALWAYS AS IDENTITY (sequence name "report_requirements_ordinal_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_requirements_status_check" CHECK ("report_requirements"."status" in ('value','unknown','exempt')),
	CONSTRAINT "report_requirements_value_check" CHECK (("report_requirements"."status" = 'value') = ("report_requirements"."value" is not null)),
	CONSTRAINT "report_requirements_sunday_check" CHECK (extract(dow from "report_requirements"."effective_sunday") = 0)
);
--> statement-breakpoint
CREATE TABLE "report_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"activity_id" uuid NOT NULL,
	"domain" "ledger_domain" DEFAULT 'employment' NOT NULL,
	"revision" integer NOT NULL,
	"reviewed_assisted" boolean DEFAULT false NOT NULL,
	"selected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "report_selections_key" UNIQUE("tenant_id","user_id","week_start","activity_id"),
	CONSTRAINT "report_selections_domain_check" CHECK ("report_selections"."domain" = 'employment'),
	CONSTRAINT "report_selections_sunday_check" CHECK (extract(dow from "report_selections"."week_start") = 0)
);
--> statement-breakpoint
CREATE TABLE "report_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"root_id" uuid NOT NULL,
	"parent_id" uuid,
	"revision" integer NOT NULL,
	"request_key" text NOT NULL,
	"request" jsonb NOT NULL,
	"cutoff_seq" bigint NOT NULL,
	"generated_at" timestamp with time zone NOT NULL,
	"schema_version" integer NOT NULL,
	"template_version" text NOT NULL,
	"data" jsonb NOT NULL,
	"data_sha256" text NOT NULL,
	"filing_date" date,
	"hold" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_snapshots_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "report_snapshots_request_key" UNIQUE("tenant_id","user_id","request_key"),
	CONSTRAINT "report_snapshots_revision_key" UNIQUE("tenant_id","root_id","revision"),
	CONSTRAINT "report_snapshots_type_check" CHECK ("report_snapshots"."type" in ('employment','weekly','commercial'))
);
--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_tenant_id_snapshot_id_report_snapshots_tenant_id_id_fk" FOREIGN KEY ("tenant_id","snapshot_id") REFERENCES "public"."report_snapshots"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_tenant_id_export_id_report_exports_tenant_id_id_fk" FOREIGN KEY ("tenant_id","export_id") REFERENCES "public"."report_exports"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_tenant_id_snapshot_id_report_snapshots_tenant_id_id_fk" FOREIGN KEY ("tenant_id","snapshot_id") REFERENCES "public"."report_snapshots"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_reminders" ADD CONSTRAINT "report_reminders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_reminders" ADD CONSTRAINT "report_reminders_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_requirements" ADD CONSTRAINT "report_requirements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_requirements" ADD CONSTRAINT "report_requirements_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_selections" ADD CONSTRAINT "report_selections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_selections" ADD CONSTRAINT "report_selections_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_selections" ADD CONSTRAINT "report_selections_tenant_id_activity_id_domain_ledger_activities_tenant_id_id_domain_fk" FOREIGN KEY ("tenant_id","activity_id","domain") REFERENCES "public"."ledger_activities"("tenant_id","id","domain") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_files_snapshot_idx" ON "report_files" USING btree ("tenant_id","snapshot_id");--> statement-breakpoint
CREATE INDEX "report_snapshots_owner_idx" ON "report_snapshots" USING btree ("tenant_id","user_id","created_at");--> statement-breakpoint
ALTER TABLE report_snapshots ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE report_snapshots FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON report_snapshots FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON report_snapshots FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON report_snapshots FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON report_snapshots FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE report_exports ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE report_exports FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON report_exports FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON report_exports FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON report_exports FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON report_exports FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE report_files ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE report_files FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON report_files FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON report_files FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON report_files FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON report_files FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE report_selections ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE report_selections FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON report_selections FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON report_selections FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON report_selections FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON report_selections FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE report_requirements ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE report_requirements FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON report_requirements FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON report_requirements FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON report_requirements FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON report_requirements FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE report_reminders ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE report_reminders FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON report_reminders FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON report_reminders FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON report_reminders FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON report_reminders FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- Snapshots, exports, files and requirements are history: no rewriting by the application.
REVOKE UPDATE, DELETE, TRUNCATE ON report_snapshots, report_exports, report_files, report_requirements FROM wma_app;--> statement-breakpoint
GRANT UPDATE (filing_date, hold) ON report_snapshots TO wma_app;--> statement-breakpoint
-- Selections are working state (select, reconfirm, deselect); reminders are acknowledged or snoozed, never deleted.
REVOKE UPDATE, TRUNCATE ON report_selections, report_reminders FROM wma_app;--> statement-breakpoint
GRANT UPDATE (revision, reviewed_assisted, selected_at) ON report_selections TO wma_app;--> statement-breakpoint
GRANT UPDATE (acknowledged_at, snoozed_until) ON report_reminders TO wma_app;--> statement-breakpoint
REVOKE DELETE ON report_reminders FROM wma_app;
