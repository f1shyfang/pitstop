# Workspace pilot and legacy Identity browser evidence

Date: 2026-11-05. This summary combines two distinct browser journeys, their retained failures, exact source pins, database boundaries and cleanup.

## Journey A — atomic workspace pilot grant

**Passed** on committed source pin `1be3a5609cb5922163c2769761854b077d0fa54c`. Root independently inspected the final result and run manifest and confirmed all five stages, the empty baseline, exact request ledger, database counts/provenance, cleaned run and disabled provider flags.

The canonical isolated Slowlane launch/doctor/cleanup flow reported 15 migrations and zero initial workspaces. A fresh Clerk TEST identity signed in through the real form. The UI created two owner workspaces (two POST200s), renamed the first and confirmed it after reload, switched through both sidebar and settings controls, and confirmed selection after reload. A third fresh workspace was submitted through the same UI and received POST409 with the safe slot-limit message; no third row was persisted. Read-only workspace listing and both pilot summaries reported the two active workspaces. Read-only SQL confirmed two workspaces, source operations, owner memberships, workspace defaults, member defaults, active grants and permanent slots; slot ordinals were1 and2; actor, source-operation, result-workspace and grant-slot provenance matched; `users.clerk_user_id` matched the signed-in owned Clerk TEST subject; no third row remained. Exact-owned Clerk user/organization/session cleanup, final Doctor and isolated local cleanup all passed. Relay and producer fixtures were off.

The first Journey A attempt on earlier helper pin `62399565f54b3eb12b94e6f358376066e139bdf1` is retained as a failed harness attempt: two UI creates and the real third POST409/visible denial worked, but its locator matched two ARIA alert nodes. The failure run cleaned its exact Clerk fixture and isolated DB. The helper then targeted the single alert containing the slot text and the complete Journey A passed on a fresh instance. It was a browser-helper defect, not a product defect.

Detailed private artifacts: `/tmp/mvp-workspace-grant-browser-20261105/journey-a-retry/`; previous failed attempt: `/tmp/mvp-workspace-grant-browser-20261105/journey-a/`; sanitized report: `/tmp/mvp-workspace-grant-browser-20261105/journey-a-summary.md`.

## Journey B — complete legacy Identity smoke project

Final project result: **6 passed, 1 intentionally deferred invitation test skipped** on application source pin `dcd4a4ad379bbbeae75d01aab6815e1794011fac`, with the scoped Identity domain-read test-timeout commit `a2cd24ab868300ddcd0a0f5c531ca1e2c16cfb8c`. Both matching Identity spec files ran; the only skip was the existing invitation lifecycle test, whose two actors remain intentionally unprovisioned. The final timeout change sets90s only on the full domain-read journey; every route and assertion remains.

Attempts are preserved separately:

- An initial CLI invocation was rejected for an unsupported screenshot option and ran no tests or fixtures.
- The first actual Playwright attempt prepared six purpose-labelled Clerk TEST fixtures, but two browsers could not launch because this config ignored the executable-path environment variable and looked for a missing cached headless-shell. Four tests did not run; exact-owned Clerk cleanup succeeded and no app workspace was created.
- The first full browser run with a private config explicitly selecting the approved Chromium executable produced5 pass,1 deferred invitation skip and1 timeout failure. The domain-read test hit its whole-test45,000ms deadline in the last route sweep. Its retained error context shows the expected supplier-deferred text in the rendered page; this run is a failure, not a pass.
- A focused fresh-actor diagnostic with a private90s timeout passed the unchanged domain-read journey in41,483ms. It is diagnostic evidence, not full-project acceptance; it showed little margin against the old45s budget.
- After the single-test timeout was raised to90s, the full project passed6 tests with the one explicit invitation skip. Playwright global teardown confirmed deletion of each run's six exact-owned Clerk test users, organizations and sessions.

The dedicated persistent PostgreSQL test target was `slowlane_identity_browser_20261105`, OID31226, role `backend_test`, loopback127.0.0.1:55484. Before the runs it had public vector/pgcrypto, one policy,29 retained test workspaces and0 grants. It was intentionally **not** an empty/fresh database. The first browser-launch failure added no app rows; the later timed-out full run, focused diagnostic and final passing full run created18 UI workspaces total. Afterward read-only counts were47 workspaces,47 create operations,18 pilot grants,18 permanent slots and18 exact grant/source-operation/result-workspace provenance matches. The original29 workspaces remain. These are persistent test-only rows; no existing rows or schemas were deleted. The exact attested app process from the account-contract checkout was stopped after verification; port3200 is free and its runtime attestation and Clerk fixture manifest are absent. The database itself remains available with the recorded test rows.

Private B evidence: `/tmp/mvp-workspace-grant-browser-20261105/legacy/` (sanitized summary `/tmp/mvp-workspace-grant-browser-20261105/legacy/summary.md`). Logs for the browser-launch failure,45s timeout, focused diagnostic and final run are retained; screenshots, trace and video were disabled. The database is persistent and must not be described as clean or empty.

## Boundaries

Both journeys used real Clerk TEST sign-in and exact-owned cleanup. Only the two explicitly allowlisted Clerk TEST values were read from the original environment file; no other provider credentials were passed. There were no supplier, financial/commercial, Relay, media-producer, publishing or live social actions. The original user app was not attached to or modified. The invitation journey remains deferred. These browser results do not replace Root's CI, native contract, capacity-composition or whole MVP-W01/G01 review.

Evidence directories/files are private (0700/0600) and not committed.

## Post-integration Journey A rerun

On the merged PR96 head `97d3f3bcfcbfa90ca675435af4cfa8eec64ff638` (helper blob unchanged), a fresh canonical isolated Journey A run passed all five stages with16 migrations and zero baseline workspaces. The real UI request ledger was `200, 200, 409`; read-only corroboration confirmed two grants/slots and exact source-operation lineage, correct Clerk actor mapping, and no third row after cap denial. Both actual pilot summaries were active; each `intelligence.competitors` meter was verified with `used=0`, `held=0`, `remaining=10` (`limit=10`, not over limit). Clerk fixtures and the local run cleaned up successfully. Private evidence: `/tmp/mvp-workspace-grant-browser-20261105/journey-a-postmerge/` (0700 directory, 0600 files). No provider or producer fixtures were enabled. The legacy Journey B result remains the separately recorded pass on its earlier source pin; it was not rerun for this integration.
