# Approved backend authority reconciliation

> Superseding user decision, 5 November 2026: **Keep the later MVP deferrals.** Current finite backlog is `backlog.json` (112 included MVP obligations); `mvp-scope-reconciliation.md` explains the mapping. Commercial payments, supplier purchasing and advanced Identity remain deferred. The earlier 134-criterion full-plan inventory is preserved in `full-plan-backlog-historical.json` and is not the completion denominator. The historical reconciliation below failed to account for the October29 scope decision; do not treat its broad scope statements as current authorization.

Pinned source: `40bf2b62`, read 2026-11-04. The shared checkout advanced to `8bbdce5a` during inspection; `git diff 40bf2b62 HEAD -- docs/slowlane` was empty. No source edits, tests, external writes, installation or DB access. Only this scratch artifact is owned by this mapper.

## Authority and conflict resolution

1. Current user authorization, as relayed by root, authorizes completion of the entire approved backend plan and verified PR merging. It supersedes historic planning-only stops and transfer/executor freezes; it does not authorize fabricated provider evidence, production DB changes or live paid actions.
2. Binding product/architecture decisions are `docs/slowlane/program.md:8` (existing UI, Clerk, Next/Neon/Drizzle), `:12` (modular monolith, tenancy, truthful providers, no live effects), `:79` (private-domain parallel implementation), `:81` (durable jobs, reservations), `:85` through `:95` (cross-domain contract decisions), `:101` (explicit ad activation), `:105` (media/quota composition), `:109` (pronunciation/demo limits), `:117` (owner OAuth), `:131` (corrected historical migration reservation), `:137` (unconfigured Billing summary). Later appended decisions beat older contradictory body text; current reservations must be re-inventoried, not reused from October IDs.
3. Later `docs/slowlane/feature-planning/<domain>/` packages are reviewed completion specifications reconciled against the original `domains/<domain>/` PRD/spec/plans and recovery candidates. All ten final PRD/spec/plan hashes were recomputed and found in their review evidence. Draft/pending headers are preserved reviewed bytes, not evidence of still-open gates. Exact final ledgers/reports beat stale headers and superseded review rounds. The packages approve design, never existing implementation or production/live acceptance.
4. Original `domains/*` files remain supporting detailed contracts, amendments and implementation provenance. Shared target `shared-contracts.md:3` explicitly points to `domains/identity/contracts.md` and is not runtime implementation proof. The domain brief gives ownership, not additional independently approved greenfield scope. Do not blanket merge old recovery source because a plan references it.
5. `handoff.md:121` transfer freeze is the latest October execution pointer, not a new scope specification; current user authorization replaces that stop. Older handoff test counts and 'none complete' statements describe their pins. Current status belongs to implementation mappers and new evidence.

## Routing and ownership

`program.md:69`/`:71` binds PRD/spec/plan authors and independent planning/code reviewers to GPT-6.1 Sol medium, implementers to GPT-6 Luna high; `:41` specifies independent review, fixes, tests/UI integration and evidence. Later planning packages explicitly avoid claiming unobservable historical routing. Do not relabel unknown author/reviewer models. Later execution may require root to establish current routing (e.g. `feature-planning/publishing/implementation-plan.md:8`). User current routing instructions, if any, take precedence. All new branches use MichaelF/.

`ui-ownership.md:7,11,15,19,23,27,31,35,39,43` allocates identity shell/settings; Brand profile/rules/products; Intelligence competitors/Radar; Planning Home/Relay/Strategy; Creative Studio/library/media; Publishing Calendar/social integrations; Advertising paid-account region; Performance Analytics/Home summary component; Billing billing/referrals/sidebar; Provisioning Warmed. Root must grant current shared-file leases, preserve visual design, and serialize migration metadata. No whole Settings replacement.

## Dependency graph

