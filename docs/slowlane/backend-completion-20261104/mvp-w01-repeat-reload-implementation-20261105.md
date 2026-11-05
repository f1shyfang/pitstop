# W01 repeat-A post-reload readiness — frozen candidate

Grounding: `/tmp/mvp-w01-run07-repeat-reload-diagnosis-20261105.md` remains unchanged. Original run07 remains FAIL. Source establishes an immediate post-reload capture without readiness; actual missing/wrong Clerk read was not retained, so delayed SDK remains consistent but unproven as the live cause.

Only recovery helper/test changed after Root cleanup-closed GO. Actual repeat-A block was extracted before helper repair into a pure harness where normal reload completes with SDK absent. The unguarded actual flow failed SESSION_SUBJECT before simulated hydration; retained RED `/tmp/mvp-w01-repeat-reload-red-20261105.log`. Final harness additionally executes the unchanged actual extracted captureSession (with controlled page/Backend responses), so successful continuity still performs its Backend ownership check before/after reload.

The production delta is22 lines at repeat-A only: pin current exact owned /settings/workspaces URL; capture the current known active session via unchanged captureSession; one normal reload bounded30s; positive waitForFunction bounded30s requiring loaded SDK, exact A user, active session and exact original session ID; same URL check; then unchanged assertCurrent, repeatBootstrap and zero-state snapshot. No new auth effects, retry, token manipulation, session activation or broad signin/capture/observer changes. Existing ledger/unknown flags are not cleared or reinterpreted.

137/137 pure tests pass. New checks cover delayed hydration, never-ready/incorrect loaded state, wrong actor/session, missing/pending session, capture/navigation failure, stalled deadline delegation, foreign or changed route and absence of subsequent ownership/bootstrap actions on failure. Positive order includes actual capture and Backend session read before navigation and after readiness. No browser or provider readiness is claimed by these doubles. Retained GREEN `/tmp/mvp-w01-repeat-reload-green-20261105.log`; syntax/format/whitespace checks passed.

Frozen SHA256:
- helper `fea9dec17e02714b8224d35e5dc90502fab892014a5892bd74ec7d4f94caf0bd`
- test `10d6d8f75596c5efcf553fd645627ca89e81761978fa12a1dff85af411b9c8d8`

No effects, commit or push. Independent exact-delta review is required before any fresh run. Revocation real401, return-new-session, B actor, stopped zero-state and cleanup acceptance remain unchanged and still require real completion.
