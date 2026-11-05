# Legacy worker protocol separation — frozen candidate

Checkout /Users/mf/dev/fastlane-research-worker-separation-20261105, branch MichaelF/backend-research-worker-separation-20261105, base 450caee27cae5f5c6309592eeff7b8fd32132a75. Only Intelligence infrastructure/drizzle-repository.ts and worker-runtime.test.ts modified. No commit, app/browser/auth/provider/native database effects. Embedded PGlite is in-memory and closed after suite.

## Actual changes

Legacy runnable/expired selectors, direct claim and terminal lock, claim cancellation/failure/expiration, expiration reconciliation, finish/fail and direct cancellation use accounting_protocol='legacy'. Both read admission gates and final UPDATE predicates are guarded. The expired selector preserves parentheses around queued/running OR branches. Pilot facts writer persistResearchResultFacts is unchanged and remains available to the separately reviewed pilot execution service. No default composition, schema, migration, provider activation, or policy changed.

Legacy activeResearchJob checks the locked row's protocol before reuse or expiry reconciliation. Existing cross-protocol intelligence_jobs_active_scope_uq prevents a second same-scope active job: nonlegacy occupancy therefore throws IntelligenceError(conflict,research_accounting_protocol_conflict), rather than filtering it and blindly inserting. queueResearchJob cancellation is additionally guarded. reusableActiveResearchJob delegates through this gate. The actual create handler calls it before Billing.reserve, so no new reservation is created by that conflicting path. Actual HTTP mapper returns409; no handler edit was needed.

Direct legacy user cancellation locks/reads protocol and explicitly throws IntelligenceError(unavailable,pilot_research_cancel_unavailable) for any nonlegacy job, including terminal jobs, until pilot cancel routing is bound. Actual mapper returns503. This prevents the current handler from recording a misleading cancelled receipt or returning false success. Existing not-found/legacy cancellation behavior remains. Read projections still show pilot rows; exclusion is confined to legacy mutation/dispatch paths.

Competitor invalidation and evidence privacy/redaction methods are unchanged and are not blanket-filtered by protocol. Embedded competitor archive regression verifies pilot-marked jobs remain invalidated with unknown billing state. No claim is made that embedded fixtures prove canonical privacy-family reconciliation.

## Red / green

Before production edits, actual repository SQL tests showed runnable selector returned a pilot-marked row and direct claim produced its attempt/fencing token. Retained /tmp/mvp-research-worker-separation-red-2-20261105.log (2 genuine failures). Initial wrong-root Vitest invocation retained separately in red log.

After adjacent lease extension, actual queue tests showed unchanged inputs reused the pilot ID and changed inputs cancelled the pilot row. Retained /tmp/mvp-research-worker-queue-red-2-20261105.log (2 genuine failures, no teardown error). Earlier attempt also exposed a fixture cleanup lifecycle timestamp omission and is retained.

First filtered queue implementation encountered the real cross-protocol unique index; reported to root before correcting with explicit approved protocol conflict. /tmp/mvp-research-worker-separation-green-2-20261105.log retains those two23505 errors plus a queued-expiry fixture lifecycle mismatch. No SQL/constraint was weakened. Fixture now uses lifecycle-correct fields. An earlier full suite attempt stalled because new queued legacy fixtures survived into old tests; it was stopped, with log retained, and afterEach now closes remaining in-memory queued/running test rows with valid terminal fields. This is test isolation, not application behavior.

Initial focused result: **77/77 PASS, zero skips**, three suites (25 worker cases including all prior11, plus execution and evidence source classification). Log /tmp/mvp-research-worker-separation-frozen-20261105.log. Tests assert exact null/false/no-commit result rather than accepting arbitrary rejection; direct terminal attempts preserve job and create zero batches/observations/audits. Typed queue/cancel conflicts, unchanged pilot job, no duplicate job, queued/running expiry, real terminal lock, bound worker zero provider/Billing calls, API409/503 mapping and privacy invalidation included.

Full web tsc PASS: /tmp/mvp-research-worker-separation-types-frozen-20261105.log empty. Canonical Next typegen generated ignored route types using a disconnected placeholder DATABASE_URL; no server/connection was started. Restored typegen's incidental next-env.d.ts tracked change to exact HEAD; only the leased two files remain dirty. Initial missing RouteContext and test generic inference errors retained in types log, corrected without generated shims. Biome and git diff --check PASS.

## Proof limits / next gate

These are actual SQL effects in minimal embedded legacy-schema fixtures with accounting_protocol added. Pilot rows are synthetically marked; they are NOT canonical admissions, actual authorizations, Billing family conservation, concurrent prefix-lock or PostgreSQL17 deployment proofs. No genuine provider response or external request is involved. Full canonical native proof must use real admission/authorization/Billing rows under a separate root-authorized lease. Existing pilot execution/fact writer tests remain green but no new actual-native execution claim is made.

SHA256:
- drizzle-repository.ts 089250d231ebc7f0eb28a6a3325667c41fc0b101789f82142573932ebe3c9ad1
- worker-runtime.test.ts d2785906e5e550bcea8ed187eee6f765b76f66d49a2fd9a45ea881c91af8a592

## Final expanded portable gate

Root requested all Intelligence tests and a different-scope positive. Added same-workspace/type different-scope queue case: creates legacy job, leaves pilot unchanged. Final actual run **291 PASS, 36 opt-in SKIP (19 passed/5 skipped files)** in /tmp/mvp-research-worker-separation-intelligence-final-20261105.log. Explicit TEST_DATABASE_URL and PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL unset; no native connections. Prior full run290PASS retained. Frozen web types PASS (empty /tmp/mvp-research-worker-separation-types-final2-20261105.log), Biome/diff PASS. Final worker suite contains26 cases; original11 remain. Only the two leased files dirty, no commit.
