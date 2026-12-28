ALTER TABLE "inference_calls" ADD COLUMN "issues" jsonb;--> statement-breakpoint
ALTER TABLE "inference_calls" ADD CONSTRAINT "inference_calls_issues_check" CHECK ("inference_calls"."issues" is null or (jsonb_typeof("inference_calls"."issues") = 'array' and length("inference_calls"."issues"::text) <= 20000));--> statement-breakpoint
-- Settling a call may also say what was wrong with its reply. Nothing else becomes writable.
GRANT UPDATE (issues) ON inference_calls TO wma_app;
