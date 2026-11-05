# Independent persisted research verifier review

**PASS — bounded two-file source implementation.** No confirmed substantive defect requiring a fix found. This is an unbound verifier implementation, not actual registered/default-composition, native SQL settlement or research runtime acceptance.

## Exact reviewed scope

Checkout `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`, HEAD `b42b60768609696b79999887a4b8a6467c39f277`. Git status before/after checks contains only the two leased untracked files:

- `apps/web/src/modules/intelligence/infrastructure/pilot-research-evidence.ts`: SHA256 **`b6db1e9bacbe365e8674d55ca236c8f78bb04cdf63e42af239b9842832648756`**.
- Sibling `pilot-research-evidence.test.ts`: **`fcac9add22e8c7ea6817dcb94b7023bf760be3721f9d450f1a934241589590a0`**.

Read both files in full, author implementation report, actual frozen PilotProducerEvidenceVerifier port, service capability implementation, shared unit parser and previously reviewed producer SQL/split contract. The source is server-only and no production importer/registration outside its test was found.

## Verified boundary behavior

- The exported factory returns the existing Intelligence verifier port; no new public proof framework or caller-controlled quantities are introduced. The command is a strict three-field canonical lowercase UUID object. Extra workspace/count/hash/charge fields reject before SQL. Zod parsing copies the primitive locators before awaits, so later caller mutation cannot rebind reads.
- Genuine intelligence.jobs.run capability is asserted before reads and after every one of the three awaited steps. Actual module-private capability tag, exact purpose and current enabled scopes are used; a purpose-shaped cast is insufficient. Tests mint real local capability through the existing function, without mocking its validator. Scope revocation during a wait rejects before returning proof or making the next read.
- First SELECT is an immutable nonlocking locator by job+reservation; workspace is derived from persisted data, never caller input. Zero/multiple/malformed/foreign results reject. The next call is exactly reviewed intelligence_research_assert_producer_facts(workspace,job), which owns ordered locking and complete producer fact/hash checks. It does not call the post-settlement full guard, avoiding the earlier circularity.
- Only capture/release from that helper is accepted; held is valid unresolved producer state but cannot produce settlement proof. The final read is restricted to derived workspace and exact command job/reservation/evidence revision. Returned protocol, all locators, manifest final pointer, decision and producer version/epoch equality are checked again under the helper's locks.
- Aggregate result hash comes from persisted validated facts; it is not caller-provided or independently reimplemented. The verifier does not infer success from job state, HTTP, counts or a branded caller handle, and does not read mutable erased content. Historical delivered output remains usable for final capture even after later legitimate content erasure through the SQL/helper semantics.
- Shared parsePilotUnits enforces positive canonical producer version <=9e15 before Number conversion and validates epoch as a canonical nonnegative bounded integer. Exact string equality to operation counters prevents normalization/stale-counter mismatches. The maximum converts exactly within JavaScript's safe-integer range.
- Output is exactly one intelligence.research line: originallyHeld1, growth0, held0, derived capture1/release0 or reverse, actual producer version/revision/hash, job resource ID and revision evidence ID. Generic Billing still owns actual usage/line/settlement/audit mutation and replay; this module returns evidence only and issues no resource writes.
- Missing SQL function, SQL integrity failure or DB error propagates rather than becoming permissive evidence. It does not create a new transaction, fetch a provider, require current original-owner membership for finality-only reconciliation, or silently enable research readiness.

## Independent tests/checks

From apps/web:

- `pnpm exec vitest run src/modules/intelligence/infrastructure/pilot-research-evidence.test.ts`: **53/53 passed**, one test file.
- `pnpm exec biome check` on both files: passed, no fixes applied.
- Exact file hashes and working-tree scope rechecked afterward.

Tests inspect actual Drizzle SQL/parameters with a controlled fake AppTx, exercise capability denial before reads and across each await, command copy isolation, exact locators/aggregate shape, held/malformed outcomes, version/epoch/hash limits, DB error propagation, exact replay and fixed line derivation. These are meaningful verifier boundary tests, not native producer SQL proof. Author reports full-app tsc --noEmit --incremental false PASS; this reviewer did not rerun that broader command and does not claim an independent typecheck result.

## Remaining integration gates

The SQL helper must be installed as the exact reviewed canonical producer/full-family split with birth/conservation/audit guards. Real owner and HTTP/CLI/default worker compositions must register this factory without enabling admission/send until all prerequisites are met. Actual same-AppTx terminal mutation must enforce genuine current execution/reconciliation authority before writing trusted facts; the verifier validates persisted final proof and current service capability, not external response authenticity or permission to redispatch.

Native tests still must demonstrate producer validation before Billing terminal rows exist; actual generic Billing settlement/COMMIT; exact replay; held never settled; owner/grant-loss original-hold reconciliation; capability loss after waits; forged/foreign/stale revision; provider/receipt/audit/quota/deferred failure rollback; and preserved history after redaction. Fake tx tests cannot establish native locks, SQL hash correctness or registered runtime behavior. This source PASS does not resolve independently tracked SQL guard findings or certify whole-feature acceptance.

No native DB, browser, app, auth/Clerk, provider, process-control, source/index/ref or existing evidence action occurred. Only this requested report was written; other contributors' work was preserved. The separate W01 failure/cleanup remains with its assigned owners.
