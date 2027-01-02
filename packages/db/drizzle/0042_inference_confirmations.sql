CREATE TABLE "inference_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"said_at" timestamp with time zone NOT NULL,
	"account" text,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_because" text
);
--> statement-breakpoint
ALTER TABLE "inference_confirmations" ADD CONSTRAINT "inference_confirmations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inference_confirmations" ADD CONSTRAINT "inference_confirmations_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inference_confirmations_one_held" ON "inference_confirmations" USING btree ("tenant_id","user_id") WHERE "inference_confirmations"."withdrawn_at" is null;--> statement-breakpoint
-- What was said with a permission so far becomes a statement of its own. The first time counts, since
-- later ones may only have repeated it to get another permission. Credits seen in between void it.
INSERT INTO inference_confirmations (tenant_id, user_id, said_at)
SELECT p.tenant_id, p.user_id, min(p.confirmed_at) FROM inference_permissions p
WHERE NOT EXISTS (
	SELECT FROM inference_permissions c WHERE c.tenant_id = p.tenant_id AND c.user_id = p.user_id
	AND c.ended_because = 'credits_seen' AND c.ended_at >= p.confirmed_at)
AND p.confirmed_at > now() - interval '30 days'
GROUP BY p.tenant_id, p.user_id;--> statement-breakpoint
ALTER TABLE inference_confirmations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE inference_confirmations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON inference_confirmations FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON inference_confirmations FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON inference_confirmations FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON inference_confirmations FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- The date of a statement never changes: a newer one is another statement.
REVOKE UPDATE, DELETE, TRUNCATE ON inference_confirmations FROM wma_app;--> statement-breakpoint
GRANT UPDATE (account, withdrawn_at, withdrawn_because) ON inference_confirmations TO wma_app;
