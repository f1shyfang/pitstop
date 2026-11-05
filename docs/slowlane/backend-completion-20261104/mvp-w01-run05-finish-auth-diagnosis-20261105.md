# W01 run05 finishAuth diagnosis and exact cleanup review

Run05 remains **FAIL**. The precise failing Playwright assertion/action is not recoverable from retained evidence. No speculative membership-refresh or task-resolution change is justified yet. This review performs no live/browser/Clerk/DB/process/source/index action.

## Verified retained facts

Read actual helper finishAuth/ensureOrg/signup/catch/finally paths and selected private `/tmp/mvp-w01-session-bootstrap-browser-20261105/run-05/{identity-session-bootstrap-result.json,run.json,driver.log,session-stop.json}` plus current private fixture shape. Exact source revision is `346f66dbd3a706048e916f77857df928c100ce0b`.

- Result status failed, failedStage signup-A, reason UNCLASSIFIED_FAILURE; no completed proof stages, only empty-baseline snapshot. No failure ARIA/screenshot or finishAuth substep was retained.
- Fixture has precisely known UI signup-A and known create-owned-organization effects. A user and exact organization IDs/name are recorded; organization owner equals A, and organizationTaskObserved is true. A sessions is empty. B user/org are absent in the fixture.
- The actual configured same-surface loader finished200, SDK version6.41.0; its bound Protect report finished204 and was recognized. All six recorded expected-frontend POSTs finished200. There is no retained unexpected external mutation in this result. This does not establish that every later auth task completed.
- All recorded pages/workers are closed; seven SURFACE_OBSERVER_LOST reasons are retained. Failure finally permits intentional observer close only after stoppedVerified, which was not reached. Therefore these loss entries are compatible with failure cleanup closure. They are not evidence of the original unclassified failure, cannot be erased, and do not furnish a successful freeze/stop proof. Root separately owns exact stopped cleanup/readback.

## Narrow failure location

`finishAuth` in `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs:1185` first proves exact-subject active-or-organization-task state. Known organization creation means its organization-task branch and ensureOrg were reached. After ensureOrg, the next raw/unbranded Playwright awaits are exact-name organization choice visibility at1206, choice click1208, and active-session poll1210–1215. A missing/stale choice, click failure or failure to become active would all currently collapse to UNCLASSIFIED_FAILURE.

The next captureSession stage uses branded bounded failures and records an observed session before Backend ownership read; A has no recorded sessions. Later settings navigation/heading success paths therefore have no positive support. Without per-step diagnostics, do not claim which of the three earlier awaits failed. In particular, “Backend-created org was not reflected in the widget” is a reasonable hypothesis, not a finding. The driver log adds no sanitized failure location.

## Minimal diagnostics and reproduction plan

Keep behavior and current deadlines unchanged. Add closed, persisted progress tags around existing awaits: completion-ready, organization-create-known, organization-choice-visible, organization-choice-clicked, active-session-observed, session-owned, settings-visible. Tag the exact active pending step before waiting, then mark completion only after success. Catch only to wrap failures in a local branded step code; never accept an external error message as a diagnostic code or preserve raw exception/call-log text.

At failure, use a separately bounded read-only probe whose failure cannot replace the primary step: loaded boolean; exact owned-user/session/organization match booleans; closed active/pending/other status and choose-organization/none/other task; closed route category; capped exact-owned-organization locator count and visibility boolean. Retain no arbitrary URL, DOM text, password/OTP/token, headers or raw Clerk payload. Use the existing0600 private persistence/barrier model. No refresh, setActive, API task shortcut, synthetic session, retry or wider allowlist is justified by the current record.

Pure tests should extract the actual stepped path with a fake page and reproduce visibility, click, active-poll and probe-failure exceptions independently. Assert each retains a distinct branded step, does not invoke subsequent UI/auth effects, and never leaks a sentinel raw error/URL/query. Include the successful sequence. After review, root can authorize a new isolated run with fresh exact fixtures; do not reuse run05 fixture resources or convert its result. Its real same-widget event sequence can decide whether a later behavior repair is needed.

## Cleanup script review

Old `e2e-tools/cleanup-known-signup-failure.mjs` is inapplicable: it requires AUTH_MUTATION_UNKNOWN, no A org, zero membership and a pending not-invoked organization create. Run05 has UNCLASSIFIED_FAILURE and known org creation. Do not relax those old guards globally or run that helper here.

Read root's proposed `/private/tmp/mvp-workspace-response-loss-browser-20261105/e2e-tools/cleanup-known-signup-org-run05.mjs`. It pins run05/revision, requires stopped and stopped-zero-state attestations, exact two known auth effects, A/B roles, A org owner, TEST adapter/keys, exact current user email/primary address and org createdBy/name, A's sole org membership and B email absence. It durably records pending deletion before effects, deletes the exact org, requires org404 and zero A membership, then records pending exact user deletion and checks email absence. Original failed result is not rewritten.

**Initial isolation check, now repaired:** The first candidate checked A's user membership list but not the full organization membership/invitation inventory. Root added exact orgMembers totalCount/data.length1 with sole publicUserData.userId=A, plus pending invitations totalCount/data.length0, before any delete. This prevents silently deleting an unexpectedly shared organization. No claim is made that such another member existed.

After that bounded change, review exact final bytes, use exclusive durable cleanup evidence, and stop on unknown delete outcome rather than blindly repeat it. Confirm exact org absence, A subject/email absence and B absence; no broad user/org search or deletion. Root owns execution and local cleanup. No cleanup operation was executed by this reviewer.


## Final exact cleanup source verdict and diagnostic proposal

Final root cleanup script SHA256 `0437949bbad25c9fe99448e502c4f84a2abdd351e3a504b6bc35a5ba22c18095`: **PASS source review**, with the repaired organization inventory checks present before deletion. `node --check` passed. The exact org/user deletion and actual current-state predicates must still pass at execution; this reviewer performed no API call or execution and makes no cleanup-outcome claim. Root retains execution authority. An unknown API delete outcome must be reconciled by exact readback, not rerunning the exclusive script blindly.

Root's proposed closed run.authCompletionStep values are aligned with the narrow diagnostic scope: completion-poll, completion-read, organization-create, organization-choice-visible, organization-choice-click, active-session-poll, session-capture, workspace-navigation, workspace-heading. Set the step before its existing await and preserve it on rejection. Do not change current deadlines or add a task retry/refresh. A stored closed step is enough to distinguish the present unclassified failure without persisting an external exception message.

The proposed one-shot failure probe may read only loaded boolean, closed active/pending/other/missing session status, closed choose-organization/none/other current task, exact-owned-subject match, capped exact-owned-org locator count and closed route category. Keep it bounded and best-effort; if it fails, retain probe-unavailable and the original step, never replace the original failure or clear unknown flags. Persist using private evidence machinery; protect capture from accidental inclusion of page body, error/call-log text, full URL, emails or security tokens. Pure extracted-helper tests must cover failure at each new step, a successful sequence, unavailable probe, and sensitive-error sentinel exclusion. Independent review of the eventual exact code remains required before a new authorized fresh run.
