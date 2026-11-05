# W01 single organization-task reload repair — frozen candidate

Only recovery checkout `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs` and adjacent test changed after Root cleanup-closed GO. No effects, commit or push. Original run06 remains FAIL. The observed absent choice is established; cached membership remains a hypothesis, not a proven live root cause.

Before changing production helper, added a pure case running actual extracted finishAuth with a newly known Backend organization while widget choices remained empty until normal page.reload. Actual old function failed at organization-choice-visible with `cached empty organization choice`. Retained RED `/tmp/mvp-w01-org-reload-red-20261105.log`.

ensureOrg now returns false for an existing organization and true only after the existing owned authEffect succeeds and persists known ownership. finishAuth defaults reload permission to false; only actual signup completion passes true. Returning sign-in keeps default false. Newly created/known signup organization takes three closed diagnostic stages: organization-reload-check, organization-reload, organization-reload-continuity. The first requires loaded exact owned user, nonempty pending session ID and choose-organization, owned org and exact owned sign-up route; it privately records the pending session ID. The reload stage durably persists, executes existing auth barrier and drains observed requests, verifies unchanged route, then performs exactly one normal page.reload with30s budget. Postreload waits bounded for loaded SDK and requires identical session ID/user/task/pending state and identical full current URL retained only in memory. No guessed route/query, SDK activation, synthetic response or new auth API is used.

Existing exact organization choice visibility/click, durable click barrier, active poll, Backend capture, workspace navigation and heading remain unchanged. No retry follows absent choice or reload failure. Primary error identity and sanitized probe remain preserved. All other observer/request/unknown/cleanup gates are untouched.

Final pure suite126/126 PASS; JS syntax, formatting and diff whitespace checks PASS. Negatives include missing/different session, changed subject/task/status/loaded state, foreign or changed owned route, persistence/barrier/drain failure, reload failure, unknown create, existing org, sign-in, already active, still-empty choice without retry, click/active failure; second owned signup surface also covered. Retained GREEN `/tmp/mvp-w01-org-reload-green-20261105.log`. These are controlled UI doubles of the actual function, not Clerk/browser proof.

Frozen SHA256:
- helper `aa9806e21c4ff2726d010855336d8db7cf807d9fc78607dfac73fa8371dbd3bc`
- test `b8913716f0df27d54fb1b271b914c1cfb87821da911510d12c5a04c4ffb62556`

Independent review required before commit/copy-pin/fresh authorized run. A fresh run must prove actual same pending session/task and exact choice after the sole reload. If still absent, fail again without additional refresh/activation mechanism. No live success is claimed.

## Independent finite-budget finding and repair

Reviewer found both newly introduced pending-session page.evaluate reads bypassed bounded. Added actual extracted-function tests before repair: stalled pre-read and post-read both failed the external100ms safety check rather than reaching the injected bounded deadline; RED `/tmp/mvp-w01-org-reload-bounded-red-20261105.log`. Wrapped readPending's exact page.evaluate promise with existing bounded(...,30000), which uses existing tracked task semantics. Tests prove each original stalled promise is delegated with explicit30000 budget, an injected deadline rejection retains the primary error/closed stage and prevents next action, and test finally releases/drains the stalled promise. No continuity predicate changed.

Final suite128/128 PASS; syntax/format/whitespace passed. GREEN `/tmp/mvp-w01-org-reload-bounded-green-20261105.log`. Superseding frozen hashes: helper `8dc99d0710419b0bef201b7d9586259adfb65d102f08500bb6da3a0ad6909be4`; test `e64d6358f2d63a485d8d287ade0996b6539bf531c293e012215b3133c496e6d9`. No effects or commit. Fresh07 remains held for independent rereview.
