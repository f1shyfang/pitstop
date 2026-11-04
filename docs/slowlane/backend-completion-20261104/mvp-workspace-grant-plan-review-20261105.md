# MVP-W01 workspace-grant plan review

Verdict: PASS — revised plan closes the legacy browser-fixture finding and fixes the historical replay decision. Source/native/browser acceptance remains required.

Reviewed `/tmp/mvp-workspace-grant-plan-20261105.md` against actual source in `/Users/mf/dev/fastlane-publishing-continuation-20261104` and the retained Pilot-G01 atomic-new-create obligation. This is a read-only plan review, not runtime acceptance. No source, DB, environment or provider changes were made. Only this review file was written.

## Finding: existing browser suite cannot retain its shared owner fixture

The plan enumerates native/portable fixture adaptation, but omits `.slowlane/e2e-tools` from proposed file ownership and required regression adaptation. This is a deterministic regression when new creation consumes permanent two-slot allowances.

Evidence:

- `.slowlane/e2e-tools/tests/setup.spec.mjs:63` provisions only `owner` and `other`, persisted as one shared users array.
- `.slowlane/e2e-tools/playwright.config.mjs` uses project `identity-smoke` with `testMatch: '**/identity.spec.mjs'`, matching both `tests/identity.spec.mjs` and `tests/brand/identity.spec.mjs`.
- `tests/brand/identity.spec.mjs:131` takes `users()[0]`; the first test creates primary and empty workspaces (`150`, `229`). Its second test again takes the same owner (`271`) and creates another workspace (`302`).
- `tests/identity.spec.mjs:188` again takes that owner; its lifecycle creates two workspaces (`196–211`). Isolation (`261–269`) and invitation/membership (`288–296`) tests also create further workspaces with that owner. Serial mode and one worker do not reset permanent slots.

Required bounded plan amendment:

1. Allocate fixture-only ownership of `.slowlane/e2e-tools/tests/setup.spec.mjs`, the two `identity.spec.mjs` files, and `scripts/cleanup.mjs` only if the existing flat recorded-user cleanup needs adjustment.
2. Provision unique owned real Clerk TEST actors for each independent workspace-creating test/purpose. Explicitly select actors by stable fixture purpose; preserve distinct member/outsider subjects. Each purpose must stay within its own two lifetime create grants. Reusing one newly segmented owner across Brand's two independent tests would still exhaust slots and is insufficient.
3. Keep every owned actor/organization recorded as soon as created and covered by exact cleanup, including partial setup failure. The current cleanup loops over the manifest users array and may need no semantic change if that shape is retained.
4. Preserve all existing lifecycle/isolation/Brand/member assertions and actual creation calls. Add the intentional third-create denial in the focused pilot journey; do not substitute skipped assertions, cap increases, slot deletion, account resets, bypass flags or commercial fixtures.
5. Run the affected legacy browser project with its full matching-file set on the final reviewed source and report actual result/blocked real-auth configuration. Native source review alone is insufficient to claim that suite still works.

This is fixture maintenance necessitated by the new invariant. It does not expand production Identity scope or grant invitation-delivery authority.

## Confirmed sound portions

- `createWorkspaceWithDb` is the genuine transaction seam. Replacing its existing initial preference insert/lock with `beginPilotEnrollmentInTransaction(tx, actor)` retains actor-first serialization. `PilotEnrollmentLock` uses a WeakMap binding to the exact transaction and actor, so the returned witness must be passed intact.
- `requireWorkspaceInTransaction` obtains the workspace lock. Calling it after the actor witness, after actual owner/membership/source creation, and then invoking `getPilotStorageComposition().pilot.grantPilotWorkspaceInTransaction` uses the same AppTx throughout. The runtime passes the provided transaction to the repository; the real Creative opening collector scans that transaction. There is no required nested transaction or payment baseline.
- The repository verifies owner authority and genuine actor/operation/workspace source, installed immutable policy, real storage opening, and permanent slots. Throwing on the third new create inside the enclosing transaction rolls back workspace/membership/defaults/operation/Identity audit as well as Billing facts. The plan correctly rejects a client-side create-then-enroll sequence and the bare collector-free pilot singleton.
- Root's chosen historical compatibility boundary is correct and should replace the plan's remaining-decision wording: exact historical `workspace_create` replay is read-only with respect to grants/slots; it does not backfill. Retain current-member authorization, including original creator after transfer. The current native test `native-postgres.integration.test.ts:172–222` explicitly expects transferred creator replay to return member and membership removal to yield conflict. Replay must precede owner-only grant calls and new-slot admission.
- The new default-route/native coverage is appropriately stronger than current supplied-DB Identity tests: exercise actual POST/default getDb/composition and real grant/collector facts; only external Clerk resolution may use its established test boundary. Report missing native execution as missing proof. Test failures may not be solved by injecting successful grant fakes.
- Keep migration, FirstOwner/competitor producer and shared composition ownership with the separate capacity owner. Pin and consume that owner's adopted composition export in final combined source. Do not demand commercial subscription/account/payment seed rows; their absence is an asserted requirement.

## Disposition

No source or database action is requested by this review. Once the plan explicitly adopts Root's replay decision and allocates the legacy fixture adaptation above, the plan is suitable for implementation subject to its stated source/native/browser gates. This verdict does not close whole Pilot-G01, G02 or G03.

## Revised-plan reassessment (2026-11-05)

PASS. Re-read the revised plan and checked its fixture mapping against actual legacy specs. The required amendment is now explicit: setup plus both matching specs are allocated; cleanup is conditional because its existing flat-array traversal supports arbitrary recorded users. Six distinct active purpose actors are budgeted at 2/1/0/2/2/1 successful workspace creates respectively. The independent domain-read test now explicitly creates and selects its own two real workspaces instead of inheriting prior tests' actor state. Both Brand tests have different owners. The existing invitation test skips before actor lookup and remains deferred; no new test skip is introduced. Partial setup persistence, exact cleanup and failed-resource retention are specified.

The canonical authenticated and Brand scripts each use their own actor and exactly two successful workspace creates, so no compatibility source change there is needed. The plan requires the full matching legacy project, records its pre-existing invitation skip separately, and retains the focused third-create denial/grant evidence.

Root's read-only historical replay decision is now fixed in the plan, including transferred current-member replay and no automatic grant backfill. No remaining finding in this plan delta. This review changes only this report and does not authorize or claim source/native/browser completion.
