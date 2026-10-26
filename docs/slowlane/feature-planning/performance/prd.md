# Performance & Optimisation PRD

Status: NEW planning gate pending independent review. Author /root/planning. This document supersedes historical routing/GO/status statements in evidence; planning ends after reviewed implementation plan. Source/coverage: [coverage.md](coverage.md).

## Reconciliation and binding release decisions

This is completion planning against an existing replica and incomplete backend, not greenfield. The default branch is a starter, main has the replica, and published recovery holds partial Performance implementation. Reuse verified behavior; do not equate code presence or earlier design approval with runtime acceptance. Recovery audit confirms canonical configuration/binding comparison defect, incompatible provider fixtures, missing persisted config/run/page integration and genuine owner composition. These remain future implementation acceptance gaps.

Users: workspace members inspecting campaign results; workspace owners controlling consent and authorized sources; marketers accepting evidence-backed draft recommendations. Problems: fixture zeroes mislead; incomparable provider metrics obscure results; unverified linkage and stale recommendations can cause bad decisions.

Goals: truthful scoped metrics, explainable conversion/revenue attribution, enforceable privacy, and evidence-backed drafts. Non-goals include public tracker collection, ad-event forwarding, automatic generation/execution, outreach, billing changes, Brand Kit and LinkedIn Outbound Generator functionality.

Binding policy: Performance owns consent under Identity transaction fences; members read entitled analytics, owners configure sources, ingest grants, consent, sync and decision mutations. Privacy disable remains available to owners despite analytics downgrade. Default attribution disabled until a verified source/namespace and explicit owner enable; browser storage is never migrated as consent. On downgrade retain data subject to TTL, hide entitled measurements and block new privileged processing; privacy cleanup/erasure continue. Identity erasure removes all workspace Performance data and invalidates downstream references.

Retention defaults are settled by program evidence: clicks 8 days from clicked_at, conversion tokens 30 days from occurred_at, metric aggregates and decision evidence 374 days. Re-enable creates a new generation. No external ad events are sent. Consent UI must accurately say so. Settings Website visits shows unavailable and offers no executable third-party snippet.

Initial real provider scope is YouTube Analytics v2 and Meta Ads Insights, subject to real configured owner authority. TikTok, Instagram organic and LinkedIn are explicit unsupported capabilities; filters absent from source metadata are unavailable, never invented. Query UTC half-open ranges <=366d; protocol daily observations retain native zone boundaries and are not prorated into incompatible UTC days. Unsupported boundaries return partial/unknown with explanation. No claim of all-provider parity.

Source configuration is owner-authorized and immutable by revision, with CAS and idempotent retries. Successor revision/revocation retires old current heads, coverage/staging, learnings and queued recommendations; historical completed receipts remain labeled historical until retention/erasure. Runs and each page pin both configuration and upstream owner binding. Unconfigured, revoked, expired, unsupported and stale configuration are distinct safe failure reasons.

## Learning, lifecycle and source journeys

Heuristic v1 objective is higher engagement rate `(likes+comments)/impressions` within the same provider definition, partition and identical requested window. Compare at least two candidates, each with >=1,000 impressions and >=20 likes+comments; missing any component is insufficient. Rank exact rational rates; ties produce no unique winner. Conversion/revenue-based ranking is unavailable in v1. Display all comparison candidates, exclusions and thresholds; selecting a favorable subset silently is forbidden.

Retention clocks: metric revisions/coverage expire 374 days after interval end (cumulative observations after observation boundary); conversion/adjustment revisions and attribution results expire 374 days after conversion occurred_at; decision records and a minimized immutable evidence summary expire 374 days after decision creation. A decision does not extend raw linkage/input retention: expired evidence is marked unavailable, cannot authorize a new handoff, and its summary contains no tokens. Superseded configurations and source/import replay receipts expire 374 days after supersession/receipt respectively, with no linkage retained. After raw deletion retain only unlinkable gap/tombstone markers needed within the supported query horizon; remove them when outside that horizon. Workspace erasure overrides every TTL. Never retain signed raw bodies or secrets in receipts.

Owner opens Analytics > Sources, selects an account from authorized Publishing/Advertising account references, and requests server validation/configuration without entering or viewing access tokens. UI exposes provider protocol, capability, state and safe verified account identity. On validation error preserve prior config and show actionable unavailable reason; missing/revoked credentials directs owner to the owning integration settings. Reconnect same identity creates successor config and new sync; different identity requires a new source. Stale CAS requests refresh current config. Members see unavailable reason and ask workspace owner; no source controls. A revoked owner's queued work cannot resume under a new owner automatically; a current owner explicitly validates and creates a fresh run. Configuration itself does not count as observed metrics.

## Additional acceptance criteria

| ID | Requirement and acceptance |
|---|---|
| P11 | Owner source setup records provider/protocol/upstream account/namespace/capabilities and verified owner revision; invalid/foreign/expired credentials fail closed. Same request replays; concurrent configuration update conflicts. Successor config cannot contribute old current totals. |
| P12 | Retention and Identity erasure durably invalidate dependent attribution/learnings/pending handoffs and prevent racing workers restoring linkage. Expired old imports remain countable but unknown-history. Privacy operations are not entitlement-gated. |
| P13 | Every unavailable capability has a user-visible reason and safe next step; no fabricated metrics or provider success. Source failures retain previously verified evidence at original freshness. Owner can retry failed sync; bounded retries expose terminal reason. |
| P14 | Source changes, consent disable, authorization revocation and evidence change fence acceptance and draft handoff atomically; already acknowledged draft remains historical with invalidation metadata. No automatic downstream effects. |

