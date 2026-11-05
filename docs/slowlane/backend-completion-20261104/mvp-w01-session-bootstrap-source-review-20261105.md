# Independent W01 helper source review

**NEEDS WORK before live effects.** Four substantive defects are confirmed below. Supplied pure tests pass but do not cover these paths. No browser/auth/DB effects were executed.

## Findings

### [P1] Durable ledger-write failure does not prevent the next external mutation

File `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs:217` catches privateJson failure, sets mutationUnknown and resolves ledgerWrite. `authEffect` then awaits that resolved promise at line233 and unconditionally invokes fn at line237. The actual signup similarly awaits persist at line983 and submits at984. Thus ENOSPC/EACCES/atomic-write failure can be followed by a real user/org/revoke/signup effect without its required durable pending record. Post-response persistence failures are likewise swallowed and can permit later effects while uncertainty is already sticky.

Independently extracted the actual persist/authEffect functions into an isolated VM, injected a failing privateJson, and observed the synthetic effect invoked exactly once despite mutationUnknown=true. No filesystem/provider operation occurred. Required fix: a separately observed fail-closed durable persistence barrier must reject/stop before any effect; retain sticky uncertainty and known returned IDs, and prevent further effects after failed required persistence. Preserve bounded observation of background writes without converting their failure into permission to proceed. Add both pre-effect and post-result write-failure tests, including signup submit not invoked.

### [P2] Revocation UI can pass while Clerk and the page are merely uninitialized

File `identity-session-bootstrap.mjs:1225` reloads, then polls `globalThis.Clerk?.user?.id || null` for null. With no Clerk object loaded yet, that predicate immediately returns null. The next absent Your workspaces heading check can also pass on a blank/loading/prehydration document. The helper then records both revocation UI booleans true and proceeds to new sign-in without proving the actual resolved UI cleared A. Actual API401 is independently required and remains valuable, but does not supply the separate safe UI evidence claimed here.

Pure evaluation with absent Clerk reproduces the predicate passing. Required fix: positively wait for the actual SDK/auth UI to reach an observed loaded/settled safe state, then assert A's ready account/workspace state is absent. Use a supported signed-out/error/sign-in surface, not absence alone. Preserve original context/cookies and genuine revocation behavior; do not manufacture denial by signout/token/cookie operations. Add unloaded/loading/stale-ready negative cases.

### [P2] The ledger classifies known normal same-origin auth traffic as unknown app mutations

File `identity-session-bootstrap.mjs:604` marks every local nonbootstrap mutation UNEXPECTED_APP_MUTATION at dispatch, permanently, even when that request later finishes200. The actual previous owner-run06 ledger contains a real settled200 POST `/sign-in/client-trust`. Current `apps/web/src/proxy.ts:54` and its tests also explicitly support Clerk frontend proxy paths such as `/__clerk/v1/client`. This helper permits only the external publishable-key-derived frontend origin, so same-origin Clerk/proxied auth requests cannot take that path and can conservatively poison every real auth run.

Independently fed the actual attachLedger a synthetic same-origin `/sign-in/client-trust` request plus real-shaped response200/requestfinished events: its ledger entry becomes settled but mutationUnknown remains true. This is an observation-policy mismatch, not authorization to ignore arbitrary mutations. Required fix: ground a narrow exact auth-route classification in current Clerk/proxy source and intended signup/signin operations, retain method/origin/request ownership and actual completed outcomes, and validate the same classification independently in Python. Unknown/failed/5xx auth requests must remain blocking; only the approved bootstrap class may be reconciled without an observed result. No broad `/sign-in/*` or arbitrary local POST waiver.

### [P2] Syntactic error-message filtering is not a closed diagnostic-code boundary

File `identity-session-bootstrap.mjs:1324` serializes any caught exception message matching an uppercase pattern directly as reasonCode. Clerk/Playwright/fs exceptions are not exclusively locally created gate errors. A code-shaped sensitive or externally supplied message can therefore be retained verbatim despite the plan's closed/redacted result contract. Pure evaluation confirms a synthetic sensitive uppercase token passes this filter.

Required fix: use a closed allowlist or private local-error branding/map, as the already reviewed owner helper does. Unknown external messages must always map to a fixed generic code, regardless of character shape. Add a synthetic code-shaped sensitive-message test; do not retain raw message/stack/body/token values.

## Additional explicit plan alignment

`finishAuth` at line798 unconditionally calls ensureOrg. For A, the approved plan permits creating its exact organization **if the actual auth task requires it**; the present implementation creates it even when no organization task is shown. B's precreated fixture organization is already in scope. Before live use, align A's branch and cleanup/proof expectations with actual configured task observation rather than requiring an otherwise unnecessary auth mutation, or have Root expressly adopt that broader fixture step. This observation is separate from the four confirmed defects above and is not a reason to change Clerk settings or bypass the widget.

## Scope and hashes

Reviewed all four new files, actual source and tests against `/tmp/mvp-w01-session-bootstrap-plan-review-20261105.md` and `/tmp/mvp-w01-session-bootstrap-implementation-20261105.md`:

- bootstrap.mjs SHA256 `0ba6321c696055284357f48f899d50d602457577292f243e1de247a6dc0dfd91`;
- bootstrap.test.mjs `d19917f2ad7b4e72439637ebabe94f19948a26844f5aa612c47efb902de2199d`;
- lifecycle.py `d328ff884fa8c8f2b4e0f318f512113c29fe8733abe407815b460adbde79fd15`;
- lifecycle.test.py `636d3ddb93b6eb2968662239d304da659cfdc40ed76d8d81f82cc114964069f6`.

All names above have prefix `.cursor/skills/verify-slowlane/scripts/identity-session-` in `/Users/mf/dev/fastlane-grant-recovery-20261105`. Source was not edited during review. Other contributors' changes were preserved.

## Positive checks and test execution

The two predeclared exact page/context pairs, pre-navigation discovery, unsupported-target history, dedicated-worker inventories, original A context through revoke, server-side session binding, distinct returning session, preserved old session IDs and exact A/B zero-state checks are structurally sound. No token/session injection or backend-created A path is present. Actual API401, same actor after return, distinct B and zero tenant/grant state are independently required; early cached200 does not pass the revoke gate.

The independent lifecycle pins copied/executing helper/source, enforces owned loopback cluster and process/start/group/listener, mandatory pre-stop idleness, post-stop zero-other-sessions and exact stopped readback. Its zero-state validator is separate from one-workspace recovery assertions. Proof/hash binding and verified-proof bridge after fixture deletion are present. Exact recorded session/org/user cleanup waits for stopped verification and retains quarantine on unknown outcomes. Runtime metadata/event ordering and configured signup/task behavior remain untested rather than silently assumed.

Executed `node --test identity-session-bootstrap.test.mjs`: **30 passed**. Executed `python3 -B identity-session-lifecycle.test.py`: **2 unittest methods passed** (valid proof plus16invalid variants), without bytecode writes. The test module imports only definitions from lifecycle/control; no main/native function executes. Additional isolated actual-function tests reproduced the persistence and auth-classification defects, and pure predicates reproduced the UI/error-boundary weaknesses. No native or browser acceptance is claimed.

## Next gate

Fix the actual source, expand targeted pure negatives and independently review exact amended bytes before any W01 live effects. Two-context Chromium and configured real signup/revocation remain future runtime evidence, not delivered by these pure tests. Failed partial attempts must remain failed and exact fixture uncertainty must remain durable.

No source/index/ref, browser, auth/Clerk, DB, provider, app or process-control/lifecycle action was performed. Only this requested report was written; tests used local pure code and synthetic inputs.
