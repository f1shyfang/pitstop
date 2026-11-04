# Slowlane backend program

Owner: user. Coordinator: Codex chat 01a17028-7fdb-7310-b907-fdad2bc9a3e9.
Started: 2026-10-25 Australia/Sydney.

## Authority and decisions

Implement the existing Slowlane UI backend using the ten domains in the supplied brief. Preserve existing Clerk authentication, Next.js App Router, PostgreSQL on Neon, Drizzle, and the UI's visual design. New Git branches use MichaelF/. The source workspace contains unrelated untracked verification artifacts; preserve them.

User authorized independent domain chats managed by this chat, PRD then review then technical specification then review then implementation plan, followed by GPT-6 Luna high implementation subagents and GPT-6.1 Sol medium review. Existing authorization permits proceeding through these gates without additional approval. Domain chats may not implement until this coordinator sends GO.

Build a modular monolith. All records and operations require authenticated workspace membership; no browser-selected workspace alone grants access. Never fabricate provider success, generation, publication, purchase, metrics, or research. External integrations require real configured adapters, with explicit unavailable states where credentials are absent. Do not make live purchases, publish content, or launch ad spending during verification.

## Domains and ownership

| Slug | Scope | Migration reservation |
|---|---|---|
| identity | Identity, workspaces, access, shared backend foundation | 0002 |
| brand | Brand and product knowledge | 0003 |
| intelligence | Market and audience intelligence | 0004 |
| planning | Campaign strategy, planning, Relay workflow coordination | 0005 |
| creative | Creative production, media library, personas | 0006 |
| publishing | Organic publishing, connected social accounts | 0007 |
| advertising | Paid advertising | 0008 |
| performance | Performance, attribution, optimisation | 0009 |
| billing | Billing, credits, entitlements | 0010 |
| provisioning | Social account provisioning | 0011 |

Domain documentation lives in docs/slowlane/domains/<slug>/. Each chat owns that directory, apps/web/src/modules/<slug>/ and apps/web/src/app/api/<slug>/. Shared files and frontend integration require explicit ownership assignments before editing. Only one implementation writer runs in this checkout at a time; parallel planning and read-only reviews are allowed. Do not create or switch Git branches in domain chats.

## Execution graph

All domains plan independently against current code. Identity implements shared infrastructure first. Then billing and brand; intelligence and planning; creative; publishing and advertising; performance and provisioning. Implementation is serialized to protect shared UI files and Drizzle migration metadata. Dependencies may be refined from the reviewed specs and recorded here. Each stage re-reads current contracts before implementation.

## Foundation contract to settle in identity specification

Shared server-only database access, authenticated actor and workspace resolution, role checks, consistent error envelopes, bounded validation, workspace-safe persistence, frontend workspace context and authenticated fetch helper. Identity owns shared migration configuration and a migration integration convention. Later domains import these contracts and may request additions without duplicating authentication.

## Gates and status

Every domain: PRD -> independent Sol 6.1 medium review -> technical spec -> independent Sol review -> implementation plan -> coordinator GO -> Luna 6 high implementation -> independent Sol medium code review -> confirmed fixes -> meaningful automated tests and UI integration verification -> completed evidence report. Plans must account for unavailable external credentials and identify unmet acceptance criteria honestly.

No domain is complete solely because CRUD endpoints exist: connect existing supported UI actions to persistent backend state, enforce access control, verify cross-workspace isolation and critical transitions, and disclose any external integration blockers. A provider boundary is not a completed live provider integration.

## Resource and follow-up ledger

Do not migrate the current production database during development. Use a verified isolated database branch or local PostgreSQL. Never print secrets. No deployments or third-party paid effects are needed for local implementation. Each migration prefix belongs exclusively to the domain listed above. Shared Drizzle journal updates are serialized.

Verified driver landmines: custom raw-SQL bridges must preserve arrays as one explicit parameter rather than Drizzle expression-list interpolation, encode JS Date values through proper timestamp encoders or validated ISO strings, and test JSON shape through the real postgres.js/Drizzle path. In-memory/PGlite passes cannot establish native parameter serialization. Exact source findings and regressions are recorded in verification/root-review-ledger.md and native-checkpoints.md.

Measured cloud test resource policy: multiple domains observed8GiB cgroup limit/~7.3GiB used and killed PGlite/Vitest processes. Root now owns sequential heavy database verification locally. Cloud lanes defer new full PGlite batches, keep code/review/light tests moving, publish exact source/test commands and never kill another lane's processes. A killed/skipped run is not a pass. Root may grant a focused heavy run when needed; no human approval wait. This changes test scheduling, not acceptance criteria.

