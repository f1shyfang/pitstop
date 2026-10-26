# Main integration checkpoint

All ten domain chats remain at their published recovery handoffs. The fresh execution probes at **2026-10-26 05:03:58 UTC** failed in every chat with “No usable execution environment is available.” No child writers are active. All ten remote domain branches still match the recovery manifest. No chats, branches or worktrees were replaced, archived or deleted.

## Reviewed integration source

- Branch: `MichaelF/slowlane-recovery-integration`
- Source: `385d07d4fdd50d714aa4347400fdffe77394f78a`
- Published report: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`
- Includes complete reviewed Billing producer ancestry, Identity service/audit APIs and native tests, sidebar overflow repair, request-scope cancellation repair, and Brand load-attempt fencing.
- Each added source checkpoint received independent Sol 6.1 medium review. Luna 6 high implemented the changes.
- Main verified source retention and the exact merge scope. Canonical migrations 0000–0011 are unchanged; reviewed Billing 0012 is present; unreviewed Publishing 0013 is absent.

Verification at that source:

| Check | Result |
| --- | --- |
| Combined Vitest | 534 passed, 69 skipped, zero failures; 124 files passed, 16 skipped |
| Typecheck | Passed |
| Production build | Passed; 34 static pages generated |
| Identity native PostgreSQL checkpoint | 12 passed, zero skipped at reviewed Identity source/test pins |

Build and combined tests used explicit local database URLs with provider credentials absent. Existing production environment files were not used.

## Real signed-in browser gate

The latest full run at harness `a0c705e10c9fc5ee6219b83d38131d0dec8e65f6` finished **four passed, one failed**. The setup, workspace lifecycle, cross-actor isolation, and invitation/member-revocation journeys passed. The final navigation journey reached all page headings, workspace request isolation, the exact Billing capability response, unavailable integration notices, and the expected supplier `503 / PROVIDER_UNAVAILABLE` check.

The final aggregate check caught **two unexpected Billing summary 503 responses**. This remains a failed gate. Those responses have not been added to an allowance or mocked away.

Read-only Sol diagnosis found deliberate unconfigured-workspace Billing branches that could explain the responses. A diagnostic run at `a25f659a031fdd20e3f37d68a984b4f89cf6da00` confirmed both responses as `CONFIGURATION_UNAVAILABLE / owner_link_required` during `/brand/products`, with no earlier successful summary for that workspace. The documented contract prohibits automatically attaching a second workspace to an existing billing account. Any repair must preserve that restriction and all spending checks.

The bounded diagnostic capture passed independent review and reproduced the failure. Sol is planning an additive read-only summary state for an authorized but unlinked workspace. It must expose no financial data, create no second account or link, preserve strict mutation/consumer behavior, and retain genuine configuration/reconciliation errors. Independent Sol plan review passed. Luna has implementation GO in the isolated `MichaelF/slowlane-billing-summary-20261026` branch, with the fresh local `slowlane_test_summary_20261026` database reserved for native tests. Implementation, native results and independent source review remain pending.

All synthetic Clerk test users, organizations and sessions were cleaned up. The local runner is stopped, port 3200 is free, and test manifest, invitation key, attestation and signed-in error context are absent. Local application rows remain preserved. Summary logs are restricted to mode 600.

## Acceptance and ownership

No domain is accepted complete. This checkpoint does not close outstanding domain features, native verification, migration metadata/catalog parity, shared consumer bindings, or external protocol requirements.

Main retains final integration and acceptance. `draft_program_integration` exclusively owns the integration checkout. `recovery_browser_verification` exclusively owns the private harness checkout. Shared Billing and Identity changes require main-thread coordination. Cloud work may resume only after a successful per-chat execution check and an explicit isolated ownership grant.

See `environment-and-ownership.md`, the recovery manifest, and the domain audit reports for the retained branches and remaining packages.