Outcomes measured in future verification: 100% displayed measurements carry definition/provenance/coverage; 0 fixture values represented as measured data; 0 duplicate counts on replay; 0 cross-tenant disclosures in adversarial suite; 100% invalidated evidence rejects new recommendation acceptance. These are release checks, not achieved production metrics. Operational timing SLO is not established without workloads; UI shows queued progress rather than promising completion time.

Assumptions/dependencies: source credentials/configuration, actual producer exports, metadata partitions, isolated DB and shared UI allocation require future verification; migration suffix beyond0009 requires owner reservation. Missing dependencies block their acceptance checks, not this planning-only review. No implementation is authorized by this document.

## Retained detailed product contract

The following requirements P1–P10 and metric semantics are adopted with the binding decisions above taking precedence over obsolete ownership, retention proposals, provider candidates and execution/model instructions. Historical authorship is evidence only; this new reconciled PRD has its own review log.

## Outcome and release boundary

Members with the server-confirmed analytics entitlement can measure real organic and paid placements, inspect conversions and attribution limitations, and send evidence-backed suggestions to Planning. Preserve the current visual language and Clerk/Next/Drizzle/Postgres stack. A missing integration must produce an honest unavailable state. Fixtures cannot stand in for measured zero.

Initial release includes persisted analytics, authorized server conversion/touchpoint imports, versioned deterministic attribution, heuristic learnings and acknowledged recommendation handoff. Public browser collection, visitor scripts, causal lift claims, automatic creative generation, publishing, budget changes and ad-event forwarding are outside this release. The Website visits switch must show collection unavailable rather than distribute the replica snippet. No provider adapter is considered built merely because its interface exists.

## User journeys and acceptance contract

| ID | Journey / required behavior | Acceptance evidence |
|---|---|---|
| P1 | Resolve authenticated actor and workspace membership on every operation; enforce entitlement and action permission server-side. | Foreign workspace resource/filter IDs disclose no data; membership revocation and downgrade block pending privileged work. |
| P2 | Open Analytics with UTC `[from,to)` range up to 366 days and supported platform, account, format, avatar and campaign filters. | Totals/series use identical selected evidence; unsupported filters fail validation; unmapped metadata is visible. Refresh preserves persisted results. |
| P3 | Read views, likes, comments and available paid metrics without mixing definitions or currencies. | Unknown is null, measured zero is zero. Cumulative observations are differenced only with valid boundaries; currencies are separate. Every result exposes coverage, freshness, definition and provenance. |
| P4 | Refresh data from configured upstream-owned adapters. | Concurrent/repeated deliveries do not inflate totals. Corrections and out-of-order deliveries select the provider-authoritative revision, never last arrival. Unavailable, failed and partial imports preserve honest prior evidence. |
| P5 | Import server-verified signup/purchase conversions and linked revenue adjustments. | Scoped source/event IDs deduplicate. Same revision with different payload conflicts. Refunds change revenue, never signup/purchase count. Minimal pseudonymous linkage only; no raw identities/secrets. |
| P6 | Inspect explicit last-click attribution and its limitations. | Model v1 matches the most recent eligible same-workspace, same-token click in inclusive `[conversion-7d,conversion]`, tie by stable ID. Complete history with no match is unattributed; missing/deleted history is unknown-history, never asserted as no match. Provider attribution stays separate. |
| P7 | Read learning evidence and decide whether to hand it to Planning. | Compare only compatible, fresh, complete metrics with at least 1,000 impressions and 20 engagements per candidate; show numerator/denominator and label as heuristic, not causal/statistical proof. Unsupported/insufficient evidence produces no winner. |
| P8 | Accept/dismiss a proposed decision. | Stale/corrected evidence blocks acceptance. Only a durable Planning acknowledgment changes accepted to handed_off; retries deliver the same request once semantically. Planning receives a draft suggestion, never an execution instruction. |
| P9 | Disable attribution according to finalized consent ownership. | Erase saved click/linkage, increment consent generation, cancel pending matching work and invalidate attributable linkage; a racing worker cannot restore erased results. Aggregate product metrics remain available. Previously sent external events cannot be recalled. |
| P10 | View Analytics, Home and Settings through real workspace context. | Loading, observed-empty, missing, unavailable, partial, stale, failed/retry, forbidden and plan-required states are distinct; switching workspace clears old data and aborts requests. Home counts/spend come from owner-domain facts. |

## Metric and time policy

Initial provider candidates are TikTok, Instagram, YouTube and LinkedIn organic plus Meta ads, exclusively through Publishing/Advertising contracts. Capabilities are runtime facts: a named provider is not a promise that every metric/filter exists. Creative/Planning metadata provides stable mappings with an explicit unmapped bucket. No cross-platform engagement comparison unless definitions and windows are genuinely comparable.

Freshness belongs to the evidence selected for the requested range, metrics and filters: each required coverage segment must have been successfully verified within 24 hours. A source syncing today's range cannot refresh last month's failed range. Coverage through requested end and all required metrics is necessary for complete status; fresh partial remains partial. Viewable stale evidence cannot create or authorize recommendations. Policies and calculation versions are recorded.

Imports allow conversion occurred time up to 366 days old; future tolerance is five minutes. This does not promise historic click availability. Imports/revisions older than retained linkage produce unknown-history. Recalculation after deletion cannot reuse a historical result as fresh matching evidence. Binding lifecycle clocks above apply.

