# Independent PRD review — round 1

Reviewer: `/root/prd_reviewer`, independent subagent, separate from author `/root`.
Date: 26 October 2026 Australia/Sydney. Review is planning-only. No implementation, runtime tests, database or provider operations were performed. The launch used inherited routing; actual backend model/effort was not introspected or certified.

Reviewed final current PRD SHA-256: `caadcb0d360200ab2552e60f369e070125f130b9f9e60fd2ec97b1cb01a00fe4`.
Reviewed source-and-coverage SHA-256: `29cfecaf2d0ffea55d6e89be05b7362fb9cb9bdc60e51ebd1d12dff4b3b38e1c`.

## Verdict

**PASS — zero findings; zero unresolved findings after a full independent PRD review.** Technical specification authorship may begin. This closes this document's product-design gate only, not implementation admission or live research acceptance.

## Evidence and challenges examined

Read the actual PRD and coverage inventory, including the author's correction reflecting the user's confirmation that this is already the Cloud executor. Independently read actual main `strategy.tsx` and `extras.tsx` UI source, the recovered `application/research.ts`, Tavily provider and worker completion source, malformed `0004_intelligence.sql`, and recovery `shared-contracts.md`, `ui-ownership.md` and `recovery/audit-intelligence-planning-performance.md`.

- Main's positional audience fallback and hardcoded Radar empty/count are real source facts. AC2–4 and AC11 address them without treating the blocked candidate as deployed code.
- The recovery candidate really rejects unmetered results before completion, guards completion with current owner membership, and contains duplicate SQL/stray syntax. AC9–10 and AC14 explicitly require reconciliation and truthful unknown settlement; no old test result is relabelled current.
- Scope covers competitor tracking/Meta discovery, manual reviews, review-source discovery, audiences/opportunities, trend evidence and cited insights. Manual analysis is distinguished from unsupported automated synthesis; no search result is promoted into a verified review, growth metric or accepted conclusion.
- Proposed new research UI is within domain-owned Radar/component regions. Strategy integration, copied-claim invalidation, Billing decisions, Brand Kit and LinkedIn outbound remain explicitly outside this lane's ownership.
- Permission model matches the published member/owner contract; concurrency, idempotency, revocation, correction/redaction, no resurrection, consumer acknowledgements, safe unavailable behavior, explicit dispatch and absence of production side effects are addressed with acceptance checks.
- Baseline usability and configured/live discovery are separate release evidence. Missing authenticated-browser evidence, backup retention policy, producer contracts, scheduler/provider configuration and native migration tests remain actual dependencies rather than false passes.

## Items for technical design, not PRD defects

The technical specification must concretely define exact field limits, paged/filter API contracts, trend window/method fields, opportunity-link schema, idempotency retention, source tombstone identity, cancelled/revoked-result handling distinct from terminal Billing settlement, scheduler/lease recovery and fresh-versus-upgrade migration paths. These are already required by the PRD and are normal next-gate design obligations; this review does not approve absent technical contracts.

No findings were rejected, deferred or silently waived in this round. No self-review was substituted for this independent review.
