# Brand technical specification

Status: Sol-authored, independently reviewed PASS in [tech-spec-review.md](tech-spec-review.md), reviewer `/root/spec_review`, `gpt-6.1-sol` medium. PRD approved in [prd-review.md](prd-review.md). Implementation planning may proceed; implementation requires coordinator GO.

Author `/root/sol_planner`, dispatched `gpt-6.1-sol`, reasoning `medium`; substantive re-author after independent PRD PASS. The coordinator specification is preserved as `tech-spec-coordinator-draft.md`, an input rather than approved work. Requested implementation routing is `gpt-6-luna` high and is available; implementation still requires coordinator GO.

## Architecture and integration gates

Use `apps/web/src/modules/brand/{domain,application,infrastructure,presentation}` and thin Node App Router adapters in `app/api/brand`. Domain contains invariants; application commands receive authorized dependencies; infrastructure implements repositories and provider ports; presentation strictly validates DTOs. Keep Clerk, Next.js, Drizzle/Postgres and existing design. Users module is a layering example, not a workspace resolver.

Identity contracts are not present in this checkout: names below are semantic requirements, not invented existing exports. Import its server-only DB, authenticated actor + membership resolver, read/write role checks, error envelope, workspace selector, CSRF policy, frontend context and request helper once finalized. Provisionally member reads/editor-admin writes. Resolve membership per operation, including idempotent replays and workers. A selected workspace alone never authorizes anything. Coordinator must assign frontend files `brand.tsx`, `data.ts`, `app.tsx`; Intelligence keeps competitor behavior. Read installed Next.js guides before coding per AGENTS.

Core B1–B3, text B4, website edit B5, B6 and text/archive B7 can follow Identity. Media B4/B7–B10 waits for Creative ready-asset/private-preview/upload contracts; extraction B5 waits for a real safe adapter and durable runner. Unavailable operations return explicit dependency errors and cannot report success. Full Brand completion requires those integrations; core-only completion must be labeled partial.

## Storage and concurrency

Reserve migration 0003; reconcile Identity ID types/FKs and serialized Drizzle journal convention before generation. Never apply against the existing production Neon target. Use UUID domain IDs, UTC timestamptz audit fields, actor provenance and indexed workspace-scoped queries. Each owned child has a composite FK `(workspace_id,profile_id)` to profile; links with products also reference `(workspace_id,profile_id,product_id)`. Creative references require its agreed cross-module integrity contract, not a bare unvalidated UUID.

| Relation | Required persisted state |
|---|---|
| profiles | Unique workspace; revision; nullable website; bounded field map; sellingMode products/service (default products); serviceDescription; pronunciation text, nullable ready-audio reference/version and confirmation fingerprint/actor/time. Missing profile is an empty revision-0 view, not fixture insertion on GET. |
| field provenance | Stored with every profile field, website, service description and pronunciation text: `{value,source:user|extraction,actorId?,jobId?,sourceUrl?,retrievedAt?}`. JSON schema is fixed and checked; extraction entries require job/source/time, user edits replace provenance. Text values alone are never treated as uploaded files or verified proof. |
| rules | Profile/workspace, kind do/dont, text, normalized text, ordinal; unique per profile/kind/normalized text and profile/kind/ordinal. |
| promotions | One current promotion row per profile: exact text, optional DATE lastDay, revision/audit. Clear removes current value; profile revision/audit capture the change. Historical generated output retains its own snapshot. |
| products | Profile/workspace, name, description, priceDisplay, revision, archivedAt. No name uniqueness or money conversion. |
| media_links | Profile/workspace, Creative asset ID + version, usage, optional product ID, ordinal. Usage product_image requires product ID; all other usage forbids it. Unique asset per logical collection; single pronunciation association per profile. |
| refresh_jobs | Profile/workspace, initiating actor, website snapshot, base knowledge revision, job revision, status queued/running/succeeded/failed/dismissed/applied, bounded suggestions/evidence, adapter version, attempt count, lease/claim token and safe error code. |
| command_receipts | Workspace/actor/idempotency key unique; operation + canonical payload hash, committed bounded response or durable result ID, createdAt; 24h retention. |

Profile is the serialization boundary: insert-on-conflict bootstrap then lock its row before every knowledge mutation; require expectedRevision (0 only for initial creation), enforce caps and referenced readiness, commit changes + increment aggregate revision once. Missing revision is validation failure; stale is 409. Product-specific revisions may support audit but do not replace aggregate conflict checking. No lost updates across fields. No-op deletion only succeeds if the supplied revision is current; unknown/foreign IDs never leak another tenant's existence. All resource reads filter workspace and ID together. Membership errors follow Identity; inaccessible resource IDs use its non-disclosing response.

