# Existing-grant competitor recovery: architecture grounding

## Overview

At source pin `3a4840f717eeed6110aa4d8f16aa8774cad4d645` in `/Users/mf/dev/fastlane-cancel-native-20261104`, pilot enrollment is an Identity-authorized, Billing-persisted transaction that allocates a permanent pilot slot and records initial inventory evidence. It is deliberately replayable: when Billing finds an existing matching-policy grant, it returns the existing decision before invoking collectors. Consequently, registering the Intelligence competitor collector does not repair a storage-only pilot grant whose competitor baseline remains unavailable. The current summary GET is read-only and the pilot POST is enrollment, not recovery.

Truthful same-workspace recovery must observe current competitor inventory and accept a new accounting baseline without pretending that inventory existed at original enrollment. The existing source has useful ownership, scan, evidence, and allocation machinery, but no complete recovery path. In particular, its v1 opening protocol describes original-cutover inventory, requires five fixed snapshots, and makes every capacity usage update reference the globally latest header. A current competitor-only observation cannot simply be inserted into that protocol while preserving unrelated meter projections and later operations. This report establishes the constraints; it does not select the prior proposal or a winning representation.

Grounding inputs: `/tmp/mvp-recovery-grant-grounding-20261105.md` and `/tmp/mvp-recovery-sql-grounding-20261105.md`. Targeted read-only checks reconciled grant replay, collector mapping, header validation, and usage pointer behavior directly against source. No repository changes, database execution, provider calls, or external writes were performed. The only output is this report.

## Key Concepts

- **Identity intent and workspace fence.** Identity verifies actor, current ownership, and membership. `requireWorkspaceInTransaction(..., "owner")` locks the workspace row before checking ownership. Normal competitor create/archive uses this same fence through `withWorkspaceMutation`. The original enrollment intent is a real `identity_operations` record with purpose, canonical payload hash, and an enrollment audit, not an arbitrary operation UUID.
- **Grant and slot.** A grant identifies the existing pilot policy and workspace; actor preference locking serializes permanent slot allocation during enrollment. Slot accounting is distinct from inventory recovery. Neither a fresh grant nor another slot is needed to describe current inventory for an existing grant.
- **Intelligence collector.** Intelligence owns workspace-scoped source reads and source fingerprinting. It reads active and archived competitor rows in UUID-keyset pages, with versions and content-derived fingerprints. It does not own grant policy, Billing provenance, or accepted accounting totals.
- **Private Billing scan authority.** Billing issues object-identity-bound permits, scopes them to the caller transaction/collector/meter/source pin, seals cursors and completion, and issues/consumes backing proofs. Exported TypeScript shapes are not authority: a constructed lookalike permit fails private WeakMap checks.
- **Immutable evidence versus mutable projection.** Opening headers, snapshots, and entries preserve accepted evidence. `billing_pilot_usage` is the mutable admission projection with CAS version and evidence pointer. Current totals are also checked against actual allocation generations, plus generated-output allocations for storage.
- **Allocation lineage.** A logical resource allocation is permanent; its generations preserve birth evidence. Opening-backed generation 1 must match an exact immutable opening entry. A later generation requires a released predecessor and real reservation; it is not a mechanism for rewriting prior history.

## How It Works

### Existing enrollment and why replay does not recover

The pilot POST validates a strict operation-ID request and verified actor, then calls `enrollWorkspaceOwnerInFreePilot`. Its transaction takes the actor enrollment lock, takes the Identity workspace fence, records or verifies the genuine enrollment intent, and calls Billing. Billing rechecks current ownership, the Identity source operation, and installed policy, then locks/reads the existing grant.

`grantPilotWorkspaceInTransaction` returns `readDecisionForGrant` immediately when the grant policy matches (`pilot-repository.ts:2955-2965`). A policy mismatch conflicts. Only the no-grant branch requires the storage collector, allocates grant/slot, initializes usage, and runs initial collection. Reposting enrollment therefore preserves the unavailable competitor state rather than silently changing accepted history. The production registry already contains both storage and competitor collectors; registration is not the missing trigger.

The actor preference lock supports enrollment slot allocation. For recovery, the existing workspace-then-grant fence is the relevant ownership and source-consistency boundary. A future operation must acquire the same workspace fence in its scan transaction; merely checking ownership before starting the scan leaves a race with owner/source changes. The competitor page SELECT itself does not lock each source row. Its consistency depends on normal source mutations sharing the workspace fence. This is an application concurrency contract, not a promise that arbitrary direct SQL writers are serialized.