Foundation Identity (membership/role/AppTx/audit/service capability/client fencing) -> all domains. Billing + Brand are next reusable producer contracts. Brand -> Planning/Creative; Intelligence -> Planning stable audiences/evidence; Planning -> Creative immutable approved brief; Creative -> Publishing/Advertising exact ready immutable revisions and retention; Publishing vault/connections -> Advertising; Publishing/Advertising authorized lookup -> Performance; Performance recommendation -> Planning transactional intake. Billing -> Creative/Intelligence/Planning reservations; Billing -> Publishing capacity; Billing <-> Provisioning atomic order/payment/proof/refund invalidation; Provisioning -> Publishing durable generation-bound handoff. Performance privacy authority -> attribution collection. Cycles are contract admission seams, not permission to fabricate ports or wait forever: build private logic in parallel, admit actual producer exports before integration. Original broad order at `program.md:33` is refined by `:79` and `:85-95`.

## Ten-domain map and finite workflow units

The units below are the already-reviewed plan's own vertical slices, not invented new work. Root should classify each as satisfied / remaining / blocked against current implementation and combine overlapping contract/gate units. Requirement IDs include every clause, not merely endpoint existence. All paths below are relative to the pinned checkout.

### identity

Scope: authenticated identity, account/security, paginated workspaces/selection, roles/invitations/delivery, preferences/activity, tenant-safe UI. Acceptance: R1–R13, `docs/slowlane/feature-planning/identity/prd.md:13`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/identity/reviews/plan-round-2.md:3`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/identity/implementation-plan.md:22` — Slice 0 — Pin and reconcile the existing implementation
- `docs/slowlane/feature-planning/identity/implementation-plan.md:33` — Slice 1 — Authenticated account and secure API foundation
- `docs/slowlane/feature-planning/identity/implementation-plan.md:47` — Slice 2 — Account UI and actor-safe workspace bootstrap
- `docs/slowlane/feature-planning/identity/implementation-plan.md:55` — Slice 3 — Persistent workspace and member administration
- `docs/slowlane/feature-planning/identity/implementation-plan.md:63` — Slice 4 — Invitation consent from owner list to accepted membership
- `docs/slowlane/feature-planning/identity/implementation-plan.md:71` — Slice 5 — Durable invitation delivery and truthful recovery
- `docs/slowlane/feature-planning/identity/implementation-plan.md:79` — Slice 6 — Preferences and real identity activity
- `docs/slowlane/feature-planning/identity/implementation-plan.md:87` — Slice 7 — Integrated contracts, migration parity and acceptance evidence

### brand

Scope: profile/rules/offers/pronunciation, products/photos, media references, website suggestions, consistent context. Acceptance: K criteria, `docs/slowlane/feature-planning/brand/prd.md:21`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/brand/reviews/plan-round-2.md:3`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:26` — S0 — Reconcile source, dependencies and schema
- `docs/slowlane/feature-planning/brand/implementation-plan.md:34` — S1 — Persistent profile, tone, offer and pronunciation approval
- `docs/slowlane/feature-planning/brand/implementation-plan.md:46` — S2 — Product/service knowledge with atomic photos
- `docs/slowlane/feature-planning/brand/implementation-plan.md:54` — S3 — General media and competitor surfaces through their owners
- `docs/slowlane/feature-planning/brand/implementation-plan.md:64` — S4 — Durable website job recovery and bounded admission
- `docs/slowlane/feature-planning/brand/implementation-plan.md:76` — S5 — Safe extraction and operational scheduler health
- `docs/slowlane/feature-planning/brand/implementation-plan.md:86` — S6 — Consistent context and cross-workstream contracts
- `docs/slowlane/feature-planning/brand/implementation-plan.md:96` — S6a — Content-free outcomes and operational visibility
- `docs/slowlane/feature-planning/brand/implementation-plan.md:108` — S7 — Integrated acceptance, review and future release decision

### intelligence

