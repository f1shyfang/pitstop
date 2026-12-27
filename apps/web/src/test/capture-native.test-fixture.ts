import assert from "node:assert/strict";
import { assertCreativeDeletionTestTarget } from "./creative-deletion-native-target";

export {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

// The ordinary CI allocation is separate from the server-pinned rehearsals.
export function captureAllocation(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const raw = env.CAPTURE_CANONICAL_TEST_DATABASE_URL;
  if (raw === undefined) return;
  assertCreativeDeletionTestTarget(raw, env);
  assert(
    ![
      "/test_identitycanonical_20261105",
      "/test_mvp_workspace_20261105",
    ].includes(new URL(raw).pathname),
    "Historical allocations cannot authorize canonical capture tests",
  );
  for (const key of [
    "BILLING_CAPTURE_TEST_DATABASE_URL",
    "BILLING_CAPTURE_TERMINAL_TEST_DATABASE_URL",
    "BILLING_CAPTURE_TERMINAL_EXPECTED_DATABASE_OID",
    "SLOWLANE_PROVISIONING_PROJECTION_DATABASE_URL",
    "SLOWLANE_PROVISIONING_PROJECTION_EXPECTED_DATABASE_OID",
    "SLOWLANE_PURCHASE_ORDER_AUTHORITY_DATABASE_URL",
    "SLOWLANE_PURCHASE_ORDER_AUTHORITY_NATIVE_OPT_IN",
    "SLOWLANE_PURCHASE_ORDER_AUTHORITY_EXPECTED_DATABASE_OID",
    "TEST_DATABASE_URL",
    "TEST_DATABASE_URL_UNPOOLED",
  ])
    assert(
      env[key] === undefined,
      "Capture tests require an isolated allocation",
    );
  return raw;
}
