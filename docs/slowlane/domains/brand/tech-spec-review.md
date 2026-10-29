# Independent Brand technical specification review

Reviewer: `/root/spec_review`, dispatched with model `gpt-6.1-sol`, reasoning effort `medium`, exactly as requested. This records dispatch provenance, not an independently measured runtime-model attestation. Reviewed on 2026-10-24 UTC against working-tree planning documents at repository base `bc2f4426d7b55172766a30c00f1feadcfa938357`.

**Gate: PASS to implementation planning. No material P0/P1/P2 findings; no author dispositions pending. Implementation remains blocked on coordinator GO and the documented contracts.**

## Evidence and assessment

Read the final `prd.md`, its independent approval in `prd-review.md`, `tech-spec.md`, `docs/slowlane/{program.md,domain-brief.md}`, `apps/web/AGENTS.md`, actual Brand UI and the workspace/upload seams in `components/fastlane/{brand.tsx,data.ts,app.tsx}`, and the existing users schema. This was a source/specification review; no implementation, migration, provider execution or browser verification was performed.

The specification covers B1–B10 without claiming the current fixture/localStorage UI already satisfies them. Profile persistence, bounded fields, exact promotion wording, service-mode restoration, archived products and provenance have explicit representations. Aggregate row locking plus expected revisions covers concurrent edits and caps; transactional receipts cover duplicate mutations and refresh creation without holding transactions over external calls. Workspace-scoped reads, composite child references, per-operation membership checks, replay reauthorization and worker permission checks establish the intended isolation boundary.

Pronunciation confirmation binds exact text/audio versions and rechecks availability; product creation atomically associates ready photos; ordered available images determine the main image. Creative must supply race-safe association/revocation and actual measured media policy. Refresh work has durable leases, completion fencing, bounded safe fetch behavior, explicit suggestion acceptance and aggregate-revision conflict protection. Unconfigured adapters return unavailable rather than fabricated results. Downstream context identifies a consistent knowledge revision and preserves the distinction between immutable knowledge snapshots and later media-byte availability.

The proposed verification is appropriate for the risks: isolated Postgres transaction/cap/idempotency tests, two-workspace and role isolation tests, stale UI/worker/result cases, timezone boundaries, upload failures and revocation, and safe-fetch checks. Implementation evidence must still map the B identifiers to actual checks and disclose blocked criteria.

## Remaining coordination gates

These are explicit planning dependencies, not specification defects or requests to implement before approval:

| Contract request | Gate retained by this review |
|---|---|
| BR-ID-1 / BR-ID-2 | Finalize real Identity exports, roles, workspace/CSRF/cache/client conventions, transaction/ID/migration contracts and timezone behavior before core GO. |
| BR-ROOT-1 | Assign shared frontend ownership and competitor seam; agree the consumer snapshot DTO before the affected integration. |
| BR-DB-1 | Verify a non-production development/test database before database verification or migration execution. |
| BR-CR-1 | Keep media operations unavailable until real upload/probe/private-preview, readiness/revocation fencing and final limits are agreed and verified. |
| BR-EXT-1 | Keep extraction unavailable until its owner, hardened adapter, durable runner, safe configuration and any Billing boundary are settled. |

Coordinator acceptance of staged core/media delivery does not waive full-domain media/extraction evidence. This PASS authorizes the next planning gate only; it neither settles the pending contracts nor declares any acceptance criterion implemented.