Scope: competitors, stable audiences, reviews/cited insights/trends, retention/erasure, bounded real discovery/research. Acceptance: acceptance table, `docs/slowlane/feature-planning/intelligence/prd.md:28`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/intelligence/reviews/plan-round-2.md:3`. PRD/spec/plan bytes match hashes in package review records.


- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:30` — Slice 0 — Reconcile recovery and establish safe integration baseline
- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:42` — Slice 1 — Persistent competitor journeys with honest Radar baseline
- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:54` — Slice 2 — Ordered audience segments and Planning stable-ID handoff
- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:64` — Slice 3 — Reviews, source evidence, cited insights and Trends in Radar
- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:76` — Slice 4 — Erasure, retention, opportunity links and safe cross-domain use
- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:90` — Slice 5 — Versioned discovery APIs and real bounded transports
- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:102` — Slice 6 — Durable one-call research, Billing unknown states and revoked-terminal recovery
- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:122` — Slice 7 — Integrated acceptance and staged release readiness report

### planning

Scope: campaign objectives/audience/angles/approved briefs, persistent Relay, suggestions/proposals, pace/policy/calendar integration. Acceptance: normative + retained acceptance, `docs/slowlane/feature-planning/planning/PRD.md:11; PRD.md:71`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/planning/reviews/plan-round-2.md:3`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/planning/implementation-plan.md:23` — Slice 0 — reconcile published sources and establish a candidate
- `docs/slowlane/feature-planning/planning/implementation-plan.md:31` — Slice 1 — safe manual objective/campaign journey and schema foundation
- `docs/slowlane/feature-planning/planning/implementation-plan.md:41` — Slice 2 — audience/angle readiness and immutable human-approved brief
- `docs/slowlane/feature-planning/planning/implementation-plan.md:51` — Slice 3 — persistent conversations and request admission without provider effects
- `docs/slowlane/feature-planning/planning/implementation-plan.md:59` — Slice 4 — fenced Relay execution, recovery and real Billing composition
- `docs/slowlane/feature-planning/planning/implementation-plan.md:71` — Slice 5 — suggestions, proposals and existing recommendation intake
- `docs/slowlane/feature-planning/planning/implementation-plan.md:79` — Slice 6 — preference/policy persistence and authoritative calendar integration
- `docs/slowlane/feature-planning/planning/implementation-plan.md:87` — Slice 7 — integration, migration rehearsal and release evidence

### creative

Scope: catalog drafts, private uploads/library/sets, quotes/generation/cancel/recovery, all named formats, revisions/captions, four-stage personas, provenance/retention. Acceptance: requirements + release acceptance, `docs/slowlane/feature-planning/creative/prd.md:30; prd.md:61`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/creative/reviews/ledger.md:26`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:29` — S0 — Intake and preserve recovered work
- `docs/slowlane/feature-planning/creative/implementation-plan.md:37` — S0A — Admit the schema before any persisted new draft path
- `docs/slowlane/feature-planning/creative/implementation-plan.md:45` — S1 — Typed catalog and honest persisted drafts
- `docs/slowlane/feature-planning/creative/implementation-plan.md:53` — S2 — Private media upload-to-Library
- `docs/slowlane/feature-planning/creative/implementation-plan.md:65` — S3 — Sets, private Library and retention-safe archive
- `docs/slowlane/feature-planning/creative/implementation-plan.md:73` — S4 — Quote, explicit approval and one durable paid job
- `docs/slowlane/feature-planning/creative/implementation-plan.md:81` — S5 — Fenced provider execution, materialization, settlement and cancellation
- `docs/slowlane/feature-planning/creative/implementation-plan.md:89` — S6 — Every named format and applicable controls
- `docs/slowlane/feature-planning/creative/implementation-plan.md:97` — S7 — Revisions, captions, feedback and immutable defaults
- `docs/slowlane/feature-planning/creative/implementation-plan.md:105` — S8 — Persona four-stage workflow and private training artifacts
- `docs/slowlane/feature-planning/creative/implementation-plan.md:113` — S9 — Downstream exact revisions, provenance and retention contracts
- `docs/slowlane/feature-planning/creative/implementation-plan.md:123` — S10 — Whole-path integration, evidence and controlled rollout design

### publishing

Scope: accounts/OAuth/vault, immutable placement reviews, calendar/scheduling, owner automation/disclosures, durable dispatch, consumer recovery. Acceptance: P1–P8, `docs/slowlane/feature-planning/publishing/prd.md:11`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/publishing/reviews/plan-round-1.md:3`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/publishing/implementation-plan.md:16` — 1. Honest connected-account read and draft persistence (P1,P2,P7,P8)
- `docs/slowlane/feature-planning/publishing/implementation-plan.md:24` — 2. OAuth, capacity evidence and credential lifecycle (P1,P7)
- `docs/slowlane/feature-planning/publishing/implementation-plan.md:33` — 3. Reviewed immutable placement and temporary-retention lifecycle (P2,P3,P4,P7)
- `docs/slowlane/feature-planning/publishing/implementation-plan.md:43` — 4. Dated calendar, safe reschedule/cancel and Studio scheduling (P2,P3,P4,P8)
- `docs/slowlane/feature-planning/publishing/implementation-plan.md:52` — 5. Owner automation/disclosures and canonical Planning bridge (P6,P7,P8)
- `docs/slowlane/feature-planning/publishing/implementation-plan.md:60` — 6. Bounded durable dispatch and provider evidence (P4,P5,P6,P7)
- `docs/slowlane/feature-planning/publishing/implementation-plan.md:69` — 7. Consumers, observability, recovery and release readiness (P1–P8)

### advertising

Scope: paid hierarchy drafts, account OAuth, paused create, separate activation, stop/cancel precedence and reconciliation. Acceptance: R1–R10, `docs/slowlane/feature-planning/advertising/PRD.md:8`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/advertising/review-evidence.md:13`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/advertising/implementation-plan.md:9` — 0 Source/contracts reconciliation
- `docs/slowlane/feature-planning/advertising/implementation-plan.md:10` — 1 Additive state/storage safety
- `docs/slowlane/feature-planning/advertising/implementation-plan.md:11` — 2 Persistent draft journey
- `docs/slowlane/feature-planning/advertising/implementation-plan.md:12` — 3 Verified account lifecycle
- `docs/slowlane/feature-planning/advertising/implementation-plan.md:13` — 4 Paused-create durable operation
- `docs/slowlane/feature-planning/advertising/implementation-plan.md:14` — 5 Stop/cancel safety vertical slice
- `docs/slowlane/feature-planning/advertising/implementation-plan.md:15` — 6 Separate activation with stop prerequisite
- `docs/slowlane/feature-planning/advertising/implementation-plan.md:16` — 7 Integrated reachable journey/observability

### performance

Scope: truthful Analytics, verified metric sources/sync, consent/retention, authenticated attribution, comparable learning/recommendations. Acceptance: P1–P14 + retained metric/time policy, `docs/slowlane/feature-planning/performance/prd.md:5; prd.md:29; prd.md:52`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/performance/reviews/plan-round2.md:3`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/performance/implementation-plan.md:30` — 0. Admit and reconcile existing source
- `docs/slowlane/feature-planning/performance/implementation-plan.md:36` — 1. Truthful read-only Analytics shell and workspace boundaries (P1,P2,P3,P10,P13)
- `docs/slowlane/feature-planning/performance/implementation-plan.md:42` — 2. Verified source setup and immutable configuration (P11,P13; foundation for P4)
- `docs/slowlane/feature-planning/performance/implementation-plan.md:50` — 3. Durable real protocol sync with evidence coverage (P2,P3,P4,P11)
- `docs/slowlane/feature-planning/performance/implementation-plan.md:58` — 4. Privacy authority and consent/retention foundation (P9,P12)
- `docs/slowlane/feature-planning/performance/implementation-plan.md:66` — 5. Authenticated conversion and touchpoint ingestion with attribution (P5,P6,P9,P12)
- `docs/slowlane/feature-planning/performance/implementation-plan.md:74` — 6. Comparable learning and durable draft recommendation (P7,P8,P14)
- `docs/slowlane/feature-planning/performance/implementation-plan.md:82` — 7. Integrated UI and release evidence package (all P1–P14)

### billing

Scope: truthful plans/credits, ledger/multimeters/storage, subscriptions/invoices/funding, purchase recovery, referrals, durable financial recovery. Acceptance: B1–B13, `docs/slowlane/feature-planning/billing/prd.md:11`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/billing/reviews/exact-version-attestation.md:7`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/billing/implementation-plan.md:13` — 0 — Reconcile and freeze contracts (all criteria)
- `docs/slowlane/feature-planning/billing/implementation-plan.md:17` — 1 — Safe persistence and truthful read path (B1,B2,B7,B10,B12,B13)
- `docs/slowlane/feature-planning/billing/implementation-plan.md:21` — 2 — Financial and multi-meter atomicity (B2,B3,B4,B6,B10,B13)
- `docs/slowlane/feature-planning/billing/implementation-plan.md:25` — 3 — Storage and funding continuity (B5,B8,B13)
- `docs/slowlane/feature-planning/billing/implementation-plan.md:29` — 4 — Subscriptions and customer financial self-service (B1,B6,B7,B12,B13)
- `docs/slowlane/feature-planning/billing/implementation-plan.md:33` — 5 — Purchase recovery and consumer admission (B11,B13)
- `docs/slowlane/feature-planning/billing/implementation-plan.md:37` — 6 — Personal referral rewards (B9,B12,B13)
- `docs/slowlane/feature-planning/billing/implementation-plan.md:41` — 7 — Durable recovery and complete experience (B3–B13)

### provisioning

Scope: factual offers/history, one-account atomic order/payment, supplier delivery/capture/cancellation, assignment/refund revocation, secure durable Publishing handoff. Acceptance: A1–A14, `docs/slowlane/feature-planning/provisioning/prd.md:15`. Final independent plan/consistency closure: `docs/slowlane/feature-planning/provisioning/reviews/plan-round-1.md:3`. PRD/spec/plan bytes match hashes in package review records.

- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:20` — 0. Reconcile and admit the existing candidate
- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:23` — 1. Durable, tenant-safe history and factual catalogue
- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:30` — 2. Atomic one-account order to Billing checkout intent
- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:37` — 3. Authorized supplier lifecycle, capture and safe cancellation/recovery
- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:46` — 4. Captured assignment and atomic refund eligibility revocation
- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:53` — 5. Durable handoff and secure Publishing boundary
- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:60` — 6. Complete UI, backfill and integrated verification

