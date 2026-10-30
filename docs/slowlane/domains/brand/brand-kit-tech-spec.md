# Brand Kit — technical specification

Date: 26 October 2026. Status: proposed technical design for the user-confirmed full Brand scope and three delivery steps. This document does not approve historical implementation or deployment.

Authority: [Brand Kit PRD](brand-kit-prd.md). Execution sequence: [implementation plan](brand-kit-implementation-plan.md). Existing historical specifications and review statuses remain separate.

## 1. Baseline and change strategy

The current checkout contains the browser-storage Brand replica, the users module, and a minimal users composition root. The complete Identity/Brand/Creative foundation is not integrated into this checkout. Do not implement a second authentication, workspace, or media system to fill this gap.

Inspected recovered Brand source at `6ef23b1ccb7881a88ee68d87336e3164ec075e59` and its documentation at recovery head `91e1190b8a2fba9f8f786edbe67cf6d5ba767f54`. Relevant existing source includes Brand's model, repositories, media service/adapter, HTTP routes, schemas, and safe extractor. The source already contains workspace-scoped CRUD, aggregate revision/idempotency machinery, Creative readiness integration, media ordering, pronunciation, and extraction jobs. Recover and reconcile this work before adding missing behavior. Historical tests and source review are evidence about that checkpoint, not proof of current integrated operation.

| Area | Baseline | Required change or verification |
|---|---|---|
| Auth and tenancy | Shared Identity integration target; recovered Brand uses owner/member | Adopt actual reviewed exports; verify current composition and every route. The older Brand spec's editor/admin wording is obsolete. |
| Products | Text creation/archive and ready photo attachment | Add optional product-linked demo and atomic combined submission; verify response/retry semantics. |
| Media collections | Only product_image accepts productId; product indexes omit usage | Extend collection constraints/indexes for product demos without mixing demo and photo order. |
| General media | Provider policy and past-ad type mismatch remain open in recovery | Align measured policy with PRD and reconcile image/video past ads with Creative. |
| Extraction | Public metadata extractor produces name and whatYouDo suggestions | Keep that explicit initial capability; verify real runner, safe networking, and acceptance. All other fields remain manually editable. |
| Context | Recovered schemaVersion 1 includes preview-bearing views and mediaNextCursor | Preserve compatibility while adding complete, immutable consumer snapshots without signed URLs or silent pagination loss. |
| Request size | Historical spec says 64 KiB; recovered HTTP reader enforces 16 KiB | Standardize new Brand JSON mutations at 64 KiB with a streaming bound. No file bytes in Brand JSON. |

No source integration or tests were performed to author this design.

## 2. Architecture and ownership

Keep the modular monolith and existing Next.js App Router, Clerk, PostgreSQL, Drizzle, Zod, and Vitest stack. Read the installed Next.js documentation before implementation. No new hosted service is required for core Brand storage.

| Module | Responsibility | Public seam |
|---|---|---|
| Brand domain | Field limits, rule equivalence, promotion dates, pronunciation identity, mode, product and collection invariants | Pure validation and policy functions with injected time |
| Brand application | Authorized commands, product submission, revisioned context, suggestion acceptance | Services taking workspace/actor, supplied AppTx, revision, and idempotency key |
| Brand infrastructure | Repositories, canonical schema, Creative adapter, extractor, leased jobs | Implement application ports; no UI knowledge |
| Brand presentation/client | Strict request parsing, shared errors, existing UI journeys, drafts and progress | Thin Node routes and workspace-bound React components |
| Identity | Actor, active workspace membership, DB/transactions, audit, request protection, client workspace generation | [Shared contracts](../../shared-contracts.md); verify actual exports before import |
| Creative | Private bytes, upload/probe lifecycle, authoritative measured media policy, previews, ready/revoked versions | Existing BrandReadyAssociationPort adapter and Creative upload client protocol |
| Planning/Creative consumers | Capture and retain Brand knowledge with an output/job | Brand-owned server snapshot service; no direct Brand table reads |
| Intelligence | Competitor records and research | Preserve Competitors route/component seam |

Brand owns Profile/Rules/Products and Brand routing. Creative owns MediaUpload in the shared Brand component. Identity owns app shell/context; the integration owner owns aggregate schema exports and migration metadata. Follow [UI ownership](../../ui-ownership.md); extract domain components instead of replacing shared files wholesale.

