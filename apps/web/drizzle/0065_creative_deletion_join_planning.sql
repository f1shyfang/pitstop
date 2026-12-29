-- These checks start from a unique operation or deletion and follow its
-- exact evidence. Replanning every join permutation on each trigger and
-- recovery check can consume the worker lease before storage settlement.
-- Keep the explicit join order only inside these two functions.
ALTER FUNCTION public.billing_pilot_creative_assert_bound(uuid, uuid)
  SET join_collapse_limit = 1;
--> statement-breakpoint
ALTER FUNCTION public.creative_generated_output_deletion_is_bound(uuid, uuid)
  SET join_collapse_limit = 1;
