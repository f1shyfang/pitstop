# Recover an unfinished account connection

The owner can reopen candidate selection, check the current account list, or cancel a pending flow. A failed inventory read shows that status is unknown. A lost write response retains its exact action, flow and revision for an explicit retry. A definite conflict requires fresh choices or an explicit exit. Uncertain writes stay blocked from competing actions. A cancellation retry can proceed while a different flow's choices are still loading. An unrelated cancellation cannot restore an outdated choice.

An uncertain authorization start keeps its key. If replay resolves to an already closed flow, the client discards that exact start, explains the closure and waits for a new owner action. The same provider's other account operations retain their keys. Workspace, actor, generation or role changes invalidate stale responses. Capacity readback runs independently of account inventory.

## Verification

The first selection and cancellation regressions produced seven failures. Independent reviews then exposed racing commands, stale and expired choices, blocked exits, navigation loss and overlapping flows. The additional focused failures include nine concurrency cases, six mixed-flow cases and two held-read cases. A review fixture was corrected to use the pending action's actual label. Independent review passed 25 focused probes at `066fbfd8c2a14ee7844ba1c5cfa5a5c92fd924b1`.

After merging `46de2349f6c88bb51ac43d58154ea48e2863c180`, TypeScript caught two potentially missing mock calls and the empty callback state. The corrected integrated source at `228c8f8afe3793a0b58976488aa8d01e0fcd94d2` passed route generation, TypeScript, scoped Biome and all 131 tests across ten suites. The [evidence directory](evidence/w04-recover-connection-selection) includes previous failures, fixture repairs, source hashes and compressed log checksums. Run counts overlap.

These are controlled portable tests and source review. No live authorization, credential exchange, provider call, signed-in browser, new provider mode or native database action is established here. Recovery state held by a mounted client does not survive every process restart. The durable inventory remains authoritative.
