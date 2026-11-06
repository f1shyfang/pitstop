# Production workspace outage, 5 November 2026

## Verified observations

- Production serves commit 3c73281c66225b10406a5506ab9d55d893204d31 in deployment dpl_GhfeDgpQTqi2AjJBzm3ZedSF7t6V. The local checkout is ea26e9352241042b7b7268fe1ee846684fd33792 and was not deployed.
- Vercel request logs show repeated POST /api/identity/bootstrap HTTP 500 and GET /api/chats HTTP 503. Dataset and internal Brand requests also fail. See production-errors.jsonl and production-chat-errors.jsonl.
- APP_ORIGIN equals https://slowlane.michaelfeng.me. Sensitive production database values cannot be read through Vercel's environment API. An omitted sensitive value is not an empty configured value.
- The existing production handoff identifies Neon project empty-water-40914422, branch br-twilight-grass-a78nziti. See docs/plans/datasets-production-handoff.md, Neon database and dataset workspace.
- A direct read-only SELECT 1 using that exact production branch fails with PostgreSQL code 53000 and the message 'Your account or project has exceeded the quota. Upgrade your plan to increase limits.' See database-readiness.json. The Neon SQL tool independently returned HTTP 402 for the same branch.
- Project metadata reports the Free plan (free_v3), 5,771,558,307 transferred bytes for 1 November to 1 December 2026, and 84,984 compute-time seconds. See neon-project.json.
- Neon's current plan documentation lists 5 GB public network transfer per Free project. https://neon.com/docs/introduction/plans

## Interpretation and recovery

Quota enforcement is a confirmed database availability blocker. Network transfer is the likely exhausted quota because reported transfer exceeds the published Free allowance; the provider's connection error does not name the particular quota. The cause of that transfer volume has not been established.

The immediate recovery is to restore the existing project's provider allowance, ordinarily by changing its plan through Neon Console > Billing > Change plan. This introduces paid usage and requires the account owner's action. No source patch or schema migration has been justified. No production data, plan, configuration or deployment was changed.

Once allowance returns, rerun check-production-db.mjs, then verify the actual signed-in workspace bootstrap, team roster and saved-chat reopening after reload. Database recovery alone is not proof that all three journeys pass. Browser inspection found the existing Firefox Slowlane tab signed out; no login or account mutation was performed.

## Workflow and gates

Trace shared bootstrap first, capture provider baseline, choose the smallest evidenced repair, verify each affected real journey, retain and independently review the trail. High rigor because the shared identity boundary affects multiple features and access control. Principles used: prove-it-works required a real production database probe; laziness-protocol prevented an unsupported UI rewrite; never-block-on-the-human allowed read-only investigation without extra approval; sequence-verifiable-units makes restored database access the prerequisite for further journey verification.

No code changes, unit tests, isolated browser launch or deployment occurred. Product acceptance is NOT VERIFIED pending provider recovery and a signed-in browser journey. Local env points to a different Neon endpoint and was not used to certify production. The audit script's initial module-resolution error was corrected before the retained database probe ran. No transcript file is available through the current session tooling; review uses the tool evidence and this report.
