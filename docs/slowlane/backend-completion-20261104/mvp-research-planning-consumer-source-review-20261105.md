# Planning consumer independent source review

Verdict: NEEDS FIXES for two concrete integration defects in the15-file frozen candidate. All15 hashes initially independently matched the implementation report. No repository source/index edits or browser/provider/auth/native/PostgreSQL effects by this reviewer. Controlled tests and /tmp reproduction/report artifacts only. Producer remains separately committed/frozen206eb1ec.

## P1 — Campaign audience switch restores old current research without explicit revalidation

`campaign-research.ts:142–208` computes availability from present producer/audience equality while the recorded use.state stays current. `identity-runtime.ts:1049` calls the actual `PlanningPostgresRepository.patchCampaign`. Its audience-change path updates campaign audience/snapshot/version and resets angles/step, but performs no research-use stale/retire transition.

Independent controlled reproduction runs the ACTUAL patchCampaign method twice and the ACTUAL new read/verifyReview methods: link audienceA at use1/epoch1/campaign.version2; PATCH toB advances campaign.version3 and availability false; PATCH back toA advances version4, but epoch1/use.statecurrent remain, availability becomes true and the original brief's research binding verifies true without explicit revalidation. The patch statement ledger has zero research-use mutations.

Repro: `/tmp/mvp-planning-consumer-independent-repro-20261105/campaign-research.test.ts`, final test named `independent actual patchCampaign A B A leaves the same research current and old binding valid`; adjacent vitest.config.mjs. Log `/tmp/mvp-planning-consumer-independent-repro-20261105.log`:7/7 PASS confirms this undesirable behavior (not acceptance). Controlled adapter applies the real repository UPDATE/readback; no actual HTTP/native constraint claim.

Minimal repair: monotonic stale transition of the selected use when campaign audience actually changes, in the existing prefix/CAS transaction. Preserve selection/epoch until explicit relink/revalidation creates its next use/epoch. Set invalidation metadata consistently with source_generation/schema. No campaign-target outbox or new global epoch rule is needed. Cover actual audience PATCH/repository callback A→B→A, same-audience no-op, no-link behavior and explicit revalidation.

Precise brief/state limit: patchCampaign only edits draft campaigns. Existing revise moves review/approved campaigns to draft and clears review_brief_id; audience changes reset angles/step. This repro does not claim an approved campaign was edited in place, approval state restored, or actual Publishing scheduling accepted it. It proves research availability and old marker restoration; cached-review/approval research gates use that marker before returning historical successes. Preserve the intentional ordinary no-link historical replay contract and the separate actual scheduling state/version/brief checks.

## P2 — Actual audience producer callers retain reversed prefix

`identity-runtime.ts:116–117` adds Intelligence prefix only for campaigns(/...). Audience collection POST at239–277 calls claimPlanningMutation at253 before Intelligence.replaceAudiences; audience archive POST at323–375 claims at342 before replaceAudiences. claimPlanningMutation at1652 is an actual INSERT/ON CONFLICT UPDATE to Planning idempotency, not nonlocking discovery.