Idempotency-Key UUID required for mutations. Within one DB transaction, serialize `(workspace,actor,key)`, check same operation/payload (including revision), then perform command and store result. Same key/different payload returns 409; same committed command replays its receipt after reauthorization. Rollback leaves no successful receipt. After 24h, revision and uniqueness invariants remain protection; callers must not assume permanent replay. Refresh creation and receipt commit atomically. Do not hold a database transaction across an external upload/fetch.

## HTTP and validation contract

Workspace input uses Identity's finalized convention. All responses private/no-store. Shared success/error envelopes and request IDs follow Identity; semantic codes include validation, conflict, not_found, forbidden, dependency_unavailable. Use 401/403/404/409/413/422/503 as appropriate. Reject unknown keys, invalid enum/date values and oversized JSON before commands. Do not print DB/provider secrets.

| Endpoint under `/api/brand` | Payload/result |
|---|---|
| GET /profile | Complete bounded profile view including effective offer, rules, confirmation and revision; empty view revision 0. |
| PATCH /profile | expectedRevision + allowlisted partial fields, website, sellingMode, serviceDescription. Field names map to the 15 labels in B1. No client provenance, actor or workspace membership accepted. |
| POST /rules; DELETE /rules/:id | expectedRevision + kind/text for add; revision for remove. Return current revision and affected data. |
| PUT /promotion; DELETE /promotion | expectedRevision + exact text/optional lastDay; clear by revision. |
| PUT /pronunciation; POST /pronunciation/confirm | expectedRevision + text and optional audio reference/version; confirm current version only. All audio changes go through this command, not generic media mutation. |
| GET /products; POST /products; DELETE /products/:id | Bounded cursor list; expectedRevision + name/description/priceDisplay + ready photo references; archive by revision. Creation atomically links all supplied ready photos or changes nothing. |
| GET /media; POST /media; PATCH /media/:id; DELETE /media/:id | Bounded collection query; attach ready asset + usage/product ID + expectedRevision; change classification only for non-pronunciation media; detach by revision. |
| PUT /media/order | expectedRevision, collection selector (usage/product ID), complete ordered link IDs for that collection; reject omissions, duplicates or foreign IDs. |
| POST /refresh; GET /refresh/:id | expectedRevision and saved website only; create returns 202 job, or 503 before job creation if runner/adapter absent. Read exposes actual persisted job state/evidence. |
| POST /refresh/:id/apply; POST /refresh/:id/dismiss | expectedRevision, jobRevision, selected suggestion IDs for apply. Atomic single terminal transition. |

Limits: JSON <=64 KiB; each B1 field <=4,000 characters except Name <=200 and Country <=100; service description <=8,000; pronunciation <=500; rule <=500; promotion <=2,000; product name <=200, description <=4,000, priceDisplay <=200; website <=2,048. At most ten rules per kind, 24 active products, 50 links per association command; final total media quota follows Creative/entitlements and must be settled before media enablement. List default 24/max 50 with opaque cursor bound to workspace/filter/order. Large media sets are paged, never embedded unbounded in profile response.

Trim optional descriptive text; allow clearing it. Required product name/rule/pronunciation confirmation text must be nonempty after trim. Promotion requires nonempty text but preserve original wording including intentional whitespace. Normalize rule uniqueness using Unicode NFC, trim, collapse whitespace and lowercase; retain original trimmed display text. Validate actual Gregorian `YYYY-MM-DD` dates. HTTP(S) website URLs forbid embedded credentials and non-80/443 ports; only extraction performs network access. Render plain escaped text. Price never parsed as money. No product edit endpoint is required.

## State and provider contracts

Promotion active if no lastDay or server's date in Identity workspace IANA timezone <=lastDay; UTC fallback is returned explicitly in the view/UI. Past dates save as expired. Context omits cleared/expired promotion. Mode switching retains all knowledge but context includes products only in products mode and service description only in service mode. Archive excludes future context without changing historical snapshots.

Pronunciation confirmation stores a fingerprint of exact saved text and audio ID/version; it is effective only while the fingerprint matches and referenced audio remains usable. Attach/replace/detach clears stored confirmation. Creative revocation makes effective confirmation false immediately on read/context even if no event arrived. Text-only works. No invented HarbourHack phonetics or explanatory rhyme copy remains.

Creative port must authorize usable assets by workspace/usage and return MIME, measured bytes/duration, asset version and availability; provide private previews and real upload/probe completion. Agree a shared transaction/row lock or lease with revocation fencing so a readiness check cannot race association commit; otherwise media writes remain unavailable. Never store base64/data URLs in Brand. Demo policy: MP4/MOV, <=100 MiB, <=30s measured content. Other formats/limits, scanning and private bytes belong to Creative. Detach never deletes bytes. Main image is first available ordered product image; reads revalidate and expose missing/unavailable state. Manual usage correction never claims automated classification.

