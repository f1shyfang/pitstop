# Owner recovery browser helper repair — 5 November 2026

Ready for independent actual-file review; **no live GO or runtime proof**.

Owned file only: `/Users/mf/dev/fastlane-grant-recovery-20261105/.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`

SHA256: `320906a30cfac6dec1e0a39dbb0f67aad094134f93e7d16d8f387a744fc987f1`

The prior author had partially edited the reviewed helper before quota exhaustion. This fallback inspected and completed that actual file; root's lifecycle/control, product source, SQL/migrations, tests, index and commits were not edited.

## Findings repaired

1. Actual request identity: removed the remaining fabricated UUID and stale listener variables entirely. One shared Request-keyed ledger observes every same-origin mutation; exact workspace-create and competitor-recovery POSTs obtain and validate the real UI body operationId. Recovery requires one actual completed valid request. Observed IDs are serialized durably into a private recovery record, including workspace-create IDs. No operation ID is injected into the app.
2. Exclusive fixture ownership: final `clerk-fixtures.json` is opened with `wx` directly. Claim is recorded immediately after exclusive open; contents and directory are fsynced. Conflicts preserve existing state. Atomic later writes retain private modes. Scratch fixture removal occurs only after successful exact-ID Clerk cleanup and settlement; uncertain outcomes preserve scratch and a durable private recovery copy.
3. Environment: module comes only from the reviewed private tools directory. Both configured and approved directory are realpath-resolved, so macOS `/tmp` and `/private/tmp` aliases work. Loader executes from the canonical private directory. `SLOWLANE_E2E_CLERK_ENV_FILE` must remain exactly `/Users/mf/dev/fastlane-proj/apps/web/.env.local`. The two-key private loader runs before TEST-prefix validation; no original application loader or full environment file is executed/copied.
4. Sign-in: retained the repaired copy of the proven workspace helper's asynchronous signed-in/OTP/organization readiness, exact prepared sign-in attempt and email check, test OTP, organization selection, exact owned subject and nonempty session check. Added bounded observation to async reads/testing setup. This is real Clerk TEST auth, not a new auth bypass.
5. Evidence: requires signedIn, exact current Clerk subject, matching origin, and an allowlisted `/settings/workspaces` or `/brand` path. Auth/task/callback and unknown-subject screenshots are suppressed. Private directory is 0700, JSON/images/ARIA 0600, and process umask is 0077. Error evidence is redacted.
6. Settlement/restart: response waits are immediately handled/tracked; requestfinished work is handled; dynamic task/ledger drain has a deadline. Failed transport, 5xx, malformed intent, unresolved tasks, fixture provisioning ambiguity or lifecycle ambiguity conservatively preserve fixtures/local state. The page is parked on about:blank after UI creation and drained again before current cold restart. Final settlement occurs before and after browser closure, before Clerk/local cleanup. Read-only fetches have AbortSignal timeouts, response-body consumption and protocol waits are bounded, SQL is read-only with connect/statement limits. Lifecycle errors remain sticky ambiguity. Historical transition precedes Clerk fixture provisioning.
7. Reload: actual accepted receipt and displayed verified 0/10 are asserted before reload. After reload waits for loaded active storage UI, performs fresh read-only summary GET, requires verified empty competitor totals, no recovery heading/button, no extra actual recovery POST, and repeats durable DB corroboration. It does not assert the intentionally ephemeral receipt survives reload.
8. Numbers: SQL JSON numeric fields are compared to numbers (zero, sequence, count, limits); HTTP API totals and provenance counts remain strings per their contracts.
9. Durable proof: explicit baseline requires one UI-linked workspace_create operation, grant, permanent slot, exact owner membership, initial header, five original capacity snapshots, verified storage and missing-source competitor snapshot. Baseline is captured before restart and compared after restart. Recovery requires one accepted receipt bound to workspace/grant/evidence, one matching recovery intent, one actor/workspace/target-correlated audit via header.audit_id, exact original/predecessor/cutover/source/operation provenance, pinned collector source hash, complete exhausted empty manifest, one verified empty competitor snapshot, no allocation/resource/generation births, unchanged original opening headers/snapshots/entries, unchanged grant/slot and unchanged other usage meters/pointers. Reload repeats these assertions and requires full captured durable evidence equality.

## Static validation

- `node --check` passed.
- `git diff --no-index --check /dev/null <helper>` passed (helper is untracked; this checks its actual full contents).
- SHA256 above computed from the final actual bytes.
- Read actual panel, route/request parser, receipt types, repository recovery write path, SQL schemas and proven workspace helper/private loader to establish contracts.

No browser, Clerk, provider, DB, lifecycle, index, commit or push action was executed. The script still needs independent review and separately authorized isolated execution. This browser scenario explicitly covers **empty competitor inventory only**; populated inventory/quota/failure/race proof belongs to the separate native suite. Historical collector preparation is disclosed and does not certify current default creation.
