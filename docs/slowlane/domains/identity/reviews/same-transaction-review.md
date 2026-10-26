# Independent limited same-transaction authorization review

**Decision: PASS for this additive shared export.** Exact immutable commit `add34869b51bffe0b3e129b1d077643083611ab3`, parent `bc186d0f35cb4c1a64b18d2d1f8c34507026a877`. Fetched exact commit and extracted separate archive; no branch switch or implementation edits. Scope: only auth/workspace.ts, its new test, and contract signature addition. Full Identity F1–F8 remain CHANGES REQUIRED.

`requireWorkspaceInTransaction(tx,actor,id,required="member")` calls existing check with the supplied AppTx and lock=true. It opens no new client or transaction. Source locks workspace FOR UPDATE before loading workspace owner/membership, then computes current role and uses existing404/403 behavior. Genuine Actor must come from requireActor/bootstrap trust boundary; helper introduces no actor fabrication or service bypass. Caller must invoke it before business/job row locks and perform subsequent mutation with the same tx. Existing documented workspace-first lock order remains binding.

No blocking source finding in this addition. It provides Planning the intended same-transaction handoff without releasing the authorization fence before downstream mutation. Existing standalone requireWorkspace read helper remains distinct.

Independent focused test executed from immutable archive with shared installed dependencies:

`node node_modules/vitest/vitest.mjs run src/lib/auth/workspace.test.ts --pool=threads --maxWorkers=1`

**PASS:1 file,1 test,2.37s.** Actual PGlite migration/transaction test exercises owner context, outsider404, FOR UPDATE SQL and getDb spy not called. Default fork-pool attempt first terminated its worker unexpectedly before running the test; retry with one thread passed. No production DB/provider access. This is actual local PostgreSQL-engine evidence, not native multi-connection race proof. Source inspection establishes lock-before-read order; the current assertion merely checks lock SQL exists rather than explicitly ordering all calls.

No need to block downstream Planning imports on unresolved separate Identity UI/invitation findings. This limited PASS does not imply full domain approval, live Clerk verification or native race acceptance.
