# Publishing technical specification — independent review

Current gate outcome: **PASS — technical specification only**, following independent re-review below. All five original findings are verified resolved at specification level. Implementation-plan review and implementation verification remain separate gates.

Initial gate outcome (preserved): **CHANGES REQUIRED**. PUB-SPEC-01 through PUB-SPEC-05 required planner disposition and independent re-review before this specification passed. The original findings and planner dispositions below are preserved. This review grants no provider acceptance.

## Provenance and evidence

- Reviewer assignment: **GPT-6.1 Sol, medium reasoning**, separately assigned from the specification author. This is coordinator-supplied model/reasoning routing; no separate runtime model-introspection evidence was available.
- Review date: **2026-10-25 Australia/Sydney** (2026-10-24 UTC session).
- Reviewed artifact: `docs/slowlane/domains/publishing/tech-spec.md`, SHA-256 **`d78c94c24a7c25f9305443ce5e5a82f9dcd5846175a2b1ea80a80e74c4b3af23`**.
- Direct reads: complete PRD and passed PRD review; complete specification; `apps/web/AGENTS.md`; authoritative coordinator snapshots `/workspace/scratch/3658eeba0e3f/program-current.md`, `ui-ownership-current.md`, `shared-contracts-current.md`; actual Calendar, Integrations and PostDetail source regions in `strategy.tsx`, `settings.tsx`, `studio.tsx`.
- Official provider verification: TikTok status and Media Transfer Guide; Google YouTube resumable-upload guide; Microsoft LinkedIn Videos API. Sources below support protocol assessment, not live configured-account success. No credentials, runtime UI, database or external publishing were used. Only this review file was written; no implementation or Git mutation occurred.
- Coordinator clarified that `2f742a4` is the initial local PRD persistence commit; identical reviewed docs were remotely persisted at `2da246a72b130e38b7a390f5294b3c6433e07539`. Specification line 7 should correct that provenance during revision; this is not a substantive blocker.

## Findings

### PUB-SPEC-01 — P1 / blocking: receipt uniqueness prevents the required append-only evidence lifecycle

**Evidence:** Specification line 51 makes `(workspace_id,provider,remote_operation_id)` unique whenever known, while the same table must append evidence versions. Lines 146–154 require processing, inbox delivery, later public evidence and subsequent visibility annotations for the original operation.

**Impact:** A persisted processing receipt consumes the unique operation key. Inserting its next observation conflicts; updating that row discards the promised immutable history. This affects ordinary successful reconciliation, not merely an unusual recovery path.

**Required action:** Separate one durable remote-operation identity/header from append-only observations, or define an equivalent schema with distinct operation uniqueness and observation uniqueness such as operation/evidence-version. Specify account/placement/revision binding, the current-observation pointer and duplicate-observation handling. Add SQL and repository tests that persist processing → delivered/public → later evidence for one operation, preserve all earlier records, reject binding substitution and apply repeated evidence without duplicate settlement.

**Disposition:** Pending planner.

### PUB-SPEC-02 — P1 / blocking: abandoned OAuth flows have no durable reservation/recovery lifecycle

**Evidence:** Lines 45 and 74 reserve a connection slot, persist a ten-minute flow and CAS `pending→exchanging`; line 105 releases on provider denial. Line 62 only scrubs expired secrets after 24 hours. No transition/job specifies releasing a flow abandoned before callback, recovering a process lost after exchange claim, or reconciling a connection commit that succeeded before the HTTP response was lost. The jobs CHECK set has only dispatch/reconcile/settle/revoke, without defining OAuth maintenance responsibility.

**Impact:** Starting and abandoning connections can retain all connection allowance indefinitely. A callback crash can strand `exchanging`, its sealed material and reservation. Blind release would also be wrong if account/entitlement commit actually succeeded, while replaying the consumed OAuth code violates the stated safety rule.

**Required action:** Define bounded pending/exchanging deadlines, durable cleanup/recovery ownership, reservation binding and replay-safe terminal settlement. Distinguish definitely uncommitted connections from completed local commits and ambiguous exchange; never repeat an uncertain code exchange. State how temporary credentials are removed or revoked, and how a new flow can proceed without reclaiming a genuinely consumed slot. Also complete the multi-resource selection contract promised at line 105: a scoped expiring selection handle, encrypted pending grant, explicit authenticated selection endpoint/state and cleanup on abandonment. Add restart, no-callback expiry, duplicate callback, lost commit-response and abandoned selection tests, including connection-limit contention.

