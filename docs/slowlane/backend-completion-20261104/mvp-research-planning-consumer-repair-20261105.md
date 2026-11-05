# Consumer source repairs — independent review candidate

Supersedes original15-file source hashes only; original implementation report retains history and unchanged integration limits. Root authorized the two findings from `/tmp/mvp-research-planning-consumer-source-review-20261105.md`. No native/browser/provider effects, schema/producer changes, commit or push.

## 1. Campaign audience restoration
Original actual `PlanningPostgresRepository.patchCampaign` A→B→A regression reproduced zero research-use updates and old use availability restoration. RED `/tmp/mvp-planning-audience-repair-red-20261105.log` (1failed/5passed). Repair adds a same-transaction update only after successful campaign CAS and actual audienceChanged: selected (`is_current`) state=current use becomes stale, with invalidated_generation=max(source_generation,prior invalidated_generation,current Intelligence generation). Revoked/stale/historical rows are not restored. Epoch, selected version and immutable lineage are unchanged. No outbox, automatic detach or global epoch introduced. The update precedes side effects/audit/idempotency completion, so failure propagates to caller transaction.

Actual repository controlled regression now exercises A→A→B→A: same-audience patch does not emit stale update; two real audience changes do; original selection/epoch remain1, old marker/current-use verification refuses; explicit link/revalidation allocates epoch2 and old marker still fails. This exercises the production repository SQL path with controlled execution, not native SQL constraints/concurrency. Existing no-link Planning embedded fixture gained empty sidecar/state shape only, with explicit canonical-guard disclaimer; no production missing-table fallback.

## 2. Actual audience mutation prefix
Original actual `createPlanningIdentityPorts().dispatch` collectionPOST/archivePOST tests reproduced Planning idempotency queries before Intelligence prefix; RED `/tmp/mvp-planning-prefix-repair-red-20261105.log` (2failed). The same entry prefix already used for campaigns now also covers actual audience non-GET paths before Planning connections/receipts or producer calls. Controlled prefix-stop regression proves both actual dispatch paths reach prefix first and perform no Planning receipt SQL beforehand. Existing local ordinary routes remain intact.

## Verification
Focused repair run18/18 PASS `/tmp/mvp-planning-audience-repair-green-20261105.log`; subsequent expanded broad run `/tmp/mvp-planning-consumer-repair-final-20261105.log`:57 suitesPASS/5SKIP,383 testsPASS/22nativeSKIP/4existingTODO. Biome format/check no errors (warnings retained), git diffcheck PASS. Full TypeScript result recorded separately in `/tmp/mvp-planning-consumer-repair-types-final-20261105.log`.

Default activation remains unavailable. No actual populated source→Planning→Publishing accepted workflow, native transaction/lock proof or restore/retention readiness is claimed. Review now covers17 changed/new files; actual delta from initialfreeze is repository audience invalidation, API prefix, two meaningful regressions and fixture compatibility.

## Frozen SHA256
- `apps/web/src/modules/intelligence/infrastructure/planning-invalidation-coordinator.test.ts`: `b1de1fbe76ecd375866da02cc57c2d16e2e4eedb17ea5a4f88c44d88740e3e90`
- `apps/web/src/modules/intelligence/infrastructure/planning-invalidation-coordinator.ts`: `7c851c514dcd229eab8a1638a15be30f3406552b6c5af7a1e6cfce036f8fcd82`
- `apps/web/src/modules/intelligence/infrastructure/worker-runtime.ts`: `a380313a04deb1759245910161d0333e70ed789bd6fa6f041a4a6a49c7bab6ee`
- `apps/web/src/modules/planning/application/campaign-review.test.ts`: `5ce7c42156c0f69a21652addf5e273b5932163456ce8b88c88b3232c2024b669`
- `apps/web/src/modules/planning/application/campaign-review.ts`: `e20519ce870412a322e9deb0ae012eacf7003d8bea74255ad056a35186b8cbbe`
- `apps/web/src/modules/planning/infrastructure/audit-actions.ts`: `91ab8f49d0ae92ad38ccf6dbacba07b8b08cfe8e3ecd1c907446fc3be9535686`
- `apps/web/src/modules/planning/infrastructure/campaign-research.test.ts`: `758f30c6a62db70e08b25a4a3a7ed63cce96774687a64c78afe9bb27eb963dc7`
- `apps/web/src/modules/planning/infrastructure/campaign-research.ts`: `eaf119055c03e679bd8a3f47039332864f515963274255fae22778aa0860938f`
- `apps/web/src/modules/planning/infrastructure/campaign-review-references.test.ts`: `a1f7044c3a1700650773bd9537c4fa04983bcbc91ee77ad61456d5c208f2fd07`
- `apps/web/src/modules/planning/infrastructure/campaign-review-references.ts`: `71d0b55deb0d7e13f1ed69155a05ddde5703d164d8dbac1491a2dbdfb774612a`
- `apps/web/src/modules/planning/infrastructure/identity-runtime.ts`: `6e344403a5ec7c57425e7b93315f3ab7994960d873b25287dc9328d153154e4d`
- `apps/web/src/modules/planning/infrastructure/intelligence-invalidation.ts`: `754ea4c72f57100fe02e0add30b2bea75dc0b9e2ef45bb3c1f801e632f6b620e`
- `apps/web/src/modules/planning/infrastructure/postgres-repository.test.ts`: `e2bfed01e75382361eeda35e5cc17c0275925441099280944aaf05cf3b4005f8`
- `apps/web/src/modules/planning/infrastructure/postgres-repository.ts`: `5d427691ef50d8f218da14fb2885784aeade850ef9e6a6e54846d8140c2294f2`
- `apps/web/src/modules/planning/infrastructure/research-prefix-runtime.test.ts`: `c19b489e5265054b3465b2d8297f28064ba2b719c5c049080e2773492322ac07`
- `apps/web/src/modules/planning/presentation/http.ts`: `38581f3b74eee98da5cd3933e722788acc91a8de0ba30800e6cafd69dcc5d3b1`
- `apps/web/src/modules/publishing/scheduling-composition.ts`: `14dc15ac394f58640609ec26df356fe007cc19d1f1cf0619b5d14acab5219c2d`
