# Creative implementation plan independent review

Decision: accepted after the revision below, within root's conditional backend authority only. This review does not grant additional implementation or runtime authority.

## Fresh routing and evidence

Reviewer: fresh independent `sol_review`, coordinator-assigned GPT-6.1 Sol, MEDIUM reasoning. Planner: separate fresh GPT-6.1 Sol MEDIUM agent. Routing describes assigned provenance, not independent serving-backend inspection. Reviewed `implementation-plan.md` against the accepted PRD/specification and their independent reviews, program ownership/gates, actual UI/schema/package evidence inspected in the preceding reviews, and root's latest conditional authorization. Baseline HEAD remains `bc2f4426d7b55172766a30c00f1feadcfa938357`. No implementation, runtime, database, migration or provider execution performed.

## Findings and checked dispositions

| Finding | Required disposition | Independent recheck |
|---|---|---|
| P2-1: Blanket “implementation blocked until contracts” and stage-one contract-delivery wording contradicted root's conditional permission for private backend work through ports. | Separate permitted private source/test work from real integration/enablement. Preserve no authentication duplication and no unassigned shared edits. | Resolved. Re-read revised plan directly: current status, prerequisites, stages 1–5 and completion classification permit domain-private schema/migration-source, logic, repositories, injected API handlers and deterministic tests with explicit dependency ports. Missing production adapters fail unavailable; DB application requires verified isolated DB and registry assignment; shared frontend and real integration remain blocked. |

No remaining blocking plan findings identified.

The ordered plan preserves immutable annotation history, composite workspace constraints, input-bound quotes, durable outbox/provider uncertainty recovery, exclusive credit settlement, media verification/quota reconciliation, cancellation races and meaningful regression evidence. Conditional source progress does not satisfy real-PostgreSQL constraint/migration evidence, UI persistence, configured worker/storage, or live generation/training acceptance. Those unmet criteria must remain explicit in implementation reports.

Implementation routing remains GPT-6 Luna HIGH with one serialized writer, followed by separate GPT-6.1 Sol MEDIUM code review and independently confirmed fixes. Before implementation, read installed Next.js guidance and current shared contracts; map private ports to actual shared adapters only when assigned. Do not duplicate Clerk authentication, modify shared frontend/registry/journal files without assignment, apply migrations to production, or represent deterministic adapters as integrated provider infrastructure. Root owns any further expansion of conditional scope.

## Targeted root-freeze addendum

Same independent reviewer and assigned GPT-6.1 Sol MEDIUM route. Rechecked only root-freeze amendments in the specification and plan against root's subsequent instructions; no full review repeated and no implementation performed. Accepted with no new blocking findings.

- Creative alone creates, schedules and dispatches generation/training jobs and owns recovery. Billing persists reservations/settlement; Planning delegates intent without a second executor.
- The internal Creative runner requires shared service authentication, rejects browser/member authority and caller-selected execution payloads, reads stored tasks, and is bounded to 20 tasks/30 seconds with adapter deadlines. Repeated delivery uses existing keys/leases. Missing service auth keeps it unavailable; no local auth replacement is authorized.
- Conditional GO/private implementation is active. Root additionally grants all `studio.tsx` and only `brand.tsx`'s `MediaUpload` portion. Planning owns `app.tsx` Composer/UploadArea; Creative coordinates changes with that owner and does not edit it. Earlier blanket shared-frontend restrictions in this review are narrowed by these explicit grants. Runtime/provider and unassigned-file gates remain.

Amendments correctly attribute the freeze to root's later instruction rather than falsely claiming the baseline local `program.md` already contains it.

## Targeted shared-contract alignment addendum

Same assigned independent GPT-6.1 Sol MEDIUM reviewer. Independently fetched remote `docs/slowlane/shared-contracts.md` on `MichaelF/slowlane-backend` and confirmed blob `d3b147d6bb8af1629c0f3beca75027b51b073622`; compared only the new spec/plan integration-target amendments. Accepted, no new blocking findings. Conditional private implementation continues without waiting for runtime exports.

Exact target paths/names align: DB `@/lib/db` (`getDb`, `AppDb`, `AppTx`), registry `@/lib/db/schema`, branded IDs `@/modules/identity/domain/ids`; actor/workspace `@/lib/auth/actor` and `@/lib/auth/workspace`; audit `@/lib/audit`; route/validation/envelopes `@/lib/api/route`, `@/lib/api/validation`, `@/lib/api/contracts`; trusted runner `@/lib/jobs/service`; client provider/fetch `@/components/providers/workspace-provider` and `@/lib/client/api-fetch`. These remain integration targets, not claims of implemented exports.

Checked atomic current-membership/resource reads, supplied-transaction mutations locking workspace before business/job rows, no prelocking during due discovery, service-purpose `creative.jobs.run`, persisted initiator/tenant identity and current membership/consent checks, and external effects after commit. Scoped client requests capture actor/workspace/generation, reject/abort stale completion and clear tenant state/polling. Plan explicitly requires regression evidence for lock order, revocation and stale tenant responses. No implementation or runtime verification performed.
## Targeted Brand pronunciation/demo addendum