## 3. Persistence model

Adopt recovered `brand_profiles`, `brand_rules`, `brand_promotions`, `brand_products`, `brand_media_links`, `brand_refresh_jobs`, and `brand_command_receipts`. Retain stable IDs and existing data. Every child includes workspace/profile scope and composite foreign keys; product associations reference the same workspace/profile/product. GET of an absent profile returns an empty revision-0 view without inserting fixtures.

| Record | Authoritative data and constraints |
|---|---|
| Profile | One per workspace; aggregate revision; 15 allowlisted knowledge fields; website; products/service mode; service description; pronunciation state; timestamps. Knowledge values carry user or extraction provenance. |
| Rule | do/dont, trimmed display text, normalized text, ordinal. Unique normalized text and ordinal per profile/kind; maximum ten per kind under the aggregate lock. Normalize NFC, collapse whitespace, and use locale-independent lowercasing. |
| Promotion | One current value per profile: exact nonempty text and nullable calendar lastDay. Clearing removes it. Expiry is computed, not a daily destructive update. |
| Product | Name, optional description/display price, product revision, timestamps, nullable archivedAt. At most 24 active products. Duplicate names allowed; price is text. |
| Media link | Stable link ID, versioned Creative asset reference, usage, nullable productId, ordinal. No bytes, base64, durable signed URLs, or caller-supplied measured metadata. |
| Refresh job | Workspace/profile/initiator, saved website and base revision, jobRevision, status, suggestions/provenance, adapterVersion, attemptCount, claimToken, lease deadline, safe error code. |
| Command receipt | Unique workspace/actor/key, operation and canonical payload hash, stable bounded result and committed revision, createdAt. 24-hour replay retention; expired keys have no replay guarantee. |

### Product demo migration

Use the existing `demo` usage with a productId for a product-specific demo; `demo` with null productId remains a general demo. Creative's demo media policy remains reusable.

Change the collection check to allow: product_image requires productId; demo permits null or productId; other usages forbid productId. Add usage to product-scoped asset/order uniqueness so photo order and demo association cannot collide. Add a partial unique constraint for one demo per workspace/profile/product where usage=demo and productId is nonnull. Preserve the single pronunciation link constraint and tenant/product foreign keys.

Update all validation, classification, list, ordering, archive, adapter, client, and context paths together. Product demos are replaced through explicit product association controls; moving a demo between products must obey the same constraints. Unknown/archived product IDs cannot receive new links. Archiving excludes all its links from future context without deleting shared bytes.

Do not rewrite an already integrated or applied `0003_brand.sql`. The recovery integration owner determines whether existing 0003 is still an unapplied baseline; new constraints and any normalization repair use the next unallocated canonical migration. Generate actual Drizzle metadata and test old-to-new migration with existing photo links. No hardcoded new migration number or duplicate private migration.

Refresh admission additionally needs an indexed `(workspace_id, created_at)` history and a partial unique index on workspace for status in queued/running. Before adding the unique index, preserve the oldest active job per workspace and transition later duplicates to failed with safe `SUPERSEDED` status metadata; fence any running duplicate by changing its jobRevision/claimToken. Perform this repair in an isolated, reviewed migration with no concurrent refresh claims. Retain job creation timestamps for at least 24 hours, including dismissed/failed jobs, so cleanup cannot reset the rolling admission counter. Result payload retention may be shorter or longer under the agreed retention policy.

## 4. Authorization, concurrency, and retry contract

All normal Brand reads/writes require active owner or member. Resolve the actor from Clerk through Identity; never trust actor, role, or membership submitted in JSON. Resource queries combine tenant scope and resource ID, with non-disclosing inaccessible-resource errors. Reads validate membership and read data within the same authorized database operation.

Mutation order:

1. Validate route/body/key and request origin through shared guards.
2. Enter Identity's workspace mutation transaction; lock workspace and recheck membership.
3. Find receipt under workspace/actor/key. A matching operation/payload replays after authorization; a reused key with different input conflicts.
4. Initialize absent profile with insert-on-conflict, then lock it. Compare expectedRevision to the current revision.
5. Check business limits and acquire required Creative ready-row locks in deterministic order, using this same AppTx.
6. Persist the command, safe audit, and receipt atomically; return committed data. Rollback leaves no successful command, association, audit, or receipt.