Open questions: exact external providers and credentials are not supplied; inspect existing safe configuration names and use explicit configuration requirements. Preserve current auth provider. Report provider-dependent acceptance criteria as blocked rather than simulated complete.

## Running log

- Initial repository audit: main branch; Next.js 16, Clerk 7, Drizzle 0.44, postgres.js; only users API exists; product UI is fixture/localStorage driven. Existing Neon configuration targets production. New feature branch MichaelF/slowlane-backend created.

## Execution change: cloud chats (2026-10-25)

User requested: "launch them as cloud chats". All ten local domain assignments are superseded and instructed to stop. Replace them with cloud chats; preserve the same domain scope, document/review sequence and requested implementation/reviewer models. Cloud chats use repository https://github.com/f1shyfang/fastlane-proj and program branch MichaelF/slowlane-backend. They must inspect the repository using available cloud tools and explicitly report any repository-access or model-routing limitation. Do not silently substitute models.

Each cloud domain owns branch MichaelF/slowlane-<slug>, docs/slowlane/domains/<slug>/, and its module/API paths. Planning branches start at the published program tip. Persist reviewed planning artifacts on that domain branch so root can inspect them. Implementation remains gated on root GO and finalized shared contracts. Root will fetch/review/integrate completed branches and run whole-program verification.

An isolated local PostgreSQL database slowlane_backend_20261025 has been created on this Mac for later root integration testing; it is not accessible from cloud chats. Cloud tasks must use their own verified development/test database or report missing setup. Existing .env files remain untouched. The provided domain reference is copied verbatim to domain-brief.md for cloud access.

## Binding model correction (user, 2026-10-25)

User clarified: "use gpt 6.1 sol medium as the planner, then once implementation plan is done use luna 6 high to implement which is then reviewed by 6.1 medium".

This supersedes every earlier routing assumption. GPT-6.1 Sol medium authors the PRD, technical specification and implementation plan. Independent planning reviewers also use GPT-6.1 Sol medium. GPT-6 Luna high is reserved for implementation after the reviewed plan and root GO. GPT-6.1 Sol medium independently reviews the implementation. Luna planning agents must be stopped; existing drafts may inform Sol's work but cannot be relabeled as Sol-authored. All ten durable cloud coordinators were sent this correction with their model explicitly set to gpt-6.1-sol and thinking medium.

## Cloud chat cleanup (2026-10-25)

User asked to check every cloud chat and remove stale entries. Root inspected live worker handles and all ten remain active in Sol medium planning, with no implementation started. Archived ten prompt-only ChatGPT "New chat" duplicates after confirming their corresponding durable workers remained active. Archived three completed idle cloud setup chats (nextgentool, fastlane-proj, webapptemplate) after inspecting terminal successful reports. Renamed the ten retained durable workers to Slowlane domain titles. Local superseded domain chats remain archived. Root coordination IDs in .slowlane/cloud-resolved.json are the authoritative active workers; .slowlane/cloud-threads.json records historical creation placeholders.

## Autonomous implementation authorization (user, 2026-10-25)

User instructed continued management of all ten cloud chats, automatic progression after reviewed plans into Luna 6 high implementation and Sol 6.1 medium review, and stopping only after every domain is implemented and tested. Root sent conditional implementation GO to all ten. Identity implements foundation first and publishes concrete contracts early. Other reviewed domains may concurrently build their private domain logic, schemas, adapters and tests against explicit ports, then align to Identity contracts. Shared auth must not be duplicated. Shared frontend edits still require root allocation. This supersedes the earlier blanket stop after PLAN READY and serialization of all domain-private code.

Root technical defaults: keep workspace membership local with Clerk as identity provider; permissions and consistent envelopes owned by Identity. Use PostgreSQL-backed durable outboxes/job leases and an authenticated internal runner callable by a scheduler/CLI; no in-process-only delivery guarantee. Billing reservations precede generation dispatch, capture only verified billable delivery, release definite failures, and reconcile unknown outcomes using stable idempotency keys. Missing live credentials do not block building configurable real provider adapters and testing deterministic provider contracts; they do block claims of verified live integration. Root will handle local integrated database tests on slowlane_backend_20261025. Root may install cloud-local PostgreSQL tooling, and domain chats are authorized to do the same in their isolated environments. No production state changes or live paid effects.

## Root contract decisions after independent program review

