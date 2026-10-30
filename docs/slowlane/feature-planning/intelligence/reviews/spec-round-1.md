# Independent technical specification review — round 1

Reviewer: `/root/spec_reviewer`, independent subagent separate from author `/root`.
Date: 26 October 2026 Australia/Sydney. Planning-only source/document review; no runtime tests, database/provider effects or implementation performed. Launch inherited routing; actual backend model/effort not introspected or certified.

Reviewed SHA-256:

- technical-spec.md: `374f710a7082711b8cdde0bc0f9a67888e76116fcea49cc893758618bc5ba8cb`
- prd.md: `caadcb0d360200ab2552e60f369e070125f130b9f9e60fd2ec97b1cb01a00fe4`
- source-and-coverage.md: `b5600c5f5c49c131caae0473b6eb363e4d4099c030c1968d2d8dd065e59b36d7`

## Verdict

**NEEDS REVISION — four actionable findings; technical-spec gate remains open.** Do not begin implementation-plan authorship until a full independent re-review returns zero unresolved findings.

## Evidence inspected

Read full current PRD, specification, coverage and prd-round-1 report. Independently inspected I `infrastructure/runtime.ts`, `research-billing-evidence.ts`, `presentation/client.tsx` Radar client, `presentation/handlers.ts` research dispatch/cancellation, and R `lib/jobs/service.ts`, Billing `infrastructure/research-billing-adapter.ts`, `application/consumer-contracts.ts` supplied-transaction research reservation/settlement. Inherited source evidence also establishes recovery blockers. The specification generally preserves tenant fences, current owner dispatch, honest unknown results, separate Billing outcomes, correction/redaction, migration admission and ownership boundaries correctly; findings below concern missing concrete contracts required to implement that intent.

## Findings

### INT-SPEC-01 — P2: manual trend evidence has no unambiguous create contract

Location: S2 evidence storage row; S3 POST `/evidence` (lines 22 and 49 in reviewed version).

PRD AC5 requires owners to capture manual trend evidence in the Trends tab. The proposed request has only `sourceClass: manual_review|manual_observation`; neither value distinguishes a manual customer observation from a manual trend observation. Storage preserves `kind:manual_customer|competitor_ad|trend_source`, while the recovered manual creation path is customer-oriented. An implementation can follow this API and still save every Trends entry as manual_customer or invent an undocumented UI-dependent mapping.

**Required change:** Define an explicit discriminator/mapping (for example `kind:manual_customer|trend_source` plus constrained sourceClass combinations) for manual create/correction, migration defaults, validation and list filters. Define whether kind can change on correction. Include a test that a manual trend is persisted/listed as trend evidence and cannot be falsely labelled provider-derived or manual review.

### INT-SPEC-02 — P1: Radar and capabilities response changes silently break the recovered client

Location: S3 GET `/capabilities` and `/radar`, compatibility paragraph (lines 55–63).

I `presentation/client.tsx:498–681` reads `snapshot.status`, `snapshot.newestRefresh` and `observations:Array`, then `.map()`; it reads `capabilities.research.meta/billing/durableWorker/unavailableReasons`. The proposed API replaces these with `latestJob`, `observations:Page` and `research:Array`. The compatibility strategy only covers competitors/evidence/insights arrays. An independently deployed API satisfying this spec causes Radar render/runtime failures and disables refresh in the old client. This contradicts “never silently replace existing response shapes” and AC4/AC15 preservation of existing flows.

**Required change:** Specify an explicit versioned Radar/capabilities DTO and coordinated caller migration, or preserve legacy projections while new clients opt into the new version. Cover aliases, unsupported view/version behavior, and tests exercising both old and new actual clients through the transition. Do not call recovered payloads compatible by implication.

### INT-SPEC-03 — P1: multi-target dispatch is not matched by a bounded durable settlement/proof contract

Location: S2 dispatch/proof storage; S4 per-target calls and singular proposed `observed` proof (lines 26, 71–91).

One job may select ten competitors and perform one external call per target, but the proposed immutable proof has a singular request ID/usage reference/units and one reservation. R Billing currently binds a fixed configured action quote to the job, and its proof adapter equates usage reference with one providerRequestId. The spec does not define durable per-call state/proofs, aggregation/quote maximum, settlement of a mix of known/unknown calls, or how a crash after target one avoids either losing that cost evidence or redispatching earlier calls. It also only describes current-owner checks at claim; before a later target's send intent must recheck cancellation/current authority/fence, otherwise revocation after target one can permit new calls for remaining targets.

**Required change:** Choose a concrete bounded strategy: either restrict one provider call/target per job/reservation with an explicit UI/API fan-out contract, or define persisted target-call records, authorized aggregate quote/limit, per-call send/response/proof identities and final aggregate unknown/capture behavior with Billing producer agreement. Put each new send behind an atomic current-owner/input/config/cancel/lease recheck and define that commit as the dispatch authorization linearization point. Add multi-target partial failure/crash/revoke-between-targets and exactly-once settlement tests. Missing producer approval remains an activation blocker, but the intended contract must be specified.

### INT-SPEC-04 — P2: existing provider environment names are inaccurately inventoried

Location: S4 provider configuration paragraph (line 69).

The spec lists `INTELLIGENCE_META_ACCESS_TOKEN` as an “existing config name” and leaves Tavily to future inventory. Actual I `infrastructure/runtime.ts` uses `META_AD_LIBRARY_ACCESS_TOKEN` and `TAVILY_API_KEY`; provider-config.ts fingerprints the other META_AD_LIBRARY fields. This is inspectable now. A future worker following the guessed name can have credentials set while capability remains unavailable, reproducing misleading configuration behavior.

**Required change:** Record exact existing names and their readers now, distinguish any proposed alias/rename explicitly, and require runtime capability and worker transport to use the same validated configuration object/fingerprint. Include missing/wrong-name configuration and shared-reader consistency tests. Do not require live secrets or provider access to close this documentation finding.

## Disposition requirements

No finding was rejected or waived in this report. Author should verify each against the cited evidence, document fix or evidence-backed rejection, and request a new full independent specification review of the resulting exact hash. These findings do not require changing the already-reviewed PRD or implementing code. Source-only review does not certify live providers, migration application, browser acceptance or runtime authorization.
