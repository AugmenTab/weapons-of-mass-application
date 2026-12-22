CREATE TYPE "public"."identity_kind" AS ENUM('google', 'local');--> statement-breakpoint
CREATE TABLE "local_installation" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"secret_rotated_at" timestamp with time zone,
	CONSTRAINT "local_installation_singleton_check" CHECK ("local_installation"."singleton")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "identity_kind" "identity_kind" DEFAULT 'google' NOT NULL;--> statement-breakpoint
ALTER TABLE "local_installation" ADD CONSTRAINT "local_installation_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_installation" ADD CONSTRAINT "local_installation_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_identity_namespace_check" CHECK (("users"."identity_kind" = 'google' and "users"."google_sub" not like 'local:%') or ("users"."identity_kind" = 'local' and "users"."google_sub" like 'local:%' and "users"."email" like '%@owner.local.invalid'));--> statement-breakpoint
-- Row-level security like every tenant table; the application role holds no privilege on it at
-- all (the secret hash is reachable only through the identifier-returning functions below).
ALTER TABLE local_installation ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE local_installation FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON local_installation FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON local_installation FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON local_installation FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON local_installation FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
REVOKE ALL ON local_installation FROM wma_app;--> statement-breakpoint
-- Local sign-in: the owner's identifiers when the presented secret's hash matches, else nothing.
CREATE FUNCTION wma_local_owner_verify(p_secret_hash text)
RETURNS TABLE (tenant_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT i.tenant_id, i.user_id FROM public.local_installation i WHERE i.secret_hash = p_secret_hash $$;--> statement-breakpoint
-- The installation owner's identifiers (no secret), so the personal app admits only that user.
CREATE FUNCTION wma_local_owner()
RETURNS TABLE (tenant_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT i.tenant_id, i.user_id FROM public.local_installation i $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION wma_local_owner_verify(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION wma_local_owner() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION wma_local_owner_verify(text) TO wma_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION wma_local_owner() TO wma_app;--> statement-breakpoint
-- Google sign-in can never resolve to a local owner.
CREATE OR REPLACE FUNCTION wma_find_user_by_sub(p_google_sub text)
RETURNS TABLE (tenant_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT u.tenant_id, u.id FROM public.users u WHERE u.google_sub = p_google_sub AND u.identity_kind = 'google' $$;
