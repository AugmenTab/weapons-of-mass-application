CREATE TABLE "employer_dossiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"reader" text NOT NULL,
	"body" jsonb NOT NULL,
	"texts" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"seq" bigint DEFAULT nextval('verification_seq'),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_dossiers_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "research_standards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"body" jsonb,
	"sha256" text,
	"seq" bigint DEFAULT nextval('verification_seq'),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "research_standards_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "research_standards_whole_check" CHECK (("research_standards"."body" is null) = ("research_standards"."sha256" is null))
);
--> statement-breakpoint
ALTER TABLE "inference_calls" ALTER COLUMN "observation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inference_calls" ADD COLUMN "dossier_id" uuid;--> statement-breakpoint
ALTER TABLE "employer_dossiers" ADD CONSTRAINT "employer_dossiers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_dossiers" ADD CONSTRAINT "employer_dossiers_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_dossiers" ADD CONSTRAINT "employer_dossiers_tenant_id_organization_id_organizations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","organization_id") REFERENCES "public"."organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_standards" ADD CONSTRAINT "research_standards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_standards" ADD CONSTRAINT "research_standards_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employer_dossiers_newest" ON "employer_dossiers" USING btree ("tenant_id","user_id","organization_id","seq");--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_tenant_id_dossier_id_employer_dossiers_tenant_id_id_fk" FOREIGN KEY ("tenant_id","dossier_id") REFERENCES "public"."employer_dossiers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_about_check" CHECK (("inference_calls"."observation_id" is null) <> ("inference_calls"."dossier_id" is null));--> statement-breakpoint
ALTER TABLE employer_dossiers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE employer_dossiers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON employer_dossiers FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON employer_dossiers FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON employer_dossiers FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON employer_dossiers FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE research_standards ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE research_standards FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON research_standards FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON research_standards FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON research_standards FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON research_standards FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON employer_dossiers, research_standards FROM wma_app;
