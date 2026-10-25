# Root contract freeze and implementation authorization

Author: domain coordinator, GPT-6.1 Sol medium. Source: root delegation and remote program.md blob de9a62c0801f9ed747a9b54c168ff790de28c823, ui-ownership.md blob 06304896c0ab348ed4f305471357227f8c13b6cb, read 2026-10-25. This amendment supersedes conflicting pending decisions in tech-spec.md and implementation-plan.md. Existing reviewed requirements otherwise apply.

Root conditional GO authorizes implementation now using GPT-6 Luna high and independent GPT-6.1 Sol medium review. Identity integration may use explicit ports pending published adapters; no duplicate authentication.

Performance owns normalized observation/coverage ingestion and configurable real metrics provider adapters. Publishing and Advertising provide authorized connection/placement lookup and secret access, rather than another metrics engine. Deterministic transport contract tests are required; absent credentials must produce honest unavailable states and remain a live-verification gap.

Performance owns attribution consent and monotonic consent generation under Identity membership and permission fences. Retention is 8 days for touchpoints, 30 days for conversion tokens, and 374 days for metric aggregates and optimization evidence, with workspace erasure. Collection remains unavailable without configured source authority. Purged history must remain distinguishable from observed no-match evidence.

Planning supplies transactional acceptRecommendation(tx, context, command), requiring current authorization, a unique workspace/request key, durable draft and replay-safe acknowledgement. Use a shared Postgres transaction and authorization fence; do not claim a distributed handoff succeeded without the actual Planning adapter.

Domain jobs/outboxes persist in PostgreSQL, use atomic bounded claims with leases and fencing, and run through an authenticated internal route plus server-only bounded runner/CLI. No process-only durability or unauthenticated job route.

UI ownership: change only extras.tsx Analytics branch; export modules/performance/client/HomeSummary for Planning to import. Export consent/attribution settings for Publishing integrations. Do not edit app.tsx Home or unrelated settings regions. Migration prefix is 0009; root serializes integrated metadata.

Verification environment: existing dependencies install successfully. Native PostgreSQL setup attempted apt installation, then no-lock update; package source snapshot.ubuntu.com was blocked by network policy. Alternative npm PGlite retrieval was blocked at registry.npmjs.org. No production database was accessed. Continue meaningful service/transport tests and explicitly report database verification incomplete until an isolated database is available.

Independent review: /root/sol_reviewer (fresh explicit gpt-6.1-sol, medium, fork_turns=none) retrieved both authoritative remote blobs and APPROVED this amendment with no blocking discrepancies. Reminders: internal jobs must use Identity trusted service context; unavailable-only provider adapters do not complete configured provider scope. This is an amendment review, not code approval.
