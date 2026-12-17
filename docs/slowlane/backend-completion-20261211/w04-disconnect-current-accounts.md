# Existing-account disconnect recovery

An earlier disconnect can have succeeded even when the same account has since been restored. The Connections panel now reports the original local revocation and the provider result separately from the latest verified account status. One result cannot stand in for the other.

## Owner actions and current reads

A pending command disables competing row actions. A lost response preserves the exact account, expected revision and request key for a deliberate retry. A refusal requires a current read before further action. Acknowledged commands trigger a read. The list distinguishes a missing account, an unfinished page and an unsuccessful read. It never assumes a missing account was disconnected.

The first command records the displayed status and revision. Subsequent reads retain the highest verified revision even through unsuccessful refreshes and retries. A lower revision, a contradictory status at the same revision, an identity or provider mismatch and contradictory duplicate rows cannot enable Disconnect, Reconnect or Refresh connection. Immediately after a confirmed disconnect the next revision must be disabled. A later verified restore can be acted on explicitly. The checks also apply in the request handlers. Current server authorization and revision checks remain authoritative.

## Verification and limits

At `968dece365dcc41a37378f01773eaa82c3895281` against `5f1a880b6bbb0ab486fcae52e0ef20bf190c08d0`, route generation, TypeScript and scoped Biome passed. [The evidence](evidence/w04-disconnect-current-accounts) includes 53 raw and compressed log hashes and all three source hashes.

- Four initial disconnect failures and two read failures reproduced. Independent probes exposed older and contradictory observations after a newer verified status. Added checks reproduced 18 revision failures, five row action failures and two initial status failures.
- TypeScript originally rejected two bigint literals for the current target. The fix uses the BigInt constructor without reducing precision. The first wider run with initial-row validation passed 211 cases and failed an account setup test that used an invalid placeholder ID. Its replacement uses a UUID, validates the sole DELETE and verifies the returned disabled revision. Three new controls also reproduced actions being offered for unusable rows.
- All 215 local cases in 14 portable suites passed. Independent checks passed 206 cases including 51 additional probes and 18 setup cases. These suites overlap.
- All 37 native PostgreSQL cases across account pagination, OAuth routes and recovery passed on an isolated allocation with the 45-entry journal. Cleanup returned to zero extra connections and schemas.

The browser-facing controls use mounted components and controlled requests. Native scenarios use controlled identity and provider boundaries. No live OAuth, provider revocation, publication or permission rollout was attempted. In-memory recovery does not persist across full reload. Existing account scope only.
