# PRD: LinkedIn & X Creative Dataset Pipeline

Revision: 2 — reviewed 2026-10-26. Status: proposed product baseline; accuracy targets remain unvalidated. Audience: internal Fastlane curation team. Preserve the repository's Slowlane branding.

Companions: [Technical specification](2026-10-26-social-post-dataset-tech-spec.md) · [Implementation plan](../plans/2026-10-26-social-post-dataset-pipeline.md) · [Review record](../../reviews/2026-10-26-social-post-dataset-review.md)

## 1. Outcome and boundaries

Convert permitted MP4/MOV recordings of LinkedIn and X feeds into reviewed posts and creative patterns for future retrieval-augmented generation. Users upload, monitor processing, compare extractions with evidence, correct/approve, then search/export eligible examples.

Approval verifies extraction and interpretation against available evidence. It does not verify the original author's claims, confer reuse rights or establish virality. Trusted brand facts remain separate from creative inspiration.

Included: private ingestion, asynchronous segmentation/reconstruction, visible-field extraction, deduplication, classification, human review, provenance, hybrid search, JSONL/CSV export and lifecycle controls. Excluded: scraping, platform downloading/publishing, model training, virality prediction, customer self-service and the content generator. Full article bodies, transcription or OCR inside attached media and unseen thread members are not required in v1; preserve media presence/evidence instead.

Keep this dataset separate from the fixture-based Studio Library. Do not migrate demo fixtures into verified data or change existing browser-storage behavior.

## 2. Users and workflow

| Role | Capabilities |
| --- | --- |
| Consumer | Search/export eligible records |
| Curator | Consumer plus upload, edit and reprocess |
| Reviewer | Curator plus approve/reject, reopen and resolve duplicates |
| Administrator | Reviewer plus membership/rights management and deletion |

Roles are cumulative and checked server-side. Internal reviewers may review their own submissions; two-person approval is not required in v1. Bootstrap the first administrator explicitly through an operator process, never from the first login or browser workspace name.

Provide recording upload/list/detail, job progress, review queue, evidence-backed editor, duplicate comparison, approved search and export status/download. Review shows original line breaks, raw engagement, missing fields, completeness, editable classifications, source playback/frames and audit history. Job completion does not imply approval. Use known stage/count progress, not invented percentages.

## 3. Requirements

### P1 — Ingestion and recovery

Accept private MP4/MOV uploads. Validate actual container, size, duration, decodability and resource limits server-side. Display configured limits before upload; the demo's 50 MB label is not dataset policy. Retain uploader, workspace, immutable object identity, checksum, metadata and capture time when known. Upload time is not capture/publication time.

Verify completed objects and durably enqueue once. Separate upload state from processing jobs. Resume committed stage checkpoints after interruptions; bound concurrency, frames, retries and model spend. Cancellation/deletion fences late workers from publishing results.

### P2 — Observable reconstruction

Adapt frame sampling to scrolling, transitions and overlap; prioritize accuracy. Extract visible platform/type, author/handle, body/line breaks, hashtags/links, publication label, engagement and media presence/type. Every observed field links to evidence.

Unknowns stay null; visible zero is distinct. Preserve abbreviated metrics and approximation. Keep relative time labels raw unless capture context supports an explicitly derived time. Recording offsets are not calendar dates.

Support LinkedIn text/article previews, X posts/threads, reposts and quote-posts. Keep commentary separate from quoted content and reposting users separate from original authors. Never infer unseen text, article bodies or thread members.

Completeness is `complete`, `partial` or `unreadable` with reasons; it describes the post body. Thread completeness is separate. Article previews are partial with respect to the article. Conflicting observations remain reviewable.

### P3 — Deduplication and creative intelligence

Consolidate overlapping frames into occurrences, then propose canonical duplicates inside one workspace. Retain all source and engagement observations. Stable visible platform IDs are strong evidence. Similarity or identical short text without reliable identity requires review; quote-posts remain distinct.

Classify hook, topic/niche, audience, tone, narrative, emotion, CTA, format and persuasion through validated structured output. Store concise explanations and model/prompt/taxonomy versions; allow unknown labels. Keep interpretation independently editable and distinct from observed facts. Treat post text as untrusted data, never model instructions. Classification failure cannot lose extracted posts.

### P4 — Review and eligibility

Post states are `needs_review`, `approved`, `rejected`; job failures are separate. Maintain immutable revisions and actor-attributed review decisions until policy-required erasure. Optimistic concurrency prevents lost edits. Any content/classification edit revokes eligibility and creates a draft; decisions target exact revisions.

A reviewer may approve a partial record for archival use with a reason, but v1 search, embedding and export require a complete readable body. Partial/unreadable records remain in review UI. Pattern-only reuse of partial records is deferred.

Unresolved duplicate candidates block approval until marked distinct or resolved to a canonical post. A merge never silently changes canonical approved content.

