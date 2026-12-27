CREATE TABLE "application_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"packet_id" uuid NOT NULL,
	"authorization_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"posting_key" text NOT NULL,
	"state" text NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"reserved_at" timestamp with time zone NOT NULL,
	"sending_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"receipt" jsonb,
	"activity_id" uuid,
	CONSTRAINT "application_attempts_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "application_attempts_state_check" CHECK ("application_attempts"."state" in ('reserved', 'sending', 'acknowledged', 'refused', 'unknown', 'not_sent'))
);
--> statement-breakpoint
CREATE TABLE "application_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"packet_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_authorizations_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "application_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"state" text NOT NULL,
	"detail" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "application_events_sequence_key" UNIQUE("tenant_id","attempt_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "application_packets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"manifest_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"body" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_packets_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "application_packets_revision_key" UNIQUE("tenant_id","opening_id","revision")
);
--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_tenant_id_packet_id_application_packets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","packet_id") REFERENCES "public"."application_packets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_tenant_id_authorization_id_application_authorizations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","authorization_id") REFERENCES "public"."application_authorizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_tenant_id_opening_id_openings_tenant_id_id_fk" FOREIGN KEY ("tenant_id","opening_id") REFERENCES "public"."openings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_tenant_id_activity_id_ledger_activities_tenant_id_id_fk" FOREIGN KEY ("tenant_id","activity_id") REFERENCES "public"."ledger_activities"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_authorizations" ADD CONSTRAINT "application_authorizations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_authorizations" ADD CONSTRAINT "application_authorizations_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_authorizations" ADD CONSTRAINT "application_authorizations_tenant_id_packet_id_application_packets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","packet_id") REFERENCES "public"."application_packets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_tenant_id_attempt_id_application_attempts_tenant_id_id_fk" FOREIGN KEY ("tenant_id","attempt_id") REFERENCES "public"."application_attempts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_packets" ADD CONSTRAINT "application_packets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_packets" ADD CONSTRAINT "application_packets_tenant_id_user_id_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_packets" ADD CONSTRAINT "application_packets_tenant_id_lead_id_leads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","lead_id") REFERENCES "public"."leads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_packets" ADD CONSTRAINT "application_packets_tenant_id_opening_id_openings_tenant_id_id_fk" FOREIGN KEY ("tenant_id","opening_id") REFERENCES "public"."openings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_packets" ADD CONSTRAINT "application_packets_tenant_id_decision_id_verification_decisions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","decision_id") REFERENCES "public"."verification_decisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_attempts_one_per_word" ON "application_attempts" USING btree ("tenant_id","authorization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "application_attempts_one_per_posting" ON "application_attempts" USING btree ("tenant_id","user_id","posting_key") WHERE "application_attempts"."state" <> 'not_sent';--> statement-breakpoint
CREATE UNIQUE INDEX "application_attempts_one_per_opening" ON "application_attempts" USING btree ("tenant_id","user_id","opening_id") WHERE "application_attempts"."state" <> 'not_sent';--> statement-breakpoint
ALTER TABLE application_packets ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE application_packets FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON application_packets FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON application_packets FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON application_packets FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON application_packets FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE application_authorizations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE application_authorizations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON application_authorizations FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON application_authorizations FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON application_authorizations FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON application_authorizations FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE application_attempts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE application_attempts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON application_attempts FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON application_attempts FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON application_attempts FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON application_attempts FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE application_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE application_events FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_select ON application_events FOR SELECT USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_insert ON application_events FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_update ON application_events FOR UPDATE USING (tenant_id = current_setting('app.tenant_id')::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
CREATE POLICY tenant_delete ON application_events FOR DELETE USING (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON application_packets, application_authorizations, application_attempts, application_events FROM wma_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON application_authorizations TO wma_app;--> statement-breakpoint
GRANT UPDATE (state, lease_token, lease_until, sending_at, settled_at, receipt, activity_id) ON application_attempts TO wma_app;