**Disposition:** Pending planner.

### PUB-SPEC-03 — P2 / blocking: removed initiators can strand already-effectful reconciliation and settlement

**Evidence:** Lines 49 and 158 use persisted job initiators and require their current membership, with owner authority for revocation. This correctly matches Identity's service contract. Lines 163–176 require continued evidence processing, Billing settlement and cleanup after external effects, but define no path when the original initiating member/owner has been removed or downgraded. The generic member read-only recheck endpoint does not explicitly take responsibility for old settlement/revocation jobs.

**Impact:** Membership revocation must stop new publication, yet an already verified public/inbox delivery can remain permanently accounting-pending, an unknown result can become permanently unobservable, and a disconnected grant can miss remote cleanup even when a current owner is available.

**Required action:** Preserve Identity membership rechecks and prohibit new content effects under revoked authority. Define an explicit authorized recovery command under a current member/owner that can create or adopt only the needed evidence/settlement/revocation work, with original operation/approval/history preserved and an audit trail. Alternatively agree an appropriately narrow maintenance capability with Identity/root; do not invent a blanket service bypass. Specify attention state when no authorized recovery actor exists. Test member removal/owner downgrade after submission and after verified delivery, then recovery by a current authorized actor without a second publication or settlement.

**Disposition:** Pending planner.

### PUB-SPEC-04 — P2 / blocking: universal 8 MiB phase cap conflicts with TikTok's chunk protocol

**Evidence:** Line 170 caps every media chunk at 8 MiB or a smaller provider boundary. TikTok's official [Media Transfer Guide](https://developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide), chunk restrictions and examples, requires floor division for chunk count and merges trailing bytes into the final chunk. Non-final chunks have a 5 MB minimum; the final request may exceed the nominal chunk size. A 9 MiB video cannot be represented as two valid smaller chunks under that algorithm and needs a request larger than this specification's cap.

**Impact:** A conforming implementation either rejects otherwise valid ready MP4 media or violates TikTok's declared init/chunk boundaries. The phrase “or smaller” cannot accommodate a required larger final request.

**Required action:** Define provider-specific bounded request sizes and TikTok's final-tail exception, while preserving streaming, timeouts, lease margins and bounded invocation work. State units and chunk/count arithmetic exactly. Tests must cover below-minimum whole uploads, a 9 MiB video, exact multiples, merged tails, and acknowledgment/resume boundaries. Preserve YouTube's separate 256 KiB multiple rule and LinkedIn's returned ranges/ordered ETags rather than sharing one generic chunk algorithm. The official [Google resumable guide](https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol) and [LinkedIn Videos API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api?view=li-lms-2026-10) support those separate requirements.

**Disposition:** Pending planner.

### PUB-SPEC-05 — P2 / blocking: the durable outcome feed cursor is not ordered by append visibility

**Evidence:** Line 57 calls events a transactional consumer outcome feed with cursor `(observed_at,id)`, but only defines sequence uniqueness per placement. Neither `observed_at` nor random UUID ordering guarantees append/commit order across placements. A later append can carry an earlier provider observation time; even transaction-start database time can predate a transaction that obtained the workspace lock first.

**Impact:** Performance or another consumer that advances its timestamp cursor can permanently skip newly committed publication outcomes. Polling again from the last cursor does not recover a record ordered behind it.

**Required action:** Specify a workspace-wide monotonic feed position allocated under the workspace serialization lock, or another explicitly replay-safe outbox/cursor protocol that handles late observations and commit visibility. Keep provider-observed time as evidence rather than the sole delivery order. Define retention/cursor-expiry behavior. Test late observed evidence, concurrent different-placement commits and repeated cursor reads without gaps; allow duplicate delivery with stable event identity.

**Disposition:** Pending planner.

## Coverage assessment and gate conditions

