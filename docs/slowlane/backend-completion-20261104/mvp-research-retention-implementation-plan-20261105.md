# Intelligence retention/erasure — bounded implementation plan

**Root scope correction (supersedes proposed approval/attestation shapes below):** the next unit is ordinary validated server configuration plus actual bound erasure/consumer mechanisms. Do not build a generic approval-artifact or opaque-attestation framework or introduce a policy approval ceremony. Operational backup/restore evidence may remain an explicit external activation limit; an implemented local ledger cannot prove external durability. The illustrative RestoreBarrier/approvalArtifact types below describe unresolved evidence dependencies only and are not approved implementation interfaces. No vendor or semantic query matcher is selected. Root will settle the minimal ledger/scrub/expiry unit after0024.

Read-only plan. No source changes, policy decision, environment/key read, provider, browser, database or native effects. Consumer candidate remains frozen. A later implementation needs root review and a fresh MichaelF/ branch; migration ordinal/owners remain root allocated.

## Authority and actual gaps

Approved Intelligence feature technical-spec S5 requires keyed suppression before erasure, all-revision/claim/receipt/job erasure, same local path for expiry, durable downstream recovery independent of removed owner, and backup restore suppression before service. Selected pilot judgment preserves original unknown commitments and content-free delivery history; it explicitly declines a response inbox. Root Planning freeze narrows downstream to identity-only campaign uses, so do not add Relay consumers or erase ordinary owner campaign/objective prose.

Grounding: `/tmp/mvp-research-retention-readiness-grounding-20261105.md`; technical-spec S5; selected `mvp-research-pilot-design-judgment-20261105.md`; actual boundary checkout `IntelligenceRepository.scrubEvidence`, `persistResearchObservations`, `pilot-research-admission.ts`, `pilot-research-execution.ts`, schema.ts and canonical0023. Source positions move during parallel integration; function/table identities below are authoritative.

Actual scrubEvidence clears every evidence revision's excerpt/payload/reference_url/external_id/dedupe_digest and head provider/provider_version/external_id/identity_digest, dependent insight content and associated mutation receipts. It lacks a pre-clear durable suppression write and expiry/restore barrier. Its `input_refs @> [{id:evidenceId}]` job predicate misses admitted source queries (`[{query:...}]`). `persistResearchObservations` currently dedupes via external ID or HMAC(url), but cleared identities allow later reingestion. Manual creation routes do not currently consult privacyReady. Therefore merely leaving privacyReady=false is not a global sensitive-input guard.

Canonical0023 explicitly allows pilot `input_refs` to change irreversibly to `[]` and preserves opaque accepted child commitments. Request bindings permit only bound→scrubbed with command_digest=NULL. Child query/request digests, dispatch identity, operation/reservation and usable-delivery facts are immutable accounting/replay commitments. Do not bypass their SQL guards or delete them to claim privacy completion.

## Smallest coherent implementation units

1. **Explicit policy and genuine readiness factory.** New application/retention-policy.ts and infrastructure/retention-runtime.ts, pure tests. Parse finite strict server configuration and a root-approved policy artifact; no duration defaults. The documented365-day/24-hour values are proposals, not approved/deployed settings. Missing/invalid policy, retained keys, installed schema, actual consumer or restore evidence is unavailable. Manual ingestion/sharing and later research admission/content commit obtain this actual binding; local erase/correction and content-free reconciliation remain callable while downstream/runner unavailable. Existing intelligence.jobs.run suffices; no new job-purpose/global registry.
2. **Durable keyed tombstones and erasure operation.** Root-allocated additive schema plus Intelligence repository/service methods. A narrow tenant-scoped erasure ledger/tombstone representation stores opaque erasure/source identity, reason/policy version, key fingerprint ID, selector domain+HMAC and monotonic ledger position; no raw URL, provider external ID, excerpts, query, public request key or source content digest. One erasure may have multiple selector rows; uniqueness covers workspace/domain/key/digest. Persist all known stable identity/content selectors while original revision/head bytes still exist, then clear them in the same local transaction. No delete/reactivation path; deletion only coordinated workspace purge, already separately deferred. Permanent suppression must outlive receipt TTL and active key/config changes.
3. **One complete local scrub path.** Owner versioned/idempotent redaction and genuine-capability expiry both invoke the same Intelligence-owned transaction service. Gather exact complete graph first under selected locks, write suppression, erase content/query/receipt copies, fence jobs, bump generation once, invalidate producer opportunities and enqueue exact Planning event before local commit. Return localComplete only after that commit and list pending destinations from persisted outbox; never wait for downstream ACK to scrub local content. Preserve original holds and immutable proof. Existing canonical cancellation/reconciliation is reused, not the legacy direct pilot-state UPDATE.
4. **Suppression at every write boundary.** Manual create/update/correction, provider observation persistence, admission inputs as applicable and normal/persistence-retry result commit check current tombstones under the same domain fence. Resolve all retained key IDs before checking; compute selectors for every retained key, never active-key-only. A tombstone match suppresses automatic or late output before evidence association/delivery identity; it cannot earn a delivery fact. Already-delivered historical facts remain. Genuine new manual commands without recognizable stable identity retain S5's explicit limitation: no promise to detect paraphrases or universal semantic equivalence.
5. **Bounded expiry and worker composition.** Extend actual Intelligence runner with finite candidate scans and per-workspace transactions using genuine purpose before/after waits. Determine deadlines from approved policy plus stricter persisted licensing deadline when present; no fabricated licensing TTL. Source/insight expiry uses unit3. Receipt result/input_digest scrub and query-input clearing have their own finite scans using the same erasure/accounting rules. Pending destination delivery uses the actual Planning coordinator, preserving retry/pending status and no dropped events. Existing S5 retry/backoff/batch bounds must be checked at the actual runner, not invented by a readiness flag.
6. **Restore barrier and activation evidence.** Bind actual deployment backup/erasure-ledger mechanism and perform the restore-before-service drill described below. Only then may default composition derive readiness for live sensitive input/sharing. Provider, Billing, catalog and synthesis gates remain separate; analysis/synthesis remains unavailable.