UI product submission waits for selected uploads to reach ready. Any failed/pending file keeps draft open until retry or explicit removal; users may then submit a photo-free product. File selection alone never changes Brand. Upload cancellation/abandoned bytes follow Creative cleanup, not Brand deletion.

Extraction port accepts only a saved website snapshot and produces bounded typed suggestions for B1 fields; no automatic logo downloads or media creation. Source URL/time/job/adapter version accompany suggestions. Durable runner claims queued job with 60s lease, at most two attempts, fenced token for completion; expired lease may retry once, then fail. Revalidate workspace/initiator mutation permission before fetch and completion; revoked authority fails safely. No unawaited route promise. Do not enable paid extraction without agreed Billing reservation behavior.

Safe fetch must resolve and reject all private, loopback, link-local, reserved, multicast and metadata destinations for IPv4/IPv6, pin validated public resolution on connection, recheck every redirect (max three), block credential forwarding and HTTPS downgrades, bound fetch 15s/overall 30s and decoded text/HTML 2 MiB. No executable browsing, scripts or file schemes. If this cannot be implemented with the selected adapter, return unavailable. Treat fetched text as untrusted data, never instructions. Store bounded output only. Success means suggestions, not accepted facts.

Apply requires succeeded job + matching jobRevision, current aggregate revision equal to job base revision and unchanged saved website; selected IDs must belong to that result. Only selected values/provenance update; terminal transition prevents replay under a new command key. Any intervening knowledge edit requires a new refresh. Dismiss leaves profile unchanged. Worker state changes use job revision, not aggregate revision.

## UI, consumers and verification

Replace localStorage Brand reads/writes with Identity's workspace context and request helper, leaving unrelated settings untouched. Clear view/drafts on switch, key requests by workspace and discard late responses. Save closes only on committed acknowledgement; retain draft on conflict/failure. Confirm/discard after reload is deliberate. Expose truthful loading, empty, upload/refresh progress, permission and unavailable states. Competitor integration remains another owner's seam.

Application readBrandContext resolves authorized workspace and reads a consistent revision snapshot: schemaVersion, profile revision, observedAt, timezone, fields/provenance with unverified label, ordered rules, effective promotion, selected selling mode knowledge and revalidated usable media references. Planning/Creative must agree the DTO before integration and store snapshots with generated results. Snapshot media IDs/provenance do not guarantee later byte availability. Relay writes must use these same services and explicit suggestion acceptance, not bypass access checks.

After GO, use isolated verified Postgres to test transactions, tenant composite FKs, same-key replay/payload conflict, revision races and cap races. Test every route with two workspaces, nonmember and read-only actor, including foreign child/asset IDs. Verify B1–B10 via persistence/reload/UI tests, promotion timezone boundaries, service restore, archives/mode context, fingerprint revocation, file failures/main fallback, unsafe extraction destinations and stale/fenced jobs. Adapter fakes test logic only; live provider evidence requires a real configured non-production integration. No production migrations or paid effects.

GO prerequisites: Identity contracts/migration convention; assigned frontend ownership; verified isolated DB; acceptance of staged core/media work. Media/extraction must remain disabled until their concrete contracts, limits, runner and safe configuration are verified. Record unmet B criteria explicitly; endpoint CRUD alone is not completion.

## Contract requests for coordinator handoff

| Request | Owner | Required resolution before enablement |
|---|---|---|
| BR-ID-1 | Identity | Actor/workspace membership, role policy, CSRF/error/client context and private cache contracts; actual exports/ID types. |
| BR-ID-2 | Identity | Shared DB transaction access, schema discovery and migration 0003 journal integration; workspace IANA timezone/fallback. |
| BR-CR-1 | Creative | Upload/probe/ready asset validation, same-workspace preview, race-safe association/revocation, typed media policies and cleanup. |
| BR-ROOT-1 | Coordinator | Assign shared frontend ownership and Intelligence competitor seam; agree downstream snapshot DTO with Planning/Creative. |
| BR-EXT-1 | Coordinator / assigned extraction owner | Hardened fetch/extractor, durable runner, configuration and any Billing cost boundary. |
| BR-DB-1 | Coordinator / implementation runner | Verify isolated cloud development/test DB. None is currently verified here; root's local test DB is not available to cloud workers. |

These are required semantic contracts, not claims that named APIs or credentials currently exist. No extraction/media provider configuration has been verified in this planning session.
