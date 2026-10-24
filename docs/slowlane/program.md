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
