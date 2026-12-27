ALTER TABLE "creative_social_delivery_receipts" ADD COLUMN "billing_outcome" text;--> statement-breakpoint
ALTER TABLE "creative_social_delivery_receipts" ADD COLUMN "had_result" boolean;--> statement-breakpoint
ALTER TABLE "creative_social_delivery_receipts" ADD CONSTRAINT "social_delivery_billing_verdict" CHECK ((billing_outcome is null and had_result is null) or
        (billing_outcome is not null and
          (billing_outcome = 'unknown' or (billing_outcome = outcome and had_result is not null))));
