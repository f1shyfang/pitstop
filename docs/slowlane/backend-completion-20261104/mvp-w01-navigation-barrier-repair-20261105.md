# W01 run14 navigation ordering repair

Run14 remains FAIL. Root reported a known cache-action invocation with RSC200 but document-cancellation transport; that does not prove when or why cancellation occurred. Read-only source inspection identified an unguarded normal navigation after session capture, a plausible cancellation race. No retrospective success or header evidence is inferred.

Only identity-session-bootstrap.mjs and its test changed in the recovery checkout. Inside the existing workspace-navigation diagnostic step, finishAuth now awaits the existing durableAuthBarrier before normal page.goto. This persists first, drains observed unsettled cache-action candidates using the existing bounded ten-second drain, and rejects sticky mutationUnknown. No transport classification, bootstrap exception, auth outcome, or session assertion changed. This barrier covers observed candidates, not an assertion that the SDK can never emit a future request.

Controlled regression extracts actual finishAuth and actual durableAuthBarrier into the existing VM harness. A cache-action candidate appears during session capture (after earlier organization barriers); controlled drain is held pending and navigation must remain zero until settlement. Separate drain rejection and sticky-unknown outcomes reject without navigation and retain workspace-navigation as the primary diagnostic step. Every held promise is released/drained in finally. The drain itself is controlled, so these are ordering tests, not real network/browser proof.

Initial test setup incorrectly made the candidate pending before organization choice; retained first RED log documents that fixture error. Corrected baseline RED proves the intended boundary: 170 pass / 3 fail, no navigation barrier and two missing expected rejections. After the minimal source repair: 173/173 pass. Syntax and git diff --check pass. No live browser, Clerk, app, DB, or provider effects; no commits.

Evidence:
- /tmp/mvp-w01-navigation-barrier-red-20261105.log (initial fixture error)
- /tmp/mvp-w01-navigation-barrier-red-corrected-20261105.log (valid baseline RED)
- /tmp/mvp-w01-navigation-barrier-green-20261105.log (173 PASS)

Frozen SHA256:
- .cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs: 227c8b1d53105c249fc139b5ad7cbff40c2d43da0302241dcad0d3089b31d738
- .cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.test.mjs: ae319f7cd6f0e5407b2d2636837a957935b5bc7f4bf722744bc230501eca04ed

Independent source review and a fresh authorized real run remain required.
