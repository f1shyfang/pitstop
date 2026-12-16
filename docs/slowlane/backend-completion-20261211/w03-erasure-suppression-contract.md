# W03 local erasure and known-source suppression

Authority: Intelligence technical-spec S2/S5 (lines 29, 61, 103–105) and implementation-plan Slice 4 (82–86). This implements the existing versioned erasure, associated-query scrub, keyed tombstone and new-key/late-result suppression requirements. It does not approve deployed key custody, backup TTL, live customer activation or new sharing. Commercial payments, supplier purchasing and advanced Identity remain deferred.

This local contract received independent review before implementation. Three genuine native defects were reproduced before fixes. Root owns the additive schema and migration; implementation and native tests have isolated ownership. Final committed-head CI remains a merge gate.

## Local key and identity contract

Use a dedicated server-only `INTELLIGENCE_ERASURE_HMAC_KEYRING`, with strict active/retained canonical base64url keys and fixed safe failures. Reuse parser mechanics without borrowing the research or 24-hour idempotency key-retention policy. Key identifiers and HMAC inputs have separate versioned domains. Key secrets never enter database rows, DTOs, logs or audits.

Retain lookup keys for every key identifier required by the workspace's durable erasure records. Missing required historical keys or coverage fails new content admission/attachment closed. Erasing a still-present source requires a valid active key to capture its tokens; an unrelated historical gap must not prevent further privacy erasure. Missing active configuration cannot certify a new erasure. Lazy content checks must preserve original content-free financial reconciliation. Rotation retains old keys; an erased HMAC cannot be transparently converted to a new key. No automatic rekey or age-based key deletion is promised.

Stable external identity tokens bind tenant, provider and exact validated external ID. Provider version remains provenance, not a way to bypass an older erasure. Exact known content and normalized source-URL tokens bind the tenant independently of provider, so another provider or a fresh manual idempotency key cannot revive known erased content. Apply the same persistence projection on capture and lookup. No fuzzy matching, arbitrary URL fetch or cross-tenant matching is introduced. Genuinely novel manual content remains an explicit owner command.

## Durable coverage and adoption

Bind immutable erasure coverage to the tenant and internal evidence ID, including its key identifier, reason and timestamp. Record token children from the locked original head and every revision before clearing anything. Coverage exists even for a source with no usable identity tokens; this requires a real coverage record, not a fabricated token. Only actual unscrubbed source capture plus erasure in the same transaction establishes new coverage.

Existing redacted evidence without coverage has irrecoverably lost its identities. Do not fabricate a backfill or silently treat it as covered. Detect that missing history and fail content ingestion closed for the affected workspace. Actual independent historical erasure evidence, if available, requires a separately verified import/restore path; no public override or approval flag is added here. Workspace-lifetime records are not expired with receipts or content. Preserve them for the workspace lifetime. Full account/workspace purge is explicitly outside this MVP; its future owner must resolve the existing0044 parent-deletion guard before any complete cascade claim. This does not defer retained Performance consent/source erasure.

## Complete local erasure boundary

Enforce the submitted expectedVersion before side effects. Under the existing Identity workspace then Intelligence fence, gather all revisions and associated jobs through retained batch/observation/delivery edges and direct inputs before receipt scrubbing. Capture coverage/tokens, clear all source text/identifiers and associated query text, scrub source receipts, invalidate dependent claims/opportunities, fence affected content work and enqueue existing content-free downstream invalidations in one transaction. Preserve original opaque accepted-query commitments and financial captures/unknown holds.

Check suppression in manual creation/correction and the shared Pilot/legacy observation writer before copying content. Recheck at actual result commit under the common fence. Keep existing old-generation denial and known accounting settlement behavior. A suppressed observation cannot become a fabricated delivered item, positive usage proof or inferred non-dispatch refund.

## Finite acceptance

1. Reproduce stale-version deletion, associated-query retention and fresh-generation/new-key known-source resurrection using genuine producers before fixing them.
2. Prove same-transaction coverage-before-scrub, all-revision identity/content capture, associated-query erasure, CAS rejection and rollback after token recording without partial erasure or false coverage.
3. Suppress known stable IDs, URLs and exact content across new keys, receipt expiry, manual/provider paths, old revisions and provider-version changes. Preserve tenant isolation and novel explicit manual input.
4. Prove retained-key rotation and missing-key/history failures before new content effects, while original financial reconciliation remains available. No fabricated legacy coverage or automatic HMAC rekey.
5. Verify both producer/redaction race orders, existing late-result fences and replay without duplicate audit, generation changes, invalidations or financial settlement.
6. Verify immutable tenant-bound ledger/token persistence and a populated additive migration preserving prior data/history; fresh/repeat canonical migration, current parity, historical prefixes and generation guard must pass.
7. Independently review the actual source and evidence, resolve findings, and require final committed-head CI before merging. Retain controlled transports, skipped tests and unavailable external integrations as explicit limits.

Separate unfinished requirements include 365-day/earlier-license content expiry, receipt expiry maintenance and actual durable backup/restore suppression operations. This increment does not accept the whole W03 workflow or any grouped MVP obligation solely from local test totals.