Total: **83 existing plan slices**, including source admission and final integration/evidence slices. This is a finite reconciliation inventory, not 83 necessarily-new PRs. The implementation audits determine which already pass.

## Exclusions and evidence-backed owner dependencies

- Brand Kit and LinkedIn Outbound are explicitly separate workstreams (Identity PRD:9; Brand PRD:9; Provisioning PRD:8; all later coverage ledgers). Original `/Users/mf/dev/fastlane-proj` has only three untracked Slowlane docs, the creative `linkedin-outbound-generator-{prd,tech-spec,implementation-plan}.md`. Inspected headers: PRD revised after review; tech spec draft for review; plan execution-ready subject to gates. No standalone final technical/plan review evidence was established. Do not quietly add these untracked docs to the approved ten-domain completion backlog or claim them approved. No unrelated files changed.
- Missing provider credentials do not block real configurable adapter code and deterministic transport tests (`program.md:94`). Live proof remains distinct. No live purchases/publication/ad spending during verification (`:12`). Production migration/deployment is outside development approval (`:47`).
- Real owner-only remaining decisions are recorded, not invented: Billing commercial catalog/prices/tax/cadence/topups, plan-change/refund policy, meter matrices, referral rate/window/provider (`feature-planning/billing/prd.md:41`); supplier identity/protocol/auth/idempotency/transfer/secure delivery/currency/freshness (`feature-planning/provisioning/prd.md:41`); privacy/retention/source rights where applicable (Performance PRD:5 onward and implementation-plan:58; Intelligence README remaining dependencies); identity deletion/activity-retention/business notification consumers are explicitly deferred (`identity/prd.md:9,35,53`). Implement truthful unavailable and deterministic contracts while pending, do not invent business policy or stop unrelated work.
- Do not broaden the plan into account/workspace deletion, automated synthetic Intelligence, outbound sends, live supplier procurement, payout execution, rich Brand Kit, new authentication provider, or global owner-only business operations. Existing named deferrals remain exclusions unless current user explicitly changes scope.
- Historical 'approval required' and planning-only boundaries are not fresh permission requests under current autonomous instruction. Only genuinely missing product policy/external authority blocks the dependent enablement; first verify whether current source/config/docs already resolve it.

## Required closeout evidence

Per program.md:41–43, a domain is not complete at CRUD. For each acceptance ID record current source pin, reachable UI action, tenant/role/isolation/error behavior, persistence, deterministic real-provider protocol coverage, native PostgreSQL concurrency/serialization where required, current independent code/conformance review, meaningful route/browser evidence, and explicit live/configuration blockers. Reconcile actual installed schema plus reservations before any forward migration. Preserve unknown external outcomes and exact original idempotency/financial evidence. Whole-program gates and completed merges must be demonstrated, not inherited from October reports.
