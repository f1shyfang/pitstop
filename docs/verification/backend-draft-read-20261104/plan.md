# Backend draft detail playbook

Continue after PR68 with an authenticated read that restores a caption and revision after reload. GETdrafts currently has only status fields. Moderate-to-high rigor for tenant privacy and truthful immutable-content authority; no schema, UI, provider, deployment or new write command. Target one bounded45minute implementation checkpoint, reassess if shared contracts require expansion.

Done predicate: current member can reload persisted draft content/revision and read updated content afterPATCH; foreign/missing/removed-member access fails consistently. Reviewed/scheduled/rescheduled content never falls back to stale savedpayload. Projection is explicit and redacted; GET does not alter placement/history/receipt/audit/retention data. ExistingPATCH/list behavior stays valid.

- [x] Read operating principles and ground next gap.
- [x] Capture baseline and compare two design sketches.
- [x] Independent design judgment; fix exact response/authority contract.
- [x] Implement with failing reload regression and parallel boundary tests.
- [ ] Verify integrated Publishing/migration regressions, full lint and typegen/tsc.
- [ ] Independent source/evidence review.
- [x] Merge PR68 only after exact-head CI and shipping PASS.
- [ ] Rebase onto confirmed main merge and publish next draft PR.

Root owns PR68shipping, integration and this trail. Implementation and boundary tests will have separate file/worktree ownership. Original dirty /Users/mf/dev/fastlane-proj remains untouched. Existing deps/directNode24 only; no pnpm install. Current base9e549f03 will be replaced by confirmed68squash merge before publication. No nativeDB needed unless selected semantics introduce unproven concurrent-write behavior. No live Clerk/browser/provider acceptance is implied by fixture tests. New worktree is sparse, excluding tracked vods_to_process videos to avoid duplication after a disk limit; source/history remains in Git.

Contract is judgment.md: A five-field detail, current-snapshot precedence in onequery, strict no-snapshot savedfallback. Reading caption does not certify PATCH eligibility; snapshot-free operationalhistory can remain readable while PATCH rejects. No nine-history helper extraction or writer changes. Implementation owns primary source/real lifecycle route test; separate contract worker owns only draft-detail-contract.integration.test.ts in sparse independent worktree. No new native read race because single-query coherence and existing Identity admission remain unchanged. Designreview is same-model-family independent perspective, not providerdiversity.