- Billing owns a distinct purchase-payment service for provisioning: stable operation UUID and workspace/order/amount/currency binding, checkout, lookup, cancel/refund, normalized versioned evidence. Purchases never debit generation credits. Billing/Provisioning must align the exported TypeScript contract before integration.
- Concrete payment alignment after source inspection: Provisioning's reviewed flow reserves authorization and captures only after verified supplier delivery. Billing must expose authoritative authorized amount/expiry and an idempotent verified-capture operation in addition to checkout/lookup/cancel/refund. Pending checkout is never authorization. Implement manual authorization/capture with actual provider evidence, no automatic capture before delivery. Stripe documents Checkout payment_intent_data[capture_method]=manual, requires_capture state, amount_capturable, charge capture_before expiry, PaymentIntent capture and cancellation: https://docs.stripe.com/payments/place-a-hold-on-a-payment-method . Missing credentials block live proof only. Use Identity's existing purpose-scoped ServiceCapability and persisted workspace/initiator reauthorization, not fabricated string service identity. This is a technical contract reconciliation, preserving the reviewed delivery-before-capture semantics.
- Provisioning owns the concrete server-only persisted supplier-delivery proof verifier for Billing capture. Read/lock actual authenticated processed supplier evidence and delivered order/operation using the same AppTx; verify immutable payment/order/workspace/initiator/amount/currency/evidence revision binding and current proof state. Billing must expose actual typed AppTx to the verifier rather than an opaque custom transaction without query access, then bind it in production composition. No supplier network inside transaction or trust in caller evidence strings. Unknown supplier protocol limits live proof but does not excuse missing persisted verifier. New capture retries require current valid proof; exact already-paid effect may reconcile terminal evidence after later revocation without issuing another charge.
- Creative owns generation jobs and dispatch. Billing only grants durable reservations and settles verified outcomes; it must not independently dispatch the same creative job.
- Performance owns normalized observation/coverage ingestion and metric provider adapters. Publishing/Advertising own authorized connection/placement lookup and secret-access capability. Upstream domains do not have to build a duplicate metrics engine.
- Publishing owns concrete reusable server-only durable credential vault and consumer adapter for Advertising. Bind authenticated encryption to workspace/provider/purpose, validate versioned keyring/key IDs, fail closed missing/invalid config, support key rotation, retain opaque DB references and forbid plaintext browser/audit/log/error exposure. Persist/load through supplied AppTx under authorized connection/service context; test tamper/foreign workspace/expired/revoked/missing key. Root relays actual export once published; no domain may wait for a nonexistent Identity vault export or count unavailable-only provider composition as done.
- Performance owns attribution consent state and a monotonic consent generation under Identity membership/role authorization fences. Technical retention defaults: touchpoints 8 days, conversion tokens 30 days, metric aggregates 374 days; optimization decision evidence 374 days, subject to deletion when relevant workspace data is erased. Attribution collection stays unavailable until source authority is configured.
- Planning exposes an internal transactional acceptRecommendation(tx, context, command) with current authorization, unique workspace/request key, durable draft and replay-safe acknowledgement. Use shared database transaction/fence in the modular monolith rather than simulated distributed delivery.
- Workers use PostgreSQL durable jobs/outboxes, atomic claim with lease/fencing, bounded batches, an authenticated internal route plus server-only runner/CLI interface callable by external scheduling. Identity provides shared trusted service context; each domain owns its own job handlers. No unauthenticated worker endpoints.
- Configurable real provider adapters plus deterministic transport/contract tests are required for implemented provider scope. Missing credentials block live verification, not code implementation. An unavailable-only adapter is insufficient where a concrete provider protocol can be implemented. Supplier identity/protocol for warmed accounts is unspecified: implement all order/inventory/payment/handoff logic and an explicit integration contract; record the unresolved supplier configuration without inventing delivered accounts.
- Revoked initiator reconciliation: current membership/role is mandatory for new commands and dispatch. Already-submitted external operations must still settle/release existing reservations and record terminal evidence after revocation. Use a narrow domain-owned terminal helper requiring genuine purpose-scoped ServiceCapability, persisted immutable operation/workspace/provider binding, exact live lease/fence and verified provider evidence in the supplied transaction. It cannot create commands, spend, redispatch, attach assets for a revoked caller, or expose evidence. No fabricated Actor/string authorization/generic skip-membership wrapper. Creative/Billing align settlement context and test new-dispatch denial plus exactly-once existing-outcome reconciliation, rejecting foreign/forged/stale requests.

UI ownership is assigned in ui-ownership.md and has been sent to all cloud chats. These technical defaults unblock work and do not authorize production side effects.

