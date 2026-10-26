# Technical Specification: LinkedIn & X Creative Dataset Pipeline

Revision: 1 — internally reviewed 2026-10-26. Status: proposed architecture, not deployed or benchmark-validated.

Inputs: [Reviewed PRD](2026-10-26-social-post-dataset-prd.md). Next: [Implementation plan](../plans/2026-10-26-social-post-dataset-pipeline.md). Findings: [Review record](../../reviews/2026-10-26-social-post-dataset-review.md).

## 1. Repository grounding and decisions

Inspected local commit `61486fb`: Next.js 16/React 19, Clerk middleware/provider, Drizzle/postgres-js, Neon configuration, Zod 4, Vitest, pnpm and shared `@repo/env`. The users table only has UUID/email/timestamps; it is not a trusted Clerk-user/workspace mapping. Clerk middleware alone does not authorize new endpoints. Drizzle configuration currently loads only the users schema, so new dataset schemas require explicit migration-config inclusion. The existing users composition root creates its own database import; shared connection handling must be factored without changing user behavior.

| Area | Chosen implementation baseline | Reason / boundary |
| --- | --- | --- |
| Web | Existing Next.js app, Node route handlers | Preserve application and UI conventions |
| Shared domain | `packages/datasets`, domain/application/ports/contracts only | Web and worker genuinely share contracts; no Next.js/DB imports here |
| Persistence adapters | `packages/datasets-infrastructure` | One shared Drizzle schema/repository implementation for both processes |
| Jobs | PostgreSQL durable job table | Avoid a second queue service and atomically commit outputs plus next-stage jobs |
| Worker | `apps/worker`, Node orchestrator invoking FFmpeg and a pinned Python/OpenCV helper | One deployment unit; helper accepts versioned JSON input and produces versioned artifacts |
| Storage | Private S3-compatible adapter | Direct immutable uploads; actual bucket/provider is a deployment gate |
| Search | PostgreSQL FTS plus exact pgvector similarity initially | Predictable eligibility-filtered results for internal v1; approximate indexes require measured need |
| Models | Vision, classification and embedding ports with fixture adapters and selected real adapters after spike | No live provider assumed or credentials invented |

These are proposed architecture choices, not observed installed services. Confirm long-lived worker hosting, pinned FFmpeg/Python versions and pgvector support in the spike. If incompatible, revise this spec before production implementation. Use a direct/unpooled PostgreSQL connection for migrations/worker locking; keep existing validated TLS rules.

Implementation update: the user subsequently authorized feature work and selected the Vercel AI SDK. The feature branch adds dependencies and checked-in migrations, but no live model calls, remote database migration or deployment has been performed. See [actual implementation and deviations](../../dataset-pipeline-operations.md).

## 2. Data model and invariants

IDs are UUIDs; times are UTC `timestamptz`; video offsets are integer milliseconds. All tenant tables carry `workspace_id`; composite foreign keys include it. Add indexes on `(workspace_id, id)` and relevant status/cursor columns. Store originals and frames in private object storage, not database byte columns.