### Source reading and accepted evidence are separate responsibilities

For initial collection, Billing privately issues an `mvp-opening-v1` permit fixed to sequence 1 and the original header/cutover. Intelligence validates it, then reads only `permit.workspaceId` from `intelligence_competitors`, ordered by UUID. Pages fetch 201 rows to return at most 200 and establish exhaustion. Active rows report used quantity 1; archived rows report released quantity 1 and current used lower bound zero. Source fingerprints include identity, content, version, archive time, and creation time.

The collector's `collectInTransaction` calls Billing's central `runPilotOpeningScanInTransaction`. Billing controls stage order, bounds/deadlines, duplicates, source hashes, total arithmetic, manifests, backing proof issuance/consumption, and completion sealing. Calling the raw page reader produces observations, not an accepted baseline. Calling the exported runner with a fabricated permit does not bypass the issuer. Current backing semantics include `precutover_inventory`; applying that label to rows observed after enrollment would misstate their temporal meaning even though the reader can physically read them.

### SQL enforces the evidence and its accounting consequences

Initial enrollment writes an audited sequence-1 header, five capacity snapshots, entries, allocation births, and usage in its transaction. The database validates the header's current owner, policy, registered audit proof, protocol and manifest structure. Successor headers are already representable as `source_kind='reconciliation'`, but they must extend the latest header directly, preserve original cutover/policy, and still use the same v1 protocol and full five-meter manifests. The existence of a reconciliation source kind is therefore not evidence of a usable current-inventory recovery protocol or application entry point.

Deferred checks require all five snapshots and their fixed source-stage sets, contiguous entry ordinals, consistent hashes/manifests/totals, and exhausted scans for verified totals. Entry validation accepts only the existing closed provenance kinds. The schema does not accept a newly invented `current_inventory` label without an explicit forward change.

On a capacity usage update, `billing_pilot_guard_usage_projection` requires the proposed pointer to equal the grant's globally latest header and match that meter's snapshot. A pointer change must advance exactly one sequence from the old pointer and match its predecessor. Switching an unavailable projection to verified requires a verified successor, except for the tightly scoped same-transaction initial placeholder transition. Verified totals must match live allocation generations; storage additionally includes generated-output held requested bytes and used actual bytes. Unavailable totals retain conservative lower bounds and cannot be replaced with guessed zeroes.

This reconciles the two reports' central issue precisely: inserting a new header does not immediately mutate storage's old pointer, and updating only competitor could leave storage unchanged at that instant. But the next storage projection update fails the global-latest check while it retains its old pointer. Updating all meters instead changes their pointers/versions and requires valid snapshots for each, contrary to the preservation boundary. Moreover, one competitor snapshot alone fails current v1 completeness. Header shape and pointer applicability must therefore be addressed together; changing only the application scanner is insufficient.

### Current inventory can establish occupancy without inventing history

An accepted current scan can distinguish current active occupancy from archived zero occupancy. It cannot establish historic create requests, reservations, or lifetime charges. Existing generation-1 opening birth rules provide one possible accounting building block for resources with no existing allocation: the birth must match a real immutable entry and use its header as birth operation. Existing allocations cannot be erased, reborn, or overwritten to make recovery fit; exact eligibility and reconciliation of existing lineage remain design work.

Primary migration `0020_pilot_competitor_archive_lineage.sql` permits the first archive of an opening-backed used generation without fabricating a create effect. It still requires the actual prior/current source version relationship and real archive receipt/audit. A future baseline must preserve those facts so subsequent archive can release occupancy through the normal version-bound workflow. Archived rows may remain evidence of current source state without requiring new used occupancy generations.

```mermaid
flowchart LR
  A[Explicit owner operation] --> I[Identity workspace fence and intent]
  I --> B[Billing grant and evidence authority]
  B --> P[Private transaction-bound scan permit]
  P --> C[Intelligence current source pages]
  C --> R[Billing bounds, manifests and proofs]
  R --> E[Immutable SQL evidence]
  E --> G[Allocation lineage]
  G --> U[Competitor usage projection]
  E --> U
```

The diagram shows responsibility boundaries a recovery must respect. The explicit recovery operation, its permit semantics, and its accepted evidence representation are not implemented at this source pin.

## Where Things Live

All primary paths below are relative to `/Users/mf/dev/fastlane-cancel-native-20261104`.