Every JSON mutation requires a UUID Idempotency-Key and expectedRevision. Commands use a stable payload including the expected revision and asset versions. Keep the key for a network retry of the identical command; a deliberately revised command gets a new key. Conflict returns current revision and a reload action without silently overwriting the retained draft.

One public product submission is one logical command and one aggregate revision increment, including all selected media associations. Recovered product/photo code composes internal commands that can increment more than once; reconcile this implementation with the new composite command rather than exposing an intermediate product as a success. Existing internal operations can be reused inside the transaction without separate committed receipts. A committed receipt records stable result IDs/revision; any accompanying live view is explicitly current, not represented as the historical response.

Do not hold transactions across upload, fetch, or provider processing. Creative's ready-association callback runs while authoritative ready rows are locked, and revocation must conflict with those locks. Revalidate usability on reads/context even after a successful association. If existing Creative operations use a different lock order, resolve that contract before enabling the write; do not introduce an inverted nested transaction.

## 5. API contract and validation

Preserve recovered route prefix `/api/brand/:workspaceId`; do not create a parallel `/api/workspaces/.../brand` API. The URL is an input to authorization, never evidence of access. Responses use shared ApiSuccess/ApiFailure envelopes, request IDs, private/no-store, and no shared tenant cache.

| Route suffix | Method and command |
|---|---|
| /profile | GET complete bounded profile; PATCH expectedRevision plus allowlisted patch values |
| /rules | POST kind/text/revision; /rules/:ruleId DELETE with revision |
| /promotion | PUT text/lastDay/revision; DELETE clear with revision |
| /pronunciation | PUT text and optional audio reference, null to detach; POST action=confirm and revision |
| /products | GET active products (bounded by 24); POST name, description?, priceDisplay?, photos?, demo?, revision |
| /products/:productId | DELETE archive with revision |
| /products/:productId/demo | Proposed PUT ready asset/version/revision to attach or replace; DELETE detach with revision |
| /media | GET paged filters; POST ready references/usage/productId/revision |
| /media/:linkId | PATCH usage/productId/revision for valid classification; DELETE detach with revision |
| /media/order | PUT usage/productId, complete ordered linkIds, revision; exact collection membership required |
| /context | GET existing compatible UI/context view; must not be treated as a complete durable snapshot if paginated |
| /refresh | POST expectedRevision, using saved website only; 202 job ID/status, 409 active-job conflict, or 429 admission limit; no arbitrary fetch URL |
| /refresh/:jobId | GET status/suggestions; POST expectedRevision/jobRevision/selectedSuggestionIds to apply; DELETE dismiss |

Additive product demo routes and payload fields are proposed extensions. Use existing route semantics elsewhere. Deprecate or secure the recovered non-workspace pronunciation alias after caller inventory; it cannot bypass membership. Internal runner remains `/api/internal/brand/refresh-jobs` with service capability purpose `brand.jobs.run`, bounded controls, and no caller-supplied arbitrary tenant authority.

Mutation result convention: committed aggregate revision, affected stable IDs, replayed boolean, plus bounded current view where needed. Keep existing clients compatible through an adapter while migrating; contract-test actual route/client pairs. Never include client-supplied provenance, actor identity, derived status, or measured media metadata in accepted mutation fields.

Limits: JSON body 64 KiB measured while reading; default page 24/max 50; max 50 media references per association/order operation; product form max 20 selected files, including at most one demo. Respect Creative's actual collection/quota bound in addition to request limits; never advertise an unlimited library. If collection quota exceeds 50, implement an atomic full-order command with a reviewed bound before exposing reorder for that collection, rather than reordering one page as though complete.

| Value | Maximum characters |
|---|---|
| Name / country | 200 / 100 |
| Other profile fields | 4,000 each |
| Service description | 8,000 |
| Rule / pronunciation | 500 each |
| Promotion | 2,000 |
| Product name / description / display price | 200 / 4,000 / 200 |
| Website / asset version | 2,048 / 160 |

Reject unknown keys, invalid UUIDs, unsafe integers, invalid Gregorian dates, whitespace-only required text, and oversized input. Trim descriptive values; preserve exact promotion text after validating nonempty content. HTTP(S) websites only, no embedded credentials and only ports 80/443. URL persistence itself performs no network request.

