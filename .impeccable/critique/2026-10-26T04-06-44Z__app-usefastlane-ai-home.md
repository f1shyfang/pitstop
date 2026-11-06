---
target: authenticated live Fastlane dashboard
total_score: 20
max_score: 40
na_heuristics: 
p0_count: 0
p1_count: 2
timestamp: 2026-10-26T04-06-44Z
slug: app-usefastlane-ai-home
---
# Live Fastlane Home — measurable-impact critique

Target: https://app.usefastlane.ai/home (authenticated home, workspace `harbourhack`)
Mode: Operate. Evidence: read-only Firefox view, Monday 26 Oct, plan ended, goal “Get more leads for harbourhack.”

## Design health

| # | Heuristic | Score | Key issue |
|---|---|---:|---|
| 1 | Visibility of system status | 2/4 | Plan end is visible, but Senna is also described as ready. |
| 2 | Match to real world | 2/4 | “Views a day, Sun” lacks a clear range and meaning. |
| 3 | User control and freedom | 2/4 | Renewal is offered; no clear explanation of what remains usable. |
| 4 | Consistency and standards | 1/4 | “Ready,” “Stopped,” and “can’t chat” conflict; restore actions repeat. |
| 5 | Error prevention | 2/4 | Composer tools appear available while sending is disabled. |
| 6 | Recognition rather than recall | 3/4 | Goal, workspace, credits, and navigation stay visible. |
| 7 | Flexibility and efficiency | 2/4 | No productive path is shown while the plan is ended. |
| 8 | Aesthetic and minimalist design | 2/4 | Empty cards, repeated plan notices, and whitespace dominate the paused state. |
| 9 | Help users recover | 2/4 | The plan end is named, but what resumes and why credits remain are unclear. |
| 10 | Help and documentation | 2/4 | Support is available, but no contextual explanation clarifies the dashboard metrics or credits. |
| **Total** |  | **20/40 — Acceptable** | Significant improvements needed for a confident next step. |

## Design specificity verdict

The warm, tactile workspace and orange instrument accent feel authored for Fastlane. The dashboard’s strategic gap is that its most prominent signal is posting pace, while the workspace goal is lead generation. In the ended-plan state, the interface spends attention on empty metrics and duplicate recovery prompts instead of explaining the fastest path back to lead-producing work.

## What works

- The workspace and its lead goal are visible immediately, so the dashboard has useful context.
- “Posts are paused” names a concrete consequence and provides a plan link.
- Navigation and the credit balance remain visible, which helps multi-workspace users stay oriented.

## Priority issues

### [P1] Give the ended-plan state one accurate recovery path

**Why it matters:** The page says posts are paused; the sidebar says Senna is stopped; a bottom banner says Senna cannot chat or make changes; another card says “Ready for what’s next.” Two plan CTAs compete, and 610 shared credits remain visible without explaining what they can still be used for. This makes users guess what restoring a plan unlocks.

**Fix:** Replace the repeated notices with one state panel: “Plan ended — publishing and Senna are paused.” Explain what restores with the plan, clarify the role and scope of the 610 shared credits, and use one primary “Restore plan” CTA. Keep a compact status in the sidebar. Change the Senna card to a truthful paused state.

**Measure:** Randomize eligible ended-plan sessions between the current page and the unified recovery panel. Primary: successful plan restoration per exposed session. Downstream: time to first successful post and first attributed lead. Guardrails: cancellations/refunds, billing-page exits, and plan/credit-related support contacts. Track plan eligibility/status, exposure, CTA clicks, checkout outcomes, post events, and workspace/campaign-attributed leads.

### [P1] Make the lead goal the dashboard’s primary outcome

**Why it matters:** The goal is “Get more leads,” but the primary instrument is views per day; the page does not show qualified leads, conversion, or the next action most likely to create one. Users cannot tell whether the work is moving their stated goal.

**Fix:** Make leads the headline outcome when attribution data is available: qualified leads, change over a stated period, and source/campaign. Add one specific next step tied to the gap, such as resuming a paused campaign or scheduling the next post. When lead data is unavailable, say so and explain how to connect or create the first trackable campaign; do not imply zero leads if tracking is missing.

**Measure:** A/B test lead-outcome-first dashboard against the current pace-first view among active, eligible workspaces. Primary: qualified leads per workspace over a fixed 28-day window. Leading indicator: percentage that starts and completes a relevant campaign action. Guardrails: lead quality, attribution coverage, and time-to-action. Preserve workspace, campaign, source, exposure, and outcome identifiers so the experiment can connect dashboard behavior to qualified leads.

### [P2] Make zero and time windows interpretable

**Why it matters:** On Monday the instrument says “views a day, Sun” and “No views Sun,” while the weekly post card says “0 of 0 this week.” The empty denominator and unstated range make the numbers hard to trust or act on.

**Fix:** Show an explicit date range and timezone. Distinguish “No activity yet” from “Tracking unavailable”; replace “0 of 0” with “No posts scheduled this week.” Suppress or de-emphasize the pace dial when there is no meaningful denominator, and present the next eligible action instead.

**Measure:** Run a comprehension task or intercept asking users to identify the reporting period and whether data is missing or truly zero. In product, track relevant activation action after metric exposure and metric-related support contacts. Guardrail: avoid hiding usable data for users with real activity.

## Persona red flags

- **Price-sensitive solo founder:** repeated plan prompts do not explain cost, what resumes, or what the remaining credits cover; this can erode trust rather than recover activation.
- **Operator across workspaces:** “610 credits shared by your 2 workspaces” is not scoped to this workspace, while plan-paused status appears workspace-specific; the owner may not know which account’s actions are blocked.

## Cognitive load and emotional journey

Moderate-to-high extraneous load: reconcile several plan/Senna messages, interpret a date label and a 0/0 denominator, and infer whether composer tools work. The journey goes from a personalized goal to a paused warning, barren metrics, “Ready for what’s next,” then a blocked notice. The conflicting reassurance weakens trust at the moment the user needs a clear recovery choice.

## Minor observation

At this wide viewport, the oversized paused-post card has little content and leaves a large empty area. Rebalance it after the recovery path and lead outcome are clear; whitespace is a lower-impact issue than the state and measurement gaps above.
