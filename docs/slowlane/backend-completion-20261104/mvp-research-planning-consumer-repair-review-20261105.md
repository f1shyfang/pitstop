# Planning consumer bounded repair independent review

Verdict: PASS for the two authorized source repairs and their regressions. The original audience-revival and actual prefix findings are resolved. No further substantive finding in this bounded delta. All17 actual frozen hashes match the repaired candidate report. This is not default activation, populated native vertical, concurrency or retention acceptance.

Reviewed actual delta in `/Users/mf/dev/fastlane-research-protocol-tests-20261105` against the initial15 frozen pins and my original `/tmp/mvp-research-planning-consumer-source-review-20261105.md`. No source/index/browser/provider/auth/native/PostgreSQL effects. Controlled tests and the existing in-process embedded fixture were rerun; no external DB connection. Root retains all effects leases. Original source defect reproduction and both author REDs remain preserved.

## Repair scope

Only five files differ from the original freeze: production identity-runtime.ts, newly changed production postgres-repository.ts, campaign-research.test.ts, postgres-repository.test.ts and new research-prefix-runtime.test.ts. The other12 original files remain byte-identical, including application current/cached review checks, producer resolver contract, actual Publishing verifier, invalidation apply/coordinator and worker delivery/default-unbound behavior. No schema/producer/retention/default binding was smuggled into the delta.

`PlanningPostgresRepository.patchCampaign` now executes its selected-use stale update only after actual audienceChanged and successful campaign CAS. It scopes workspace+campaign, requires is_current and state=current, sets state stale and invalidated_generation to max(source_generation, existing invalidation, actual Intelligence generation). It never changes epoch, selected version or lineage and cannot restore stale/revoked/retired rows. Returning the campaign to its former audience cannot restore current research. A statement failure propagates before downstream callbacks/audit/idempotency completion, preserving same-caller-transaction rollback behavior (not independently proved native rollback here). Actual runtime prefix ensures workspace state exists; no missing-table/ready fallback was added.

The entry prefix in `identity-runtime.ts` now covers actual non-GET audience routes as well as campaigns, before Planning connection/receipt work. Genuine Identity owner selection remains in force. Actual collection POST and archive POST tests reach the Intelligence prefix first and stop there with no Planning receipt SQL; this directly covers the previously reversed callers.

## Meaningful regressions and evidence

The actual repository regression covers A→A→B→A: unchanged audience does not trigger stale update; the two actual audience changes issue two transitions; research epoch/selection remain1 and state stays stale after returning toA; current availability remains false and the old research marker refuses. Explicit revalidation then allocates epoch2/use2 and the old marker still fails. It uses the real patchCampaign and new current/review service with controlled SQL; no approved-state or actual Scheduling acceptance is claimed. Existing draft/revise/brief behavior remains as described in the original review.

Read preserved `/tmp/mvp-planning-audience-repair-red-20261105.log` (expected two stale updates, actual0) and `/tmp/mvp-planning-prefix-repair-red-20261105.log` (actual dispatch reached receipt conflict before prefix). They remain failures of the original source, not reclassified PASS.

Independently reran exact three focused files with Node24: campaign-research.test.ts, research-prefix-runtime.test.ts and postgres-repository.test.ts.18/18 PASS, `/tmp/mvp-planning-consumer-repair-independent-focused-20261105.log`. The existing embedded legacy fixture now supplies explicitly empty sidecar/state tables to keep ordinary no-link tests runnable; comments correctly disclaim canonical0024 guard/native proof. No production shape waiver is present.

Full TypeScript `tsc --noEmit --incremental false` independently PASS, `/tmp/mvp-planning-consumer-repair-independent-types-20261105.log` empty, exit0. Diff whitespace PASS. Author broad383PASS/22nativeSKIP/4TODO remains author evidence; counts are not combined with independent18 or prior native suites.

## Remaining gates

Integrate exact accepted producer/schema/consumer pins, then prove the actual manual evidence→accepted cited insight→opportunity→campaign use→review/approval→real Scheduling verifier on canonical native PostgreSQL. Include actual stale/revoke and owner-loss apply/receipt/ACK/audit/COMMIT behavior, raw forgery matrix and two-session ordering. Default resolver/worker delivery remains unbound; genuine retention/erasure/backup-restore readiness and any provider activation remain separate gates. No full workflow or MVP PASS follows from these source/controlled results.

## Independently verified repaired SHA256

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
