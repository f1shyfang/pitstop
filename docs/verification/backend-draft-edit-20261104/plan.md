# Backend draft editing playbook

Continue after PR67 with the planned missing PATCH for saved, unreviewed drafts. High rigor because the same placement table also stores approved and rescheduled immutable intent. The smallest unit adds one command and route, no migration, no UI or provider activity. Expected checkpoint45–75minutes; scope/reassess if domain or producer changes become necessary.

Done predicate: a currently authorized member edits only a saved unreviewed draft with exact expected revision; increments revision and preserves creator/create-request identity. Replays are actor/kind/target/intent-bound and reauthorize first. Reviewed, scheduled, rescheduled, foreign or ambiguous rows cannot be edited. Competing edits have one winner; failure rolls back payload/revision/receipt/audit. Existing workflows remain green.

- [x] Read principles, ground source and planned gaps.
- [x] Capture portable baseline and compare two design sketches.
- [x] Independent design judgment and bounded contract.
- [x] Implement with failing regression first.
- [x] Independently prove native contention and portable/auth boundaries.
- [x] Full lint including generated JSON, normal typegen/tsc, source/evidence review (PASS+NOTES at6a34e9d2).
- [x] Merge PR67 only after exact-head CI and independent shipping verdict (259c0672).
- [x] Rebase onto merged main and publish next draft PR with acceptance limits ([PR68](https://github.com/f1shyfang/fastlane-proj/pull/68); CI pending).

Root owns integration, docs and PR67 shipping; separate file/worktree owners will implement application versus native tests. Original /Users/mf/dev/fastlane-proj remains untouched. Use installed dependencies with local @repo links and direct Node24; no pnpm install. Isolated local DB only, one lease holder; no live authentication or provider claims. Source began at edfd3fec and was rebased onto the confirmed PR67 main merge259c0672 before final verification.

Contract: judgment.md supersedes candidates. B application-owned atomic command plus A nine independent history exclusions and null-only DTO. Return id/state/revision. Invalid non-null media is400. Native proof: conflicting revisions, identical receipt replay, queued membership revocation using actual Identity helper. Same-model-family independent design review; no provider diversity. Application worker owns route/contracts/handler/composition/newcommand/portabletests; native worker owns only infrastructure/draft-edit.postgres.integration.test.ts in separate worktree, with exclusive DB lease.