Map validation to 400, oversized JSON to 413 with shared VALIDATION_ERROR, stale revision/key mismatch to 409 CONFLICT, absent/inaccessible resource to shared NOT_FOUND, absent session to 401, role denial to shared FORBIDDEN, throttling to 429 RATE_LIMITED, and unconfigured provider to 503 PROVIDER_UNAVAILABLE. Sanitize unexpected errors; never return raw database/provider details.

## 6. Step 1 — Reliable saved knowledge

Wire Profile, Rules, promotion, text pronunciation, website editing, selling mode/service description, and product text/archive to server services. Remove Brand fixture/localStorage authority without importing its old records. Keep unrelated settings/storage and Competitors intact.

Promotion is active if server date in the authoritative workspace IANA timezone is at or before lastDay, or no lastDay exists. No workspace timezone export is presently established by the shared preference contract; use explicit UTC fallback until one is available. Return timezone and timezoneSource, show them next to the date, and recompute at snapshot capture. Actor timezone does not redefine a shared offer.

Mode switches retain both catalog and service text. Products mode context includes active products; service mode excludes catalog defaults and includes serviceDescription. Empty factual fields remain unknown, never HarbourHack defaults.

Pronunciation confirmation binds exact saved text and optional asset ID/version. Text/audio changes clear confirmation; changing the brand name also clears it because the pronunciation target changed. Text-only confirmation requires nonempty saved pronunciation. Recheck asset availability when deriving effective confirmation; a revoked/missing audio reference is never confirmed.

Client state is keyed by actor/workspace/generation using Identity's request helper. Clear drafts/views and abort or reject old completions on switch/signout. Save closes only on committed acknowledgement. Cancel does not mutate; network failure retains draft/key; conflict retains draft with reload/retry. Render loading, empty, unauthorized, unavailable, and validation states separately. Media and extraction controls indicate their actual availability until later steps pass.

## 7. Step 2 — Usable assets

Use the real Creative client protocol: select → validate basic client bounds → request upload → transfer privately → finalize/probe → pending/ready/failed → submit versioned ready references to Brand. Server probing remains authoritative. Store no file bytes in Brand JSON/localStorage. If workspace changes during transfer, cancel further association; Creative cleans up abandoned uploads under its own policy.

| Usage | Required measured policy |
|---|---|
| logo, product_image, general_photo | JPEG/PNG/WebP, at most 10 MiB |
| general_footage | MP4/MOV, at most 50 MiB and 180 seconds |
| demo, product-specific demo | MP4/MOV, at most 100 MiB and 30 seconds |
| pronunciation | At most 10 MiB/60 seconds; use Creative's explicit versioned audio allowlist once verified |
| past_ad | Proposed image or video, each checked against its corresponding general policy; requires Creative reconciliation before enabled |

MiB follows the PRD's proposed interpretation and must be consistent in UI, upload signatures, probe policy, and tests. Actual decoder/container/MIME allowlists are authoritative; extensions and browser MIME are insufficient. The exact audio allowlist and past-ad support are release dependencies, not invented capabilities. Product/general video and demo limits remain distinct.

The existing Creative adapter exposes associationLimit, withReadyAssociation, inspect, and privatePreview. Reuse those names. Keep inspection batches at Creative's 50-reference bound and reconstruct exact result order. Validate descriptor identity, workspace, usage, version, readiness, and measured facts. Association limit is a real policy result, not a fixed unlimited fallback.

Product submission retains all selected files until ready, retry, or explicit removal. It may save text alone only when no selections remain. Under one transaction, create the product and all photo/demo links or roll back everything. Confirmed server success returns final revision and stable product ID. A lost response retries the same command without another product. Existing products gain demo attach/replace/detach controls and photo ordering; no full text editor is added.

Collection identity is (workspace, profile, usage, productId). Main image is the first currently usable product_image by ordinal, with stable ID tie-break; all reads/context derive it across the full collection, not only the visible page. Reordering uses all IDs and collision-safe ordinal updates under lock. Detaching/reclassifying does not delete bytes; audio changes use dedicated pronunciation commands. Previews are short-lived and access-controlled by Creative. An old preview's lifetime follows Creative's documented expiry/revocation guarantee, which must be tested and disclosed accurately.

