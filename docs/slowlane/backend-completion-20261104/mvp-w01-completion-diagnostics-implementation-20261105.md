# W01 completion diagnostics — frozen source for independent review

Base `346f66dbd3a706048e916f77857df928c100ce0b` in `/Users/mf/dev/fastlane-grant-recovery-20261105`. Only the two leased existing JS/test files changed. Existing untracked scripts/__pycache__ was preserved. No commit, app process, browser, auth/API/provider/DB action or external network request was performed.

Frozen SHA256:
- identity-session-bootstrap.mjs: `44d20ed2163efd3fa130b1faa8ba9a25d226fed281d9661fb961640f6ce8ebc9`
- identity-session-bootstrap.test.mjs: `47f8b2a6baede72f8d204f0d3e3b6bc4fd56b9dd1d2bb8c8491f121b45fb88c5`

The helper now sets run.authCompletionStep to one of nine closed values before each corresponding existing await: completion-poll, completion-read, organization-create, organization-choice-visible, organization-choice-click, active-session-poll, session-capture, workspace-navigation, workspace-heading. Each step passes through the existing serialized privateJson fixture ledger persistence before its operation starts. Existing organizationTaskObserved persistence is folded into the same pre-organization-create barrier; the existing click durableAuthBarrier remains. Fixture JSON retains the step and safe probe; final run result also naturally contains both. A persistence failure prevents the next operation. No deadlines, authentication task logic, refresh/reload, retries, organization creation behavior or successful completion predicates changed.

On finishAuth failure only, a one-shot read-only probe is raced against a 2-second deadline. It reads Clerk loaded/session/task/owned-subject match, counts the locator for the exact already-recorded organization name (no search), and categorizes the current route. Browser-side fields already exclude raw user IDs, unknown status/task strings; host-side allowlisting is repeated. Persisted fields are:
- state: observed or unavailable;
- loaded and subjectMatches: booleans;
- sessionStatus: active/pending/missing/other;
- currentTask: choose-organization/none/other;
- organizationChoiceCount: exact0/1, multiple for2+, not-recorded, or unavailable;
- route: landing/sign-up/sign-in/workspace-settings/other/foreign-origin/invalid.

No raw URL, query, fragment, page content, body, error/message/call-log, email or tokens enter these fields. A timeout or read failure retains only state:unavailable. Already-started read work is registered with existing tracked teardown, but timeout prevents later locator/route reads and no late completion mutates the retained result. No write/auth endpoint is invoked by the probe. The original failed step remains and the exact original exception object is rethrown even if the probe or diagnostic persistence fails; existing safeErrorCode handling remains authoritative. A failed ledger write still marks its existing unknown flag and is not waived.

## Pure verification

- `node --test .../identity-session-bootstrap.test.mjs`: **103/103 PASS**, `/tmp/mvp-w01-diagnostics-pure-final.log`.
- Actual extracted finishAuth tested with asynchronous rejection at every one of the nine stages, exact persisted stage before operation, successful ordering, unavailable probe, diagnostic persistence failure and original error identity preservation.
- Closed step allowlist rejects arbitrary/sensitive tags; persistence failure prevents UI action.
- Probe tested against sensitive sentinel payloads/URLs; actual browser callback evaluated in isolated VM confirms no raw subject/status/task string returned. No-recorded-org does not query a locator. Deadline test confirms unavailable result is stable and no locator read starts after a late evaluation resolves.
- Existing87 tests remain included and passing; no live fixture or test tools imported for these pure tests.
- Node syntax and git diff whitespace checks PASS.
- Biome formatting/check completed with no errors; preexisting ownedSession optional-chain warning and eleven existing style infos remain untouched. `/tmp/mvp-w01-diagnostics-biome-final.log`.

No claim about the actual run05 failing substep is made: its evidence remains insufficient. A separately authorized fresh run is required to observe the closed pending stage and safe probe; this diagnostic change does not attempt to fix the hypothesized widget/task issue. Frozen pending design_two independent review.
