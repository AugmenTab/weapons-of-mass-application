CREATE TABLE "inference_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"permission_id" uuid NOT NULL,
	"key" text NOT NULL,
	"prompt" text NOT NULL,
	"observation_id" uuid NOT NULL,
	"model" text NOT NULL,
	"build" text NOT NULL,
	"cli" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"elapsed_ms" integer,
	"outcome" text
);
--> statement-breakpoint
CREATE TABLE "inference_permissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"model" text NOT NULL,
	"max_calls" integer NOT NULL,
	"max_per_day" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_because" text,
	CONSTRAINT "inference_permissions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "inference_permissions_limits_check" CHECK ("inference_permissions"."max_calls" > 0 and "inference_permissions"."max_per_day" > 0)
);
--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_tenant_id_permission_id_inference_permissions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","permission_id") REFERENCES "public"."inference_permissions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_tenant_id_observation_id_lead_observations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","observation_id") REFERENCES "public"."lead_observations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_permissions" ADD CONSTRAINT "inference_permissions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_permissions" ADD CONSTRAINT "inference_permissions_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inference_calls_when" ON "inference_calls" USING btree ("tenant_id","user_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "inference_permissions_one_open" ON "inference_permissions" USING btree ("tenant_id","user_id") WHERE "inference_permissions"."ended_at" is null;--> statement-breakpoint
ALTER TABLE inference_permissions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE inference_permissions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON inference_permissions FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON inference_permissions FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON inference_permissions FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON inference_permissions FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE inference_calls ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE inference_calls FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON inference_calls FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON inference_calls FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON inference_calls FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON inference_calls FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON inference_permissions, inference_calls FROM wma_app;--> statement-breakpoint
GRANT UPDATE (ended_at, ended_because) ON inference_permissions TO wma_app;--> statement-breakpoint
GRANT UPDATE (elapsed_ms, outcome) ON inference_calls TO wma_app;
