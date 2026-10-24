# Independent review of planner-authored intelligence technical specification

Review date: 2026-10-25 Australia/Sydney. Reviewer: `/root/sol_spec_review`, independent of author `/root/sol_planner`. Requested model `gpt-6.1-sol`, reasoning effort `medium`; the spawning tool accepted that route. Backend model identity/settings cannot be independently introspected; this records requested/accepted routing only.

Reviewed file: `docs/slowlane/domains/intelligence/technical-spec.md`, SHA-256 `4b9996d880c5a24d8a3ba9b158f6b502bfa5e28ebebb860c2b42fe7919145981`.

## Scope and evidence

Read the specification, rewritten PRD, fresh PRD review and planner dispositions, inspection record, actual `program.md`, `domain-brief.md` and `apps/web/AGENTS.md`. Checked the actual Brand competitor implementation, Strategy audience draft/route resolution, Radar reuse, users database/schema/repository/handler, composition root, Drizzle configuration and web package. No implementation, database, migration, browser or provider execution occurred. Only this owned review document was written. Historical coordinator approval is not reused.

The specification correctly avoids treating the existing users module as workspace authorization. The workspace fence, versioned sources, terminal job token/lease checks, bounded explicit execution, unavailable production composition and downstream consumer activation gate address the principal concurrency and provider-safety concerns. The UI contracts match the inspected source and retain the shared-file assignment boundary. Pending Identity/runner/provider contracts can remain explicit ports and activation/release gates; their absence does not prevent independent domain-private implementation after authorized planning gates.

## Findings

No P0 or P1 findings. Two P2 specification defects require author disposition and a concrete design correction before approval.

### INT-SPEC-01 — Reused evidence loses batch and target-version provenance (P2)

**Locations:** persistence table, lines 38–43; correction/history policy, line 49; Radar contract, line 67; deduplication, line 101.

Evidence has one optional job/batch reference and one competitor/captured-version pair, while deduplication reuses the same evidence for identical observations across batches and is scoped only by tenant/provider external identity. There is no immutable batch-to-evidence-revision membership relationship.

A concrete failure: refresh A returns ad X, then refresh B returns identical X and correctly inserts zero new evidence. The schema can record B's returned count but cannot record that X was returned in B without moving the original evidence's batch pointer or losing B's membership. If X later changes, reading the mutable current evidence revision also misrepresents A/B's historical returned content. Similarly, editing a competitor to version 2 and receiving the same X again leaves only one captured competitor version: retaining version 1 makes the new result appear superseded; replacing it erases the version-1 attribution. The same provider identity can also occur in overlapping competitor scopes. These cases violate honest current/historical Radar results and INT-11 attribution even though dedupe itself succeeds.

**Requested fix:** specify an immutable same-workspace batch-observation association that records the exact evidence revision and captured typed target/version for each returned observation, including reused evidence. Define whether provider evidence identity is global within a workspace/provider or target-scoped, its database uniqueness, and how multiple target associations work. Preserve original captures without overwriting them; derive Radar current/historical status from immutable memberships and captured target versions. Redaction must scrub content while keeping safe membership tombstones. Add checks for identical repeat batches, later revision changes, competitor edit followed by the same external observation, and overlapping target scopes. An equivalent relational model is acceptable; a particular table name is not required.

**Author disposition:** pending; reserved for the planner.

### INT-SPEC-02 — Redacted receipt digest has no safe replay state (P2)

**Locations:** receipt algorithm, lines 53–55; redaction algorithm, line 111.

Receipt lookup requires comparing the keyed request digest to choose replay versus key/body conflict. The same design requires erasing source-associated digests during redaction, but defines no receipt state or lookup behavior once that comparison material is gone. Example: a manual-evidence creation receipt is still inside its 24-hour lifetime when the evidence is redacted, and the original POST is retried with its old key. Treating the scrubbed receipt as missing executes the creation again and recreates erased content; treating every body as matching loses the specified key/body mismatch protection. Returning a current safe DTO alone does not resolve which branch the command takes after digest erasure.

