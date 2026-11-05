# PR106 client reload fixture timing regression

Only leased `apps/web/src/modules/intelligence/presentation/client.integration.test.tsx` changed in `/Users/mf/dev/fastlane-research-protocol-tests-20261105`, branch MichaelF/backend-research-ci-regressions-20261105, base7205a7272c2d9ae177cd0808baa2f896dd2ed1c4. No product code, other test, migration, branch, commit or push changes. Pure jsdom tests only; no external/native/app effects.

## Reproduction and cause

Original file passed14/14 locally (retained `/tmp/mvp-client-regression-baseline-20261105.log`). Instead of retrying until green, set the existing mock bootstrapDelay=50ms for the failing case. That one controlled run failed with the form disappearing during authenticated reload; retained `/tmp/mvp-client-regression-delayed-red-20261105.log`. CI failed earlier at missing Name; controlled reproduction failed later at missing Add competitor, but both show the same Sign in to continue alert plus Loading competitors DOM. Exact CI scheduling is not claimed.

Source grounds the sequence: useWorkspaceApi rejects a not-ready snapshot with UNAUTHENTICATED/Sign in to continue. ConnectedCompetitors catches this initial error and renders empty items after loading clears. Thus No competitors yet is not proof of authenticated initial-read completion. When bootstrap changes request scope, the competitor effect closes/resets the form and reloads. The old test could open against the transient empty state and race that reset. The fixture's desired pending reload is distinct from this initial authentication reload.

## Narrow repair

Parameterize the existing case over bootstrap0ms and50ms. Before opening the form, wait together for ready workspace, no alert, no competitor loading indicator, actual empty list and enabled Add button. Then use the unchanged form fill, explicitly held competitor reload, disabled Add competitor assertion, direct form submit and noPOST assertion. Always release/drain the held response in finally, preventing a failed assertion from leaving deferred fixture work outstanding. No failure expectation or product guard is weakened. No timeout increase, fixed wait before assertions or retry loop was added.

## Evidence and frozen candidate

Full client file15/15 PASS with both controlled timings: `/tmp/mvp-client-regression-green-20261105.log`. Full web TypeScript checking, Biome and diff whitespace PASS. Final SHA256 `1d78601152698e06511f5469ffee07ce6320dd3712b473ae9f59901e80429d94`.

Independent source review requested before commit. Root owns the separate migration journal expectation fix and PR integration. This demonstrates and repairs fixture synchronization; no assertion of a production authentication defect or exact reconstruction of CI scheduling is made.