Extraction/classification reprocessing immediately suspends affected posts pending reconciliation/review. Failure keeps them suspended. An audited reviewer action can restore an unchanged prior revision after a failed/cancelled run. Embedding-only retries do not revoke approval.

### P5 — Search, export and RAG

Support keyword/vector search and platform/topic/audience/hook/format filters. Review-state filters exist only in review APIs. Dataset consumers cannot override eligibility: authorized workspace, current approved revision, complete readable body, canonical identity, valid supporting evidence, permitted downstream use, and no suspension/deletion.

Return stable IDs, reviewed patterns, permitted text, revisions and provenance. Rank by relevance/diversity; never invent viral scores. Eligible approved revisions are keyword-searchable while embeddings are pending, with indexing state shown. Requested semantic search fails explicitly if its embedding provider is unavailable rather than silently changing modes.

Export authorized eligible snapshots as versioned JSONL/CSV with provenance, nulls, line breaks and classification/model versions. New downloads recheck access and snapshot eligibility. Explain that bytes already downloaded cannot be recalled. Immediate revocation applies to new access requests, not already-issued bearer URLs or delivered content.

### P6 — Permissions, rights and deletion

Map Clerk identities to trusted persisted memberships. Browser workspace selection confers no authority. No cross-workspace search or deduplication. Consumers receive permitted provenance metadata; raw recording/frame access is restricted to curator/reviewer/admin roles because recordings contain other feed content.

Track storage/internal review, external model processing and downstream reuse permissions separately. Uploader declarations support a rights decision but do not automatically verify it. Unknown storage/processing permission blocks that operation; unknown downstream permission blocks reuse/export.

Tombstone and block new access before retryable cleanup of content-bearing revisions, objects, frames, vectors and exports. Retain only policy-permitted noncontent audit metadata. A recording deletion removes its occurrences/metrics; posts survive only when their current revision remains fully supported and permitted by other sources. Otherwise suspend for review. Restored backups replay tombstones before serving.

Evidence retention must cover any approved record dependent on it, or expiry suspends the record. Agree retention, commercial reuse/attribution and provider handling before production ingestion. Never commit real recordings, datasets or credentials to Git.

### P7 — Performance evidence

Observed engagement is separate from verified historical benchmarks. Unknown capture date means unknown real observation date. Historical benchmark collection is deferred. Future `viral_lift = post_views / creator_median_views` requires comparable windows, reliable nonzero benchmarks and platform/account/niche/format context. Otherwise virality stays unclassified.

## 4. Acceptance and evaluation

| Measure | Acceptance |
| --- | --- |
| Detection | Target >=95% precision and recall per platform on held-out annotated occurrences using fixed matching rules |
| Text | Target >=95% character accuracy on fully visible readable body text; report micro score and per-post distribution |
| Fabrication | Zero unsupported observations in the evaluated set; no missing body presented as complete |
| Provenance | Every post has timestamped evidence; every eligible revision retains supporting evidence |
| Review | Correction, duplicate resolution, decisions, reopening and conflicts preserve revision audit |
| Recovery | Redelivery/crash never duplicates committed outputs or repeats committed stages |
| Access/lifecycle | Negative tests exclude unauthorized, rejected, partial, suspended, revoked and deleted data |

Freeze at least 50 canonical posts per platform plus repeated occurrences in a held-out feasibility corpus. Report exact denominators and confidence intervals; this initial sample is not proof of general population accuracy. Include rapid/slow scrolling, incomplete/collapsed bodies, varied layouts, quote-posts, threads and article previews. Report unreadable/unsupported coverage, never exclude hard examples after scoring. The technical spec fixes matching and text normalization.

Measure duplicate precision/recall, reviewer correction time, processing latency and spend in the spike. No unsupported throughput or latency SLO is claimed. Targets remain unvalidated until measured.

## 5. Delivery and decisions

Deliver evaluation spike, ingestion/extraction, classification/review, search/export and hardening in order. Authorization, bounded work and immediate deletion exclusion start in the MVP.

| Decision | Accountable role | Gate |
| --- | --- | --- |
| Permitted corpus, annotation owner and target acceptance | Product/data lead | External evaluation |
| Storage/worker deployment and database compatibility | Engineering lead | Production adapter deployment |
| Vision/classification/embedding models and data handling | Engineering + product/data-rights owner | External model calls |
| Budget, volume, production limits, retention and backup erasure | Product + engineering + data-rights owner | Production ingestion |
| Named administrators and workspace bootstrap | Workspace administrator | Persisted ingestion |

The technical spec provides implementation defaults and deployment gates. Named people, provider access, permitted uses and benchmark results remain explicit external prerequisites. The user subsequently authorized implementation and selected the Vercel AI SDK. Feature code is recorded separately in the implementation branch; production enablement and real-data validation still require the external prerequisites above.
