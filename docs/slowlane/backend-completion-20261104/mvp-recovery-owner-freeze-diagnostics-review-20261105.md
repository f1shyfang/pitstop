# Owner-freeze diagnostic helper review

**PASS — bounded diagnostic-only caller delta.** No confirmed P1/P2 finding. This is acceptance of the diagnostic source change, not a successful live owner recovery or a determination of run03's cause.

## Exact reviewed bytes and scope

Checkout: `/Users/mf/dev/fastlane-grant-recovery-20261105`, HEAD `0dad488c04e06a58f448ee68e2ad4e0bcbe89df3`.

Reviewed file: `.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`.

Exact SHA256: **`f6bcc738cdae78671d9abb2a5fb59437f9b6254f35ff6080af3cc80d37533f50`**.

Read the actual complete dirty diff, surrounding helper gates/observers/persistence, `/tmp/mvp-recovery-owner-freeze-diagnostics-20261105.md`, and the prior approved `/tmp/mvp-recovery-bootstrap-stop-reconciliation-implementation-review-20261105.md`. The tracked diff touches only this helper; neither lifecycle.py nor control.py is changed in the reviewed tracked delta.

Checkout inventory also showed an untracked `scripts/__pycache__/` directory. Root identified it as the exact control.py cleanup-import artifact and retains responsibility for removing its known file. I did not inspect, modify or remove it. It is outside the caller hash and does not change this source verdict; the checkout was not wholly clean at inspection.

## Findings and verified invariants

No confirmed findings requiring a source change.

1. Diagnostic gate reason codes originate only in locally created Error objects stored in a private WeakMap. safeError does not trust an external `reasonCode`, message, stack or arbitrary exception code. Unclassified errors retain the redacted existing message and the existing bounded name filter. The new reason field is closed; no new raw error payload is serialized.
2. Unknown-origin records allow only fixed codes, a fixed locally assigned stage, request index, and an optional owned-page boolean. Five exact filesystem codes select fixed ledger-persistence diagnostic labels; other error codes yield the generic label. No exception object/string is retained. Origin records cap at 32, with only a numeric overflow count afterward. All previous sticky mutationUnknown assignments still set the same flag; none resets it or assigns a successful outcome.
3. Freeze probes contain local booleans/counts, closed task-kind labels, and request-index lists capped at 32. At most 24 probe records are retained. Callers supply fixed local phase strings. No URL, worker URL, DOM, page content, cookie, credential or user-provided name is added. About-blank is recorded only as a boolean; owned context/page identity is reduced to booleans.
4. The four task labels and fallback are closed and diagnostic-only. Promise observation, tracked-task membership and drain timing/eligibility remain unchanged. A failed drain still returns false and blocks; separate blocker origin records do not convert it into a successful drain.
5. Freeze still requires exactly the owned sole context/page before navigation, then about:blank with zero dedicated/service workers, successful bounded observer drain, and no sticky mutation/fixture/lifecycle unknown. run.freeze is written only after all those gates pass. Navigation/probe failures reject conservatively; no new diagnostic path reaches stop or reconciliation after failure.
6. Existing unobserved-bootstrap eligibility remains unchanged and permits inspection only. The real UUID capture, response/server outcome classification, stopped attestation, durable readback, reconciliation proof, restore/recovery/reload and final cleanup gates are not weakened. Request facts are not rewritten to fabricated HTTP successes. Quarantine gains the sticky flag and bounded origin list; it still preserves raw safe ledger facts and unresolved-state behavior.
7. Diagnostics flow into the existing private evidence writer: umask 077, files created/chmod 0600, atomic private rename and fsync. No additional external output, provider action, auth injection, response fabrication or lifecycle/process operation is introduced by this delta. Existing actor/request evidence stays on the same private path; no new secret-bearing fields are added.

## Independent safe validation

- `node --check` on the exact helper: passed.
- `git diff --check`: passed.
- Read-only extraction of the actual diagnostic/classifier/freeze functions into an isolated Node VM, with synthetic local object methods only; no helper imports or top-level execution:
  - healthy freeze succeeds and sets run.freeze;
  - surface mismatch → FREEZE_SURFACE_MISMATCH;
  - navigation rejection → FREEZE_NAVIGATION_FAILED;
  - worker still present → FREEZE_NOT_QUIET;
  - observer drain failure → FREEZE_OBSERVER_DRAIN_FAILED;
  - sticky unknown → FREEZE_STICKY_UNKNOWN;
  - probe exception → FREEZE_PROBE_FAILED.
- All six failure cases leave run.freeze unset. Synthetic sensitive exception messages were absent from recorded result/probe/error JSON.
- Forty synthetic origins retain exactly 32 plus overflow count 8; thirty probes retain exactly 24.
- A synthetic external error carrying a valid-looking reasonCode is still reported UNCLASSIFIED_FAILURE.

These are isolated tests of the source's predicates/instrumentation, not browser/stop/DB runtime proof. The author's retained-ledger classification and Root's completed exact cleanup are supplied context, not new live actions by this reviewer.

## Limits and next gate

Run03 remains failed and its precise original freeze cause remains unknown. The previous generic error and missing probe evidence cannot retrospectively prove navigation, worker, drain, surface or sticky-flag origin. The new diagnostics distinguish those paths on a fresh run; they do not waive any of them. Earlier failed evidence must remain unchanged.

This PASS satisfies the requested independent source-review prerequisite for a separately authorized diagnostic run. It does not itself launch or certify that run. No live/browser/DB/Clerk/provider/process-control/source/index/ref operation was performed. Only this requested report was written; syntax and isolated pure tests executed without loading the helper's application dependencies.
