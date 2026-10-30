# Independent technical specification review — round 1

Reviewer: `/root/publishing_planning/independent_document_reviewer`; separate from author, no asserted model routing. Date 2026-10-26. Actual full specification read SHA-256 `878b1be633732fa9fe30c221d5f1b767b601645f2ae91a7699ceddc480231b00`; PRD read hash `bb3aa6d9df507ed249296b05edceedd73e58836dd9aa8ab3fbd4809e4bbea237`; source-and-coverage.md read including clarified U/R/D authority.

Independent relevant evidence read: R publishing `application/ports.ts`, `infrastructure/schema.ts` (constraints/table inventory), `infrastructure/credential-vault.ts` scoped vault and current-context imports, `infrastructure/repository.ts` claim/effect/fence predicates; earlier actual domain approval/lifecycle/policy and shared-contracts reads retained. Source R is `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`. Checked source constraints against proposed additive migration, same-AppTx producer boundary, capability/terminal service authority, idempotent command and remote ambiguity design, approval/timezone/allowance races and all P1–P8 traces. No runtime tests or provider calls performed.

## Findings

S1 — Medium, abandoned/expired review retention leaks. `POST placements/review` retains Creative media and creates a15-minute expiring review but no job. Retention section keeps active/unknown placements until terminal outcome; it defines no state transition or cleanup for expired unconfirmed reviews, abandoned review groups, or superseded draft/review revisions. Such references can block Creative deletion and retain private media indefinitely even though no placement was confirmed. Define durable bounded idempotent cleanup, its same-AppTx owner retention release, CAS versus confirmation, and preserve confirmed/unknown operation references. Acceptance should race expiry with confirm, repeat cleanup and verify superseded revisions release only their own reference.

Verdict: **1 actionable finding; 1 unresolved. Technical-specification gate blocked pending fix and full re-review.** No findings rejected or self-disposed by reviewer.
