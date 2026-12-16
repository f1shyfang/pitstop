CREATE TABLE IF NOT EXISTS "dataset_pricing_validation" (
	"policy" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'unverified' NOT NULL,
	"checked_at" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"fingerprint" text,
	"evidence" jsonb,
	"last_error" text,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	CONSTRAINT "dataset_pricing_validation_status" CHECK ("dataset_pricing_validation"."status" IN ('unverified','verified','unavailable','review_required'))
);