## Scope and verification checkpoint

Paid Advertising must implement and test an explicit owner-authorized launch/activation lifecycle as well as paused creation. Provider transport tests must exercise activation without making live spend requests. A paused-only implementation is an intermediate milestone, not domain completion. Cloud workers were asked to publish stable draft implementation checkpoints for integration inspection while preserving independent final review gates. Root verified and merged Identity's approved planning/contracts at 6615b8b; compact shared contract corrected and confirmed at 3e85f33. Local superseded PRD drafts are preserved in .slowlane/local-draft-backup to prevent collision with cloud-authoritative artifacts.

## Concrete composition obligations from draft source review

Fresh Sol6.1 medium review of Creative30e45fe found unbound transaction/media/storage interfaces. Creative must use supplied Identity AppTx with parameterized Drizzle execution, not a separate raw postgres client. Billing owns concurrency-safe bytequota reservations/commit/release/lookup, independent from generation credits, with workspace/upload ownership and transaction-aware internal exports. Creative owns actual configurable private storage, bounded media probe, immutable writes, output materialization, reachable media routes/composition and durable finalize/cleanup reconciliation. Missing generation credentials must not disable persistent library/media CRUD. External provider/storage work happens outside held database locks, with durable intents and narrow completion reconciliation. Root relayed these obligations and exact mismatched signatures to both coordinators.

## Brand/Creative media limits and audio decision

Actual UI includes pronunciation audio references and promises demo MP4/MOV up to100MB/30s. Creative must support private decoded/probed audio uploads in pronunciation_audio context (technical defaults10MiB/60s with supported formats explicit), exposed as versioned ready media for Brand association/confirmation. Demo_video context uses100MiB and maximum30seconds; generic library video bounds remain separate. The former image/video-only and50MiB/600s generic limits do not satisfy these existing UI actions. Both domain coordinators were given this integration decision and test obligations. Brand's final migration authority belongs at apps/web/drizzle/0003_brand.sql with tests reading the actual canonical file; root owns ordered journal/snapshot integration.

## Implementation-plan gate audit correction

A source-artifact audit found8 domains with persisted explicit plan-review closure, but Performance and Provisioning had PRD/spec reviews without a separately established implementation-plan review. Root corrected its earlier broad completion statement to the user and dispatched a fresh independent GPT-6.1 Sol medium reviewer. This review occurred after their implementation began; no earlier PASS is claimed. Both require narrow amendments to current root ownership and real supplied-AppTx/lazy-composition/native verification obligations. Root sent exact findings and pinned hashes to the two Sol medium coordinators, temporarily holding new feature work while allowing read-only inspection/tests. The same independent reviewer will verify amended plans before Luna feature work resumes. Existing code is preserved and still requires full independent code review and testing.

## 2026-10-26 technical coordination decisions

Interactive Publishing OAuth capacity completion uses a distinct genuinely current-owner supplied-AppTx boundary, with persisted immutable operation/connection/reservation/provider outcome and version CAS plus atomic capacity/audit/outbox. It must not invent worker leases or capabilities. Actual service terminal reconciliation retains stronger genuinepurposecapability/livelease/fence/providerevidence requirements. Root relayed this technical contract to Billing and Publishing before their quota interruption.

Ninecloudchats ended on usage-limiterrors; Brand completed its reviewed checkpoint withremainingintegrationgates. Root's firstresume request didnotreturn andwasbounded/cancelled; no successfulcloudresume isclaimed. Userexplicitlyrequestedcontinue. Rootcontinues localverification and narrow Luna6high correctivefixtures/schemawork in aseparateMichaelF/slowlane-test-corrections checkout, independentlySol6.1mediumreviewedbeforeintegration. These do notreplace orarchiveactualdomainchats; exactper-domaincommitswill beavailable forcoordinatedadoption. Cloud-ownedbusinesslogicnotrewrittenwithoutnewscope.

Metadata inventory correction: brand_media_links already exists inBrand media-schema.ts; onlycreative_job_events lacksatypeddeclaration. Aggregateappschemaexports10tables,whileallmodulefilesdeclare157andcanonicalSQLcreates158. Intelligence declaresintelligence_receipt_state_ck twiceinthesametable, blockingactualDrizzle-kitgeneration. LocalLunafixesduplicateandmissingCreative declaration; rootmetadataownerwillunionexplicitfiles anduseactualgeneratoroutputs,neverfake snapshots.

## Migration reservation and callback proof (2026-10-26)