Management reads retain saved same-workspace associations when media becomes pending, failed, missing, or revoked. Return the stable link ID, usage, product association, order, availability (`ready`, `pending`, `failed`, or `unavailable`), and a safe unavailableReason (`missing`, `revoked`, or `version_changed`) where authoritative inspection distinguishes it. Unusable items have previewUrl=null and no usable-media descriptor. Show an unavailable card with permitted detach/replace actions; do not silently remove it. If inspection cannot safely distinguish a reason, show generic unavailable. Never attach a foreign asset or disclose its metadata; a corrupt existing reference receives only a generic unavailable association view. Generation snapshots contain ready usable assets only, and main-image/confirmation derivation ignores unusable assets. Thus losing a main photo changes future generation defaults while the saved association remains visible for repair.

## 8. Complete consumer snapshots (BK11)

Retain the existing schemaVersion-1 context for compatibility. Add a versioned server operation `captureBrandSnapshot(tx, authorizedWorkspace, captureTime)` for Planning and Creative. This name is a proposed interface, not an existing export. It returns schemaVersion 2 with workspaceId, knowledgeRevision, capturedAt, timezone/source, facts/provenance, ordered rules, effective promotion, selected selling-mode data, effective pronunciation, and versioned usable media including per-product photo order/main image/demo.

Capture one consistent database view with membership, aggregate, and media checks on the supplied transaction. Coordinate locks/isolation with the consumer; if pages are traversed, they must share this consistent view. Materialize all applicable data before producing a snapshot. Never mark a partial media page complete. Use Creative's bounded batch calls; impose a 2 MiB serialized snapshot ceiling and fail explicitly if exceeded rather than silently dropping facts or assets. Settle collection quotas before enablement so valid normal kits fit.

Snapshot identity comprises knowledge revision, capture timestamp, and a canonical content hash, because expiry or asset revocation can change effective content without a Brand write. Exclude volatile signed URLs and UI pagination/status fields from the hash and durable snapshot. Store immutable asset IDs/versions and provenance, not byte-availability promises. Consumer stores the snapshot atomically with its job/output intent; later provider execution reauthorizes and revalidates assets/promotion as appropriate. A reused captured snapshot must never be presented as newly captured current knowledge.

Step 1 implements text snapshots; Step 2 extends them with actual media. Full release proves actual Planning/Creative consumption and retained context, without authorizing publishing or paid generation merely for verification.

### Owned consumer integration contract

Brand owns the schemaVersion-2 DTO, canonical hash, capture service, and contract tests. Planning owns its campaign/brief/job snapshot adapter, persistence, and reads. Creative owns its generation-access adapter, quote/job persistence, and dispatch revalidation. The integration owner coordinates shared AppTx wiring and any additive consumer migrations; these are required implementation tasks, not just final verification requests.

The recovered Creative `resolveSources` currently rejects brandRef. Replace only that Brand-source rejection with the reviewed Brand adapter; retain rejection of unsupported brief/inspiration sources. Accept a client reference to the selected workspace's current kit and expected knowledge revision, never client-provided snapshot values. Brand capture resolves it under current membership; stale expected revision conflicts. Persist the complete captured DTO, schema version, content hash, and knowledge revision in the consumer's durable intent/quote snapshot. Planning's adapter follows the same authority and storage rules. Do not make historical revision lookup a requirement without persisted historical Brand records.

Capture and the consumer's durable draft/intent write share an authorized AppTx and consistent Brand read; a rollback leaves neither partial intent nor an accepted snapshot. Use the workspace lock shared by Brand mutations and consumer persistence, plus Creative readiness validation, or an explicitly tested equivalent consistent-read strategy. Creative's existing quote preparation, external Billing quote, and quote persistence are separate phases: persist a durable preparation containing the immutable captured snapshot in the capture transaction, call Billing outside it, then finalize that same preparation after reauthorization and expiry/usability checks. A failed external quote leaves a bounded failed/expired preparation, not a runnable generation job. Reuse an equivalent existing durable intent if verified; never hold a DB transaction over Billing or silently recapture different Brand content under an already-priced hash.

