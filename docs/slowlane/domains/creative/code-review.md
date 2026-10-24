# Creative implementation code review

Status: **REVIEW IN PROGRESS — NO FINAL APPROVAL.** Implementation and fixes are ongoing. Findings below describe the reviewed source snapshot and require reinspection before disposition; unavailable runtime integration prevents production enablement but does not itself fix private implementation defects.

Reviewer provenance: fresh coordinator-assigned GPT-6.1 Sol, MEDIUM reasoning. Read-only implementation review against accepted PRD, technical specification, implementation plan and reviews. The reviewer edits only this review artifact. No production database/provider/storage request, migration, deployment, purchase or publishing action was performed.

## Preliminary findings

| ID | Severity | Concrete finding and evidence | Current disposition |
|---|---|---|---|
| CR-01 | Blocking | `CreativeIdentityPort.resolve` returns an earlier principal; repositories independently open transactions and read only `workspace_id`. No supplied Identity transaction or workspace-first authorization callback exists. Runner `claimWork` updates outbox then job before workspace authorization. Revocation/lock-order guarantees cannot be implemented by this shape. | Sent to primary/root; redesign underway. Real Identity adapter remains absent. |
| CR-02 | High | `markReserveUnknown` / `markSettlementUnknown` update job and insert reconcile work in separate autocommits. A crash between them leaves an unknown job without durable reconciliation work. | Sent to primary; pending transactional fix and crash evidence. |
| CR-03 | High | `markVerifiedAndQueueCapture` accepts submitting/running/materializing, excluding reconciling. A provider succeeds after unknown submission/get reconciliation but cannot commit verified output. | Sent to primary; pending regression. |
| CR-04 | High | Fencing checks lease token without expiry; independent outbox work may overwrite a job lease. External effects lack per-job exclusive live fencing. | Sent to primary; pending job claim/effect fencing evidence. |
| CR-05 | High | Runner passes Creative local quote ID to Billing reserve; persisted `billing_quote_id` is not loaded. Different local/Billing IDs produce invalid reservations. | Sent to primary; pending corrected mapping. |
| CR-06 | High | `createVariant` returns a script ID without persisting selected script reference and does not create initial annotation revision/head. Annotation CAS append/exact immutable revision reads are absent. | Sent to primary; implementation incomplete. |
| CR-07 | High | Generic runner maps `persona_training` to video provider submit. Separate training transport exists but is not wired to staged review/artifact/settlement lifecycle. | Sent to primary; operation must fail unavailable until real workflow exists. |
| CR-08 | High | Replicate supports no documented create idempotency/client-reference lookup; adapters advertise configured capability despite no explicit approved manual uncertainty protocol. Lost create response cannot automatically reconcile. | Sent to provider owner; pending safe enablement gate. Missing live keys are a separate integration gate. |
| CR-09 | High | Media finalize may commit quota and crash before ready, permanently leaving validating. Rejected/create failure cleanup has no durable recovery intent; comments defer recovery without implementation. | Sent to media owner; pending durable lifecycle/reconciliation. |
| CR-10 | Medium | General library/composer/custom uploads use image 10 MiB initiation maximum, rejecting allowed videos between 10–50 MiB. | Sent to media owner; pending type-aware limit fix. |
| CR-11 | Medium | Persona trait update clears training state but retains reviewed-base timestamp; changed generation traits retain base approval. | Sent to media owner; pending approval invalidation. |
| CR-12 | Medium | Set `get` loads version and members with two independent statements, allowing old version with new ordered members during replacement. | Sent to media owner; pending consistent snapshot. |
| CR-13 | Medium | Runner accepts max50 with no invocation deadline, exceeding frozen max20/30-second bound. | Sent to primary; pending bound/deadline fix. |
| CR-14 | Medium | Schema source and migration drift: Drizzle inbox lacks workspace ID/composite job FK and multiple legal enum/version checks present in SQL; job-events declaration is absent. | Sent to primary with schema observations; pending source parity. |
| CR-15 | Medium | Concurrent identical approval checks existing job before quote lock; after first commits, second reaches consumed quote and conflicts rather than replaying the same job. | Sent to primary; pending real repository race test/fix. |
| CR-16 | High | Quote snapshot spreads server canonical input then overwrites `request` with raw browser request; runner dispatches that raw request's model/prompt/options. An authorization resolver cannot safely normalize dispatched controls/references through this shape. | Sent to primary; dispatch must consume only validated server canonical fields. |
| CR-17 | Medium | Core/generation readers call unbounded `request.text()` before checking actual bytes. Chunked oversized input allocates memory before rejection. | Sent to primary; media streaming reader supplies a safer pattern. |
| CR-18 | High | Media POST/PATCH factories currently do not invoke mutation Origin/Fetch Metadata/JSON guard. Several error responses lack private/no-store; success/error shapes differ required shared envelopes. | Sent to media and primary; pending shared HTTP mapping and mutation guards. |

HTTP schemas currently accept arbitrary nested variant input/origin and arbitrary generation options instead of operation/format-specific supported controls. Collection handlers use non-target envelopes and lack Identity guard/body-reader composition; generation authorization errors currently map to generic internal error. These remain review targets while primary changes the integration port.

## Verification evidence

- Source inspection completed for initial schema/migration, application services, SQL repositories, HTTP factories and Replicate prediction/training transports.
- Existing PGlite test applies migration and probes selected constraints; it does not yet establish full repository crash/race behavior.
- Native PostgreSQL integration is env-gated by `TEST_DATABASE_URL[_UNPOOLED]` and must remain separately reported when skipped. Coordinator reports native PostgreSQL cannot start under this sandbox UID.
- Coordinated reviewer run `pnpm --filter @repo/web exec vitest run src/modules/creative` at 16:36 UTC: **2 failed / 6 passed / 1 skipped files; 3 failed / 25 passed / 1 skipped tests**. Two `creative-service` failures use an old principal shape during the transaction refactor; one provider fixture lacks opt-in for the newly added manual-reconciliation gate. Owners notified. Treat this as an intermediate snapshot, not final regression evidence. Native PostgreSQL test skipped without connection configuration.
- Root reported a separate **real PostgreSQL 18 run against checkpoint `ae1489e` failed**: the native fixture referenced `$1,$3` with an unused untyped `$2`, causing native PostgreSQL parameter inference failure. Primary notified to use contiguous parameters and strengthen competing-job uniqueness coverage. This is relayed native evidence, not a reviewer-local run or a PGlite result; fixes require root rerun.

## Integration and acceptance limits

Identity/runtime adapters, Billing, source authorization, private storage/probe, durable authenticated runner invocation, dependency retention and live provider execution remain distinct gates. Deterministic transport tests cannot prove live credentials/model compatibility, verified generated bytes, training dataset/artifact correctness or paid-stage readiness. Final review must recheck fail-closed routes, honest Studio/Brand states, full module checks, native database evidence or explicit skip, and every finding after fixes.
