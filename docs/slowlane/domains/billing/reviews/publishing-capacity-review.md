# Publishing capacity narrow review

GPT-6.1 Sol medium; stable new publishing-capacity.ts and tests reviewed read-only while main billing tests active. No tests run during this review to avoid PGlite resource contention. Worker reports3PGlite pass; independent execution pending coordinator signal. No full billing acceptance.

Correct concrete boundaries: supplied transaction throughout; current Identity/Billing authorization for new decisions/reservations; approved enabled paid publishing mapping and finite social_connections cap; shared occupancy/resource allocation rather than generation credits; exact connection/funding scope and unit1 checks; genuine shared publishing.jobs.run capability before terminal verifier; exact returned operation/workspace/initiator/provider-request/lease/fence/evidence/action and auditId checks; original-account terminal settlement avoids current membership; terminal failed/deleted rejects late attach; same-state replay preserves counters. Persisted Publishing verification/audit/livelease enforcement remains injected verifyAndAuditTerminalSocialConnection obligation, not proved by fixture.

Changes requested / clarification:

1. **P2 — Over-cap publish gate:** requirePublishingEntitlementInTransaction reads cap+used/reserved and unconditionally returns allowed. After downgrade below existing connection occupancy it authorizes new publishing execution, contrary reviewed PRD/spec general over-cap gated-execution policy. Reserve itself correctly denies additions. Either implement overcap deny with explicit policy test or root approve narrower policy allowing existing connections to publish over count cap. Do not erase existing resources/counters.

2. **P2 — UUID normalization:** validateConnectionKey compares lowercase but stores input.connectionId as text resource_id. Same UUID in uppercase and lowercase can become two distinct allocation identities. Normalize canonical UUID before query/insert/evidence comparison or reject noncanonical input consistently.

3. **Test deficiency:** no forged plain ServiceCapability assertion appears in publishing tests, despite reported forged/foreign/stale coverage; foreign and stale return-proof tests exist. Add direct forged object rejection before verifier, test overcap gate and canonical identity, and isolate mutable flags in finally to avoid cascade failures. Native transaction races and actual persisted Publishing verifier need root/domain integration tests.

Narrow status: pending policy/fixes/tests, no PASS yet. These observations do not require live provider effects.
