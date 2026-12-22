CREATE TYPE "public"."ledger_domain" AS ENUM('employment', 'commercial', 'unclassified');--> statement-breakpoint
CREATE TYPE "public"."ledger_event_op" AS ENUM('record', 'correct', 'void', 'restore');--> statement-breakpoint
CREATE TYPE "public"."ledger_event_status" AS ENUM('draft', 'recorded');--> statement-breakpoint
CREATE TYPE "public"."ledger_execution_mode" AS ENUM('personal', 'assisted', 'autonomous', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."ledger_kind" AS ENUM('application', 'attempt', 'confirmation', 'interview_invitation', 'interview', 'outcome', 'employer_contact', 'job_fair', 'other', 'prospect', 'proposal', 'engagement', 'delivery', 'acceptance', 'payment', 'investigation', 'experiment', 'decision');--> statement-breakpoint
CREATE TYPE "public"."ledger_opportunity_type" AS ENUM('employment', 'deliverable', 'consulting', 'managed_service', 'business_idea');--> statement-breakpoint
CREATE TYPE "public"."ledger_opportunity_variant" AS ENUM('primary', 'supplemental', 'piecework', 'batch');--> statement-breakpoint
CREATE TYPE "public"."ledger_subject_kind" AS ENUM('candidacy', 'prospect', 'proposal', 'engagement', 'delivery', 'acceptance', 'payment', 'investigation', 'experiment', 'decision');--> statement-breakpoint
CREATE TYPE "public"."ledger_time_precision" AS ENUM('instant', 'date', 'unknown');--> statement-breakpoint
CREATE SEQUENCE "public"."ledger_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "ledger_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"domain" "ledger_domain" NOT NULL,
	"opportunity_type" "ledger_opportunity_type",
	"opportunity_variant" "ledger_opportunity_variant",
	"opportunity_id" uuid,
	"subject_id" uuid,
	"organization_id" uuid,
	"kind" "ledger_kind" NOT NULL,
	"source_namespace" text DEFAULT 'manual' NOT NULL,
	"source_key" text,
	"reclassified_from" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"current_revision" integer NOT NULL,
	"current_event_id" uuid NOT NULL,
	"status" "ledger_event_status" NOT NULL,
	"voided" boolean DEFAULT false NOT NULL,
	"time_precision" "ledger_time_precision" NOT NULL,
	"local_date" date,
	"result" text,
	"updated_seq" bigint NOT NULL,
	CONSTRAINT "ledger_activities_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ledger_activities_tenant_id_domain_key" UNIQUE("tenant_id","id","domain"),
	CONSTRAINT "ledger_activities_context_check" CHECK (("ledger_activities"."domain" = 'unclassified' and "ledger_activities"."opportunity_type" is null and "ledger_activities"."opportunity_variant" is null and "ledger_activities"."opportunity_id" is null and "ledger_activities"."subject_id" is null) or ("ledger_activities"."domain" <> 'unclassified' and "ledger_activities"."opportunity_type" is not null and "ledger_activities"."domain" = (case when "ledger_activities"."opportunity_type" = 'employment' then 'employment' else 'commercial' end)::ledger_domain and ((opportunity_type = 'employment' and opportunity_variant in ('primary','supplemental')) or (opportunity_type = 'deliverable' and opportunity_variant in ('piecework','batch')) or (opportunity_type in ('consulting','managed_service','business_idea') and opportunity_variant is null)))),
	CONSTRAINT "ledger_activities_subject_needs_opportunity" CHECK ("ledger_activities"."subject_id" is null or "ledger_activities"."opportunity_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "ledger_blobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"byte_count" bigint NOT NULL,
	"blob_key" text NOT NULL,
	"state" text DEFAULT 'available' NOT NULL,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_blobs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ledger_blobs_owner_sha_key" UNIQUE("tenant_id","user_id","sha256"),
	CONSTRAINT "ledger_blobs_state_check" CHECK ("ledger_blobs"."state" in ('available','missing','damaged')),
	CONSTRAINT "ledger_blobs_sha_check" CHECK ("ledger_blobs"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "ledger_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"activity_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"seq" bigint DEFAULT nextval('ledger_seq') NOT NULL,
	"op" "ledger_event_op" NOT NULL,
	"status" "ledger_event_status" NOT NULL,
	"supersedes_event_id" uuid,
	"reason" text,
	"recorded_at" timestamp with time zone NOT NULL,
	"actor" text NOT NULL,
	"import_batch_id" uuid,
	"time_precision" "ledger_time_precision" NOT NULL,
	"occurred_at" timestamp with time zone,
	"local_date" date,
	"zone" text NOT NULL,
	"occurred_raw" text,
	"result" text,
	"mode" "ledger_execution_mode" NOT NULL,
	"method" text NOT NULL,
	"authorization_ref" text,
	"evidence_claim" text,
	"role_title" text,
	"posting_url" text,
	"contact" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"description" text,
	"amount" numeric,
	"currency" text,
	"basis" text,
	"volume" numeric,
	"unit" text,
	"acceptance_description" text,
	"private_note" text,
	CONSTRAINT "ledger_events_activity_revision_key" UNIQUE("tenant_id","activity_id","revision"),
	CONSTRAINT "ledger_events_seq_key" UNIQUE("seq"),
	CONSTRAINT "ledger_events_time_check" CHECK (("ledger_events"."time_precision" = 'instant' and "ledger_events"."occurred_at" is not null and "ledger_events"."local_date" is not null) or ("ledger_events"."time_precision" = 'date' and "ledger_events"."occurred_at" is null and "ledger_events"."local_date" is not null) or ("ledger_events"."time_precision" = 'unknown' and "ledger_events"."occurred_at" is null and "ledger_events"."local_date" is null)),
	CONSTRAINT "ledger_events_amount_check" CHECK (("ledger_events"."amount" is null) = ("ledger_events"."currency" is null) and ("ledger_events"."amount" is null) = ("ledger_events"."basis" is null) and ("ledger_events"."currency" is null or "ledger_events"."currency" ~ '^[A-Z]{3}$') and ("ledger_events"."amount" is null or "ledger_events"."amount" >= 0)),
	CONSTRAINT "ledger_events_revision_check" CHECK ("ledger_events"."revision" >= 1 and ("ledger_events"."op" = 'record') = ("ledger_events"."revision" = 1) and ("ledger_events"."revision" = 1 or ("ledger_events"."supersedes_event_id" is not null and "ledger_events"."reason" is not null and length(btrim("ledger_events"."reason")) > 0)))
);
--> statement-breakpoint
CREATE TABLE "ledger_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"blob_id" uuid NOT NULL,
	"domain" "ledger_domain" NOT NULL,
	"label" text NOT NULL,
	"media_type" text NOT NULL,
	"display_name" text NOT NULL,
	"acquired_at" timestamp with time zone,
	"source_ref" text,
	"redaction_of" uuid,
	"seq" bigint DEFAULT nextval('ledger_seq') NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_evidence_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ledger_evidence_tenant_id_domain_key" UNIQUE("tenant_id","id","domain")
);
--> statement-breakpoint
CREATE TABLE "ledger_evidence_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"evidence_id" uuid NOT NULL,
	"activity_id" uuid NOT NULL,
	"domain" "ledger_domain" NOT NULL,
	"purpose" text NOT NULL,
	"attestation" text,
	"linked_at" timestamp with time zone NOT NULL,
	"added_seq" bigint DEFAULT nextval('ledger_seq') NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_seq" bigint,
	"removed_reason" text,
	CONSTRAINT "ledger_evidence_links_purpose_check" CHECK ("ledger_evidence_links"."purpose" in ('confirmation','supporting')),
	CONSTRAINT "ledger_evidence_links_removed_check" CHECK (("ledger_evidence_links"."removed_seq" is null) = ("ledger_evidence_links"."removed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "ledger_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"batch_key" text NOT NULL,
	"namespace" text NOT NULL,
	"format" text NOT NULL,
	"file_sha256" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_import_batches_key" UNIQUE("tenant_id","user_id","batch_key")
);
--> statement-breakpoint
CREATE TABLE "ledger_opportunities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"type" "ledger_opportunity_type" NOT NULL,
	"variant" "ledger_opportunity_variant",
	"domain" "ledger_domain" NOT NULL,
	"organization_id" uuid,
	"label" text NOT NULL,
	"role_title" text,
	"source_url" text,
	"match_key" text,
	"ats" text,
	"ats_job_id" text,
	"location" text,
	"description" text,
	"source_namespace" text DEFAULT 'manual' NOT NULL,
	"source_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_opportunities_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ledger_opportunities_tenant_id_type_key" UNIQUE("tenant_id","id","type"),
	CONSTRAINT "ledger_opportunities_variant_check" CHECK ((type = 'employment' and variant in ('primary','supplemental')) or (type = 'deliverable' and variant in ('piecework','batch')) or (type in ('consulting','managed_service','business_idea') and variant is null)),
	CONSTRAINT "ledger_opportunities_domain_check" CHECK ("ledger_opportunities"."domain" = (case when "ledger_opportunities"."type" = 'employment' then 'employment' else 'commercial' end)::ledger_domain),
	CONSTRAINT "ledger_opportunities_match_key_check" CHECK ("ledger_opportunities"."match_key" is null or "ledger_opportunities"."type" = 'employment')
);
--> statement-breakpoint
CREATE TABLE "ledger_organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"canonical_domain" text,
	"street" text,
	"city" text,
	"state" text,
	"postal_code" text,
	"phone" text,
	"web_address" text,
	"source_namespace" text DEFAULT 'manual' NOT NULL,
	"source_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_organizations_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "ledger_requests" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_requests_tenant_id_user_id_key_pk" PRIMARY KEY("tenant_id","user_id","key")
);
--> statement-breakpoint
CREATE TABLE "ledger_subjects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"kind" "ledger_subject_kind" NOT NULL,
	"parent_id" uuid,
	"label" text,
	"legacy_application_id" uuid,
	"source_namespace" text DEFAULT 'manual' NOT NULL,
	"source_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_subjects_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ledger_subjects_tenant_opportunity_id_key" UNIQUE("tenant_id","opportunity_id","id"),
	CONSTRAINT "ledger_subjects_not_own_parent" CHECK ("ledger_subjects"."parent_id" is null or "ledger_subjects"."parent_id" <> "ledger_subjects"."id")
);
--> statement-breakpoint
ALTER TABLE "ledger_activities" ADD CONSTRAINT "ledger_activities_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_activities" ADD CONSTRAINT "ledger_activities_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_activities" ADD CONSTRAINT "ledger_activities_opportunity_fk" FOREIGN KEY ("tenant_id","opportunity_id","opportunity_type") REFERENCES "public"."ledger_opportunities"("tenant_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_activities" ADD CONSTRAINT "ledger_activities_subject_fk" FOREIGN KEY ("tenant_id","opportunity_id","subject_id") REFERENCES "public"."ledger_subjects"("tenant_id","opportunity_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_activities" ADD CONSTRAINT "ledger_activities_organization_fk" FOREIGN KEY ("tenant_id","organization_id") REFERENCES "public"."ledger_organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_activities" ADD CONSTRAINT "ledger_activities_reclassified_fk" FOREIGN KEY ("tenant_id","reclassified_from") REFERENCES "public"."ledger_activities"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_blobs" ADD CONSTRAINT "ledger_blobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_blobs" ADD CONSTRAINT "ledger_blobs_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_tenant_id_activity_id_ledger_activities_tenant_id_id_fk" FOREIGN KEY ("tenant_id","activity_id") REFERENCES "public"."ledger_activities"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence" ADD CONSTRAINT "ledger_evidence_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence" ADD CONSTRAINT "ledger_evidence_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence" ADD CONSTRAINT "ledger_evidence_tenant_id_blob_id_ledger_blobs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","blob_id") REFERENCES "public"."ledger_blobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence" ADD CONSTRAINT "ledger_evidence_redaction_fk" FOREIGN KEY ("tenant_id","redaction_of","domain") REFERENCES "public"."ledger_evidence"("tenant_id","id","domain") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence_links" ADD CONSTRAINT "ledger_evidence_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence_links" ADD CONSTRAINT "ledger_evidence_links_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence_links" ADD CONSTRAINT "ledger_evidence_links_evidence_fk" FOREIGN KEY ("tenant_id","evidence_id","domain") REFERENCES "public"."ledger_evidence"("tenant_id","id","domain") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_evidence_links" ADD CONSTRAINT "ledger_evidence_links_activity_fk" FOREIGN KEY ("tenant_id","activity_id","domain") REFERENCES "public"."ledger_activities"("tenant_id","id","domain") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_import_batches" ADD CONSTRAINT "ledger_import_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_import_batches" ADD CONSTRAINT "ledger_import_batches_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_opportunities" ADD CONSTRAINT "ledger_opportunities_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_opportunities" ADD CONSTRAINT "ledger_opportunities_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_opportunities" ADD CONSTRAINT "ledger_opportunities_tenant_id_organization_id_ledger_organizations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","organization_id") REFERENCES "public"."ledger_organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_organizations" ADD CONSTRAINT "ledger_organizations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_organizations" ADD CONSTRAINT "ledger_organizations_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_requests" ADD CONSTRAINT "ledger_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_requests" ADD CONSTRAINT "ledger_requests_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_subjects" ADD CONSTRAINT "ledger_subjects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_subjects" ADD CONSTRAINT "ledger_subjects_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_subjects" ADD CONSTRAINT "ledger_subjects_tenant_id_opportunity_id_ledger_opportunities_tenant_id_id_fk" FOREIGN KEY ("tenant_id","opportunity_id") REFERENCES "public"."ledger_opportunities"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_subjects" ADD CONSTRAINT "ledger_subjects_parent_fk" FOREIGN KEY ("tenant_id","opportunity_id","parent_id") REFERENCES "public"."ledger_subjects"("tenant_id","opportunity_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_activities_source_idx" ON "ledger_activities" USING btree ("tenant_id","user_id","source_namespace","source_key") WHERE "ledger_activities"."source_key" is not null;--> statement-breakpoint
CREATE INDEX "ledger_activities_date_idx" ON "ledger_activities" USING btree ("tenant_id","user_id","domain","local_date");--> statement-breakpoint
CREATE INDEX "ledger_activities_subject_idx" ON "ledger_activities" USING btree ("tenant_id","subject_id");--> statement-breakpoint
CREATE INDEX "ledger_activities_opportunity_idx" ON "ledger_activities" USING btree ("tenant_id","opportunity_id");--> statement-breakpoint
CREATE INDEX "ledger_activities_organization_idx" ON "ledger_activities" USING btree ("tenant_id","organization_id");--> statement-breakpoint
CREATE INDEX "ledger_events_owner_date_idx" ON "ledger_events" USING btree ("tenant_id","user_id","local_date");--> statement-breakpoint
CREATE INDEX "ledger_events_seq_idx" ON "ledger_events" USING btree ("tenant_id","seq");--> statement-breakpoint
CREATE INDEX "ledger_evidence_blob_idx" ON "ledger_evidence" USING btree ("tenant_id","blob_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_evidence_links_live_idx" ON "ledger_evidence_links" USING btree ("tenant_id","evidence_id","activity_id") WHERE "ledger_evidence_links"."removed_seq" is null;--> statement-breakpoint
CREATE INDEX "ledger_evidence_links_activity_idx" ON "ledger_evidence_links" USING btree ("tenant_id","activity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_opportunities_source_idx" ON "ledger_opportunities" USING btree ("tenant_id","user_id","source_namespace","type","source_key") WHERE "ledger_opportunities"."source_key" is not null;--> statement-breakpoint
CREATE INDEX "ledger_opportunities_match_idx" ON "ledger_opportunities" USING btree ("tenant_id","user_id","match_key");--> statement-breakpoint
CREATE INDEX "ledger_opportunities_org_idx" ON "ledger_opportunities" USING btree ("tenant_id","organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_organizations_source_idx" ON "ledger_organizations" USING btree ("tenant_id","user_id","source_namespace","source_key") WHERE "ledger_organizations"."source_key" is not null;--> statement-breakpoint
CREATE INDEX "ledger_organizations_name_idx" ON "ledger_organizations" USING btree ("tenant_id","user_id","normalized_name");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_subjects_source_idx" ON "ledger_subjects" USING btree ("tenant_id","user_id","source_namespace","source_key") WHERE "ledger_subjects"."source_key" is not null;--> statement-breakpoint
CREATE INDEX "ledger_subjects_opportunity_idx" ON "ledger_subjects" USING btree ("tenant_id","opportunity_id");--> statement-breakpoint
-- Row-level security on every ledger table, keyed on the tenant like the rest of the schema.
ALTER TABLE ledger_organizations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_organizations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_organizations FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_organizations FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_organizations FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_organizations FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_opportunities ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_opportunities FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_opportunities FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_opportunities FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_opportunities FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_opportunities FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_subjects ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_subjects FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_subjects FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_subjects FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_subjects FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_subjects FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_activities ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_activities FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_activities FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_activities FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_activities FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_activities FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_events FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_events FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_events FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_events FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_events FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_requests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_requests FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_requests FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_requests FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_requests FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_requests FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_blobs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_blobs FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_blobs FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_blobs FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_blobs FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_blobs FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_evidence ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_evidence FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_evidence FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_evidence FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_evidence FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_evidence FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_evidence_links ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_evidence_links FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_evidence_links FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_evidence_links FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_evidence_links FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_evidence_links FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE ledger_import_batches ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ledger_import_batches FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON ledger_import_batches FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON ledger_import_batches FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON ledger_import_batches FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON ledger_import_batches FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- Privileges: history is append-only for the application role. Default privileges granted all
-- four verbs; take back what the ledger must not allow and grant only the mutable columns.
REVOKE UPDATE, DELETE, TRUNCATE ON ledger_organizations, ledger_opportunities, ledger_subjects, ledger_activities, ledger_events, ledger_requests, ledger_blobs, ledger_evidence, ledger_evidence_links, ledger_import_batches FROM wma_app;--> statement-breakpoint
GRANT UPDATE (display_name, normalized_name, canonical_domain, street, city, state, postal_code, phone, web_address) ON ledger_organizations TO wma_app;--> statement-breakpoint
GRANT UPDATE (label, role_title, organization_id, location, description) ON ledger_opportunities TO wma_app;--> statement-breakpoint
GRANT UPDATE (label) ON ledger_subjects TO wma_app;--> statement-breakpoint
GRANT UPDATE (current_revision, current_event_id, status, voided, time_precision, local_date, result, updated_seq) ON ledger_activities TO wma_app;--> statement-breakpoint
GRANT UPDATE (state, checked_at) ON ledger_blobs TO wma_app;--> statement-breakpoint
GRANT UPDATE (removed_at, removed_seq, removed_reason) ON ledger_evidence_links TO wma_app;--> statement-breakpoint
GRANT USAGE ON SEQUENCE ledger_seq TO wma_app;--> statement-breakpoint
-- A subject's parent must be of an allowed kind (same opportunity is the composite foreign key).
CREATE FUNCTION ledger_subject_parent_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE parent_kind ledger_subject_kind;
BEGIN
  IF NEW.parent_id IS NULL THEN
    IF NEW.kind IN ('acceptance', 'payment') THEN
      RAISE EXCEPTION 'ledger: a % must reference its parent', NEW.kind USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT kind INTO parent_kind FROM ledger_subjects WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
  IF NOT ((NEW.kind = 'engagement' AND parent_kind = 'proposal')
       OR (NEW.kind = 'delivery' AND parent_kind = 'engagement')
       OR (NEW.kind = 'acceptance' AND parent_kind = 'delivery')
       OR (NEW.kind = 'payment' AND parent_kind = 'engagement')) THEN
    RAISE EXCEPTION 'ledger: a % cannot reference a %', NEW.kind, parent_kind USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER ledger_subject_parent_check BEFORE INSERT OR UPDATE ON ledger_subjects
  FOR EACH ROW EXECUTE FUNCTION ledger_subject_parent_check();--> statement-breakpoint
-- An activity agrees with its opportunity's variant and its subject's kind.
CREATE FUNCTION ledger_activity_context_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE opp_variant ledger_opportunity_variant; subj_kind ledger_subject_kind; want ledger_subject_kind;
BEGIN
  IF NEW.opportunity_id IS NOT NULL THEN
    SELECT variant INTO opp_variant FROM ledger_opportunities WHERE tenant_id = NEW.tenant_id AND id = NEW.opportunity_id;
    IF opp_variant IS DISTINCT FROM NEW.opportunity_variant THEN
      RAISE EXCEPTION 'ledger: activity variant disagrees with its opportunity' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.subject_id IS NOT NULL THEN
    SELECT kind INTO subj_kind FROM ledger_subjects WHERE tenant_id = NEW.tenant_id AND id = NEW.subject_id;
    want := CASE
      WHEN NEW.kind IN ('application','attempt','confirmation','interview_invitation','interview','outcome') THEN 'candidacy'
      WHEN NEW.kind IN ('employer_contact','job_fair','other') THEN NULL
      ELSE NEW.kind::text::ledger_subject_kind END;
    IF want IS NULL OR subj_kind IS DISTINCT FROM want THEN
      RAISE EXCEPTION 'ledger: a % activity cannot concern a %', NEW.kind, subj_kind USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER ledger_activity_context_check BEFORE INSERT ON ledger_activities
  FOR EACH ROW EXECUTE FUNCTION ledger_activity_context_check();--> statement-breakpoint
-- A removed evidence association stays removed (history of links is append-only too).
CREATE FUNCTION ledger_link_removal_once() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.removed_seq IS NOT NULL THEN
    RAISE EXCEPTION 'ledger: a removed evidence link cannot change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER ledger_link_removal_once BEFORE UPDATE ON ledger_evidence_links
  FOR EACH ROW EXECUTE FUNCTION ledger_link_removal_once();
