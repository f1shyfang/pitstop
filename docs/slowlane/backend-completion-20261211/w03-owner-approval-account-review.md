# Owner approval preferences and compatible accounts

Planning C08 records a workspace preference for a publishing destination. Owners can choose an eligible account for the initial enable or a change to an enabled daily limit. The preference remains scoped to the destination. It grants no authority to publish, schedule, charge, or dispatch a job.

## Account checks

The member policy read remains separate from the owner-only compatibility list. Publishing projects a public label, an account ID, a destination and a version derived from the account and capability state. It returns no credential. Only configured, eligible YouTube Shorts, Instagram Reels and TikTok Direct accounts qualify. Inbox, warmed destinations and LinkedIn stay unavailable. Duplicate labels receive distinguishing suffixes. No account is selected automatically.

The transaction checks current workspace authority before considering a receipt. The intent digest covers a supplied account ID and version as well as the requested preference and expected revision. An exact replay can reconcile an earlier receipt even when the account is no longer ready. An original enable or enabled limit change locks the selected account and credential and verifies compatibility before the versioned write. The earlier digest shape remains available for replay when the account was absent. Disabling does not depend on a working account or provider.

## Recovery

Owners stage a whole-number limit from 1 through 10. A newer saved version requires explicit review. The page keeps pending work in memory for up to ten minutes through a same-session refresh. Changed authority, expiry or an interrupted read requires fresh review. A full page reload drops the local command. An uncertain response can be retried explicitly with the original intent and key. Only the specific compatibility refusal on an enable is a definitive dependency rejection. Other service errors can leave an uncertain outcome.

## Verification

The [evidence](evidence/w03-owner-approval-account-review/) includes the original three route failures and two owner controls that allowed incomplete account selection. Independent review reproduced six more failures involving stale reads, lost staged limits, indistinguishable choices and uncertain outcomes. The corrected client passed 106 independent checks, including 28 extra controls. The joined source passed route generation, TypeScript, scoped Biome, 160 portable tests in 14 suites and 39 PostgreSQL tests in three suites on the 46-entry journal. The database run includes the selected-account policy test. Authentication, provider readiness and transport in these suites used controlled inputs.

A separate signed-in browser run on tree `125c294aaef12e0c5b63c33e81315479fd13ee75` started in an empty isolated database with disposable development auth. Seven selected scenarios passed and 15 were outside the run. They include closed approval gates, one private unsent platform request that survived reload, workspace separation, service authorization and absent provider settings. The earlier check for the saved message matched both a notification and the form. The rerun scoped the assertion to the form in a fresh instance. The browser recorded zero errors. Cleanup removed the disposable user, organization and local instance. Only the reviewed summary and artifact digests are archived here.

No live OAuth, publishing, account connection, scheduling, automation or new sharing was exercised or enabled.
