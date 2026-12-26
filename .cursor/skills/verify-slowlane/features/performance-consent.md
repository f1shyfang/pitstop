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
workspace's generation. The pending erasure notice must persist on the first
workspace and prevent re-enabling attribution. The second must have no pending
erasure or stale operation messages. No erasure worker runs in this profile. It retains
screenshots, ARIA snapshots, scoped read-only API records and exact-owned cleanup.

No subscription, commercial account, consent row or grant is seeded by this
journey. Workspace creation must issue the actual pilot grant. The native
consent-recovery suite separately exercises withdrawal after eligibility loss,
erasure, membership and no-resurrection behavior with disclosed local fixtures.
Other Analytics, provider sync and worker journeys remain unmapped here.

### Optional isolated worker

Launch a fresh instance with `VERIFY_PERFORMANCE_JOBS=1` and drive it with
`VERIFY_FOCUS=performance`. Use this profile alone. The launcher creates a
temporary credential scoped to `performance.jobs.run` in private scratch
storage. No worker starts automatically.

After checking pending erasure across workspaces, the harness requires a 401
without credentials, runs the actual local job endpoint once and checks the
generation-two erasure and both daily retention outcomes. The owner refreshes
consent status, explicitly enables attribution again and checks generation
three after reload. The other workspace must still be at generation zero.
The fixture contains no collected clicks or conversions. This proves worker
dispatch and consent transitions only. Deleting real linked data, revoked
initiator handling and scheduled execution require separate evidence.