| Table | Required columns / constraints |
| --- | --- |
| `dataset_workspaces` | id, name, enabled, created_at; separate from demo workspace strings |
| `dataset_memberships` | workspace_id, clerk_user_id, cumulative role, enabled; unique workspace/user; no reliance on email equality |
| `recordings` | id, workspace_id, uploader_clerk_id, upload_state, object_key/version, sha256, bytes, container, duration_ms, width/height, captured_at nullable, permission_version, deleted_at; immutable source after completion |
| `source_permissions` | recording_id, version, internal_review/external_model/downstream_use each `unknown/allowed/denied`, declaration, reviewer/decision_at, permitted attribution, expires_at; grant/revoke increments workspace eligibility epoch |
| `processing_runs` | recording_id, generation, requested_stage, manifest_hash, status, cancellation/deletion epoch; unique recording/generation |
| `processing_jobs` | run_id, subject_id, stage, input_digest, manifest_hash, status, attempt, available_at, lease_token, lease_expires_at, checkpoint_ref, safe_error, progress_counts; unique workspace/run/subject/stage/input_digest/manifest_hash |
| `stage_artifacts` | job_id, type, immutable object_key/hash, schema_version, committed_at; final rows referenced only after fenced completion |
| `extracted_posts` | id, platform, visible_platform_id nullable, canonical_post_id nullable, current_revision_id, suspended_at/reason, deleted_at; same-workspace canonical FK |
| `post_revisions` | post_id, revision_number, source_run_id, observed_body, author/handle, post_type, raw_publication_label, derived_publication_at, completeness/reasons, classification_revision_id nullable, state, created_by/at; unique post/revision_number; immutable content |
| `post_occurrences` | post_id, recording_id, run_id, ordinal, timestamp_ranges, thread_group/order nullable; unique run/ordinal; repeated appearances stay distinct |
| `post_evidence` | occurrence_id, revision_id, frame/artifact reference, field_path, source bounding box, observed_value/confidence; timestamps within recording duration |
| `engagement_observations` | occurrence_id, metric, raw_label, numeric_value nullable, precision `exact/approximate/unknown`, observed_at nullable; no overwrite across occurrences |
| `creative_patterns` | post_revision_id, labels, explanations, taxonomy/prompt/model versions, content_hash, editor/source; immutable analysis rows, current pointer selected by revision |
| `post_relationships` | source/target post or visible external ID, relation `reply/quote/repost`, evidence reference; no invented endpoints |
| `duplicate_candidates` | ordered post pair, evidence/reason, score, decision `open/distinct/merged`, deciding reviewer/revision; unique pair/input versions |
| `review_decisions` | post/revision, actor, action, expected_revision, reason, event_at; references revisions while content retained |
| `post_embeddings` | post_revision_id, model_key/version, dimensions, content_hash, vector; unique revision/model_key/version; vector dimension validated against model registry |
| `dataset_exports` / `export_items` | requester, filters, schema version, snapshot epoch, state, private object key, item revision IDs and permission versions; membership/eligibility checked on download |
| `workspace_dataset_epochs` | monotonic epoch used to invalidate active queries/exports after relevant mutations |
| `deletion_tasks` | target, policy deadline, cleanup step/status, safe error; retryable and content-free once erased |

Use enums/check constraints for statuses, nonnegative offsets/counts and valid time ranges. Build a PostgreSQL FTS expression/index over eligible revision text and reviewed pattern terms; maintain typed/indexed filter fields or joinable label rows rather than querying arbitrary unindexed JSON. JSON payloads retain provider diagnostics and evolving labels; structured outputs have schema versions.

A revision is eligible only if it is the post's current revision, approved, complete/readable, canonical, unsuspended/undeleted, has reviewed classifications, has no open duplicate candidates, and every retained supporting source used by it permits downstream use and remains available. Membership is checked separately for the requester. For v1, all attached supporting sources must qualify; removing an invalid source requires explicit review of remaining support, not a field-coverage inference.

Implement this predicate once as a shared SQL view/query builder consumed by FTS, vectors, export selection and final response checks. Database constraints plus explicit workspace arguments protect joins. Do not rely solely on a view for authorization or a pooled connection's session variable.

Approval requires a schema-valid reviewed classification object with all attribute keys present (unknown values allowed); reviewers may supply manual analysis after a provider failure. The approved revision references the exact immutable analysis row. Embedding content is body plus reviewed creative labels/explanations, hashed with taxonomy and model version; observed engagement and unverified brand facts are excluded. FTS uses that same reviewed inspiration text. Store human changes by appending analysis and post revisions, never updating approved analysis in place.

## 3. State transitions and concurrency

