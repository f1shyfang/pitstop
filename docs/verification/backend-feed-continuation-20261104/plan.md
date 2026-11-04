# Outcome feed continuation correction

- [x] Read principles and ground the next backend gap.
- [x] Capture baseline and freeze cursor semantics with independent review.
- [x] Reproduce skipped events through the actual bound feed route.
- [x] Correct continuation cursor without changing SQL, authentication or response shape.
- [ ] Independently verify traversal, append, empty polling and retention behavior.
- [x] Merge76 after exact-head CI passes.
- [ ] Rebase onto confirmed main merge and complete fresh review/CI.
- [ ] Run integrated regressions/types/lint, independent artifact audit and publish.

Predicate: five events requested with limit2 are delivered as [1,2], [3,4], [5] without skipping; watermark remains observed head while cursor advances only through emitted events. Empty normal pages retain the input position. Legacy resync snapshots retain watermark cursor semantics. Current membership, tenant scope, private headers and no durable GET effects remain valid.

Scope is one existing composition function plus real bound-route tests. Existing spec requires last emitted position, so no new architecture or API is designed. Normal cursor = last event.sequence or inputafter when empty; resync cursor = watermark. No SQL/parser/schema/generation/UI/account changes. No new native test is required because storage, serialization and transaction boundaries are unchanged.

Throughput: first real failing route precedes fix; one worker owns composition.ts, another owns an independent test file/worktree; root owns integration, docs, merge and final gates. Work begins at40bf2b62 until76merges. Original dirty checkout remains untouched. Primary worktree was prepared under fastlane-account-pagination-20261104 before the scope pivot; its branch is MichaelF/publishing-feed-continuation-20261104. Reused clean account-contract worktree with a new feed-contract branch. Existing dependencies/directNode24 only, no installation.