The reviewed specification otherwise follows the passed PRD well. Workspace-first locking, supplied Identity transactions, atomic membership-scoped reads and composite tenant references address isolation without duplicate auth. Command request hashes, current-authority replay checks and confirmation's one-time review token cover changed-payload idempotency. Immutable placement approvals bind audience, disclosures and time; automated toggles cannot authorize new choices. Secret AAD, encrypted OAuth/session material, grant CAS and disconnect fences provide a strong baseline for refresh/reconnect races.

The durable effect marker, stale-worker evidence inbox and no-create reclamation after an effectful lease are appropriately conservative. Processing/inbox/public evidence are distinct, unresolved work retains reservations, and provider success plus Billing failure retries settlement only. Concrete five-mode adapters are required, while absent permissions/configuration remain explicit. TikTok's official [Get Post Status](https://developers.tiktok.com/docs/en/content-posting-api-reference-get-video-status) supports the specified distinction between inbox delivery, completion and public IDs. No current implementation or live provider compatibility is inferred from those plans.

UI ownership and component boundaries match the authoritative allocation: Publishing's Calendar/Connections/SchedulePanel, Planning's Agent/PostLabels/Planner and Creative's Studio integration. Existing fixture dates/statuses/accounts are correctly targeted for replacement. Performance owns normalized metrics and website consent/tracking; Publishing exposes authorized lookup/secrets/outcomes only.

PGlite is explicitly distinguished from native PostgreSQL; actual migration/constraint tests and root native `TEST_DATABASE_URL` concurrency checks remain required. Root's verified UID0 sandbox limitation is correctly recorded; no further native setup workaround is needed here. Missing cross-domain runtime exports, actual Billing price/settlement, SecretPort provisioning, provider registrations/reviews and live accounts are honest integration/release prerequisites, not reasons to replace real adapter code with unavailable stubs.

Planner must disposition each finding and revise the specification. Re-review must verify the corrected schema and explicit recovery/feed/transport contracts against a new artifact hash. A later implementation-plan review remains a separate gate under root's conditional authorization. **Final decision: CHANGES REQUIRED for the technical-specification gate.**

## Planner dispositions — 2026-10-25 Australia/Sydney

Authored by coordinator-assigned GPT-6.1 Sol medium Publishing planner. Original independent reviewer findings/provenance and CHANGES REQUIRED outcome above remain unchanged; these proposed dispositions await independent verification.

| Finding | Disposition | Substantive revision |
| --- | --- | --- |
| PUB-SPEC-01 | Accepted | Separate uniquely bound remote-operation header from append-only evidence version/digest rows; same-operation current pointer, immutable binding, dedup/no repeated settlement and explicit SQL/repository lifecycle tests. |
| PUB-SPEC-02 | Accepted | Added oauth_maint durable jobs, pending/exchange/selection deadlines, encrypted temporary grant and scoped selection endpoint, reserve/commit/release/lookup recovery including lost local commit response, no uncertain code replay, bounded orphan-token cleanup and owner-authorized recovery after abandonment. |
| PUB-SPEC-03 | Accepted | Added owner-authenticated maintenance adoption with new persisted current owner/fence/audit, narrowly limited to observe/settle/revoke/OAuth cleanup; no publish/upload/finalize under substituted authority. No-owner attention is explicit; current Identity checks remain mandatory. |
| PUB-SPEC-04 | Accepted | Removed universal8MiB limit. Defined TikTok decimal5,000,000 nominal/floor count/merged-tail <10,000,000 bytes including9MiB, small whole uploads, exact ranges; independent YouTube256KiB and LinkedIn returned-range/ETag algorithms. Retained streamed/time/lease bounds and tests. Directly inspected official TikTok Media Transfer Guide. |
| PUB-SPEC-05 | Accepted | Transactional workspace-wide feed head under Identity serialization lock; unique feed positions, provider time separate, workspace/generation cursor, repeat-safe event IDs, retention/reset handling and late/concurrent visibility tests. |

Provenance corrected: remote reviewed PRD commit is2da246a72b130e38b7a390f5294b3c6433e07539;2f742a4 was initial local persistence only. No implementation or Git mutation.

## Independent re-review — 2026-10-25 Australia/Sydney