Upload: `initiated -> uploaded -> validating -> ready | invalid`; `abandoned` and `deleted` are terminal access states. API finalization does cheap object verification and queues validation; FFprobe/decoding happen on the worker, not the web request.

Jobs: `pending -> processing -> succeeded`; transient errors return to pending with `available_at`, attempts exhausted become `failed`, cancellation becomes `cancelled`. A failed stage cannot unblock dependents. A recording may have successful extracted posts despite another post's classification failure.

Post decisions: new extraction/edit produces `needs_review`; reviewer approves/rejects the exact revision. Reopening rejection produces a draft and audit event. Content/classification edits atomically move the current pointer, revoke eligibility, increment epoch and invalidate exports/index references. An approval may be archived for a partial post with a mandatory reason; it remains downstream-ineligible.

Dedup merge locks the ordered pair of post IDs to avoid deadlocks. Validate same platform/workspace and no quote/repost relationship being collapsed. Mark the duplicate as an alias, retain both histories, attach occurrences without changing canonical content, and invalidate duplicate eligibility. If new evidence changes canonical content/support, create a draft and suspend it. Reject cross-workspace merges and cycles. Distinct/merged decisions apply to the compared versions; changed candidate evidence can reopen review.

Reprocess creates a new run generation and fences the old run. Media stages affect all recording-supported posts; classification affects specified post revisions; embedding retries affect only indexing. Reject concurrent active reprocess requests with `409`. Suspend affected posts transactionally before dispatch. Keep old revisions for comparison, never overwrite reviewer corrections with machine output. Reconciliation links clear stable identities; ambiguous outputs remain new candidates. Reviewers resolve disappearance/split/merge before restoring eligibility. Failed/cancelled runs allow audited restoration of unchanged prior revisions after validating support and permissions. Restoration never undoes deletion or revoked rights.

## 4. Processing, durability and resource bounds

Stage DAG: `validate -> sample -> segment -> reconstruct -> extract -> deduplicate -> classify`. Classification fans out per candidate revision; embedding fans out only after approval; export/deletion are independent durable jobs. Extraction failures at a post level do not restart the recording.

Contract:

```ts
type StageInput = {
  schemaVersion: 1; workspaceId: string; recordingId: string;
  runId: string; generation: number; jobId: string; subjectId: string;
  stage: string; inputDigest: string; manifestHash: string;
  artifactRefs: Array<{ key: string; sha256: string }>;
};
type StageResult = {
  schemaVersion: 1; artifacts: Array<{ type: string; key: string; sha256: string }>;
  counts: Record<string, number>; warnings: string[];
};
```

The server determines object keys; clients never supply arbitrary storage paths. The immutable run manifest versions decoder/sampling/segmentation/OCR/extraction/taxonomy/prompts/models. Reuse artifacts only when their content hashes and manifest dependencies match. Evidence always references originals; resized frames carry coordinate transforms.

Require object versioning or finalize by server-side copy into a non-writable immutable key. A completed recording always pins that version/hash; reusing an upload URL cannot replace the bytes processed by an existing run. Compute/check the checksum through trusted server/provider facilities before accepting the validated source. Abort leftover multipart uploads on abandonment/deletion.

Claim work in a short transaction using `FOR UPDATE SKIP LOCKED`, set a random lease token and expiry, then release the database lock before computation. Default lease 120 seconds, heartbeat 30 seconds; failed heartbeat stops publication. Complete using a conditional update on token, generation, live permission and nondeleted state. Output publication, stage success and dependent-job inserts share one transaction. A stale token publishes nothing. External artifacts are immutable and only become visible through committed artifact rows; sweep unreferenced objects after 24 hours. Queue insertion and finalization share one DB transaction, so no separate outbox is needed in this baseline.

Transient retries: at most five total attempts, backoff 30/120/480/1920 seconds plus up to 20% jitter. Honor longer provider Retry-After within configured job expiry. Invalid media, invalid permissions and unsupported container are terminal. Retry invalid model JSON once within the same stage budget; subsequent invalid output is actionable failure. Never retry blindly after cancellation/deletion.

