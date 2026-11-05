# W01 revocation UI diagnostics — frozen for review

Base recovery checkout 1515478115351d3ba57798e5335e8b40844c0b39. Only leased identity-session-bootstrap.mjs and its existing test changed. Unrelated untracked __pycache__ preserved. No commit. No app/browser/auth/provider/native effects.

Actual four existing revocation UI awaits moved unchanged into exported verifyRevocationUi for direct pure testing. Each has a closed revocationStep durably persisted before the await: reload, Clerk signed-out poll, resolved sign-in surface poll, workspace-heading absence. Existing predicates, order, and 15-second poll deadlines retained; no behavior repair, retry, forced signout, or classification waiver. Successful revocationUi evidence still assigned only after all four checks pass.

On failure, the helper reads a bounded two-second probe before main finally closes surfaces, then rethrows the identical original error. Probe/persistence failure does not replace that error. New phase clears stale probe. Private durable ledger includes revocationStep/revocationProbe. Read-only probe reuses existing tracking/deadline machinery and closed prior fields; revocation mode adds userPresent, sessionPresent, emailVisible, signInHeadingVisible booleans and workspaceHeadingCount 0/1/multiple/unavailable. Raw text, URLs, subjects, SDK task strings, and exception messages are not retained. Expired reads cannot proceed to later locators or mutate returned evidence.

148/148 pure tests PASS, zero skips, in /tmp/mvp-w01-revocation-diagnostics-tests-final-20261105.log. New tests call the actual extracted helper, execute actual poll callbacks with controlled Clerk state, inject asynchronous rejection at each await, assert persist-before-action ordering and unchanged deadlines, primary-error identity with failed diagnostics, closed step rejection, persistence barrier prevents UI effects, sensitive sentinel exclusion, and timeout/late completion safety. git diff --check PASS. Biome format PASS; Biome check exits successfully with existing one optional-chain warning and eleven template-literal informational diagnostics outside this delta.

SHA-256:
- bootstrap.mjs: 998e9bb02c5fa0de955cb31658b79873f81a9958b4b54cd3c9fa6dc7a2ae8482
- bootstrap.test.mjs: 8039e17c23bb3b5f89c7f236bc27682839b0f22191f160ec8114e6a974b913ae

Scope/limits: this labels the four revocation UI checks responsible for the run08 diagnostic gap. Other later return-A/B phases remain as before and are not claimed newly instrumented. No live reproduction or acceptance claim; original run08 FAIL and all unknown request classifications remain unchanged.

Sentry grounding: inspected retained run08 result structurally without exposing identifiers. All request-ledger entries are POST; none retain a JavaScript path. Two specialized Protect loader records exist, but these do not constitute the missing Clerk browser bundle identity or a Sentry initiator stack. Therefore exact observed Clerk/Sentry script URL cannot be reconstructed from this ledger. Prior report /tmp/mvp-w01-run08-revocation-ui-diagnosis-20261105.md records installed Next endpoint grounding and unresolved SDK attribution. No new network request, security optout, endpoint waiver, or evidence capture broadening was added in this implementation.
