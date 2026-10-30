# Findings and dispositions

Author /root/planning. No rejected findings to date.

## PRD round1

- PRD-R1-01 confirmed: existing P7 lacked ranking semantics. Added exact likes+comments/impressions comparison, >=2 candidates, same partition/window, tie/no-winner and revenue-ranking unavailable.
- PRD-R1-02 confirmed: prior TTL defaults lacked anchors. Added raw/revision/coverage, conversion, decision summary, receipt and tombstone clocks; erasure precedence and no raw-body retention. Refer to PRD Learning, lifecycle and source journeys.
- PRD-R1-03 confirmed: P11 omitted reachable owner flow. Added account picker/server validation, no browser secrets, safe recovery, same-identity reconnect versus new source, CAS and member unavailable behavior.

## Specification round1

- SPEC-R1-01 confirmed: service-only owner verifier could not authorize user setup. Defined proposed safe listAccounts/verifySetup user-context producer contract with authoritative proof, no casts or browser secrets; actual producer approval remains blocker.
- SPEC-R1-02 confirmed: decision prose reversed consent/evidence lock order. Made one normative category order and applied it to acceptance/handoff/privacy/invalidation.
- SPEC-R1-03 confirmed: selected durable HTTP accepted+outbox transaction, followed by separate worker transaction atomically writing Planning draft and Performance ack. Added genuine context compatibility gate and crash/revocation behavior.
- SPEC-R1-04 confirmed: specified narrow proposed delete-only privacy helper with persisted job/tombstone/generation/fence proof, system audit and forbidden effects. Explicitly unbound until Identity approves; no generic membership bypass.

## Implementation plan round1

- PLAN-R1-01 confirmed: Slice1 grouped api with TSX components, incorrectly implying client/api.tsx. Corrected to client/api.ts and separate TSX components; published recovery tree confirms actual path. No PRD/spec change required.
