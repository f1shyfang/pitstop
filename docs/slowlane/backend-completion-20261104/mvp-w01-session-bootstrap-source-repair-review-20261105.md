# Independent repaired W01 helper source review

**PASS — the four previously confirmed defects are repaired in the exact reviewed source.** No additional required fix found in this bounded re-review. This is source acceptance only; no live signup, revocation, two-context Chromium or stopped zero-state acceptance is claimed or authorized by this report.

The original `/tmp/mvp-w01-session-bootstrap-source-review-20261105.md` remains the valid NEEDS WORK review of its old frozen hashes. This report records the repair separately rather than rewriting that history.

## Exact reviewed files

Checkout `/Users/mf/dev/fastlane-grant-recovery-20261105`, branch `MichaelF/backend-session-bootstrap-verification-20261105`, HEAD `4bfd8d1cdd3e41a774b5983dbf39c96991561fe1`. Git status shows only the four new untracked leased files under `.cursor/skills/verify-slowlane/scripts/`:

- identity-session-bootstrap.mjs — **`01589ef396fba4d8149fa3a24c0f2e95a25197dd07a12a4b5e68f34dc76b15c5`**.
- identity-session-bootstrap.test.mjs — **`884ac555a201d1130477438ba2f1392a1cc4c315f20eab872d501e3b5996fa9a`**.
- identity-session-lifecycle.py — **`351f487e862df86a4b9938d609ad37f227197348cfcbfacf1d133926f8973611`**.
- identity-session-lifecycle.test.py — **`cddc4e1be87a6f57bbdbac6992f67579f0db6a2a98a93c31a4577f9b8869ecce`**.

Read actual repaired source and tests, the repair report and prior approved plan/source review. No existing passing helper/control/runtime dependency was modified. Root must track/commit the reviewed bytes and choose the actual isolated run pin; untracked helpers intentionally fail copied-source preflight.

## Findings resolved

1. **Durable pre-effect barrier.** persist retains a rejected serialized chain after write failure while track observes background rejections. durableAuthBarrier awaits persistence and rejects sticky mutation uncertainty. Backend authEffect, actual signup submit, OTP, sign-in submits and organization selection use barriers. Post-result failure retains returned ownership in memory, stays uncertain and blocks later effects; the chain cannot silently heal. Final quarantine persistence errors map to safe state and do not print raw exceptions. The inability to cancel an already-dispatched automatic SDK request is honestly left as unknown/quarantine, not cleanup authority.
2. **Positive revocation UI proof.** The original A context/cookies and actual external revoke/API401 sequence remain. After reload, resolvedSignedOut requires Clerk.loaded true and both user/session absent. It then requires a visible actual same-origin sign-in widget or exact signed-out app heading before absence of ready workspace UI. Missing SDK, loading and stale identity no longer pass. Cached200 observations remain in the bounded timeline, and returning A must have a different active session with the same actor.
3. **Narrow local auth classification.** Only POST `/sign-in/client-trust` and POST `/__clerk/v1/client` bypass the local nonbootstrap-dispatch rejection, using previously observed/current source-grounded routes. They still require an actual finished2xx–4xx response; missing response, abort/failure or5xx remains blocking. No broad prefix or arbitrary mutation exemption exists. Python independently matches exact routes/method, owned surface label, status and finished transport. The only separately reconcilable unknown remains the strict empty bootstrap. A completed4xx is a known denial, not a successful signup/session; UI/session outcome gates remain separate.
4. **Closed diagnostic origin.** Private WeakMap branding identifies locally created gate errors; external errors always become UNCLASSIFIED_FAILURE even if their text matches a legitimate local code. No raw exception message/stack/body is accepted by a character-pattern heuristic.

## Additional organization-task alignment

A no-task active session creates no organization. finishAuth derives an exact owned loaded session completion state; only pending choose-organization records task observation and creates/selects the exact owned organization. Other task/subject/loading shapes fail closed. B retains its approved precreated fixture organization. Missing A organization is permitted in Python only with null owner and no organization-create ledger attempt; created A organization requires observed task provenance. Cleanup distinguishes legitimate absence from an unresolved or unrecorded creation.

## Preserved boundaries

Exact predeclared two-context/page registry, pre-navigation browser target discovery, sticky shared/service/unsupported/lost-observer checks and dedicated closure inventories remain. Same-origin mutation/auth ledgers persist actual outcomes rather than inventing requests. No backend-created A, auth token injection, arbitrary tenant setup or workspace creation is added.

Exact actor/preferences/null selection and zero workspace/membership/default/operation/audit/grant/slot snapshots remain mandatory. The separate lifecycle still pins source/helpers/cluster, attests owned stop/process/listener/idleness/zero sessions, independently rereads and validates exact stopped state, binds proof hashes and requires fixture ownership before exact cleanup. Unknown external effects and nonbootstrap app mutations cannot receive bootstrap disposition. The passing source does not certify real signup configuration or real runtime event ordering.

## Fresh independent checks

- `node --test .../identity-session-bootstrap.test.mjs`: **39 tests passed**.
- `python3 -B .../identity-session-lifecycle.test.py`: **3 unittest methods passed**, including positive/negative zero-state proof and exact-auth-route variants.
- Node syntax check and Python AST parses for both Python files: passed.
- Tests import/extract pure definitions only; no helper main, lifecycle main, browser, Clerk, app, DB or process-control function executes. Python -B prevents bytecode writes.

New tests exercise actual persistence/auth-effect failure before and after provider return, actual signup submit barrier, loaded signed-out negatives, external diagnostic sentinels, exact route completion versus failure, no prefix waiver and owned organization-task readiness. These address the old suites' specific gaps; they are not promoted to native proof.

## Remaining run gate

Real configured SignUp fields/challenges, pending organization-task behavior, natural SDK refresh after genuine revoke, actual two-context Chromium metadata and native stopped zero-state teardown remain unexecuted. Any ungrounded route/field/target fails conservatively; source changes after observation require another bounded review rather than speculative expansion. Root retains immutable integrated pin, live-effects approval and final evidence acceptance.

No source/index/ref, browser, auth/Clerk, DB, provider, fixture or process-control action occurred. Only this requested report was written; other contributors' work and earlier reports/evidence were preserved.