Same assigned independent GPT-6.1 Sol MEDIUM reviewer rechecked the root audio/demo amendment across PRD, specification and plan. Independently inspected baseline `brand.tsx` at `bc2f4426d7b55172766a30c00f1feadcfa938357`: pronunciation accepts `audio/*`; demo promises MP4/MOV, Max 100MB/30s. Accepted with no new blocking findings. Root explicitly sets inclusive binary limits: `pronunciation_audio` 10 MiB/60s; `demo_video` 100 MiB/30s; generic video stays 50 MiB. Interim working UI copy is not accepted as the target.

Required consistency covers context/schema/service/S3/probe/capabilities and explicit supported audio container/codec allowlist, actual audio-only stream and positive measured duration. Brand attaches exact authorized immutable ready audio ID/version through Creative's server port in its supplied workspace transaction; foreign/stale/not-ready/wrong-context references cannot attach. Private playback and referenced-media retention remain required. Malformed/spoofed/unsupported/video-stream audio, exact/over size-duration boundaries and attachment isolation are explicit evidence gates. Brand pronunciation UI remains outside Creative's MediaUpload assignment. This targeted planning acceptance does not establish concrete adapter/probe correctness or runtime evidence; ongoing authorized implementation continues.
## Mandatory direct-multipart protocol review

Same independent reviewer, assigned GPT-6.1 Sol MEDIUM. Targeted protocol accepted after P2-MPU-1 correction; no remaining blocking protocol finding. This is document/protocol acceptance only, not acceptance of evolving implementation, deployed S3/CORS/presigner behavior, or other newly added Brand/training amendments.

Inspected active `media-handlers.ts` and `media-service.ts`: legacy binary relay/guard paths remain in the evolving draft and are explicitly superseded, not accepted evidence. Independently checked official [Vercel payload limits](https://vercel.com/docs/functions/limitations), [AWS multipart limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html), [UploadPart](https://docs.aws.amazon.com/AmazonS3/latest/API/API_UploadPart.html), [ListParts](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListParts.html), [Complete](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html), [Abort](https://docs.aws.amazon.com/AmazonS3/latest/API/API_AbortMultipartUpload.html), and [multipart overview](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html).

The replacement preserves 100 MiB demos through direct browser-to-S3 8 MiB parts (13 maximum), with app control JSON capped at 16 KiB; nonfinal parts exceed S3's 5 MiB minimum. Intended opaque ETags/checksums are durable and frozen by CAS; independent ListParts validates geometry/content claims and server-only Complete uses that frozen manifest. Replayed UploadPart may overwrite a number, so completion cannot substitute newly observed ETags. HTTP200 embedded errors, uncertain Complete/late success, exact-key HEAD/version pinning and private probe remain explicit. Abort is not assumed to stop inflight parts: repeated Abort/ListParts and exact-version deletion confirmation precede one quota release.

P2-MPU-1 (resolved after independent re-read): initial draft did not explicitly prevent empty multipart discovery racing a late Create from authorizing recreate/quota release. Revised spec step 1 and plan correction fence `init_unknown`, retain original attempt/deadline/quota, forbid recreate/release on one empty result, repeatedly discover/abort all late IDs, and require original-call resolution or an approved safe terminal policy. Regression explicitly covers timeout before UploadId, empty discovery, then late Create success. Local deadlines/fencing alone do not prove remote termination. Until terminal safety is established, remain pending/reserved.

Concrete code review must still verify signed browser length/checksum enforcement, bounded signing responses, durable intent/recovery implementation, side-effect fencing, orphan cleanup and all listed replay/crash tests. Missing real configuration/evidence remains an integration blocker, without stopping authorized private implementation.
## Targeted Brand association and single-base training review

Same assigned independent GPT-6.1 Sol MEDIUM reviewer. Accepted spec/plan amendments with no new blocking planning findings. Independently fetched Brand request at commit `8603a44`, confirming blob `4917b0b34f7fd45e832ace68613a434f0cb60bfc`, and read the actual training-adapter archive-input contract. No implementation or provider execution performed.

Brand alignment checked: all four `BrandReadyAssociationPort` methods use the supplied actual `AppTx`; workspace/profile locks precede deterministic asset locks held through caller commit; revocation/replacement conflicts on those rows. Authoritative ready/version/measured usage validation, input-order exact descriptor cardinality, configured integer limits 1–50, classification bypass rejection and exact-version private inspection/preview match the requested contract. Production exports/composition and concurrent revoke/commit evidence remain required; test adapters do not establish integration.

Training acceptance is strictly conditional: one exact reviewed private base becomes a deterministic bounded one-entry ZIP, with no added dataset UI or invented images. A configured trainer must explicitly accept count 1 (`minImages<=1` plus applicable maximum/format policy); missing or incompatible policy disables training before quote/reserve. Explicit `persona_training` binds reviewed base/trainer/archive versions and its separate approval/job/settlement; it is not generic video. Bounded private artifact write/replay, provider fetch lifetime, immutable usable trained-version verification, reference-aware cleanup and unknown/late outcomes are required. No model, price, credential availability or output-quality claim is accepted by this review.

Root's revoked-initiator reconciliation helper is explicitly unresolved. Ordinary denied membership cannot be bypassed; affected cleanup/settlement retains pending artifacts/reservations until scoped root authority exists. Prior multipart P2-MPU-1 remains resolved as recorded above. Separate implementation review must verify all these protocols and tests; ongoing authorized private work continues.