Root reserves **0012_publishing_capacity_evidence.sql** exclusively to Publishing. Canonical0000–0011 remain immutable in this round. The new migration may add the minimal persisted OAuth operation/reservation/result/version fields and tenant-bound references required by the real owner-flow Billing capacity contract. Legacy rows lacking proof remain unavailable for confirmation until genuinely reconciled; no fabricated provider evidence or silent backfill. Producer callback verification must load the actual persisted successful exchange/account result. A locally generated evidence-row UUID may identify an immutable server-recorded result; it must never be presented as a vendor payment receipt or invented provider request identifier. Actual provider request IDs, when present, are separately retained as correlation references. Provider secrets stay encrypted and outside audit/HTTP payloads.

Billing composition c8ed3b5 passed independent Sol source review and native ledger2/2 plus timestamps3/3. It is a reviewed producer contract, not proof that all consuming domains are bound. Publishing callback e9adc0704508e8c0a3208fd0f2bb3f058964b327 passed independent framework/security review; all147AppRouterpaths sort successfully. The initial reported longer hash was a typo; use the resolved Git object above.

## Reservation correction and recovery gate (26 October 2026)

This entry supersedes the earlier Publishing0012 reservation. Billing exclusively owns `0012_billing_resource_allocation_workspace_id_unique.sql`, adding the non-deferrable `(workspace_id TEXT,id UUID)` uniqueness target. Publishing exclusively owns `0013_publishing_capacity_evidence.sql`, with a generated canonical workspace text key and tenant-composite allocation reference. Canonical0000–0011 stay unchanged. Billing0012 is source-reviewed (SHA-256643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de), not executed. Publishing0013 is an unreviewed/unapplied draft (SHA-256c1e83309e810433f0c3b1cc469b9a33f75dac07302013d40c2ef785c91dfa9a4). Pure owner OAuth transitions may have no future effect: require actual audit receipt, but never invent an outbox row. Real queued follow-up effects still need durable outbox work.

All ten original cloud recovery handoffs are remotely verified and independently audited. Preserve all chats, branches, worktrees and tagged draft objects. Do not integrate new unreviewed heads. See `docs/slowlane/recovery/2026-10-26-verified.md` and the machine-readable manifest for exact source/review/test distinctions. No domain completion or new live-provider proof is claimed.

## Authorized unconfigured Billing summary (26 October 2026)

Main's instrumented real-browser run confirmed that two summary 503s came from an authorized owner's unlinked second workspace. The explicit-link policy remains locked: no automatic attachment to an existing account and no additional spending authority. Sol 6.1 medium planning and independent plan review approved a dedicated same-transaction summary read that returns a typed unconfigured availability state, null finances, and unavailable capabilities for the two ordinary no-active-link cases. Genuine reconciliation, inactive-account, audit, and operational errors retain the existing error behavior; CONFIGURATION_UNAVAILABLE remains HTTP 503. Strict non-summary reads, mutations and consumers retain their current scope restrictions.

This is an additive summary classification, not a remapping of operational errors. Existing-content reads and unavailable configuration are supported by the Billing PRD; the tech-spec error map is unchanged. Root selected the narrow dedicated summary seam and private typed no-link classification over widening the shared resolver. No product funding/linking policy changes are authorized.

Luna 6 high owns the approved Billing-only implementation in `/tmp/slowlane-billing-summary-20261026`, branch `MichaelF/slowlane-billing-summary-20261026`, based on `a5c241ce`. Root created a fresh isolated local database `slowlane_test_summary_20261026` after verifying it did not exist. Native tests must call the actual route/default factory, mock only external Clerk sessions, retain current membership/row locking and real audits, and prove zero additional links or financial disclosure. Plan-review amendments require first-owner cross-workspace concurrency, genuine authorization races, strict mutation guards, audit rollback, and preservation of real errors. Fresh independent implementation review and unchanged full browser checks remain gates. No source is accepted yet.

## Autonomous backend completion authorized (5 November 2026)

The user directs autonomous completion of the entire approved backend plan, reconciliation against actual source/migrations/callers/tests/open PRs into one finite backlog, independent verification and exact-current-commit CI before merging PR76 and every subsequent verified increment. Continue after each merge until all in-scope acceptance criteria pass; first exhaust independent work before reporting genuine external blockers. Preserve user changes and expose skipped/mock/external verification limits. This supersedes historical planning-only freezes, owner-merge stops and increment-only handoffs, without expanding product scope or authorizing production/live paid actions. Durable authority, backlog and resume checkpoint: backend-completion-20261104/.
