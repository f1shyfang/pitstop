# Performance source and coverage inventory

Planning only, 26 October 2026. Author: /root/planning. No runtime, DB, provider or browser execution is claimed. Actual UI was inspected as source plus existing screenshots; interactive UI verification remains future work.

## Immutable sources

- Published default `MichaelF/copy-webapp-template`: eaae7b4b8094db91cfeb40950d5f0081ae82d206. Starter only; no AGENTS.md, PRODUCT.md or Slowlane docs. This cannot serve as evidence of a completed product.
- Published product `main`: 61486fb99e470f2a72a39458cdc6be040989d7d4. New branch `MichaelF/performance-planning-20261026` starts here; no implementation lane reused. apps/web/AGENTS.md and PRODUCT.md read. AGENTS requires installed Next guides before code; no code is written here.
- Published recovery integration: a5c241ceba6356bc995dfdf9f15e3477ca0f8390. Shared/program/domain/recovery evidence copied verbatim under evidence/ with original relative path encoded by `--`. These are constraints, not new GO authority.
- Recovery Performance runtime: da2cc674d84074d06b45b1868d525e94086338d9; handoff c0a1bf75ae103c9563aad62d844e3f02da60925c. Incomplete/unapproved; historical tests are not current passes. Recovery integration's domain contracts/schema/routes were inspected. No inaccessible local work assumed recovered.

## Feature coverage (checked means inventoried, not implemented)

| Covered | Feature/subfeature | Existing evidence and behavior | Remaining requirement/dependency |
|---|---|---|---|
| [x] | Analytics plan gate, views/likes/comments, time series | main extras.tsx /analytics always paywalled, Growth/Pro copy | Billing authoritative entitlement, persisted query and UI |
| [x] | platform/account/format/avatar/campaign filters, unmapped | extras.tsx promises these filters | Publishing/Advertising placement and Creative/Planning immutable metadata; unsupported capability explicit |
| [x] | Home views/posts/spend summary | main app.tsx fixture summary | Owner facts, zero versus unavailable, same measurement definitions |
| [x] | sync, pagination, coverage, revision ordering, cumulative counters | recovery performance provider-adapter.ts, cumulative.ts, repository.ts, worker.ts, sync routes | Real configured sources, page fences, missing baselines and partial/stale results |
| [x] | Signup/purchase conversion ingestion, refunds, revenue | recovery conversions/import, adjustments/import; conversion revisions/heads/adjustments schema | Signed source authority, exact minor-unit currencies, correction/replay |
| [x] | Last-click attribution, history, late clicks | recovery attribution.ts, touchpoints/import, attribution jobs/results/heads | Namespace authority, watermark/gap proof, 7-day window, retention races |
| [x] | Consent enable/disable and erasure | main settings.tsx local attribution; recovery consent route/jobs | Performance owns consent generation; Identity fences/erasure hook; no localStorage import |
| [x] | Website visits | main settings.tsx inert switch and third-party snippet | Explicit unavailable; public tracker out of release, remove copy/install action |
| [x] | Retention and workspace deletion | recovery retention jobs and program defaults | 8d clicks,30d conversion tokens,374d aggregates/decision evidence; erasure invalidation |
| [x] | Learning, winners, evidence, recommendations | recovery learnings, decisions, planning-adapter/outbox | Fresh comparable sufficient evidence, versioned heuristics, Planning durable draft ack |
| [x] | Source config setup/revision/revocation | recovery source-authority amendment and audit | Persist immutable configuration, canonical binding fix, CAS, retirement; 0013 NOT reserved |
| [x] | Tenant access, entitlement, audit, jobs | shared-contracts; recovery identity-runtime/billing-entitlement/jobs | Genuine same-AppTx producer composition, current auth, lease/fence, sanitized observability |
| [x] | Provider capability and protocol | recovery real YouTube Analytics/Meta adapters | YouTube Pacific days; Meta configured version/verified zone; TikTok/Instagram/LinkedIn unsupported unless implemented |

## Ownership boundaries

Ten domains remain Identity, Brand, Intelligence, Planning, Creative, Publishing, Advertising, Performance, Billing, Provisioning. Performance owns metrics, normalized ingestion/coverage, attribution/consent/retention, learning and decision receipts. Publishing/Advertising own accounts, credential authority and placements; Creative owns asset/avatar metadata; Planning owns campaign metadata and draft acceptance; Identity owns actors/tenant transactions and erasure trigger; Billing owns entitlement. Brand Kit and LinkedIn Outbound Generator planning are separate: no brand editing, outbound generation, outreach or LinkedIn account mutation here. Shared UI/composition/migration metadata require integration-owner allocation before future edits.

## Live backlog reconciliation

GitHub issue inventory read 2026-10-26 (23 issues; snapshot evidence/github-backlog.md). #9 is this domain's acceptance tracker: ingestion, real coverage, consent/retention and transactional recommendations are all covered above. #1/#12/#13 integrated migration/quality evidence remain shared integration responsibilities. #16 names qualified signup, repeat use, save/export and broader-workflow conversion success signals: those generator/product-usage event definitions and collection belong to their owning workstream and are not yet an authoritative metric source. Performance may consume them only after a reviewed source/definition/privacy contract; this release does not fabricate those signals or add public collection. #15–#23 creation, Brand Kit, MCP, automation and outbound work remain separately owned; no domain expansion inferred.

Visual inspection included main's existing apps/web/.impeccable/review/settings-desktop.png; it is historical (Senna text), while current PRODUCT.md/branding says Relay. Source inspection establishes actual Analytics/Settings controls; no running browser/account was used.
