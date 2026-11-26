# Authenticated pilot Analytics, 15 November 2026

Real Clerk TEST sign-in and UI-created pilot workspaces passed the focused browser
journey. The owner enabled attribution, reloaded its saved generation one,
withdrew it, and reloaded disabled generation two. The second workspace remained
disabled at generation zero. Switching back retained generation two and cleared
the previous operation's message.

The [per-journey result](authenticated-result.json) records four passing setup and
Performance journeys. Other features were explicitly excluded. The
[read-only accounting check](performance-accounting-readonly.json) confirms two
active grants and **zero** commercial accounts, Billing links and subscriptions.
No grant, consent or paid state was seeded. The browser used the actual consent
routes and Identity workspace creation; no route, session or provider was mocked.

Application base was `3d63eff33515669c02fd9fa79a5085710ef593b8` plus tracked
verification/declaration edits copied by the launcher. The exact 999 copied
source hashes are retained in [copied-source-hashes.json](copied-source-hashes.json).
The source hash record distinguishes this bounded run from any later integration
commit. PostgreSQL 17.12 applied the unchanged registered 18-entry chain.

Native tests separately prove withdrawal after revocation, member/outsider
boundaries, immediate linkage removal and no resurrection. This browser run does
not claim revoked-grant administration, source imports, provider metrics or
background erasure-job execution.

Earlier attempts remain under `/tmp/slowlane-evidence-20261115`: an incomplete
worktree dependency closure, an incorrect expected error message on the earlier
paid-only resolver, and a five-second browser wait during reload. Those attempts
are not counted as passes. The final focused pilot run used the approved pilot
resolver, a frozen dependency install and bounded waits without changing its
persistence assertions.

Clerk's exact-owned fixtures and both owned disposable app/database instances
were cleaned. [Auth cleanup](auth-cleanup.json) is retained; local cleanup is
recorded in the private run manifest. No AI, media, social, payment or production
database action ran.

Reproduce with a fresh launch using the verification skill and
`VERIFY_FOCUS=performance node .cursor/skills/verify-slowlane/scripts/authenticated.mjs <run.json>`.
Configure only the host's approved Clerk TEST and browser/runtime paths.

Refs #9, #13. Overall integrated acceptance remains open.
