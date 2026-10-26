# Intelligence source and feature coverage

Planning assignment, 26 October 2026 (Australia/Sydney). Author: /root. No implementation authority. All checkboxes describe inventory coverage, not working-feature acceptance.

## Source pins and access

Repository https://github.com/f1shyfang/fastlane-proj was cloned from published source. Default branch `MichaelF/copy-webapp-template` at `eaae7b4b8094db91cfeb40950d5f0081ae82d206` contains only the starter. Published `main` at `61486fb99e470f2a72a39458cdc6be040989d7d4` contains the replica UI and is the base of the new documentation-only branch `MichaelF/intelligence-planning-20261026`. This is not an implementation lane branch.

Evidence branches were fetched and archived read-only outside the checkout:

- Recovery integration `MichaelF/slowlane-recovery-integration`: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390` (R).
- Intelligence `MichaelF/slowlane-intelligence`: `1c5eedbfc4bd168bfda6b36ff95016f73e025d9a` (I), containing runtime candidate `e40543c6afbaea16a631cfb6bae289fcd521f485` and review `cb3d0f70c64ac64817386667d683898c2c1f3086`.
- Planning branch fetched at `fc38df12f8e94416da28f250dd8c30e0ff82cdc0`; recovery evidence already includes its handoff.

References below use M=main pin, R=recovery pin, I=intelligence pin. Resolve as `https://github.com/f1shyfang/fastlane-proj/blob/<full-pin>/<path>`. These immutable sources are authority for observed facts. New design decisions are labelled proposed in the PRD/spec. No inference of deployed production commit is made: no hosting URL or deployment-to-commit proof was supplied.

Read M `apps/web/AGENTS.md`, `apps/web/PRODUCT.md`, package manifests, actual UI source (`components/fastlane/{app,brand,extras,strategy,data,ui}`), routes and existing users module. No root AGENTS.md or PRODUCT.md exists on M. Read R `docs/slowlane/{domain-brief,shared-contracts,program,ui-ownership,handoff}.md`, recovery status/verified/received-intelligence/audit-intelligence-planning-performance, old Intelligence PRD/spec/plan/contracts/evidence and I module, routes, provider adapters, schema and SQL. This is actual UI source inspection, not an authenticated browser execution. No signed-in browser/reference account or deployed instance was available; visual/runtime interaction verification remains a release dependency. No test, migration or provider call was executed in this planning task.

The user’s delegated progress message confirms this existing session is the cloud executor for Intelligence (source thread 01a176c6-6629-7d40-b5c0-9ba3a151e0a5). No replacement Cloud chat is needed or created. Independent reviewer subagents run within this executor. Reviewer launch identity and actual output are recorded in reviews/. Actual backend model/effort is not introspectable. Historical program GO/model statements are evidence only, and grant no implementation authority in this assignment.

## Complete scoped inventory

