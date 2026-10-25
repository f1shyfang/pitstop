# Creative technical specification independent review

Decision: accepted for implementation planning after the revision below. Implementation remains unauthorized until coordinator GO and finalized prerequisite contracts.

## Fresh routing and evidence

Fresh independent reviewer `sol_review`: assigned GPT-6.1 Sol, medium reasoning. Author: separate fresh GPT-6.1 Sol medium planner. This records assigned routing, not independent serving-backend inspection. This specification review followed acceptance of the rewritten PRD and reviewed the freshly reauthored specification; the earlier coordinator draft was not treated as approved.

Source HEAD: `bc2f4426d7b55172766a30c00f1feadcfa938357`. Evidence: accepted PRD/review, program and domain brief, actual Studio/Composer/UploadArea/catalog source, `apps/web/AGENTS.md`, web package scripts, composition root, users schema and Drizzle configuration. Source inspection only; no runtime, browser, database, provider or migration execution is claimed.

## Findings and disposition

| Finding | Requested change | Independently rechecked disposition |
|---|---|---|
| P2-1: Mutable annotation caption/version could invalidate an exact caption revision already referenced by Publishing/Advertising. | Store immutable revisions or consumer snapshots, define workspace-safe exact lookup, and make PATCH preserve prior references. | Resolved. Planner added append-only `creative_annotation_revisions`, composite workspace/variant/revision constraints, CAS `creative_annotation_heads`, transactional full-snapshot PATCH and initial head creation, exact lookup without latest-head substitution, retention of referenced revisions, and consumer/regression requirements. Checked the changed specification directly after planner notification. |

No remaining blocking specification findings identified. Acceptance does not assert these proposed contracts already exist.

## Reviewed critical semantics

- Crash/settlement: consumed quote and reserve task commit together; stable Billing/provider keys, unknown-outcome lookup, provider submit intent, fenced leases and durable reconciliation prevent blind redispatch. Verified output and capture task commit together; pending settlement withholds Ready; capture/release exclusivity remains a Billing gate.
- Isolation and concurrency: composite workspace references, every-query workspace scope, current actor authorization, nested-reference checks, optimistic versions and dispatch revalidation are specified. External revocation validity and dependency-safe archival require race-safe cross-domain contracts, not preflight checks alone.
- Media: exact inclusive binary limits, image/video context restrictions, byte/container/decode verification, immutable private objects, quota adjustment/reconciliation, deletion-confirmed cleanup, safe bounded provider fetching and current-authority access issuance are specified. Signed bearer-link TTL limitations are explicit.
- Product integration: actual fixture/localStorage/preview-only selection and unfinished persona source gaps are acknowledged. Real selectors, immutable input snapshots, staged persona approvals, supported control validation, fresh pricing copy and durable reload/workspace behavior remain required work.

## Enablement and verification gates

Root must finalize Identity/migration contracts, Billing policy and atomic settlement guarantees, cross-domain version/revocation and retention protocols, provider/storage/probe/worker runtime, shared frontend ownership and isolated test infrastructure. Relevant capabilities remain unavailable until prerequisites exist. Implementation must prove DB constraints, route/nested-reference isolation, immutable annotation lookup after edits, crash and cancellation races, quota cleanup and actual UI persistence. Test doubles do not establish live generation/training acceptance. This review permits authoring the implementation plan only.

## Targeted root-freeze addendum

Same assigned independent GPT-6.1 Sol MEDIUM reviewer rechecked the subsequent coordinator-freeze amendment: accepted, no new blocking findings. Creative is sole job creator/scheduler/dispatcher; Billing reserves/settles and Planning delegates. The service-authenticated internal runner reads stored work only, rejects member credentials/caller-selected provider-workspace payloads, limits invocation to 20 tasks/30 seconds with call deadlines, and retains lease/idempotency recovery. No service-auth adapter means unavailable. Root's later conditional GO now permits private implementation and grants all `studio.tsx` plus only Brand `MediaUpload`; Planning owns `app.tsx` Composer/UploadArea. These later explicit instructions supersede earlier wait/ownership assumptions; real runtime/integration and unassigned-file gates remain. Source baseline provenance is not misrepresented as containing the later freeze. No runtime verification or implementation performed in this targeted check.

## Targeted shared-contract alignment addendum

Same assigned independent GPT-6.1 Sol MEDIUM reviewer independently fetched and checked root's remote integration target at `docs/slowlane/shared-contracts.md`, `MichaelF/slowlane-backend`, blob `d3b147d6bb8af1629c0f3beca75027b51b073622`. Spec/plan exact server/client import paths and named contracts match; see the plan-review addendum for enumeration. Accepted with no new blocking findings: atomic current-membership reads, workspace-first mutation/runner locks, supplied transactions, trusted scoped service purpose and persisted initiator rechecks, post-commit effects, and generation-bound stale-client rejection are explicit. Private-port implementation remains active; runtime exports remain unconfirmed. No implementation/runtime evidence claimed.
## Targeted Brand pronunciation/demo addendum

Same assigned independent GPT-6.1 Sol MEDIUM reviewer rechecked the root audio/demo amendment across PRD, specification and plan. Independently inspected baseline `brand.tsx` at `bc2f4426d7b55172766a30c00f1feadcfa938357`: pronunciation accepts `audio/*`; demo promises MP4/MOV, Max 100MB/30s. Accepted with no new blocking findings. Root explicitly sets inclusive binary limits: `pronunciation_audio` 10 MiB/60s; `demo_video` 100 MiB/30s; generic video stays 50 MiB. Interim working UI copy is not accepted as the target.

Required consistency covers context/schema/service/S3/probe/capabilities and explicit supported audio container/codec allowlist, actual audio-only stream and positive measured duration. Brand attaches exact authorized immutable ready audio ID/version through Creative's server port in its supplied workspace transaction; foreign/stale/not-ready/wrong-context references cannot attach. Private playback and referenced-media retention remain required. Malformed/spoofed/unsupported/video-stream audio, exact/over size-duration boundaries and attachment isolation are explicit evidence gates. Brand pronunciation UI remains outside Creative's MediaUpload assignment. This targeted planning acceptance does not establish concrete adapter/probe correctness or runtime evidence; ongoing authorized implementation continues.