**Requested fix:** define a content-free terminal/scrubbed receipt state retained under the original scoped key through expiry. Specify fail-closed lookup semantics when a digest is removed (for example, a safe redacted-receipt conflict for every reuse, never execute again), how associated receipts are found and scrubbed, and how clients handle that outcome. Do not retain erased content merely to support comparison. Add a test that redacts evidence and then retries both the original creation body and a different body under the same still-live key, asserting no new evidence or erased response content. State the already-documented expiry limit separately.

**Author disposition:** pending; reserved for the planner.

## Verdict and next gate

**Request changes before specification approval.** Resolve INT-SPEC-01 and INT-SPEC-02 in the specification and record planner dispositions, then obtain reviewer closure. These are persistence/protocol corrections, not requests to enable a live provider or expand UI scope.

The coordinator's current delegation additionally requires an independent review of the authored implementation plan before conditional domain-private implementation GO. The checked-out program/specification text predates that clarification; carry the plan-review gate into the planner's next artifact. Shared frontend, migration integration, real provider activation and verified database evidence retain their respective assignment/configuration/verification gates. This report grants no implementation, deployment, production migration or paid external effect authority.

## Independent closure review — revised specification

Re-reviewed the complete revised specification and planner `reviews/technical-spec-dispositions.md` on 2026-10-25 Australia/Sydney, in continuation of the same requested/accepted `gpt-6.1-sol`, medium review route. Revised specification SHA-256: `0708fbff2ceb73573209e6c5ba66996e84b722dff3294d7469feeeeb9f280190`. The initial findings/verdict above remain a record of the earlier hash; this closure verdict applies to this revised hash.

- **INT-SPEC-01 closed.** `batch_observations` now captures exact evidence revision and typed target/version, including reused evidence. Explicit identity uniqueness and multiple immutable target memberships preserve earlier batch attribution across repeats, target edits and later source revisions. Radar resolves membership revisions and target status; redaction leaves only safe tombstones. The required regression cases are present.
- **INT-SPEC-02 closed.** Scoped key lookup precedes digest comparison. A scrubbed receipt always returns `idempotency_receipt_redacted` and never reexecutes, with transactional source associations enabling targeted scrubbing and a defined client stop/refetch response. Missing comparison material also fails closed. Both same-body and changed-body retries are required tests; expiry limitations remain explicit.

The added Meta/Tavily design is acceptable for implementation planning. I independently opened the [official Tavily Search reference](https://docs.tavily.com/documentation/api-reference/endpoint/search) and [Meta-maintained Ad Library script](https://github.com/facebookresearch/Ad-Library-API-Script-Repository/blob/main/python/fb_ads_library_api.py). The former supports the specified fixed endpoint, authentication, bounded search controls and sourced-result mapping. The latter supports only the stated endpoint/parameter family; it uses an old default version and does not establish current supported versions, eligibility or coverage. The specification explicitly retains those Meta checks as live activation blockers and does not copy the script's unsafe redirect/retry/logging behavior. Tavily discovery is explicitly distinguished from analysis or validated trends; synthesis remains unavailable without a real analysis adapter. Neither source check verifies live provider access.

The Billing port reserves before dispatch and separates research outcome from verified settlement, using reconciliation for uncertain upstream outcomes rather than automatic release/capture/retry. Fixed origins, redirect rejection, streamed byte bounds and transport-contract tests remain explicit. Exact Brand Competitors/Radar-only grants are recorded; Strategy/global files remain unassigned. Conditional implementation GO is downstream of a new independent implementation-plan review, with domain-private ports permitted while shared contracts are pending. These additions introduce no new blocking specification finding.

**Revised verdict: approve this technical specification to proceed to planner-authored implementation plan and its new independent review.** No unresolved findings remain in this specification review. Approval is a design gate, not evidence that code, migrations, UI journeys, billing, live providers or a disposable database have been verified. Root's conditional GO and assigned ownership still govern implementation and external effects.