| Covered | Feature/subfeature | Existing behavior and exact evidence | Required disposition/dependency | PRD |
|---|---|---|---|---|
| [x] | Competitor list/count, create, edit, description, optional site, cancel, remove | M brand.tsx `initialCompetitors`, `Competitors`: four fixtures, localStorage, local notifications; R/I has CompetitorClient and authenticated CRUD | Reuse audited domain code; persistent shared Brand/Radar set, optimistic archive, empty workspace, no fixture import | AC1–3 |
| [x] | Meta page identity, URL normalization and duplicates | I domain/errors.ts; schema.ts and handlers competitorInput support metaPageId | Explicit owner mapping, no inferred website-to-page identity, strict safe link validation and active site uniqueness | AC2,8 |
| [x] | Radar feed, drawer, count, refresh and latest/previous status | M extras.tsx always empty, hardcoded count 4; I RadarClient, radar/capabilities/research-jobs routes | Finish stateful source-linked UI, explicit refresh, unavailable reasons, immutable historical batch membership | AC4,8–10 |
| [x] | Customer reviews/manual evidence, corrections and erasure | No M editor; I evidence handlers/revisions support manual_customer; Tavily customer_sources supplies excerpts, not verified reviews | Add domain-owned Radar research workspace with manual review capture; distinguish review from discovery excerpt, no arbitrary crawling | AC5–7 |
| [x] | Competitor-ad discovery | I providers/meta-ad-library.ts real bounded transport and partial paging indication | Rights/version/country/page mapping and Billing readiness required; no spend/reach invention | AC8–10 |
| [x] | Review source discovery and customer analysis | I research.ts types customer_sources/customer_analysis; Tavily transport, analysisReady false | Keep discovery separate; manual cited customer insights deliver analysis workflow; automated synthesis blocked until protocol selected | AC5–8 |
| [x] | Audience segments: ordered draft/add/rename/remove/Done/discard | M strategy.tsx avatars, immediate storage writes and positional IDs; I AudienceClient atomic PUT, versioned IDs | Planning owns Strategy mount/resolver and historical snapshot; Intelligence owns segment contract/client | AC3,11 |
| [x] | Audience opportunities | Domain brief proposed AudienceSegment; no M opportunity engine | Manual accepted cited customer insight can be linked to a segment without overwriting Brand Who buys; no auto-targeting | AC6,11 |
| [x] | Trend source discovery, trend observations and derived trend insights | No M research UI; I trend_sources/trends commands, trend_source evidence and kind=trend insights | Cited manual trend hypothesis, observation window/provenance; no quantitative trend claim from search rank | AC5–8 |
| [x] | Insight draft/edit/accept/archive, citations, stale status | I handlers insightInput/insightPatch and repository | Current revision validation, accept is owner judgement, correction invalidation and redaction; consumer sharing gates | AC6,7,12 |
| [x] | Research capabilities, jobs/status/cancel, dedupe, leases, version/config fences | I application/research*, worker-runtime.ts, internal/worker, cli.ts | Preserve bounded durable design; repair unknown usage and revoked terminal paths | AC8–10 |
| [x] | Billing reservation/metering/evidence/reconciliation | I research-billing-evidence.ts and recovery review INT-BIND-02/03; Tavily include_usage draft | Same AppTx producer binding, unknown never capture/release, no creative-credit price assumption | AC9,10 |
| [x] | Privacy: correction/redaction, all revisions/receipts/jobs, no resurrection, consumer acknowledgements | I idempotency/repository/outbox and R contract-requests | Planning consumer absent; copied claims blocked pending real ack contract, retention/backup activation gate | AC7,12 |
| [x] | Auth, roles, tenant relations, errors, workspace switch, caches and audit | R shared-contracts/Identity; I runtime/http/client | Read member/write owner (no fictional editor role), exact Origin checks, transactional membership, no global content store | AC1,3,13 |
| [x] | Migration recovery/native tests and release admission | R received/intelligence, recovery audit; I 0004 SQL duplicate tail | No 0004 edit/application here; root owns fresh/upgrade decision, metadata and additive prefix allocation | AC14,15 |

## Existing unfinished work and admission boundaries

R recovery audit independently confirms I candidate is BLOCKED, not approved for wholesale integration: INT-BIND-01 malformed duplicate SQL tail; 02 rejects valid observations lacking verified usage; 03 current membership blocks settlement after revocation; 04 synthetic reservation strings incompatible with UUID casts; 05 missing test capability environment setup/restore. The child's unpublished correction drafts are not available and must not be represented as implemented. Previously reviewed/native-tested `04c8db7...` is different source; historical tests do not establish a pass for I.

Planning invalidation consumer and Billing non-dispatch proof remain unresolved producer contracts. Meta/Tavily rights/configuration/metering, scheduler, synthesis provider, authenticated browser acceptance, native tests and build are unverified. Recovery canonical 0000–0011 are frozen; 0012 Billing and 0013 Publishing are reserved. Planning may not reserve/rewrite either.

## Ownership checklist

[x] Identity: auth/workspace/shared DB/errors/provider mount; [x] Billing: pricing/entitlements/reservations/settlement; [x] Brand/Brand Kit: brand/product knowledge, Who buys/Proof, no cross-table writes; [x] Planning: goals/angles/campaigns/Relay and Strategy mount, snapshot/invalidation consumer; [x] Creative: content/personas/media; [x] Publishing: social accounts/calendar/distribution; [x] Advertising: paid execution; [x] Performance: metrics/attribution/optimisation; [x] Provisioning: account orders. LinkedIn Outbound Generator owns prospecting/outbound drafts and delivery; none belongs here. Intelligence provides evidence and segments only. Shared UI edits are limited to Competitors and Radar; new domain-owned research panels live under modules/intelligence and are mounted inside Radar. Planning integration is a producer/consumer dependency, not permission to edit Strategy in this lane.

## Supplemental backlog and visual evidence

After PRD round 1, GitHub issue search returned [issue #4](https://github.com/f1shyfang/fastlane-proj/issues/4), “[intelligence] Complete backend integration and acceptance”. Its acceptance remains pending: durable results/isolation/unavailable states, exact-commit independent source review, native transaction/concurrency proof, persistent authenticated UI and final commit/test/provider evidence. It explicitly forbids duplicate implementation; this new docs-only lane does not replace the old implementation branch. AC1–4 and AC8–15 cover every issue criterion. No issue was modified.

Visually inspected M `apps/web/.impeccable/review/strategy-desktop.png`: four audience rows, Brand/Radar navigation and plan-ended state agree with source. This historical screenshot still says Senna; current PRODUCT/source branding is Relay. This is screenshot evidence, not fresh authenticated browser execution.
