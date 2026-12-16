# V3 local completion budget (external implementation)

The V3 runner captures immutable original wall and monotonic deadlines and the original AbortSignal before its first await. Ordinary claim, Graph calls and phase advances use that one batch budget (default20s, hard25s); at most4 phases can advance. No legacy V1/V2 helper is changed.

After a genuine privately observed phase, local completion gets one absolute cap: min(original remaining,2s). The same cap covers the outcome transaction, original Billing settlement transaction and subsequent Creative retention-release transaction. If capture commits and that cap expires before retention release, the capture remains real and the unreleased retention is discovered as terminal-only work on a future invocation. No new provider call or reserve is implied.

The approved post-dispatch accounting exception is one aggregate2s rescue per invocation only if the original budget has already expired when the private observation must be recorded. All related outcome/settlement/release hops share that single absolute wall+monotonic deadline. It cannot be passed to phase claim or HTTP. A genuine zero-HTTP initialization observation can use this path; an arbitrary caller DTO cannot. Unknown/potentially sent initialization remains held under native original proof.

Planned unused cleanup and terminal-only invocations inherit their actual original batch and2s cap. Existing legacy helpers remain byte-identical. New native deadline/COMMIT-ack/blocked-lock/accounting-replay tests remain required before acceptance.
