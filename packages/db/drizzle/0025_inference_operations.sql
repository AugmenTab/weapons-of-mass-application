CREATE TABLE "inference_operations" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"prompt" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"attempts" integer NOT NULL,
	"elapsed_ms" integer NOT NULL,
	"retry_at" timestamp with time zone,
	"resume_requested" boolean DEFAULT false NOT NULL,
	"output" jsonb,
	"usage" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inference_operations_tenant_id_user_id_key_pk" PRIMARY KEY("tenant_id","user_id","key"),
	CONSTRAINT "inference_operations_status_check" CHECK ("inference_operations"."status" in ('running','paused','done')),
	CONSTRAINT "inference_operations_paused_check" CHECK (("inference_operations"."status" = 'paused') = ("inference_operations"."reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "inference_operations" ADD CONSTRAINT "inference_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_operations" ADD CONSTRAINT "inference_operations_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE inference_operations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE inference_operations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON inference_operations FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON inference_operations FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON inference_operations FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON inference_operations FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- The gate keeps every operation: the application cannot delete the record of a call.
REVOKE DELETE, TRUNCATE ON inference_operations FROM wma_app;