| Concern | Starting point |
| --- | --- |
| Enrollment transaction and Identity intent | `apps/web/src/modules/identity/infrastructure/pilot-enrollment.ts:39`; `modules/identity/application/pilot-enrollment.ts:69` under `apps/web/src` |
| Shared current-owner workspace fence | `apps/web/src/lib/auth/workspace.ts:14` |
| Grant replay / initial persistence | `apps/web/src/modules/billing/infrastructure/pilot-repository.ts:2889`; initial evidence around `:3185` |
| Private permits and runner | Same repository file, private state around `:1260`, assertion `:1312`, issuer around `:1490`, runner `:1584` |
| Collector types / production binding | `apps/web/src/modules/billing/application/pilot-ports.ts:302`; `apps/web/src/lib/pilot-storage-composition.ts:11`; Billing `infrastructure/pilot-runtime.ts:22` |
| Competitor source adapter | `apps/web/src/modules/intelligence/infrastructure/pilot-capacity-evidence.ts:62`; sibling `pilot-capacity-source.json` |
| Normal competitor mutation wiring | `apps/web/src/modules/intelligence/infrastructure/runtime.ts:95`; presentation `handlers.ts:616` and `:806` |
| Current HTTP boundary | `apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/route.ts:15` |
| SQL evidence, pointers, births | `apps/web/src/modules/billing/infrastructure/pilot-schema.sql`: tables `:51`, `:192`, `:230`, `:261`, `:322`; projection guard `:498`; header guard `:745`; completeness `:874`; entry guard `:1052`; birth guard `:1185` |
| Forward migration lineage | `apps/web/drizzle/0014_billing_pilot_storage_enrollment.sql`; `0020_pilot_competitor_archive_lineage.sql`; canonical shape mirror `pilot-schema.ts` |

## Gotchas / Open Questions

### Constraints the eventual MVP must preserve

- Recover the same workspace and existing grant under the current owner; preserve the existing slot, original enrollment/cutover, immutable history, policy, and other meters' usage totals/pointers/versions and future operability.
- Make the accepted evidence explicitly a current observation. Do not relabel it as original precutover inventory, replay original enrollment as new intent, manufacture request receipts/create effects, backcharge historical lifetime usage, or assume unavailable means zero.
- Keep source reading with Intelligence and accounting/proof authority with Billing. Preserve transaction-bound private permits, bounded exhausted scans, SQL proof validation, atomic rollback, replay safety, and ordinary competitor archive lineage.
- Stay within the existing pilot/local accounting scope. No new slot, provider invocation, or commercial billing action follows from current inventory observation.

### Representation choices still open for the coordinator / arena

The prior `/tmp/mvp-existing-grant-recovery-plan-20261105.md` is a proposal, not a selected winner. Source facts require explicit recovery intent, truthful current-observation evidence, eligibility/lineage validation, and meter-isolated accounting behavior. They do not select exact route/body/action names, replay keys/responses, UI placement, protocol field names, or migration organization.

A closed successor protocol with per-meter applicable-header selection is one possible representation; a dedicated immutable recovery evidence/pointer mechanism is another. Neither exists at this pin. Reusing/generalizing Billing's private runner versus adding a separate internal scan path is also undecided. Any design must handle header completeness and usage pointer semantics together, retain v1 meaning, and prove exact totals against allocation lineage. The exact allowable existing competitor allocation cohort and the treatment of unexplained lineage need a fail-closed, source-grounded decision. Quota-over-limit behavior and replay result semantics also need explicit design rather than inference from enrollment.

### Integration and evidence limits

The separate PR95 generated-output terminal SQL was grounded by the SQL report at `/Users/mf/dev/fastlane-brand-pr64-20261104`, pin `00d4ed4a4ef58f503334fa9dc03473a56672b505`. Its `0020_generated_output_terminal.sql` is a different branch's migration 0020, not the primary pin's 0020. That inspected terminal work does not change opening-header pointer applicability; it reinforces generated-output reconciliation with shared storage usage. Its eventual merge/rebase state must be checked before implementation integration, and no migration number is reserved here.

No live migration install, runtime fixture, test, provider, or database was exercised for this synthesis. The coordinator is correcting the migration-test manifest independently; that local change is outside these source findings. Operational verification must later demonstrate accepted current inventory, replay/concurrency behavior, unchanged unrelated meter state, later storage updates, and normal competitor archive after recovery. Those are verification obligations, not evidence already obtained.
