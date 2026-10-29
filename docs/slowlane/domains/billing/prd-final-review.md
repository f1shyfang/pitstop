# Final independent billing PRD review

**Reviewer provenance:** GPT-6.1 Sol, medium reasoning, independent billing reviewer assignment.  
**Artifacts reviewed:** replacement `prd.md` and `prd-dispositions.md`, both attributed to the separate GPT-6.1 Sol medium planning assignment. The prior `prd-review.md` remains the review of the earlier Luna draft; it is neither replaced nor relabeled.  
**Gate result: PASS for technical specification drafting, conditional on the explicit root decisions remaining implementation/enablement blockers.** No implementation or provider enablement is authorized by this review.

The revised PRD resolves the six earlier findings at the product-requirement level. It provides a coherent provisional account model and least-privilege visibility, denies unknown capabilities and commercial configuration, defines successful-delivery charging with recoverable holds, resolves spent-credit reversals without negative available funds, bounds subscription grants and changes, and specifies referral eligibility/privacy. Its acceptance criteria cover the material security and financial failure cases.

| Previous finding | Re-review disposition |
|---|---|
| B1 — scope/authorization | Closed for the PRD gate. Explicit owner account/workspace links, restricted member projection, transfer/unlink and settlement continuity are defined. Root approval of identity contracts remains required. |
| B2 — entitlement/status policy | Closed. The state matrix and unknown-mapping denial resolve the prior ambiguity; Starter/API is explicitly unavailable pending an approved mapping. |
| B3 — charging/recovery | Closed. Reserve-before-dispatch, capture on verified durable usable delivery, definitive release, held unknowns, late-outcome quarantine and expiry provenance provide assessable outcomes. Creative proof/fencing mechanics remain a specification dependency. |
| B4 — reversals/grants | Closed. Subscription/grant uniqueness, next-boundary plan changes, originating-lot reversal and separate debt/hold resolve the product contradictions. Provider compatibility and grant schedules remain enablement blockers. |
| B5 — actions/packages | Closed. The initial candidate actions and separate meters are named; unconfirmed rates/packages explicitly cannot quote or dispatch. This is a supported unavailable path, not live commercial completion. |
| B6 — referrals | Closed. Provisional first-year anchoring, service-period allocation, exclusions and separate referral authority are explicit. Configuration/authority approval remains required before accrual or payout enablement. |

No additional P1/P2 PRD findings. The first-year anniversary edge cases, quote/reservation timing, atomic multi-meter allocation, settlement fencing, webhook semantic deduplication, reconciliation operations and database invariants should be made concrete and independently reviewed in the technical specification; they do not require further product choices to begin drafting it.

Root must finalize the §9 identity/billing and creative contracts and approve commercial/referral policies before implementation GO or enabling affected operations. Missing provider credentials remain an honestly reported live-acceptance blocker. This pass permits the next document gate only and does not treat a provider boundary or test fixture as a completed integration.

**Review method:** Independently reread both final local artifacts and compared every prior finding to their stated outcomes and acceptance criteria. Repository evidence was independently checked during the earlier review against program instructions, domain brief and the actual Settings UI at `MichaelF/slowlane-backend`; the Settings blob matched `a8f5babb109921c1a27a64c71d17d0e0515fcd7b`. This final pass makes no additional unverified repository claims. No implementation, live provider action or repository mutation was performed.
