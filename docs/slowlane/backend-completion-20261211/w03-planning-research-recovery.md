# Reviewing existing research from a campaign

This is a bounded caller change for Planning-P09, P10, P11 and P12. The [four source hashes](evidence/w03-planning-research-recovery/source-sha256.json) cover the implementation and tests at `0871ba6b694a5e1d7a3a5d1b2815e50fa1da33cd` against `76fcc2bc8d165896ad97eba084d3b97d7bc59b96`. The existing Research and Planning services continue to decide current membership, reference availability, version checks and approval.

## Reading and recovering

The campaign planner reads its current research reference. It distinguishes a campaign without a link from current, stale, revoked and unavailable uses. It shows reference IDs and versions without private evidence text. An owner can explicitly detach a link from the matching saved draft. Reviewed and approved campaigns must be revised first. Prior brief snapshots and research evidence remain unchanged.

Save outstanding draft edits before detaching. Unsaved angle inputs are protected, including while a new angle is being created. A failed or version-mismatched read offers a refresh or a full reload. Replacing unsaved edits requires confirmation. A detach whose outcome is unknown locks conflicting changes until an exact retry or current paired readback resolves it. The caller adopts a newer, consistent campaign with no current use. A refreshed link cannot be silently removed by an earlier intent. The pending command key is held in memory. A browser reload relies on fresh authorized state.

## Review and approval

A request to submit requires usable research for the current campaign, or a confirmed absence of a link. After saving, the panel and the submit action share one new research read. The caller waits for both that result and the current Brand revision. Missing, stale or inconsistent research prevents submission. Changing session, role or workspace prevents an obsolete completion from submitting a review. Approval also requires an owner, the loaded exact brief and the campaign version immediately following that brief's source version. If the campaign changed afterward, the planner still offers revision.

## Verification

The [evidence index](evidence/w03-planning-research-recovery/log-sha256.json) retains early failures and later passing runs. The original mounted case failed with the research controls absent. The first review exposed late angle creation erasing newer input and an enabled approval action for unusable research. Nine added checks failed before repair. A later review reproduced submission before the post-save read completed and approval after a detach. Five additional cases failed before the second repair. A syntax error in an intermediate test run was corrected before verification. Earlier filtered cases do not count as full suites.

Final route type generation, TypeScript and scoped Biome passed. All 146 portable tests across twelve suites passed. Independent controlled tests passed in 84 executions with some repeated controls. The six PostgreSQL 17 suites passed 65 tests across campaign lifecycle, research, invalidation and delivery, including migration prefixes and the full 44-entry journal. The allocation returned to its original clean state. These database checks exercise the existing services separately from the mocked React transport. No live browser, new opportunity authoring or linking, private sharing, provider activation or full journey acceptance is claimed.
