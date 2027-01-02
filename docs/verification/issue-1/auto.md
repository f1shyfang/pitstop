# Settings labels and automation limits

Partial verification of Planning-P14 and Publishing-P08 for [#426](https://github.com/f1shyfang/pitstop/issues/426) under [#1](https://github.com/f1shyfang/pitstop/issues/1) at [92c6030b11e3281636199aeff78d332b4ff4c92b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b).

## Owner readback

I used the [verify-slowlane workflow](../../../.agents/skills/verify-slowlane/SKILL.md) with fresh disposable Next.js and PostgreSQL 17.12 instances. Doctor found Node 24.22.1, 52 migrations and zero workspaces before sign-in. A private Playwright extension used the repository's development Clerk form and fixture cleanup. No synthetic producer, social connection, worker or paid provider profile was enabled.

The first Clerk attempt timed out during sign-in. For the retry, a temporary launcher passed through the Cloud proxy and CA settings and Playwright used the same proxy with loopback excluded. The application source and authentication checks stayed unchanged. The real bootstrap succeeded. I created and renamed an owner workspace, created a second workspace, switched through both UI entry points and reloaded the first.

| Settings action | Observed result |
| --- | --- |
| Open Post labels | Both switches were off. The workspace preferences GET returned version 0. |
| Turn on TikTok made with AI | PATCH returned 200. A fresh GET showed only this flag on at version 1. |
| Turn on warmed-account ad disclosure, then reload | PATCH returned 200. Both switches stayed on. The GET and the sole `planning_preferences` row agreed on both flags and version 2. |
| Open the owner approval policies | All seven places showed “Approval required”, daily limit 1 and version 0. All seven enable switches were disabled. |

The first policy assertion expected three available selectors with empty inventories. The UI instead reported compatibility unavailable for every place. This was a failed driver expectation. I did not bypass the disabled controls.

On a fresh run I repeated the label saves and checked the actual unavailable state before and after reloading Settings → Agent. All ten app bootstrap requests returned 200. The workspace list showed owner membership in both workspaces. The two authenticated Planning GETs returned 200 and each response matched its own pre-reload result exactly.

- `relay-policy-accounts` returned no items and seven unavailable places. [Publishing](../../../apps/web/src/modules/publishing/composition.ts#L461) always excludes four places and checks provider configuration for YouTube, Instagram and TikTok direct.
- `relay-policies` returned seven disabled defaults, each with limit 1, version 0 and no update timestamp. All seven switches were unchecked and disabled. The browser sent no policy PATCH. This verifies the UI guard only. No owner enable, limit edit, disable or server refusal was exercised in the browser.
- Read-only SQL before and after found zero rows in both policy tables, Publishing accounts, placements, jobs, attempts, platform requests, Pilot post operations, allowance days, reservations and settlements. The defaults came from readback. No units were held or spent in this empty run, so there is no evidence of settlement after denial.

The final drive recorded zero page errors and 13 screenshot/ARIA pairs. After each attempt the browser closed and exact-owned Clerk cleanup passed before local cleanup stopped Next.js and PostgreSQL. All three scratch directories were removed. Doctor, action, network and cleanup records remained outside Git.

## Controlled regression checks

The required Settings owner suite passed 35/35. Planning relay policy authorization passed 13/13, including enable, replay, disable, stale account and lost grant cases. Publishing lifecycle, workflow authorization, bound routes and PGlite passed 19/19. These controlled tests do not exercise a worker or establish live acceptance.

## Dispatch prerequisites

[PR #191](https://github.com/f1shyfang/pitstop/pull/191) added selected-account checks to the Planning save. [PR #329](https://github.com/f1shyfang/pitstop/pull/329) covered capability and credential revision checks with controlled inputs. These narrow the [December backlog](../../slowlane/backend-completion-20261211/backlog.json) gap. Planning still saves a [workspace and place preference](../../../apps/web/src/modules/planning/infrastructure/settings-repository.ts#L261). Publishing has a separate [account and mode policy](../../../apps/web/src/modules/publishing/infrastructure/schema.ts#L1339).

The migrated database confirms a further constraint. The [Pilot admission function](../../../apps/web/drizzle/0049_generated_distribution_content_revision.sql#L269) delegates to [Instagram v3](../../../apps/web/drizzle/0033_instagram_publication_v3.sql#L1223) or [registered25](../../../apps/web/drizzle/0033_instagram_publication_v3.sql#L1635). Both require `NOT p.automation_requested`. The [v3 network authority check](../../../apps/web/drizzle/0033_instagram_publication_v3.sql#L1286) also excludes automation. Read-only inspection of the installed PostgreSQL function bodies confirmed all three guards. A manual placement cannot prove the automated path.

1. The [#422](https://github.com/f1shyfang/pitstop/issues/422) owner needs approved development grants and callbacks to verify the exact selected subject, readiness after reload and capacity at five and over. [#452](https://github.com/f1shyfang/pitstop/pull/452) covered the Clerk prerequisite only.
2. Publishing (P6) with Planning (P14) should identify or provide the separate automated path that binds the saved limit to an approved account and rechecks its revision before dispatch. Preserve the manual guards.
3. The automation operator must authorize an isolated worker and dispatch-capable test credentials with no public delivery or spend. With those prerequisites, enable and reload the policy, observe the last permitted and first excess unit at admission and dispatch, and change the credential revision after admission. Verify denial before provider contact and reconcile reserved, consumed and unknown units against the same account, mode and day. Disable, reload and verify denial again.
