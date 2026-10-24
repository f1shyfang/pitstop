# Creative PRD independent review

Decision: planning accepted; no new blocking findings. This is PRD acceptance only, not implementation GO or live-provider acceptance.

## Fresh routing and evidence

Reviewer: fresh independent `sol_review` agent, assigned GPT-6.1 Sol with medium reasoning by the coordinator. Planner: separate fresh GPT-6.1 Sol medium authoring pass. This review is newly performed against the rewritten `prd.md`; it does not reuse the earlier review as approval. Model/reasoning provenance records the assigned launch route, not an independently inspected serving backend.

Source HEAD: `bc2f4426d7b55172766a30c00f1feadcfa938357`. Read `program.md`, `domain-brief.md`, `apps/web/AGENTS.md` and actual UI source in `studio.tsx`, `app.tsx`, and `data.ts`. Checked catalog/builder modes, local sets, post actions, Composer, upload/drop behavior, placeholder remix selection, and unfinished persona steps. Source inspection only; no browser, database or provider execution is claimed. The existing technical-spec draft was visible as context but is not approved by this PRD review.

## Prior P2 findings and checked dispositions

| Prior finding | Disposition in rewritten PRD |
|---|---|
| P2-1: Charging event ambiguous between save/schedule and generation; unintended repeat charges and persona approvals unclear. | Resolved for planning in “Approval and proposed credit policy”: explicit quote approval, reserve before dispatch, capture after verified durable output, deduplication and reconciliation, separate persona stages, and replacement of contradictory UI copy. Draft/caption saves and existing-variant scheduling do not cause generation charges. Preview/download are authorized media access, not generation operations. Billing ratification remains an explicit enablement gate. |
| P2-2: Remix picker uses preview indices and no actual set selection; stable authorized references and UI ownership missing. | Resolved in “Input, remix, and media requirements”: source ID/version/provenance/permission; asset and ordered set snapshots; quote invalidation on changes; submission reauthorization; real source/set selectors and coordinator frontend assignment. Matches the source gap: current picker changes only preview slide index and library stores set names. |
| P2-3: Concrete upload limits, byte/type verification, image-only rejection and concurrent quota behavior absent. | Resolved by upload-context table and acceptance evidence: JPG/PNG/WebP ≤10 MB; MP4/MOV ≤50 MB; image-only and video-only contexts; actual bytes/type/decode verification; incomplete cleanup; quota contention tests. Technical specification must choose exact byte convention. Matches `UploadArea` copy and the source's unvalidated drag/drop path. |

## External contract gates

Before implementation GO, coordinator must finalize Identity authorization/DB/migration conventions; Billing prices, capabilities, quotas and settlement policy; versioned Brand/Intelligence/Planning references and revocation checks; Publishing/Advertising dependency checks; provider/storage/durable-worker ownership; shared frontend assignments; and isolated test infrastructure. Generation remains disabled until required Billing contracts are ratified. Missing credentials or live-provider evidence must remain disclosed acceptance blockers. These are explicit PRD gates, not findings waived by this review.
