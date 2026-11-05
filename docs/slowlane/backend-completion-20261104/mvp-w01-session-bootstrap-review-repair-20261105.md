# W01 source-review repair — 2026-11-05

Source-only repair of `/tmp/mvp-w01-session-bootstrap-source-review-20261105.md`. Four leased new files only in `/Users/mf/dev/fastlane-grant-recovery-20261105`; branch remains `MichaelF/backend-session-bootstrap-verification-20261105`, no stage/commit/push. No browser, auth, provider, DB, app or process lifecycle effects. Existing reviewed helpers/control/dependencies unchanged.

## Reproduction before repair

Retained pure actual-function reproduction: `/tmp/mvp-w01-review-reproduce-20261105.mjs` (targets original source; not a post-fix test). Original output: ledger-write failure still invoked synthetic effect once; absent Clerk passed null predicate; uppercase synthetic external sentinel was exposed as reasonCode; completed200 `/sign-in/client-trust` was settled but permanently mutationUnknown. An initial reproduction runner expression needed its trailing comma removed; the final original-source reproduction completed all four cases. No secrets or real providers involved.

## Repairs

1. `persist` now keeps its serialized write promise rejected after any failed write, records sticky unknown and independently observes background rejections. Required auth barriers await the durable write before effects; no subsequent write can heal the failed chain. Backend post-result failure retains the known ID in memory and quarantines. UI signup submit and later OTP/signin/org actions use barriers. Sign-in now records its own pending/known effect. Final quarantine persistence failure cannot print a raw exception or prevent attempted sanitized result output; top-level failures emit one fixed diagnostic only. In-flight browser requests cannot be retroactively canceled by a ledger failure; they remain unknown/quarantined, never permission to clean up.
2. Revocation still needs real401 within the bounded timeline with original context/cookies intact. After reload it now requires `Clerk.loaded === true`, null user and session, then visible actual sign-in widget (owned `/sign-in` path + email textbox) or the app's exact `Sign in to continue` heading, then no ready-workspace heading. Grounding: `components/providers/workspace-provider.tsx` derives signed_out only after loaded auth is false; `components/fastlane/app.tsx` renders that heading for signed_out and a different loading/error surface; `app/sign-in/[[...sign-in]]/page.tsx` renders Clerk SignIn. Installed Clerk shared types expose `loaded:boolean`. No absence-only or prehydration pass.
3. Same-origin auth classification permits only POST `/sign-in/client-trust` (accepted owner06 actual traffic) and POST `/__clerk/v1/client` (current `proxy.ts` and exact `proxy.test.ts` route). Both require actual finished2xx–4xx response. Missing outcome, abort/transport failure or5xx stays blocking; no bootstrap reconciliation waiver. Other paths/methods remain sticky unknown, including unreviewed proxy endpoints. Python independently enforces those exact paths, owned surface label, finished transport and status; unknown exception remains exact empty bootstrap only. Reviewer clarified completed4xx can be known denial while intended UI/session success remains independent.
4. A private WeakMap brands locally generated diagnostic errors; external errors always map to `UNCLASSIFIED_FAILURE`, even when their message equals a legitimate local code. No regex acceptance of external text or raw stack/body.
5. Parent-approved additional plan alignment: A organization is created only after positively observing its exact owned loaded pending session's `choose-organization` task. Active no-task flow creates none. Other task/subject/loading shapes fail closed. Required task waits for exact owned organization widget selection. B retains its approved precreated organization. Python permits missing A organization only with null owner and no organization-create ledger attempt; present A organization requires recorded task observation. Cleanup has the same absent-versus-created distinction. Installed Clerk SessionResource/PendingSessionResource types ground status/currentTask/user shape.

## Verification and frozen bytes

`node --test identity-session-bootstrap.test.mjs`: **39/39 PASS**. Tests include actual persist/authEffect isolation for pre-effect and post-result failure, actual signup submit barrier, loaded/stale identity negatives, local diagnostic branding versus external sentinels, actual ledger completion/abort/5xx cases and exact-route/method negatives, owned task readiness, and prior worker/zero-state checks.

`python3 -B identity-session-lifecycle.test.py`: **3 test methods PASS** (prior valid/16-negative proof set plus two allowed auth routes and six rejection variants each). Node syntax, both Python AST parses, Biome formatting, and whitespace checks over all four untracked files pass. No bytecode/native effects.

| File under `.cursor/skills/verify-slowlane/scripts/` | SHA256 |
| --- | --- |
| identity-session-bootstrap.mjs | 01589ef396fba4d8149fa3a24c0f2e95a25197dd07a12a4b5e68f34dc76b15c5 |
| identity-session-bootstrap.test.mjs | 884ac555a201d1130477438ba2f1392a1cc4c315f20eab872d501e3b5996fa9a |
| identity-session-lifecycle.py | 351f487e862df86a4b9938d609ad37f227197348cfcbfacf1d133926f8973611 |
| identity-session-lifecycle.test.py | cddc4e1be87a6f57bbdbac6992f67579f0db6a2a98a93c31a4577f9b8869ecce |

Independent actual-byte review/rerun required before live. Real configured SignUp requirements, pending task behavior, SDK revocation propagation, actual two-context Chromium target metadata and isolated stopped zero-state checks remain unexecuted runtime evidence. Narrow routes deliberately fail closed if another ungrounded local auth endpoint appears; no speculative prefix expansion. Prior failed runs retain their original disposition.
