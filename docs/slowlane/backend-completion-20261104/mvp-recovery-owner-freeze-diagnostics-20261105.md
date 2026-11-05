# Owner freeze diagnosis and instrumentation — 5 November 2026

**Cause remains unknown from run03 evidence. Diagnostic-only delta ready for independent review; no live GO.**

Owned file: `/Users/mf/dev/fastlane-grant-recovery-20261105/.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`

Final SHA256: `f6bcc738cdae78671d9abb2a5fb59437f9b6254f35ff6080af3cc80d37533f50`

## Supported diagnosis

Run03 failed at `stop-and-verify-historical-state` before `run.freeze` was written, with lifecycleUnknown false and stoppedPhase null. Its original baseline, actor ID and workspace ID were recorded. The actual workspace-create operation `4cd655e0-f805-454d-be5e-94f35502646d` completed HTTP 200. Every retained request is settled except the initial unobserved bootstrap; that bootstrap satisfies the existing strict inspection-only classifier. A pure evaluation of the actual retained request ledger confirms all entries satisfy `requestResolved || unobservedBootstrap` and exactly one is unobserved. No request outcome was changed.

No failure screenshot/ARIA is retained. That is consistent with reaching about:blank, where evidence capture is suppressed, but does not prove the page reached it: evidence capture can itself fail. The old error stores only generic Error, and the old result omitted mutationUnknown and its origins. Therefore it cannot distinguish surface mismatch, navigation/probe failure, worker state, pending observers, or a previously set sticky unknown flag. No specific one of those causes is asserted.

The reconciliation precondition appears supported by the retained baseline/workspace/actor fields. The lifecycle stop was not entered. Root owns the separate exact cleanup and has reported run03 cleaned; this worker did not touch live resources or alter failed-run evidence.

## Diagnostic-only changes

- Closed, locally attached error reason codes distinguish stop-proof precondition, surface mismatch, navigation failure, probe failure, nonquiet page/workers, observer-drain failure and sticky unknown gate. safeError reads codes from a private WeakMap populated only by the helper, never external exception code/message/stack. Unclassified errors remain redacted.
- Freeze stores at most 24 local probe snapshots around the original gates. They contain booleans/counts for browser connection, exact context/page identity, closed/about:blank state, worker counts, sticky flags, pending task kinds and bounded request-index lists. No URLs, worker URLs, DOM, cookies, tokens, credentials or raw exceptions are added.
- Every former `mutationUnknown = true` call site now records a closed origin code while setting exactly the same sticky flag. Up to 32 origins retain stage/request index and, for page events, a boolean identifying whether the event was for the owned page. Excess origins increment a count. Ledger-write errors may identify only one of five allowlisted filesystem codes (ENOSPC/EEXIST/EACCES/EIO/ENOENT); all others remain generic. Response 5xx, missing response, failed lookup, invalid intent, unexpected page/worker, post-freeze request, drain blockers and close failures are distinct.
- Existing tracked tasks are labeled with four closed kinds for probe visibility; tracking/drain behavior is unchanged.
- Quarantine now explicitly retains mutationUnknown and its bounded origin list in addition to the existing raw safe request facts.

No safety gate was removed, loosened or bypassed. Unobserved bootstrap eligibility, stopped-state reconciliation, real create/recovery UUID handling, lifecycle and cleanup rules remain unchanged. Only the caller was modified; lifecycle.py and control.py were not edited in this task.

## Safe validation

- Node syntax and git diff whitespace checks passed on final bytes.
- Isolated VM tests of actual functions cover seven freeze paths: healthy, surface mismatch, navigation rejection, worker still present, failed observer drain, sticky unknown and probe exception. Each failing path yields its expected closed reason and does not set `run.freeze`; surface mismatch does not navigate.
- Redaction test injected a synthetic sensitive exception message and verified it was absent from recorded error/probe output. Arbitrary external reasonCode is not trusted.
- Origin list bounds tested with 40 events: 32 retained plus count 8.
- Actual run03 ledger evaluated through the existing pure classifier without browser/DB/network imports or execution, as described above.

Runtime origin is still unproven. These diagnostics must be independently reviewed before a new authorized run; they are not a justification for waiving a failed gate or claiming run03 succeeded. No lifecycle/browser/Clerk/DB/provider/process-control/index/commit/push action was performed, and no failed-run artifact was modified.