## Proposed typed private interfaces (implementation proposal, not existing exports)

```ts
type RetentionPolicy = Readonly<{
  version: string; approvalArtifactSha256: string;
  sourceMaxAgeMs: number; insightMaxAgeMs: number;
  receiptContentMaxAgeMs: number;
  queryPolicy: Readonly<{ terminalMaxAgeMs: number; unresolvedRuleId: string }>;
  // All values/rules must match the actual approved artifact; no defaults.
}>;
interface RestoreBarrier {
  requireCurrent(input: { deploymentId: string; policyHash: string;
    requiredKeyIds: readonly string[] }): Promise<VerifiedRestoreAttestation>;
}
interface PlanningRetentionConsumerBinding {
  requireInstalled(tx: AppTx, workspaceId: string): Promise<void>;
  deliver(tx: AppTx, capability: ServiceCapability,
    input: { workspaceId: string; eventId: string }): Promise<boolean>;
}
createIntelligenceRetentionRuntime({
  policy, suppressionKeyring, restoreBarrier, planningConsumer,
  // Genuine concrete dependencies; no caller ready=true or arbitrary event body.
}): {
  requireIngestionReady(tx: AppTx, current: WorkspaceContext): Promise<void>;
  requireSharingReady(tx: AppTx, workspaceId: string, destination: 'planning'): Promise<void>;
  eraseEvidence(tx: AppTx, current: WorkspaceContext,
    input: { evidenceId: string; expectedVersion: number; idempotencyKey: string }): Promise<LocalErasureResult>;
  expireOwned(tx: AppTx, capability: ServiceCapability,
    input: { workspaceId: string; candidateId: string }): Promise<LocalErasureResult>;
  assertNotSuppressed(tx: AppTx, workspaceId: string,
    candidate: PrivateNormalizedSourceIdentity): Promise<'allowed' | 'suppressed'>;
}
```

VerifiedRestoreAttestation is opaque and constructible only by the actual operational adapter after checking retained evidence; a public structural object/asserted true flag is insufficient. It binds deployment/dataset restore epoch, policy version/hash, authoritative erasure-ledger watermark, applied watermark, key coverage and the approved validity rule. It carries no keys/content. PrivateNormalizedSourceIdentity is transient server-normalized input, never a public DTO or log. Runtime owns normalization/HMAC domains; callers cannot submit an already-hashed tombstone verdict.

Use the existing finite canonical-base64url keyring parser/fingerprint approach as a mechanism, with a separate suppression domain/purpose. Do not silently repurpose/rekey immutable research commitments. Suppression keys must retain coverage for every live tombstone for the workspace lifetime; missing retained keys makes ingress/share unavailable, never partial matching. Rotation adds active key while retaining old coverage. Same key label/different secret must not bypass: derive IDs from domain-separated secret fingerprint, as current research keyring does. Actual key storage/backup approval remains operational evidence, not a source-coded secret or this plan's policy decision.

## Exact persisted scrub graph and accounting preservation