These are participating Intelligence invalidation producers. The freeze requires Intelligence fence before Planning idempotency/business write locks for these paths. Establish prefix before the exact existing audience mutation receipt claims, retaining Identity owner checks. Actual grounded endpoints are collection POST and archive POST (initial commentary's generic PATCH/DELETE wording was imprecise). No new endpoint/capability is needed.

Shared Identity serialization may prevent a present supported same-workspace deadlock; none was measured. The finding is a concrete uncorrected selected lock-order contract, not a claimed native deadlock. Require caller-order regression/native integration evidence.

## Remaining source conclusions

No additional substantive finding: current/read/change reload Identity authority, tenant-scope SQL and compare exact producer versions/source lineage. Resolver absence remains unavailable. Idempotency changed-body conflicts and current availability replay are explicit. Review drafts are frozen WeakMap-bound to exact transaction/workspace/campaign; post-real-brief-ID insertion failure propagates to the caller transaction. Explicit no-link and missing-marker/epoch failures are present. Actual Publishing loader acquires Intelligence and current producer/research locks before its initial campaign/brief FOR SHARE, then retains actual approved snapshot/account verification. Brand REPEATABLE READ wrapper remains.

Cleanup uses genuine intelligence.jobs.run, actual workspace lock without membership impersonation, persisted event reload, all matching retained use versions, monotonic stale/revoked transitions, exact persisted receipt verification, SQL ACK and system audit in the supplied transaction with current capability rechecks. Duplicate receipts reuse immutable identity; unmanaged historical acknowledged events refuse invented proof. Ambiguous legacy checked-zero covers all retained uses. Worker uses actual transaction and ignores scanned owner metadata; default delivery and new sharing remain unbound. No unrelated legacy job authority widened.

Receipt post-state and same-commit guarantees still depend on actual repaired0024 SQL. Native proof, default retention/readiness composition and the populated vertical remain mandatory, explicitly incomplete. No true-ready stub was found.

## Independent verification and reviewed pins

Three actual controlled test files rerun18/18 PASS (campaign-research, application campaign-review, planning-invalidation-coordinator), `/tmp/mvp-planning-consumer-independent-focused-20261105.log`. Full tsc --noEmit --incremental false PASS, `/tmp/mvp-planning-consumer-independent-types-20261105.log` empty. /tmp reproduction7/7 confirms finding above. Diff whitespace PASS. Author380 PASS/22 native SKIP/4 TODO is not independently repeated or summed with these counts.

These are the initially verified frozen15 pins. During final report preparation the author began repairs and at least campaign-research.test.ts changed; current repaired bytes are not covered by this original verdict. Reviewer did not revert or modify them. A bounded repair delta review is required after the next author freeze.

- `apps/web/src/modules/intelligence/infrastructure/planning-invalidation-coordinator.test.ts`: `b1de1fbe76ecd375866da02cc57c2d16e2e4eedb17ea5a4f88c44d88740e3e90`
- `apps/web/src/modules/intelligence/infrastructure/planning-invalidation-coordinator.ts`: `7c851c514dcd229eab8a1638a15be30f3406552b6c5af7a1e6cfce036f8fcd82`
- `apps/web/src/modules/intelligence/infrastructure/worker-runtime.ts`: `a380313a04deb1759245910161d0333e70ed789bd6fa6f041a4a6a49c7bab6ee`
- `apps/web/src/modules/planning/application/campaign-review.test.ts`: `5ce7c42156c0f69a21652addf5e273b5932163456ce8b88c88b3232c2024b669`
- `apps/web/src/modules/planning/application/campaign-review.ts`: `e20519ce870412a322e9deb0ae012eacf7003d8bea74255ad056a35186b8cbbe`
- `apps/web/src/modules/planning/infrastructure/audit-actions.ts`: `91ab8f49d0ae92ad38ccf6dbacba07b8b08cfe8e3ecd1c907446fc3be9535686`
- `apps/web/src/modules/planning/infrastructure/campaign-research.test.ts`: `9f7e5b75e8af6a0e75330b9ad498be4546891fa9cb6d9e64c78d5deb51c4970a`
- `apps/web/src/modules/planning/infrastructure/campaign-research.ts`: `eaf119055c03e679bd8a3f47039332864f515963274255fae22778aa0860938f`
- `apps/web/src/modules/planning/infrastructure/campaign-review-references.test.ts`: `a1f7044c3a1700650773bd9537c4fa04983bcbc91ee77ad61456d5c208f2fd07`
- `apps/web/src/modules/planning/infrastructure/campaign-review-references.ts`: `71d0b55deb0d7e13f1ed69155a05ddde5703d164d8dbac1491a2dbdfb774612a`
- `apps/web/src/modules/planning/infrastructure/identity-runtime.ts`: `2ebd7fea652a9eaf63074ae9042f21e67f0a0dfdb89a966d8a9537e6ebcf45ae`
- `apps/web/src/modules/planning/infrastructure/intelligence-invalidation.ts`: `754ea4c72f57100fe02e0add30b2bea75dc0b9e2ef45bb3c1f801e632f6b620e`
- `apps/web/src/modules/planning/infrastructure/postgres-repository.test.ts`: `85b6b0c02dd9a601c7b64a485610d8803a01267c6d13c184afa399dda9ff18c6`
- `apps/web/src/modules/planning/presentation/http.ts`: `38581f3b74eee98da5cd3933e722788acc91a8de0ba30800e6cafd69dcc5d3b1`
- `apps/web/src/modules/publishing/scheduling-composition.ts`: `14dc15ac394f58640609ec26df356fe007cc19d1f1cf0619b5d14acab5219c2d`

Current changes since initial freeze detected at report write:
- `apps/web/src/modules/planning/infrastructure/campaign-research.test.ts` now `4a6a69c54e1f16741771368d441c4434a84dd908a0e2b65fec6f53d0cd6fb4e5` (not covered by this initial review).
