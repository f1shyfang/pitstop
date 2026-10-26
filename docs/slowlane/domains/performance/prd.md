# Performance and optimisation product requirements

Status: authored for planning review; implementation requires coordinator GO. Domain owns migration 0009.

## Authorship and inspected evidence

Final planning author: `/root/sol_planner`, newly launched explicitly as GPT-6.1 Sol with medium reasoning per coordinator routing. This author read the earlier drafts as inputs, re-evaluated the actual code and rewrote these requirements; prior documents are not represented as this author's work. Independent final reviewer: `/root/sol_reviewer`, separately launched with the same explicit model/reasoning configuration. Review outcome and dispositions live in `prd-review.md`.

Read `docs/slowlane/program.md`, `domain-brief.md`, `apps/web/AGENTS.md`, package configuration and current UI source. No browser run, provider connection or test execution is claimed during planning. `extras.tsx` `/analytics` is an unconditional Growth/Pro paywall, offering views/likes/comments by platform, format, account, avatar and campaign. `app.tsx` Home hardcodes zero views, zero posts and no spend. `settings.tsx` Account stores Ad attribution locally and promises erasure/stopping pending events; Integrations has a local Website visits switch and a third-party replica tracker snippet. Strategy stores local campaign settings. These are the concrete integration targets; conversion, learning and decision panels are proposed additions.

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

Imports allow conversion occurred time up to 366 days old; future tolerance is five minutes. This does not promise historic click availability. Proposed privacy retention is clicks through eight days after click time and subject tokens through thirty days after conversion time, subject to root ratification. Imports/revisions older than retained linkage produce unknown-history. Recalculation after deletion cannot reuse a historical result as fresh matching evidence. Metric evidence must remain available for the full 366-day selectable range plus required baseline; retain referenced learning evidence until its decision audit retention expires or disclose erasure. Root must settle the audit retention duration before implementation.

## Delivery dependencies and gates

Identity owns authentication, role/permission, workspace-safe transactions, validation/errors, frontend context and consent ownership. Billing owns the analytics entitlement and downgrade signal. Publishing/Advertising own configured connection credentials, stable placements and read-only metric adapters with authoritative revision and coverage semantics. Creative/Planning supply metadata; Planning supplies an idempotent acknowledged inbox. Root assigns shared Analytics/Home/Settings edits, resolves retention/consent and provides isolated test DB access. Until consent ownership is settled, attribution matching stays disabled.

No production migration, deployment, real publishing, purchase or spend is authorized. Provider credentials are unverified, so live provider acceptance is blocked until real adapters/configuration exist. Cloud cannot use the root Mac test DB. Sequence: this PRD -> independent review -> specification -> independent review -> implementation plan -> root GO -> requested Luna implementation and independent Sol review. This document alone authorizes no code.