Proposed spike defaults, configurable and subject to measurement: maximum 1 GiB/30 minutes/3840x2160 source; sample at 1 fps, burst to 4 fps around motion, hard cap 7200 sampled frames; two worker jobs globally and one media job per recording; one external model request per worker job. If sampling hits the cap, record coverage truncation and keep affected extractions partial. Enforce decoder CPU/memory/time limits in the worker container, no shell interpolation and no remote URLs in media inputs. Audio is ignored. Worker hosting must configure hard memory/CPU ceilings measured in the spike.

Reserve model-call spend in PostgreSQL before dispatch; require explicit per-recording/workspace budget configuration and a versioned pricing manifest before real calls. Exhaustion pauses/fails actionable work without guessing completion. Ledger unknown outcomes conservatively after network failure; external model execution is at-least-once and cannot be promised exactly-once. Committed publication is idempotent.

Prototype sampling/detection algorithms against the corpus. OCR/vision outputs must identify source frames/regions; stitch only supported spans, retain conflicts, and mark hidden segments. Do not define unmeasured similarity thresholds as proven detection quality. Select and record thresholds in the evaluation manifest before held-out scoring.

## 5. API contracts

Base: `/api/datasets`. Every request is authenticated via Clerk and resolves trusted workspace membership. Workspace-scoped list/create/search routes require `workspaceId`; resource routes derive workspace from the row and check it. Missing/nonmember resources return `404`; known workspace members with insufficient role return `403`. Use opaque bounded keyset cursors `(created_at,id)`, default page size 25/max 100. Poll jobs every five seconds while active, backing off to 30 seconds after failures.

| Route | Input / behavior |
| --- | --- |
| `POST /recordings` | `workspaceId, filename, bytes, mediaType, capturedAt?, declaration`; Idempotency-Key required; return `201` with recording ID, server-selected multipart upload and expiresAt |
| `POST /recordings/:id/complete` | Completed upload part manifest; verify immutable stored version/size; persist uploaded state and validation job; repeated same finalize returns same job (`202`) |
| `GET /recordings[/:id]` | Paginated rows or stage/count detail; no model secrets or raw storage keys |
| `GET /jobs/:id` | Job state, counts, safe error, retry availability; curator+ |
| `POST /recordings/:id/cancel` | Expected active run; fenced cancellation (`202`); curator+ |
| `POST /recordings/:id/reprocess` | Expected run generation, target stage, optional post IDs; explicit new version, `202`; curator+ |
| `GET /posts[/:id]` | Review filters/detail with revisions, evidence descriptors and candidates; curator+ |
| `PATCH /posts/:id` | expectedRevision, observed-field patch and/or classification patch; new draft; curator+ |
| `POST /posts/:id/review` | expectedRevision, action approve/reject/reopen/restore, reason; reviewer+; partial approval/reject/restore require reason |
| `POST /duplicate-candidates/:id/resolve` | Expected compared revisions, decision distinct/merge, canonicalPostId if merge, reason; reviewer+ |
| `PUT /recordings/:id/permissions` | expectedPermissionVersion, independent permissions, reason; admin; invalidates affected eligibility |
| `GET /memberships` and `PUT /memberships/:clerkUserId` | workspaceId; list or set role/enabled with expected version; admin; no invite/email side effects |
| `POST /search` | workspaceId, query <=2000 chars, mode keyword/semantic/hybrid, filters, limit default 10/max 50; consumer+ |
| `POST /exports` | workspaceId, format jsonl/csv, structured filters; Idempotency-Key; consumer+; `202` |
| `GET /exports/:id` | Status and authenticated download endpoint when ready; requester or admin |
| `GET /exports/:id/download` | Recheck membership and snapshot eligibility; authorized server-streamed response |
| `GET /recordings/:id/evidence/:evidenceId` | Authorized video/frame stream with validated Range support; curator+; no private provider URL returned |
| `DELETE /recordings/:id` or `/posts/:id` | Tombstone, epoch increment and cleanup enqueue in one transaction; admin; idempotent `202` |

