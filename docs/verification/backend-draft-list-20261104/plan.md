# Bounded draft list continuation

- [x] Read Principles and ground the next gap.
- [x] Independently verify and merge71 after exact-head CI passes.
- [x] Capture unchanged baseline and compare two pagination designs.
- [x] Approve precise response/cursor contract before implementation.
- [ ] Implement with red-first route regression; independent boundary tests in a separate worktree.
- [ ] Run integrated tests, types, lint and any required native precision check.
- [ ] Independent source and evidence audit; publish next draft PR.

Predicate: current members can traverse fixed draft-list fixtures in bounded deterministic pages without duplicates or omissions, including timestamp ties and submillisecond values; malformed or cross-workspace cursors fail safely; missing/foreign membership cannot expose content; GET has no durable effects. Explicitly document weak consistency across mutations. Preserve settled POST/PATCH/detail and reviewed caption authority. No UI/schema/provider changes.

High rigor for tenant privacy and cursor correctness. Root owns merge/integration/trail. Two independent design sketches, one implementation owner, separate test owner; source reviewer independent of both. Target one bounded implementation increment; reassess if schema or producer dependencies arise. Branch MichaelF/publishing-backend-next-20261104 from f1f94383. Original dirty checkout untouched; sparse worktrees omit videos, reuse existing dependencies with direct Node24. No install. No cloud chat required for internal subtasks.

Throughput: baseline and design run concurrently; approval of cursor shape precedes code; implementation and contract tests own distinct files/worktrees; root integration waits for stable commits. Native precision testing only if needed by selected SQL representation.

Approved contract: judgment.md supersedes candidates. A page envelope with exactly id/state/updatedAt per item, no reason/revision; default50/max100; strict workspace-bound exact-microsecond cursor; defensive trusted query bounds; weak consistency. Independent native precision case uses exclusive root-leased isolated PG17; no new race suite.
