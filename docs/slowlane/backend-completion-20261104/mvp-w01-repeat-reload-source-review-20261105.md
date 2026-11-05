# W01 repeat-A readiness independent source review

Verdict: **PASS** for the frozen repeat-A-only repair. No confirmed finding requiring correction. Original run07 remains FAIL; the actual past missing/wrong SDK read was not retained, so this does not prove its cause or accept W01.

Reviewed the actual two-file delta in `/Users/mf/dev/fastlane-grant-recovery-20261105`, base740b265092caad02d1ed486d2d766868aba01fd2, and `/tmp/mvp-w01-repeat-reload-implementation-20261105.md`. Verified SHA256:

- helper `fea9dec17e02714b8224d35e5dc90502fab892014a5892bd74ec7d4f94caf0bd`;
- test `10d6d8f75596c5efcf553fd645627ca89e81761978fa12a1dff85af411b9c8d8`.

Independent full pure suite:137/137 PASS. JS syntax and git diff whitespace checks PASS. No source/index edit, live/browser/auth/provider/DB/process/network action; only this report was written.

The22-line production delta is confined to repeat-A. It requires the current exact owned workspace-settings origin/path, captures the known active session through the unchanged captureSession and Backend ownership check before navigation, performs one bounded normal reload, then performs a bounded positive wait for loaded Clerk, exact A user, active status and the same original session ID. The full URL must remain unchanged before proceeding. Both new navigation/readiness operations have explicit30-second budgets and existing tracked bounded rejection; no unbounded new identity evaluation was introduced.

The unchanged assertCurrent then repeats actual captureSession/Backend subject+session ownership, authenticated current actor/workspace reads, repeatBootstrap and exact zero-state snapshot. SDK readiness is not substituted for server validation. No signin, new session adoption, setActive, token write, retry/reload loop, request/unknown waiver or broader capture-session rewrite is added. Genuine later revoke401, loaded-signed-out, return-new-session, B and stopped cleanup checks are untouched and remain uncompleted acceptance obligations.

Read the actual extracted repeat block and unchanged extracted captureSession harness. It exercises controlled Backend reads before and after navigation. Positive ordering proves readiness precedes subsequent ownership/bootstrap; negatives cover unloaded/wrong user/session/pending/missing state, pre-capture/reload failure, a stalled readiness promise's exact deadline delegation, and foreign/changed route. Failure paths do not reach later ownership/bootstrap actions. The retained pre-edit RED reproduces the old immediate read when fake reload completes with SDK absent. These are source/control-flow proofs, not measured real browser hydration or a claim that HTTP/load completion establishes Clerk readiness.

A fresh separately authorized run is needed to prove real same-session repeat/bootstrap and all remaining W01 stages. Retain original failed results and bootstrap individual-observation limits; source/copy pins and root cleanup gates remain required. No runtime outcome or cleanup was performed by this review.