Reviewer routing remains **GPT-6.1 Sol, medium reasoning**, separately assigned from the planner, with the model-introspection limitation recorded in the original provenance. Directly reread the complete revised specification and appended planner dispositions against the already inspected authoritative program, UI ownership and Identity contracts. Fresh reviewed specification SHA-256: **`c0cd3a2cd9dac16632d4cbe1db84ec47bcbe12b74d16a345635a58eb346cd697`**. Original specification hash/findings and planner-authored sections remain historical evidence; this section records verified disposition rather than overwriting their original pending text.

| Finding | Verified disposition | Substantive evidence in revised specification |
| --- | --- | --- |
| PUB-SPEC-01 | **Resolved** | Data model splits `publishing_provider_operations` from append-only `publishing_provider_receipts`. Operation account/placement/revision binding is immutable; version/digest uniqueness handles observations independently. The same-operation composite current-pointer FK and transactional header lock prevent evidence substitution. Evidence-ordering refinements preserve processing→inbox/public→later visibility history, deduplicate observations and prohibit repeated capture. Required SQL/repository tests cover these paths. |
| PUB-SPEC-02 | **Resolved** | OAuth schema now includes selecting/exchange_unknown, exchange lease, expiring selection handle, sealed pending grant, terminal account and reservation settlement state. `oauth_maint` is durable and kind-checked. Recovery distinguishes expired uncommitted flows from a completed local/Billing commit, uses stable binding and lookup, never repeats an uncertain code exchange, and releases only a definitely uncommitted local connection slot. Unknown remote tokens remain honestly unresolved. The owner-authenticated selection endpoint accepts only server-issued candidates under the original actor/workspace grant. Expiry, temporary-token cleanup, lost commit responses and restart/limit tests are explicit. Connect stays unavailable if Billing cannot distinguish reserved from committed usage. |
| PUB-SPEC-03 | **Resolved** | `POST /maintenance/adopt` runs under a current owner and Identity's workspace mutation lock, increments the old fence and records adopting/original authority in audit. Adopted jobs retain current-owner service checks. Recovery is limited to observation, evidence-based settlement, known-token revoke and OAuth cleanup; content create/init/upload/finalize/publish are explicitly excluded. Original approval/evidence is preserved. No-owner attention and removed-member/downgraded-owner recovery tests are defined. This uses the existing Identity contract rather than claiming a new bypass capability. |
| PUB-SPEC-04 | **Resolved** | Universal 8 MiB cap is removed. TikTok uses exact decimal 5,000,000-byte nominal chunks, floor count and a bounded merged tail up to 9,999,999 bytes, including the 9 MiB counterexample. Small whole uploads and exact multiples are specified. YouTube retains its own 262,144-byte multiple rule; LinkedIn uses returned inclusive ranges and ordered ETags. Streaming, request deadlines, lease margin, range validation and provider-specific tests remain bounded. |
| PUB-SPEC-05 | **Resolved** | Feed head and event position are allocated transactionally under the held-until-commit Identity workspace lock. Provider observation time is separate; delivery order excludes timestamps/random IDs/nontransactional nextval. Workspace/generation cursors advance only to emitted position. Retention/generation mismatch explicitly requires resync. Authorized ID-paged snapshot rebuild captures a feed watermark and requires replay after it; stable event IDs permit duplicate delivery. Late evidence, concurrent commits, repeat reads and reset tests are required. |

The revision also corrects the local-versus-remote PRD commit attribution. The fixes preserve workspace-first lock ordering, callback replay protection, encrypted secrets, immutable placement approval, conservative effect-boundary crash recovery and provider-evidence-only publication. Owner adoption does not create publishing authority, and connection-slot release does not claim remote token revocation. No new blocking specification defect was identified during this bounded re-review.

**Final decision: PASS for the technical-specification gate.** All five findings are substantively closed at the design level; no implementation or test result is inferred. The designated Sol medium planner may proceed to the implementation plan and its separate independent review. Root's conditional authorization still requires that plan gate before Luna high implementation. Actual Identity/Creative/Billing/SecretPort integration, PGlite and root native PostgreSQL checks, cross-owner UI journeys and configured live-provider evidence remain required at their later gates. Missing credentials continue to block live acceptance without excusing omitted concrete transport adapters. Only this review file was modified in re-review; no implementation, plan or Git mutation occurred.
