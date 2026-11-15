# Performance consent

The empty isolated baseline supports real Clerk sign-in, explicit pilot workspace
creation, and an owner enabling and withdrawing consent on `/analytics`.

Launch a new isolated app with the normal allowlist. Run
`VERIFY_FOCUS=performance node scripts/authenticated.mjs <absolute-run-manifest>`
from this skill directory, with the host's tools and Chromium paths configured as
described in the skill. Workspace setup and real Clerk sign-in remain mandatory.
The runner creates both workspaces through the UI; it never seeds consent.

`performance-pilot-consent` requires the real GET to return disabled generation
zero, a real owner enable to persist generation one after reload, and a real
withdrawal to persist disabled generation two after reload. The second workspace
must remain disabled at generation zero. Switching back must preserve the first
workspace's generation and clear messages from earlier operations. It retains
screenshots, ARIA snapshots, scoped read-only API records and exact-owned cleanup.

No subscription, commercial account, consent row or grant is seeded by this
journey. Workspace creation must issue the actual pilot grant. The native
consent-recovery suite separately exercises withdrawal after eligibility loss,
erasure, membership and no-resurrection behavior with disclosed local fixtures.
Other Analytics, provider sync and worker journeys remain unmapped here.
