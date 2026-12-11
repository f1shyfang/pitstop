# Planning verification seams — 11 December 2026

Scope: candidate research→Planning integration into canonical30, reserved0044/index30 producing31 entries. Root owns merge/schema/native DB allocation. This audit evolved into authorized edits to only the two planning-research native suites and the shared research test fixture. No native execution in this agent.

## Required adaptations now implemented

- Schema populated upgrade now starts at registered30, upgrades/reruns to31, asserts31 ledger entries, and retains exact preexisting invalidation row JSON comparison (excluding only additive protocol/locator fields), legacy markers, historical non-UUID ACK mutation and no-link binding backfill assertions.
- Workflow now loads actual31, not obsolete19.
- Shared ownerFixture gains opt-in includePlanning; its default storage-only enrollment/research baseline, allocation guard and dynamic migration selection remain intact. Opt-in uses the real Planning opening collector with a checked source hash, making current campaign baseline verified instead of unavailable.
- Campaign creation uses real PlanningPostgresRepository plus same-AppTx createPlanningCampaignAuditRecorder. This produces the original current-member audit/capacity effect required by migration0036 rather than bypassing its deferred trigger with an unsupported raw INSERT.
- Schema proof producer uses actual current repository audience patch after migration. The canonical30 upgrade producer uses a narrow historical audience metadata UPDATE after genuine capacity admission: current patchCampaign touches the not-yet-installed research-use table, so invoking it on30 would not reproduce a historical producer. Brief source versions derive from actual campaign version, not stale constants.
- All existing lineage, no-source-text-copy, unknown/malformed proof, fresh-proof mutation, erasure/TRUNCATE, revocation, epoch replay and real multiconnection race assertions remain.

## Approval/Brand seam

Workflow already captures Brand via actual BrandService, Drizzle repositories and Creative association adapter under supplied fixture DB. Submit-review and competing review reader both run repeatable-read and supply authorizedWorkspace plus explicit current expectedKnowledgeRevision0. Retain this path; do not stub capture/verifyApproval or fabricate a Brand snapshot. Current createPlanningReviewReferences validates real audience/angles/account snapshot and selected research review; approval remains through createCampaignReviewService.approve with actual Publishing account prerequisites. The controlled account seed does not prove OAuth/provider dispatch.

Canonical current review API stores Brand snapshot/hash/knowledge revision separately from brief.snapshot; do not move or re-synthesize those fields merely to satisfy candidate fixture assertions. Tests should assert persisted Brand snapshot integrity when touching that seam, while keeping private research excerpt/body excluded from campaign snapshot.

## Evidence still needed

Root should run fresh31/rerun plus populated30→31 guard suite and workflow suite on guarded native PostgreSQL; actual same-tx invalidation and two-connection reader/redaction races are essential. Existing source-only and portable tests are not native acceptance.

New HTTP surfaces are mounted opportunity collection/item routes and Planning catch-all campaigns/:id/research. The current React clients contain no audience-opportunity/research-selection caller. Meaningful route tests must call actual route exports/default runtime and show auth/origin/idempotency parsing, member reads vs owner mutation, workspace isolation, available:false/503 default dependency gating, stale/CAS replay and no writes when unbound. Handler mocks alone do not establish default composition.

There is no new mounted UI for selecting opportunity/research use. Do not invent a browser workflow or claim UI acceptance for this backend increment. Existing Planning campaign UI still warrants smoke coverage for compatible create/edit/review/approve behavior if integration changes those bound operations; that does not demonstrate the new unmounted selection flow. New opportunitiy endpoints must remain honestly unavailable until actual readiness/retention resolver composition exists.

## Tooling limits

Scoped Biome passes using direct installed binary. One initial pnpm exec automatically attempted dependency verification/install and failed against the shared symlinked hoist directory, then ran Biome; subsequent commands avoid pnpm. No successful install or native command was run. Direct full TypeScript compilation is being reported separately to Root. Root retains runtime/browser and migration acceptance ownership.

## Native first-run fixture diagnosis and correction

Root's combined run: schema10PASS; workflow1PASS19FAIL before its scenarios, at account prerequisite. Actual Publishing projection now requires both YouTube upload and read scope groups. Legacy controlled account provided upload alone, yielding insufficient_grant. Corrected workflow asserts the real upload-only projection connected/ unusable, adds controlled youtube.readonly with exact successor account revision (0026 guard), then requires real projection usable before selection. No product mock/bypass or live grant/provider effect. Root owns rerun.

After Root repaired local @repo package links and generated Next route types, direct full tsc passes. Earlier dataset/RouteContext diagnostics were environment setup issues, not established candidate source defects. Scoped Biome passes after the account change.
