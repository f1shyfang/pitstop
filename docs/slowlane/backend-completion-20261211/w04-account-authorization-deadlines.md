# Existing account authorization deadlines

This increment covers Publishing P01 and P02 for the current owner and session. Replaying a start returns the original URL and deadline. Replaying a completed selection can recover its result after expiry. Neither operation should grant extra time to make a fresh choice.

## Owner experience

- Candidate reads check ownership and session before returning the original deadline. At or after expiry the response keeps the flow identity and revision for direct cancellation and omits all choices. The server continues to enforce expiry on a new selection.
- Treat a missing or malformed deadline as unavailable. Check the deadline again on click even if the timer has not fired or inventory has stalled. A lost selection reply can still be reconciled using the exact original command.
- Check start and resume responses immediately before navigation. Keep the original key when a start reply cannot be confirmed. An expired start requires an explicit review and reset before the next start. Resetting the local request does not revoke the earlier flow. Resume checks the original deadline, the current scope and any returned flow identity and deadline.

## Evidence

The [source hashes and run logs](evidence/w04-account-authorization-deadlines/) record the seven files at `7ad377b7f62508f9e47cd8ddec38fedd3996e48b` on `45521b080ab03556559988ad9bdcbe28618ab409`. Counts below overlap.

- Two of three selected PostgreSQL cases originally failed. All three passed after the change, with 38 tests excluded by that filter. The full run passed 41 tests across three files with the 46-entry migrations applied and repeated. It covers one millisecond before, exactly at and one millisecond past expiry, completed replay, a held flow, removal of access and cleanup.
- Seven selected client cases failed before the fix and one control passed. A later held-resume check caught a misplaced guard. An adjacent fixture also used a November deadline against the wall clock. It now fixes the clock before the existing deadline and waits for the pending request before replacing the workspace. The two mounted suites passed 189 tests on repeated runs.
- Type generation, type checking and scoped Biome passed. The broader portable run passed 302 tests in 15 files. Independent verification on the source commit passed the two mounted suites, 11 additional controls and four cases through the actual workspace provider.

These tests use controlled provider exchanges and simulated browser navigation. Live authorization, grant refresh, provider availability and downstream posting remain unverified. This change leaves provider policy, capacity, sharing, activation and the deferred supplier workflows unchanged.
