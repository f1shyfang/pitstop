# W01 organization-task reload source review

Final verdict: **PASS after the bounded-read repair described below.** Initial candidate needed work for one confirmed finite-budget defect, now resolved. Remaining ownership and effect constraints are sound. Original run06 remains FAIL. No source/live edits or effects were performed; this report and pure in-memory review work only.

Frozen reviewed helper aa9806e21c4ff2726d010855336d8db7cf807d9fc78607dfac73fa8371dbd3bc and test b8913716f0df27d54fb1b271b914c1cfb87821da911510d12c5a04c4ffb62556 in recovery checkout eff4c9ee. Read actual two-file diff and retained implementation report. Independently126/126 existing pure tests PASS.

## Confirmed finding

Warning: `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs:1328–1335` defines readPending as direct page.evaluate, awaited at1338 and1376. Neither read is passed through the existing bounded() helper. Reload and waitForFunction are bounded, but these two new identity/task checks can wait indefinitely for a stalled renderer/CDP read. That violates the approved finite reload/check contract and can prevent the helper from reaching failed-run teardown.

Pure reproduction used actual extracted finishAuth and the existing completionHarness, replacing only its pre-reload page.evaluate with a never-resolving promise. After an external25ms observation window, finishAuth remained pending at organization-reload-check with boundedCalls0 and reloads0. This does not purport to be a real browser stall; it demonstrates the missing timeout delegation in actual control flow. The same function is used after reload. First harness setup attempt missed the URL VM global and failed before exercising the candidate; corrected pure setup produced the stated result. No test source was written.

Required fix direction: wrap the newly introduced readPending evaluation in existing bounded(...,30000), covering both call sites and existing tracked teardown; add extracted-helper coverage proving both identity reads delegate to that budget and failures prevent later reload/click while retaining the primary step. Root and author were notified to hold fresh07 pending this small correction.

## Other verified constraints

ensureOrg returns true only after the existing known owned creation succeeds, false for existing org. Reload permission defaults false; only actual signup completion passes true. No automatic return-signin/existing-org reload or repeated create/reload is introduced. Before reload the current owned signup URL, recorded org owner, nonempty pending session ID, exact subject and choose-organization task are checked. The pending ID is private continuity metadata, not an active-session proof. Private barrier and request drain precede exactly one normal page.reload; postreload requires exact full URL, original session ID and same owned pending task. Exact org choice, real click, active poll, Backend session ownership and workspace proof remain unchanged. Unknown create, changed session/subject/task/route, autoactive state, still-empty choice and UI failure stay failed. Primary-error/probe behavior remains intact; no setActive/API shortcut, response fabrication or credential expansion.

The retained actual pre-fix cached-empty-choice RED supports the intended remount regression model, but not a claim that cached membership is proven causal in run06 or that a real reload will succeed. A fresh isolated run after exact corrected-source review/copy pin remains necessary. No live acceptance is granted.


## Final repaired-source review

Author froze helper SHA256 `8dc99d0710419b0bef201b7d9586259adfb65d102f08500bb6da3a0ad6909be4` and test `e64d6358f2d63a485d8d287ade0996b6539bf531c293e012215b3133c496e6d9`; both independently verified. readPending now wraps its actual page.evaluate promise in existing bounded(...,30000), so both pre/post identity checks have the approved finite budget and tracked rejection behavior. No unrelated behavior change was added.

Reviewed the two new extracted-helper regressions: each stalls the exact pre/post page.evaluate promise, asserts that exact promise reaches bounded with30000, models the existing budget rejection, verifies primary error/closed step and no subsequent click/reload, and releases/drains its test promise in finally. This addresses the reproduced gap directly; it does not claim a25ms observation is itself a browser timeout test.

Independent full pure suite rerun after repair:128/128 PASS. Syntax and diff whitespace checks PASS. No runtime effects, source edits or native lease use. **PASS for this exact repaired candidate**, permitting root's commit/copy-pin and separately authorized fresh-run gate. Real same-session task remount/choice presence is still unproven until that run; if absent after the sole reload, fail without another mechanism. Original run06 and the initial review finding remain recorded.
