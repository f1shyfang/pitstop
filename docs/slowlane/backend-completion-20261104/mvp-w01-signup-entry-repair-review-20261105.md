# Independent W01 signup-entry navigation repair review

**PASS — bounded two-file repair.** No confirmed finding requiring a change before a separately authorized fresh run. This is source/pure-test acceptance, not proof of actual signup or the cause of original run01.

## Exact reviewed bytes

Checkout `/Users/mf/dev/fastlane-grant-recovery-20261105`, baseline/HEAD `2e5cdb82a834cdebe85e289c0dce2dfcc9869bae`.

- `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs`: SHA256 **`457ef4d0e279829b92599fc67f71731a9f39ef8e9d44bfe11289540aecee8219`**.
- `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.test.mjs`: SHA256 **`0636f474cc0c240bf161c35ab1d5fed16c27d67140c8ee3a687b818e2ae72b75`**.

Read the complete actual diff against2e5cdb82, repair report, helper integration call, pure tests and actual landing link. Git status shows only these two tracked changes plus the previously known untracked pycache directory; it was not touched. Lifecycle/ownership/ledger/cleanup source is not changed by this delta.

## Validated behavior

The real landing Get started link remains the first navigation action; `app/page.tsx:18` points to `/sign-up?redirect_url=%2Fhome%2Fnew`. The helper does not replace the click with direct navigation, retry a signup submission or fabricate a response.

The old immediate path assertion is replaced with waitForSignupEntry. It uses one30-second deadline and passes remaining time to each native wait: owned exact `/sign-up` or `/sign-up/…` URL, loaded Clerk SDK, visible email field and visible exact Continue button. The existing bounded observer tracks each wait. Native remaining-time bounds prevent serial waits from each acquiring a fresh30-second budget; expired remaining time rejects safely.

A matching URL alone cannot pass. The final route is rechecked after widget readiness and before field filling; wrong origin, lookalike `/sign-up-other`, landing, incomplete widget and changed route reject. The initial form-filling, unsupported requirement gate, pending intent, durable write barrier, real attempt/user/session ownership and later revocation/cleanup sequence remain unchanged.

Diagnostics contain only route category, phase and whether each positive observation was reached. Raw URL/query/input/email/token/body/exception text is not retained. Failed readiness booleans are not represented as proven negative DOM observations. Route and widget failures get distinct locally branded reason codes; external exceptions are discarded. No existing mutation/observer unknown flag is cleared.

## Independent checks

- `node --test .../identity-session-bootstrap.test.mjs`: **49/49 passed**.
- Node syntax check: passed.
- `git diff --check 2e5cdb82 -- <both files>`: passed.
- Exact hashes rechecked after tests.

The new pure cases demonstrate delayed navigation can defeat the old immediate predicate; valid delayed route/widget sequence succeeds; foreign/lookalike/landing, unloaded SDK, absent controls and route changes reject; and diagnostic output omits URL details. They exercise fake-page state transitions and actual pure helper code, not a real Next/Clerk run.

## Preserved evidence limits

Original run01 lacked the exact observed URL needed to establish its precise cause. This source makes a plausible timing race safe to wait for; it does not prove that race caused run01. Original failure, observer uncertainty and Root's separate exact cleanup records remain unchanged. No actual configured SignUp, two-context runtime, new external account or W01 acceptance is claimed.

Root retains commit/source pin selection and fresh-run authorization. No browser, app, DB, auth/Clerk, provider, process-control/lifecycle, source/index/ref or original evidence changes occurred. Only this requested report was written; tests executed pure local code.
