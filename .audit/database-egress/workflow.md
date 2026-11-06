# Database transfer repair

Done means corpus summaries preserve eligibility/index freshness and authorization while returning bounded summary rows, indexing fetches at most one batch of content, and idle chat reads avoid replaying entire history. Existing behavior suites must pass. Production transfer reduction remains unverified until allowance returns and a measured production window is available.

High rigor for data eligibility and membership boundaries. No production data writes, query-stat resets or provider calls. Production statistics query still returns quota HTTP 402. Use deterministic PGlite result-byte accounting as a local egress proxy, not wire traffic or latency; compare the same 233-post fixture and actual returned rows. No speed claim.

1. Capture summary-read result bytes before editing and add a failing bounded-transfer gate.
2. Aggregate corpus summary and filter pending indexing rows in SQL, retaining hash and source checks. Verify existing corpus lifecycle and byte gate.
3. Bound unchanged chat refresh reads with authorization preserved; verify history behavior.
4. Review diff and evidence, record limitations and release status.
