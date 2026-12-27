ALTER TABLE "lead_attempts" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "lead_attempts" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lead_attempts" ADD COLUMN "requests" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
GRANT UPDATE (lease_token, lease_until, requests) ON lead_attempts TO wma_app;