Input schemas reject unknown keys, invalid IDs, unbounded arrays and free-form SQL filters. Mutations use database locks/CAS on expected versions (`409` on stale writes); validate session/Origin for browser cookie-authenticated mutations. No implicit API-key/client integration is required in v1. Idempotency keys are scoped to workspace, actor and operation; store request digest and prior response for 24 hours; key reuse with changed input returns `409`.

Membership changes lock the workspace administration row, reject removal/demotion of the last enabled admin, and require operator provisioning of the first admin. Disabling a member immediately blocks new requests and advances the workspace epoch to abort active queries/downloads at their next check. Set a configured per-user request limit and workspace budget for query embeddings as well as ingestion calls; missing real-provider budget/pricing configuration disables semantic requests with an actionable `503`. Keyword requests consume no model budget.

Async responses are `{ id, status, statusUrl, requestId }`. Lists are `{ items, nextCursor }`. Errors are `{ error: { code, message, retryable, requestId } }`: `400` malformed, `401` no session, `403/404` authorization, `409` conflict, `413` size, `415` unsupported media, `422` semantic validation, `429` capacity, `503` unavailable provider. Never expose raw provider errors or post content in logs. Revision GET returns state, completeness/reasons, observed data, reviewed pattern object, source occurrence descriptors and indexing state. Use one Zod-derived contract schema for web/worker; Python JSON is checked against its exported JSON Schema before acceptance.

## 6. Retrieval and export behavior

Build FTS using PostgreSQL `simple` configuration to preserve handles and mixed-language terms. Query embedding uses the same model/version as indexed vectors. Exact cosine search applies the shared eligibility predicate before ranking. Retrieve up to 100 FTS and 100 semantic candidates, fuse ranks using reciprocal-rank fusion `1/(60+rank)`, then diversify: default at most two records per visible author and one per canonical/thread group; unknown authors are not all one author. Return fewer than requested if constraints exhaust candidates; disclose applied limits. Do not rank by unverified engagement. Keyword-only mode needs no query embedding.

Use variable-dimension `vector` storage plus a model registry; validate dimensions before writes/comparisons and select only the active model/version. Exact scans avoid dimension-specific ANN index commitments for v1. During model migration keep old active model serving, backfill eligible current revisions, then atomically switch active model. Never compare different model vectors. Benchmark exact search and set the dataset-size/latency upgrade trigger during the spike.

No result cache in v1. Search reads candidate data and epoch in a consistent transaction, then rechecks epoch and membership before response; changed epoch causes one retry, then `409 DATASET_CHANGED`. A response already authorized/in flight may finish; subsequent requests observe revocation. This is the explicit race boundary, not an impossible guarantee to recall bytes.

Export selects eligible IDs/revisions in a repeatable-read snapshot. Persist item manifest and epoch, then build privately. Before publishing or opening a download, verify membership, epoch and all item eligibility; mark stale and require regeneration on mismatch. For v1 any relevant workspace epoch change may conservatively stale all exports. Recheck epoch between streaming chunks and abort if changed; already delivered bytes remain delivered. Never issue bearer signed download URLs. Direct signed multipart upload URLs are allowed because they grant no read access and cannot make objects eligible without server finalization.

Export schema v1 fields: schemaVersion, generatedAt, workspaceId, postId, revisionId, platform, postType, author, handle, body, publicationLabel, completeness, engagementObservations, creativePatterns, modelVersions, provenance. JSONL uses one UTF-8 JSON object per line with native nulls. CSV has fixed same-order columns, nested objects/arrays encoded as JSON cells, null scalar sentinel `\\N` with literal backslashes escaped, RFC4180 quoting and preserved line breaks. Prefix scalar strings whose first nonspace character is `=`, `+`, `-` or `@` with a single quote for spreadsheet safety; document this display-safe transformation. JSONL is the lossless canonical format. Exports expire after 24 hours by default, subject to the approved retention policy.