Queue/job/output persistence copies that same snapshot and hash; subsequent kit edits cannot rewrite it. At first dispatch, recheck current membership, referenced asset availability, and the captured promotion's inclusive last day using its recorded timezone. Failure requires an explicit new preparation/quote (and existing Billing release/reconciliation where relevant), not mutation of the old snapshot. Unrelated later Brand edits do not invalidate an already approved immutable snapshot. A retry of the same intent reuses its capturedAt/hash; it does not compare against a fresh timestamped capture. Outputs retain their originating snapshot identity. Tests must exercise actual Planning and Creative adapters and persistence, with only external paid providers substituted.

## 9. Step 3 — Website assistance

Reuse the recovered bounded public-metadata extractor initially. It suggests only brand name and whatYouDo; UI explicitly labels this capability. Other fields remain editable manually, and extraction never invents proof, creates assets, downloads logos, or silently edits the profile. A later richer extractor must implement the same typed suggestion/provenance contract and undergo separate capability/cost review.

Job lifecycle: queued → running → succeeded or failed; succeeded → applied or dismissed. Dismiss may also cancel a queued/running/failed job; a fenced stale worker cannot revive it. Applying one chosen subset is terminal; a later change requires a fresh job. No approved knowledge changes on enqueue, processing, failure, or dismissal.

Create job and command receipt atomically with website snapshot, base revision, and initiator. An absent adapter/runner returns unavailable before enqueue. Workers claim with a 60-second lease, random claimToken, and jobRevision; maximum two attempts. An expired running lease permits the second attempt, then fails durably. Updates use conditional status/token/revision/lease checks. Use a 15-second overall fetch deadline including DNS/redirects and a 20-second runner request budget, below the lease. Bound a runner invocation to one job and a configured schedule initially.

### Refresh admission and queue bounds

The following server-side defaults are part of the proposed design: one active (queued/running) job per workspace, at most ten newly admitted jobs per workspace in a rolling 60 minutes, and at least 60 seconds between newly admitted jobs. Enforce these across all members under the workspace/profile lock using database time, independent of browser state. A worker lease retry is the same job and consumes no new admission. Admission does not increment the knowledge revision.

After reauthorization, replay a matching retained command receipt before admission checks; it returns the original job ID without enqueueing, charging a limit, or emitting another audit. A changed payload under the same key conflicts. For a fresh key, an existing active job returns 409 CONFLICT with the authorized ID in `error.fields.existingJobId`, preserving the shared error envelope, so the client can open it. This coalesces duplicate refresh intent without creating another job or successful receipt; the client must follow the returned job rather than automatically retrying. A different website/base revision also requires dismissing or finishing the active job before replacement. With no active job, a cooldown or rolling-limit violation returns 429 RATE_LIMITED and Retry-After for the next eligible database time, without a job, receipt, or success audit. Only a newly admitted job inserts a creation receipt and consumes capacity. Dismissal/failure does not refund cooldown or rolling capacity.

A queued job expires after 15 minutes from createdAt; a running job remains active only through its bounded lease and existing two-attempt recovery. Under a currently authorized workspace mutation, admission first terminalizes expired queued work and work whose initiating membership no longer exists; set failed with safe `QUEUE_EXPIRED` or `AUTHORIZATION_LOST`, increment jobRevision, fence the token, and append a system-reason audit attributed truthfully to the initiating cleanup action. This cleanup grants no authority to fetch or expose suggestions on behalf of a removed member. Current members may also explicitly dismiss an active job through the existing authorized endpoint. Worker candidate selection skips jobs whose initiating membership is absent, preserving the recovered membership join; there is no new general service bypass. Removing a member during a fetch still prevents completion. A later authorized admission/dismissal can release its stale slot safely. Retention cleanup must never delete active work or remove creation history within the rate window.

Worker claim also checks queued age under its authorized transaction: at `now >= createdAt + 15 minutes`, fail/audit `QUEUE_EXPIRED` without fetching, even if no newer admission occurred. Candidate discovery must leave these authorized expired rows eligible for this terminalization rather than filtering them out indefinitely. Queue-age expiry applies to first claim (attemptCount=0); a job requeued for its second fenced attempt uses lease recovery rather than being mistaken for never-started queued work. Admission applies the same distinction. A running lease alone is not permission to clear a slot: the recovery transaction must durably requeue or fail the job before the active unique constraint permits replacement.