- Evidence heads and **all** revisions: identifying provider/external metadata, excerpt, payload, URL, identity/dedupe/content digests. Derive selectors first. Retain opaque source/revision IDs only where required by immutable lineage/proof.
- Every dependent insight: title/body/provider_metadata and receipt associations; current mutable insight_sources alone is insufficient for downstream history. Opportunities stale/archive locally; Planning retained use/source revisions remain metadata-only and are revoked by exact event consumer.
- `intelligence_mutation_receipts` via `intelligence_receipt_sources`: set input_digest=NULL,state='scrubbed',result=NULL; do not rely on24h expiry for redaction. New permanent research request bindings for related jobs: bound→scrubbed, command_digest=NULL, preserve request-key identity/job mapping so exact old replay cannot become new admission.
- Source job query graph: evidence→all `intelligence_batch_observations`→`intelligence_research_batches.job_id`, plus explicit evidence/insight input references and known equivalent query commitments under retained keys. Clear associated `intelligence_research_jobs.input_refs` to `[]`, never rewrite accepted query into another query. Audit safe_reason/output projections for actual content-bearing fields; no invented response-inbox table exists. Batch `provider_request_id` must be reviewed as provider-identifying metadata and cleared where the erasure policy requires it; internal batch/association IDs remain for accounting.
- Unknown in-flight source queries have no result association yet. A workspace generation change already prevents late ordinary attachment; add suppression at result commit regardless. Do not pretend evidence-ID matching discovers all free-text queries or erase unrelated campaign prose. During implementation, explicitly close the known query-lineage gap (including same-query commitments); if a query cannot be safely associated, retain the admission/restore gate unavailable for that unsupported case rather than claim full erasure or silently invent a semantic classifier. Policy artifact must explicitly define unresolved-job query expiry: terminal+proposed24h alone does not define a never-terminal job's plaintext deadline. This plan selects no new deadline.
- Preserve original pilot operation/reservation/dispatch authorization, child identity, finality, usable-delivery/aggregate/settlement and audit proof. Their opaque keyed commitment selectors are a distinct reviewed retention obligation, not user-visible query text. S5 source-content digests are removed from evidence/receipts; do not delete immutable query commitment fields. Key lifetime/allowed retained selectors must be explicit in approved policy. No unknown→release inference from erase/expiry; no resend. For not-yet-authorized work the real cancellation authority can prove no-dispatch finality; authorized unknown without definitive proof remains held, even after all plaintext is gone.

## Transaction and ordering constraints

Ordinary owner erase: genuine Identity workspace authority → Intelligence workspace fence → sorted source heads/revisions → dependent insight/audience/opportunity → targeted events. For any affected research family needing cancellation/settlement, discover its locator without locks under Identity, then acquire the existing Billing original-reservation prefix before Intelligence/producer/job locks. Do not acquire Billing late from inside scrubEvidence's held Intelligence fence. Either the orchestrator predeclares the complete sorted affected reservation set or separates content scrub from a durable content-free cancellation/reconciliation request using existing protocol fences; the actual SQL lock graph must be reviewed before coding that branch. A source generation/privacy fence must take effect in the local scrub commit even while accounting recovery is pending.

System expiry/cleanup revalidates intelligence.jobs.run and locks the actual persisted workspace/targets; no current-owner actor fabrication or membership requirement. It cannot share/read text outside internal erasure calculations or admit new work. Suppression insertion, local clearing, generation/event and receipt scrubbing are atomic; injected faults roll all back. The authoritative restore ledger must preserve these committed erasures independently of the snapshot being restored.

## Restore evidence cannot be a restored-table self-assertion

A tombstone table backed up in the same snapshot can lose erasures committed after that snapshot. Therefore an independent durable erasure stream/checkpoint (actual backup/WAL/ledger facility selected by root) must cover the full recovery interval. This is the existing S5 backup-suppression requirement, not a generic registry. Do not invent an external vendor/store or claim its durability from a mock. Local schema supplies monotonic erasure identities/watermarks for that concrete adapter; actual external persistence/retention mechanics are root-owned.

Required attestation: approved backup TTL/restore policy and key coverage; exact snapshot time/epoch; authoritative committed erasure watermark independently obtained; restored ledger replay through that watermark; content/query suppression and consumer pending recovery readback; service/worker admission visibly closed until replay completes; restart/current-epoch mismatch fails closed. Test a snapshot predating an erasure, restore it in an isolated environment, apply the independent later erasure, and prove no late result/new-key ingestion/worker traffic before barrier release. Include unavailable/incomplete ledger/key/epoch negatives. Never claim immediate offline-backup erasure. A source unit can test a controlled adapter contract; only actual operational evidence satisfies deployment readiness.

## Finite acceptance and release order

A. Pure policy/keyring normalization/limits and missing approval/config/key/restore/consumer negatives; no implicit365d/24h defaults. Separate synthetic fixtures from approval evidence.
B. Canonical native transaction: populated manual/provider source with multiple revisions, cited insight, opportunity, historical/current Planning uses, mutation receipt and related job query; tombstones precede clears, every registered copy scrubbed, generation/event exact, late commit blocked, new key/expired receipt cannot reingest, local completion truthful while consumer unavailable.
C. Native failure/concurrency: erasure vs result commit/admission and share barrier; all-stage rollback; removed-owner system expiry; actual queued no-dispatch vs authorized unknown cancellation; hold/immutable delivery unchanged; retry never sends HTTP. Explicit same actual path for manual redaction and expiry.
D. Root-approved policy and real restore drill, then default factory binding using actual producer+Planning consumer+retention+restore adapter. Regression/API tests must show existing manual sensitive-input boundaries are actually gated while local correction/erase remains available. No provider dispatch is necessary for this acceptance.

Any unresolved policy duration, unknown-query rule, historical already-redacted identity coverage or restore mechanism remains an explicit activation blocker. Existing redactions whose identifying values were already cleared cannot magically gain retrospective selectors; fresh synthetic acceptance is possible, but real historical rollout requires root-approved coverage/adoption evidence. These are finite known dependencies, not deferred generic platform work. No implementation or readiness PASS is issued by this plan.
