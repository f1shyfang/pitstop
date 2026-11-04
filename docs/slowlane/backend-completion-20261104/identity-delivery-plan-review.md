# Independent review: Identity invitation delivery completion plan

2026-11-05 — PASS for the bounded source increment described in `/tmp/identity-delivery-completion-plan-20261105.md`. No necessary plan amendments found. This is planning approval, not source acceptance or release completion.

## Reviewed authority

Read approved objects using `git show`, not mutable worktree content:

- `/Users/mf/dev/fastlane-publishing-continuation-20261104` object `1823004c`, `docs/slowlane/feature-planning/identity/implementation-plan.md`, especially lines 45, 71–77, 93–96 and 118.
- Same object/path prefix, `technical-spec.md` S7 (lines 108–118) and S9 (132–136), and `prd.md` operational outcomes (line 11) and R8 (line 31).
- `/Users/mf/dev/fastlane-account-contract-20261104` object `8c37ff0e`, `apps/web/src/modules/identity/application/run-deliveries.ts`, `apps/web/src/lib/jobs/service.ts`, `apps/web/src/lib/api/validation.ts`, and `apps/web/src/app/api/internal/jobs/identity-invitations/run/route.ts`.

No test, installation, database operation, provider call, deployment, or external write was performed. Only this `/tmp` review document was written. Other owners' source remains untouched.

## Findings

1. **Content-free operational telemetry is approved work.** Implementation-plan line 45 explicitly calls for a strict event union, injected sanitized local logging, canary privacy tests and sink-failure isolation. Line 75 requires service-only aggregate queued count/oldest age plus separate expired-started/unknown counts and verified claim/outcome/error hooks. The proposed fixed event projection, closed outcome/code mapping, no IDs/content labels, and post-commit emission meet that scope. A queued attempt staying queued while its invitation becomes unavailable is represented honestly, rather than inventing a terminal attempt state.

2. **Persisted transitions remain authoritative.** Source `markUnavailable` returns true on existing unavailable and other unchanged branches, while claim cancellation can return null after committing a real cancellation. The plan correctly requires explicit changed/unchanged/busy descriptors instead of deriving event counts from those current processing booleans. `reconcile` already uses capability revalidation after locks and rejects duplicate terminal outcomes. Emitting only after a successfully resolved committing transaction preserves rollback and duplicate semantics. Counting lease-expired unknown followed by valid late settlement as two different transitions is appropriate; it does not claim exactly-once telemetry or inbox delivery.

3. **Failure isolation and boundedness are specified adequately.** The adapter catches validation/sink failures, handles runtime returned promise rejections without awaiting them, and never logs raw exceptions or changes the business/audit result. The fixed-shape aggregate SQL avoids loading payload rows and truthfully discloses that database scan cost depends on data size. The existing runner budget must remain an implementation acceptance constraint: adding one fixed query does not by itself establish a time bound. Honor the plan's instruction that telemetry cannot defeat the runner budget, and verify this during source review; no extra policy or monitoring service is required.

4. **The 1KiB discrepancy is real and narrowly scoped.** Technical-spec S7 line 112 specifies strict runner JSON <=1KiB. At `8c37ff0e`, the route delegates to shared `readJson` with its hard-coded 16,384-byte declared/streaming limit. The proposed optional validated maximum, unchanged shared default, Identity-only 1024-byte use, and declared/chunked byte-boundary tests close the exact clause. It appropriately requires the root's shared-file lease and preserves bearer service authentication rather than applying browser mutation-origin requirements. If this optional hunk is omitted, exact S7 runner-body conformance must stay open as the plan states.

5. **Operational limitations are accurate.** Implementation-plan line 75 explicitly says “Document scheduler unconfigured state, no schedule creation here.” Lines 77 and 94 reserve live adapter/scheduler verification for future separate authorization. Line 95 requires measured operational evidence and configured/unavailable sink/alert status. The plan labels synthetic/local evidence, lost-event windows, scheduler UNCONFIGURED/UNVERIFIED, backend/alerts UNCONFIGURED and live delivery UNVERIFIED. It invents no service, schedule, SLO, retention rule, retry policy or authentication bypass. It correctly leaves broader bootstrap/auth/CAS telemetry and integrated acceptance open.

## Implementation conditions retained from the plan

Root must pin the final current-fix source, allocate the emitter/shared-helper hunks, preserve concurrent invitation fixes, and review the exact implemented diff independently. Native/database and provider/scheduler execution require their existing isolation/authorization gates. No release claim follows from this plan PASS. Signout diagnosis remains outside this review and increment.
