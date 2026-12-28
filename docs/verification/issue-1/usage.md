# Pilot usage at the ten limits

[Pilot-G02 in #372](https://github.com/f1shyfang/pitstop/issues/372) covers the usage panel portion of [#1](https://github.com/f1shyfang/pitstop/issues/1). I tested [a690fb5e774fbfd78a5d665c41d355b249c8fae6](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6) on 28 December 2026.

All ten meters reached their exact limits. One further unit per meter was refused. The usage rows, including versions, the underlying totals, the authenticated summaries and the rendered cells stayed the same after those attempts. Releasing one resource on each capacity meter restored headroom. Two rows withheld the numeric balance because the summary marked their actions unavailable.

## Setup and comparison

I used Node 24.22.1, pnpm 12.14.0, Playwright 1.64.1 and the [populated Pilot recipe](../../../.cursor/skills/verify-slowlane/features/pilot-usage.md) with `VERIFY_POPULATED_PRODUCERS=1` and `VERIFY_FOCUS=pilot`. A private Playwright extension ran the extra steps on the isolated Next.js development server and PostgreSQL 17.12. Doctor confirmed the owned listener, pinned revision, 52 migrations and zero workspaces before sign-in. The browser used real development Clerk form sign-in. The app's own bootstrap POST returned 200. Standalone producer fixtures used the harness's Clerk session verifier and the signed-in owner's workspace context.

1. From empty Home, create a workspace, rename it, reload and create a second workspace. Switch through the sidebar and Workspaces settings. Both workspaces showed Owner access and an active grant. Each had one `workspace_create` grant linked to its original operation and actor slot, ordinals 1 and 2. All ten summaries initially showed verified zero used and held with the full remainder. This matches the [#351 enrollment baseline](../../../apps/web/src/modules/identity/infrastructure/workspace-create-pilot.postgres.integration.test.ts).
2. Run the controlled video producer in the first workspace. Open **Pilot usage** from the account menu, refresh, switch to the second workspace, reload, return and reload. The first table disappeared on switching. The second showed zero storage and retained its original ten rows throughout. The first regained 2,546 used bytes. Its synthetic credit-funded video added no Pilot video action.
3. At each checkpoint, refresh, capture the table, reload and compare the ten rows to a fresh member GET at `/api/billing/workspaces/{workspaceId}/pilot`. Check the selected name, policy hash, `mvp-free-pilot-v1`, [meter keys and limits](../../../apps/web/src/modules/billing/domain/pilot-policy.ts), totals and remaining. Pilot requests from the browser were reads only.
4. In read-only SQL scoped to the owned workspace, compare `billing_pilot_usage` with summed committed and held reservation lines for lifetime meters. For capacity, sum the current generation of each resource allocation by state. Include actual used and requested held bytes from generated output allocations. Compare the API remainder with limit minus used minus held. The driver never set usage totals directly.

## Exact limit and one more unit

Each triple gives **used / held / remaining** in ledger units. The same triple applied after the rejected request. Eight rows displayed zero and “Limit reached” at the cap. For Guido requests and Social connections, the API returned a numeric remainder with `mutationBindingReady=false`. The panel showed “Unavailable” and “Action not available” both at the limit and with spare capacity, as the [panel contract](../../../apps/web/src/modules/billing/client/PilotUsage.tsx) requires.

| Meter and panel label | Limit | At limit and after +1 | Extra admission | After release |
| --- | ---: | --- | --- | --- |
| `creative.static` · Images | 50 | 0 / 50 / 0 | Quote 51 returned `RATE_LIMITED` | Unchanged |
| `creative.video` · Videos | 10 | 0 / 10 / 0 | Quote 11 returned `RATE_LIMITED` | Unchanged |
| `intelligence.research` · Research | 20 | 0 / 20 / 0 | Job 21 returned `admission_denied` | Unchanged |
| `intelligence.competitors` · Active competitors | 10 | 10 / 0 / 0 | Create 11 returned `capacity_exhausted` | 9 / 0 / 1 |
| `planning.relay` · Guido requests | 100 | 0 / 100 / 0 | Unit 101 returned `admission_denied` | Unchanged |
| `storage.bytes` · Shared storage | 1,073,741,824 | 1,051,122 / 1,072,690,702 / 0 | One byte returned `admission_denied` | 2,546 / 1,072,690,702 / 1,048,576 |
| `publishing.connections` · Social connections | 5 | 0 / 5 / 0 | Start 6 returned `exhausted` | 0 / 4 / 1 |
| `publishing.posts` · Published posts | 50 | 0 / 50 / 0 | Unit 51 returned `admission_denied` | Unchanged |
| `planning.campaigns` · Active campaigns | 10 | 10 / 0 / 0 | Draft 11 returned HTTP 429 | 9 / 0 / 1 |
| `advertising.campaigns` · Active ad campaigns | 10 | 10 / 0 / 0 | Draft 11 returned `RATE_LIMITED` | 9 / 0 / 1 |

The panel rounded storage to **1 MiB used, 1,023 MiB held, 0 bytes remaining** at the cap. After release it showed **2.49 KiB used, 1,023 MiB held, 1 MiB remaining**. The integer comparison used unrounded bytes. No over-limit total was forced into the database.

## Producer evidence and release controls

- **Planning and competitors.** In Strategy, save a goal, add an audience and choose **Plan for this audience** ten times. Each successful POST opened a draft. The eleventh left ten active drafts. A controlled archive through the Planning repository and audit recorder released one. The Intelligence owner-capacity workflow created ten competitors and archived one using local receipt digests. Brand showed ten, then nine after reload. Competitor mutations and the draft archive were fixture operations.
- **Advertising and connections.** The Advertising lifecycle created ten unattached local drafts and archived one. Five unsent connection starts held slots through the Publishing factory. Terminal cleanup abandoned one pending flow and released its hold. No provider consent, connection completion or ad submission occurred.
- **Creative and storage.** Controlled model capabilities allowed real quote and approval transactions. There were 50 image and 10 video Pilot operation records. Their output holds totaled 1,000 MiB. The recipe's separate video used controlled Replicate and R2 transports. A controlled media record captured 1 MiB and a second hold filled the remaining bytes. Unknown deletion evidence left the capture intact. Confirmed fixture deletion and a replay produced exactly one `release_used` effect.
- **Research.** Controlled readiness and local test keys admitted 20 distinct source queries and persisted 20 Pilot research operations. No research or Creative provider ran for the queued actions. These holds establish admission only. Successful output and settlement receipts for those actions are absent.
- **Relay and posts.** The Billing reservation contract held one aggregate line of 100 Guido requests and one of 50 posts. Replaying each key left one line. The Relay and Publishing post operation tables both contained zero matching rows. There are no chat or publication receipts for these holds. No model call, schedule or post was made.

## Revocation

Following the [#352 accounting cases](../../../apps/web/src/modules/billing/domain/pilot-accounting.test.ts), the driver checked that the release helper rejected all five lifetime meters. After the capacity releases it marked the original grant revoked in the owned database. Fresh reservation calls for every key failed with `PILOT_UNCONFIGURED`. The connection factory separately returned `revoked` with one slot free. Refresh and reload retained the recorded usage and pending holds, showed “Access revoked” and withheld every remaining amount. The second workspace stayed active. This check did not run worker restart or live reconciliation.

## Separate Social credits

The recipe's synthetic 100-credit lot had 93 available, zero reserved and seven captured after the controlled video. I attached a synthetic Social price catalog to that same local subscription and used [the Social Billing port](../../../apps/web/src/modules/billing/application/consumer-contracts.ts) to quote and reserve `creative.social.validate`. Repeating the reservation returned the original hold. There was one four-credit reserve event in `billing_ledger` and the lot showed 89 available, four reserved and seven captured. All ten Pilot usage rows and their backing totals stayed identical across the hold. The lot and all three credit events stayed unchanged through Pilot exhaustion, release and revocation. This exercised local credit accounting only. There was no purchase, commercial charge or Social generation.

## Checks and cleanup

The final run passed 21 checks. All 90 observed Pilot requests were successful GETs. The only browser API error was the expected 429 on the eleventh campaign. No page errors occurred. An independent comparison of the saved records found identical limit and rejection snapshots, including the second workspace and the credit ledger.

Two earlier attempts exposed fixture setup errors. The first tried to add a second active subscription and lacked the research erasure key. The second supplied a JSON string where the Social catalog required an object. The final run used the existing synthetic subscription, a JSON object and the research fixture's local test key. Each attempt closed Chromium and removed its owned Clerk fixtures before stopping the owned Next.js and PostgreSQL processes. All three scratch directories were gone. Doctor records, actions, network statuses, SQL comparisons, screenshots and ARIA snapshots remained outside the repository.

- `pnpm install --frozen-lockfile` and `pnpm --filter @repo/web exec vitest run src/modules/billing/client/PilotUsage.test.tsx` passed. All seven focused tests ran. The additional Pilot accounting and policy suites passed 54 tests.
- `./tools/ci/pr.sh --fast` passed all five checks in 137 seconds. The shared `./tools/ci/pr.sh` used the pinned application tree, excluding this report. The tree comparison excluded only this file and generated local hooks. Web shard 3 timed out on the 22-second actor-provisioning dependency scan. `./tools/ci/pr.sh --only web-3` passed with unchanged limits.
- Counting the successful shards once gives 6,094 web tests passed, 1,157 skipped and one Meta callback TODO. The three workspace Vitest suites passed 117 and skipped six Dataset history tests. Skips include separately configured native suites such as workspace enrollment and Publishing connections. The focused tests overlap the shared run. No live provider acceptance beyond development Clerk was attempted.
