-- Read-only, workspace-scoped snapshot. Bind the target from the same private
-- operator record as the rehearsal. Compare before and after in a quiet window.
-- $1 workspace UUID, $2 application actor UUID, $3 Brand profile UUID.
WITH target AS (
  SELECT $1::uuid AS workspace_id, $2::uuid AS actor_id, $3::uuid AS brand_id
)
SELECT
  NOT EXISTS (
    SELECT 1 FROM creative_social_rollouts r
    WHERE r.workspace_id=t.workspace_id AND (r.brand_only OR r.rag)
  ) AS both_off,
  EXISTS (
    SELECT 1 FROM identity_memberships m
    JOIN users u ON u.id=m.user_id
    JOIN creative_social_permissions p ON p.workspace_id=m.workspace_id
      AND p.actor_id=m.user_id AND p.clerk_user_id=u.clerk_user_id
    JOIN identity_dataset_bindings b ON b.workspace_id=m.workspace_id AND b.enabled
    JOIN dataset_workspaces w ON w.id=b.dataset_workspace_id AND w.enabled
    JOIN dataset_memberships d ON d.workspace_id=w.id AND d.user_id=u.clerk_user_id AND d.enabled
    WHERE m.workspace_id=t.workspace_id AND m.user_id=t.actor_id
      AND d.role IN ('consumer', 'curator', 'administrator')
      AND p.can_read AND p.can_write AND p.can_generate
  ) AS scoped_grants,
  EXISTS (
    SELECT 1 FROM brand_social_defaults b
    WHERE b.workspace_id=t.workspace_id AND b.profile_id=t.brand_id
      AND b.platform='x' AND 'brand_only'=ANY(b.modes)
  ) AS x_brand_default,
  (SELECT count(*)::int FROM creative_social_operation_bindings WHERE workspace_id=t.workspace_id) AS operations,
  (SELECT count(*)::int FROM creative_social_attempt_receipts WHERE workspace_id=t.workspace_id) AS attempts,
  (SELECT count(*)::int FROM billing_quotes WHERE workspace_id=t.workspace_id::text) AS quotes,
  (SELECT count(*)::int FROM billing_operations WHERE workspace_id=t.workspace_id::text) AS billing_operations,
  (SELECT count(*)::int FROM billing_allocations WHERE workspace_id=t.workspace_id::text) AS allocations,
  (SELECT count(*)::int FROM billing_ledger WHERE workspace_id=t.workspace_id::text) AS ledger_entries
FROM target t;
