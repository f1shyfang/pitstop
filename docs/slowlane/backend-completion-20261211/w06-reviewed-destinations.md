# W06 | Confirming several reviewed destinations

A creator can review two to twenty manual destinations for one creative version and approve them together. Each review retains its own account, mode, caption, schedule and provider options. Each confirmed placement has its own publishing job and outcome. This covers the multiple-destination requirement in [Publishing](../domains/publishing/prd.md) and its confirmation boundary. The existing one-placement command remains available.

## Approval and recovery

Studio lists the exact reviews in order. A duplicate account and mode is invalid. A different creative version, changed review, expired authorization or an unreviewed extra destination prevents confirmation. Removing a review from the list changes the proposed group. It does not cancel the saved placement. The user reviews the revised list and gives explicit consent before sending.

The confirmation route accepts a request key, `consent: true` and an ordered `destinations` array. Each entry carries the placement ID, expected revision and review digest. The workspace transaction uses the same author, content, adapter, account and schedule checks as a single confirmation. It validates each placement, promotes its hold, creates its job, records the audit and reserves its Pilot allowance. The group has one command receipt. Any failure rolls back the entire command.

After the last write the server compares the database clock to every approval and hold deadline, including the shorter provider receipt and credential deadlines, and checks each schedule window again. A previously accepted command can be read again after a configuration change or a subsequent cancellation. Current membership is required. Reordering a submitted list under the same key conflicts.

A reply must match the submitted destinations, order, revisions, schedules and distinct jobs. On a lost or inconsistent reply Studio retains the command for explicit retry within the same mounted session. It distinguishes a definitive refusal from an ambiguous transport error. A full page reload can lose that in-memory key.

## Verification

The [evidence](evidence/w06-reviewed-destinations) includes the initial route, UI and native failures. A controlled clock change after the final receipt initially allowed an expired TikTok approval through. The regression now proves rollback and a successful retry at the ordinary clock. An earlier run exceeded the default 15-second test timeout during fixture use. The recovery record identifies the single test schema and matching allocation, completes that fixture's cleanup and verifies no remaining clients or scratch schemas. The corrected test uses the neighboring native test timeout.

At `7120754aa5470c9ee1f511a90d73f2c2b98363ec` against `d2f9471f55e2e9674690877071138485cdd72b4c`, 420 portable cases and 19 PostgreSQL cases passed. The database run includes a historical 37-entry prefix check. Controlled account and worker tests cover competing confirmations, atomic failure, two independent holds, cancellation of one sibling, replay after storage configuration loss, and denial after membership removal. After one worker succeeds, a second worker with a revoked author records its own failure before contacting the provider. Calendar and usage reflect both results.

Independent interaction tests then exposed stale response handling and retry-key changes during edits. Only the scheduling client and its tests changed between the native run and `be454b1bc81de3716af9cf11486abfd2c200e9b3`. Route generation, TypeScript and scoped Biome passed with twelve warnings. All 427 portable tests in 37 suites and 70 independent tests across five suites passed, with overlap.

Authentication, provider responses, storage and delayed clock readings are controlled. No live publication, automatic scheduling, TikTok Inbox activation or new provider permission is included.
