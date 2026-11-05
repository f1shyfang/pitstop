# W01 session/bootstrap helper implementation — source review candidate

NO LIVE GO. No browser, Clerk/auth fixture, native database, app process or provider effects were executed. Only syntax/pure tests and authorized Git fetch/new branch were performed. No index, commit or push changes.

Confirmed original recovery checkout clean at6a831e154c717a7a557ffb85e96c6e7af9829798; fetched actual main4bfd8d1cdd3e41a774b5983dbf39c96991561fe1 and created MichaelF/backend-session-bootstrap-verification-20261105. Original merged recovery branch preserved. Only four new leased files below; passing recovery callers/lifecycle/control.py, legacy identity suite, private E2E tools and installed dependencies unchanged.

## Implementation

New identity-session-bootstrap.mjs implements the planned zero-workspace sequence: real A UI signup (never Backend createA), separate actual SignUp readiness, first/repeat bootstrap, exact original browser-session revoke with cached200 timeline and bounded120second window to actual401, safe nonready UI assertion, real returningA/new active session/same actor, precreated B actual UI sign-in in its distinct fresh context, exact two-actor/null-selection/zero-tenant readbacks and final stopped proof.

Both contexts/pages are predeclared blank before navigation; observer gets each real target/context pair, requires2distinct pairs, lifetime browser CDP discovery, context-labelled request ledger and exact global closure inventories. Foreign page/context, shared/service/unsupported targets, observer loss and unknown nonbootstrap/auth outcomes remain sticky. No generic other-context exemption. The second context remains blank until B; A context/cookies remain intact through revoke and return. Runtime production never evaluates/extracts source. Observer source copy is adapted in this new file only.

Fresh identity-session-lifecycle.py independently pins executing/copy helper bytes and unchanged tracked source, exact source revision, scratch/loopback cluster, process start/group/children/listener and mandatory pre-stop SQL idleness/post-stop zero-other-sessions. Its validator requires2exact actors/preferences and zero tenant/grant/slot/operation/audit/default counts; it does not import one-workspace owner assertions. It re-reads stopped data, compares exact snapshot, binds proof hash to stop attestation and verifies fixture ownership before permitting cleanup. A durable verified-proof hash bridges fixture deletion and canonical local cleanup. Initial cluster identity is checked before reading baseline.

Private exclusive clerk-fixtures.json intentionally retains the canonical control.py cleanup blocker. Pending exact signup/user/org/revoke actions are durably recorded before mutation; actual created IDs and all old/new sessions are preserved. No auto-resubmission or exact-email adoption after an ambiguous creation. Unknown external mutation remains quarantine. Only exact successful recorded subject/org/session operations can reach delete/revoke cleanup, with explicit404 handling for recorded cleanup IDs. Unknown bootstrap transport remains unknown individually and receives only a stopped-state disposition; explicit repeat-bootstrap must separately return actual200. No screenshot captures filled auth; successful workspace-settings views are captured only after subject checks with input/email masks.

Uses only the reviewed private two-key env adapter, canonical tools path and exact Chromium path. Playwright disabled features are preserved from the installed literal module as in accepted owner helper. Actual browser foreign mutations must match the TEST publishable-key-derived Clerk frontend origin; unexpected external domains fail closed. This narrow domain/readiness policy may expose a genuine setup/observability gap in live review rather than silently relaxing it.

## Pure verification

- Node syntax PASS (full test import also parses main without executing it).
-30 Node tests PASS: signup exact attempt/email/status/strategy/expiry, no non-TEST OTP, exact zero-state and negatives, session subject, only strict bootstrap unknown eligibility, exact2context registry/pair swap rejection, shared/service/browser_ui sticky rejection, observer loss, no production eval/auth injection, unknown Backend creation stays pending and called once.
- Python AST syntax PASS for lifecycle/test.
- Python unittest2cases PASS: valid proof plus16invalid variants (revision, context count, discovery loss, unsupported worker, worker mismatch, live surfaces, inventory mismatch,5xx/invalid bootstrap, unobserved external auth, pending auth effect, subject/selected-workspace/grant/tenant violations).
- Biome formatting applied only to the2new mjs files. git diff --check PASS; four new files remain untracked for root review/commit. Their absence from copied tracked launch state is intentionally a preflight failure until tracked/committed by root.

Tests use source isolation only inside the focused test file for nested observer/auth-effect pure routines; production has no runtime eval/extraction. No authentication keys or provider calls are needed for these tests.

## Known execution limits / required review

Actual instance SignUp field/challenge configuration and organization task resume are not exercised. Unsupported phone/link/MFA/legal branches fail honestly; no dashboard setting changes or alternate backend-createdA path. The configured new widget may require a selector/readiness adjustment grounded in its real state, not guesses. The copied observer has only pure2context validation here; the prior live localhost observer proof covered the prior singlecontext implementation, not this adaptation. No two-context browser proof is claimed. Server-stop code is syntax/pure validated only for this zero-state variant.

No mutation-outcome waiver for missing auth responses; telemetry or unforeseen external requests may cause conservative quarantine and must be independently grounded before any future change. Failed aggregate run would retain exact fixture/local state for root reconciliation; no broad user search/deletion. Revocation is actual server-side revoke plus laterAPI401, not instantaneous JWT invalidation or natural inactivity-expiry proof. No invitations/member setup/workspace fixture, full cross-tenant authorization, same-context actor swap or later pilot producer acceptance is claimed.

Independent actual-source review is required before any live effects. Parent owns eventual sourcepin, commit/push, runtime lease and fresh-run authorization.

## Frozen SHA256
- `identity-session-bootstrap.mjs`: `0ba6321c696055284357f48f899d50d602457577292f243e1de247a6dc0dfd91`
- `identity-session-bootstrap.test.mjs`: `d19917f2ad7b4e72439637ebabe94f19948a26844f5aa612c47efb902de2199d`
- `identity-session-lifecycle.py`: `d328ff884fa8c8f2b4e0f318f512113c29fe8733abe407815b460adbde79fd15`
- `identity-session-lifecycle.test.py`: `636d3ddb93b6eb2968662239d304da659cfdc40ed76d8d81f82cc114964069f6`
