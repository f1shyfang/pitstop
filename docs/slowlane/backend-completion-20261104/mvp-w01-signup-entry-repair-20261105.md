# W01 signup-entry gate repair — 2026-11-05

Scoped source-only delta from reviewed commit2e5cdb82 in `/Users/mf/dev/fastlane-grant-recovery-20261105`. Only leased `identity-session-bootstrap.mjs` and its `.test.mjs` modified. Existing untracked `scripts/__pycache__/` was observed before this task and left untouched. No source outside lease, stage/commit/push, browser, app, Clerk, DB, provider or process action.

Before repair, a pure fake-page regression reproduced the source race: clicking resolves while page URL remains landing; immediate old predicate rejects; later same-origin signup URL satisfies it. This proves the observation race is possible, not that it caused actual run01. Retained run01 has no exact observed URL; actual cause remains inconclusive beyond SIGNUP_ENTRY. Root's subsequent manual cleanup evidence and original FAIL are unchanged.

The actual landing click is retained. New exported `waitForSignupEntry` uses a shared30-second deadline for native timeout-bounded, tracked Playwright waits: owned same-origin exact `/sign-up` or `/sign-up/…` URL; Clerk.loaded true; visible actual `input[name="emailAddress"]`; visible exact Continue button. It rechecks route after widget wait before any field fill. It neither navigates directly nor retries submission. Calling helper passes its existing `bounded` function, so pending waits remain observed/tracked; no unhandled wait or arbitrary sleep substitution.

`run.signupEntry` records only a closed route category (`landing`, `sign-up`, `sign-in`, `other`, `foreign-origin`, `invalid`), phase (`route`, `widget`, `ready`), and three positive observation booleans. No URL/query/email/token/text/body is recorded. Route versus widget failure gets distinct locally branded `SIGNUP_ROUTE_NOT_READY`/`SIGNUP_WIDGET_NOT_READY`; external exception text is discarded. A false readiness boolean means the positive observation was not reached, not a fabricated negative DOM fact. Existing ledger barriers, signup attempt ownership, unknown mutation/quarantine and observer-loss behavior are unchanged.

Grounding remains actual landing Next Link and actual SignUp Suspense widget from the prior diagnosis. A matching URL alone cannot pass. The subsequent field inspection retains its strict unsupported requirement gates.

Verification: Node syntax PASS; Biome format PASS; git diff --check PASS; **49/49 Node pure tests PASS**. Added tests cover original click-before-route race, delayed route+loaded widget success, wrong origin/lookalike path/landing, unloaded SDK, missing email/Continue, route changes while waiting, and closed diagnostic sanitization. No live acceptance is claimed; configured widget behavior and full real signup remain unexecuted on these bytes.

Frozen hashes:

- `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs`: `457ef4d0e279829b92599fc67f71731a9f39ef8e9d44bfe11289540aecee8219`.
- `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.test.mjs`: `0636f474cc0c240bf161c35ab1d5fed16c27d67140c8ee3a687b818e2ae72b75`.

Independent actual-diff review required before any fresh live run. No attempt is made to reinterpret run01 as PASS or soften teardown uncertainty.