Tests cover simultaneous same/different-key creation by multiple members, receipt replay while throttled, active-job conflict without extra rows, exact 60-second/60-minute boundaries, dismissal without limit reset, stale queue expiration, initiator removal, fenced late completion, and independent workspace capacity. Limits are returned as safe capability metadata; the UI offers Open refresh for an active conflict and waits until Retry-After instead of issuing automatic fresh keys. These admission controls bound per-workspace backlog separately from worker throughput.

Worker capability authorizes only brand.jobs.run. Load tenant and initiator from persisted job; recheck active membership before claim/fetch and completion through the real shared service contract. Fetch happens outside a DB transaction. Missing or revoked authorization fails safely with no exposed suggestions. Completion and its safe audit commit together; stale workers cannot overwrite final state. Polling is cancellable on workspace switch and stops at terminal state.

Safe fetch: allow HTTP(S) ports 80/443 only, reject credentials, resolve every hostname and reject nonpublic/private/loopback/link-local/reserved/multicast/metadata IPv4 and IPv6 destinations, pin validated addresses for the connection, preserve TLS hostname validation, and revalidate each redirect. Maximum three redirects, no credential forwarding or HTTPS downgrade. Limit response/body and decoded HTML/text to 2 MiB, with bounded parsing; reject unsupported encodings if they cannot be bounded safely. No script execution or executable browsing. DNS rebinding, redirect pivots, compressed expansion, and timeout behavior need direct tests. If transport cannot enforce these rules, refresh is unavailable.

Suggestion IDs and values are server-stored, bounded to supported fields and their limits, and carry job/source URL/retrieval time/adapterVersion. Apply accepts IDs only; never values/provenance from the client. Require succeeded status, matching jobRevision, current aggregate revision equal to both expectedRevision and base revision, and unchanged website. Update selected fields/provenance, aggregate revision, applied job, receipt, and audit atomically. Empty selection is rejected; dismiss is the no-change action. Conflicting knowledge edits require a new refresh. No paid extraction adapter is enabled without the actual Billing reservation/settlement contract.

## 10. Verification, operations, and outstanding decisions

Run focused domain tests, actual-route integration, isolated native PostgreSQL races/rollback/FKs, and browser journeys for each delivery step. Match every BK criterion to current evidence in the implementation plan. Provider fixtures exercise logic; actual storage upload/probe/preview and configured extraction require separate acceptance evidence. Never substitute skipped/historical tests for current results.

Operational records include request/job IDs, safe failure category, command replay/conflict counts, upload/refresh latency and outcomes, stale lease recovery, and snapshot capture failures. Do not log complete business text, website query strings, private preview URLs, tokens, or raw provider errors. Configure receipt cleanup, worker schedule/authentication, stale-lease recovery, bounded retention of refresh results, and alerting for repeated failures. Refresh retention duration must be agreed before production enablement; never promise indefinite history.

Enable in order: core, media, then extraction, using server-side availability checks. Missing dependencies disable only the affected capability. Rollback disables the affected capability and reverts compatible application code; preserve saved data and canonical migrations. Database repair/down migrations require a separate reviewed recovery procedure.

| Decision/dependency | Proposed resolution or required evidence | Blocks |
|---|---|---|
| Current integration base | Recover approved pinned work and record integrated dependency SHAs; preserve existing owners | Step 1 implementation against actual shared contracts |
| Workspace timezone | Use explicit UTC until Identity exposes an authoritative shared workspace value | No block for UTC delivery |
| Product demo | Extend demo collection and compound indexes as above; Creative policy remains demo | Step 2 product-demo enablement |
| Byte units and general video | MiB and 180-second general video per draft PRD; align Creative policy and copy | Step 2 affected uploads |
| Audio allowlist | Verify actual Creative decoder/probe support; publish exact supported types | Step 2 audio enablement |
| Past-ad family | Support image/video through separate family validation; no concatenated MIME-family shortcut | Step 2 past-ad enablement |
| Quotas and full context | Verify actual collection/workspace limits and 2 MiB snapshot bound; no truncated defaults | Step 2 and final consumer acceptance |
| Runner and retention | Authenticated configured schedule, real extractor, agreed result retention; bounded cleanup | Step 3 production enablement |
| Consumer adapters | Planning and Creative owners implement durable capture, snapshot persistence, and dispatch revalidation in the same delivery steps | BK11 acceptance and full release |

This specification makes the engineering proposals concrete without claiming that remaining provider and product-policy decisions have already been approved.