## 7. Rights, evidence and erasure

Store private objects under server-generated workspace/recording namespaces. Each stream request authorizes role, live source permission and tombstone state before reading storage server-side; validate byte ranges and disable shared/CDN caching. This avoids contradictory immediate-revocation promises tied to signed read URLs. External vision receives permitted cropped evidence only; no storage access is exposed to the model. Enforce permission checks at dispatch and fenced completion.

Deletion transaction tombstones, fences generations/leases, increments epoch, invalidates exports and queues cleanup. Cleanup erases objects, observations, revisions, classifications and vectors, including duplicates' attached sources. Retain only approved noncontent actor/event identifiers. Recording erasure suspends dependent canonical records until a reviewer confirms sufficient remaining evidence; it does not automatically claim complete field coverage. Orphan-object sweeps and task retries are idempotent. Noncontent tombstones survive backups so restore can replay them before access. Production raw-data retention and backup expiry remain an explicit policy gate, with no invented legal duration.

## 8. Evaluation, tests and operations

Annotate post occurrences as visible time intervals plus representative boxes/body transcription. Group repeated appearances into canonical IDs separately. Match predictions one-to-one by platform and annotated identity with temporal interval-union IoU >=0.5; unmatched predictions are false positives and unmatched gold occurrences are false negatives. Require predicted/gold body-box IoU >=0.5 at the same annotated representative frame; annotate additional boxes if needed rather than comparing different frames. Use maximum-weight bipartite matching over pairs passing both thresholds, weighted by temporal IoU, with stable ID tie-breaking. Report splits/merges separately. Freeze these rules and annotation adjudication before held-out evaluation. Report occurrence precision/recall, canonical dedup precision/recall and platform/layout/scroll-speed coverage. Bootstrap by recording for confidence intervals to account for correlated frames.

Text uses Unicode NFC, normalized CRLF to LF and no case/punctuation stripping. Compute `CER = (insertions+deletions+substitutions)/gold_characters`; report `max(0,1-CER)` micro score plus per-post distribution. Gold empty/unreadable bodies are excluded from CER and counted in coverage; readable fully visible bodies missed by detection contribute all gold characters as deletions. Score line breaks separately and include body completeness error rate. Review any fabricated author/metric/body field as an explicit failure; finite-set zero is not a universal accuracy claim.

Meaningful automated tests: composite workspace FK rejection, lease-token fencing, crash after object write/before transaction commit, transaction rollback before next job, idempotent upload, permission revocation mid-run, duplicate merge cycles/concurrency, stale reviewer edits, partial approval exclusion, failed reprocess restore, vector model mismatch, stale export download, Range authorization and erasure during streaming. Use isolated PostgreSQL/pgvector for integration tests and provider fixtures for deterministic tests; real recordings/model calls belong to a permissioned, budgeted evaluation suite.

Monitor queue age, lease recovery, attempts/failures by stage, video-minute latency, frame cap events, model spend, review corrections, draft completeness, indexing backlog and deletion backlog. Emit content-free request/job IDs and redacted safe errors. Default alerts for oldest pending >10 minutes, deletion tasks failing five attempts, or budget exhaustion; tune production thresholds from the spike. No deployed metrics/results are claimed here.

Production rollout is internal-only behind server enablement. Disable new ingestion and pause normal workers for rollback; keep deletion cleanup active. Pin model/runtime manifests. Validate migrations on disposable and staging databases before deployment; prefer forward fixes for content schema. Named owners, provider/bucket/host access, pricing/budgets, real corpus and retention/backup approvals remain deployment gates, not gaps that block deterministic domain/fixture development after plan approval.
