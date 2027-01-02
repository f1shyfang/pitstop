# Planning-P19 · Relay decisions and Creative handoff

Partial evidence for [#393](https://github.com/f1shyfang/pitstop/issues/393) under [#1](https://github.com/f1shyfang/pitstop/issues/1). Tested [92c6030b11e3281636199aeff78d332b4ff4c92b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b). Keep acceptance open.

## What still needs an owner

| Owner | Smallest next step |
| --- | --- |
| Relay operator and Planning | Complete [#392](https://github.com/f1shyfang/pitstop/issues/392) with explicit authorization, configured Guido and a bounded allowance. [#452](https://github.com/f1shyfang/pitstop/pull/452) resolved its Clerk prerequisite. [#306](https://github.com/f1shyfang/pitstop/pull/306) covered controlled recovery only. |
| Planning admission and worker | Connect Campaign to an authorized producer of validated proposal output. In [identity-runtime.ts](../../../apps/web/src/modules/planning/infrastructure/identity-runtime.ts), only general messages qualify for Pilot and the other execution path sets `executionAvailable: false`. Enabling general chat alone cannot produce this proposal. |
| Planning API and Relay UI | Add versioned editing before a decision and reject stale edits. [#315](https://github.com/f1shyfang/pitstop/issues/1#issuecomment-8101085299) covers eligible stored proposals. [The status panel](../../../apps/web/src/components/fastlane/relay-request-status.tsx) offers Accept as draft and Reject proposal. Editing the resulting campaign happens after acceptance. |
| Planning and Creative | Agree on supported intents, persist the request and Studio destination references, and expose a link to the saved target. [appendMessage](../../../apps/web/src/modules/planning/infrastructure/postgres-repository.ts) explicitly marks image, video and script unavailable before admission. |
| Proposal and Creative operators | Confirm separate approved development scopes before a live rerun. No such approval was established for this check. |

[The separate Planning-to-Studio check](https://github.com/f1shyfang/pitstop/pull/491) on `f69434d2` verified a standalone Studio draft and an approved campaign but found no handoff action. Neither establishes a destination for a Relay message.

## Isolated browser checks

The default [verify-slowlane](../../../.cursor/skills/verify-slowlane/SKILL.md) launch used a disposable checkout, PostgreSQL 17.12 with vector and Node 24.22.1. Cloud proxy settings enabled development Clerk access with loopback kept local. Doctor verified the owned listener, 52 migrations and zero workspaces. No live model, synthetic producers, media credentials or workers were enabled.

A temporary Playwright driver reused the authenticated harness's development Clerk form, test user and cleanup routines. Bootstrap returned 200. Creating and renaming the workspace in Settings, then reloading and reading the workspace list confirmed one owner workspace.

From Home, choose **New workspace chat** and wait for both `/home/planning/new` and the workspace composer notice. Select a pill, verify its pressed state, enter “Suggest a [intent] for a spring garden launch” in Message Guido and click Send. Repeat in a new thread for each intent. All four thread POSTs returned 200 and message POSTs returned 202. The following results persisted after reload.

| Pill | Request state and code | Destination |
| --- | --- | --- |
| Campaign | `unavailable · RUNNER_UNAVAILABLE` | No proposal, decision controls or draft link |
| Image | `unavailable · CREATIVE_HANDOFF_UNAVAILABLE` | No image destination |
| Video | `unavailable · CREATIVE_HANDOFF_UNAVAILABLE` | No video destination |
| Script | `unavailable · CREATIVE_HANDOFF_UNAVAILABLE` | No script destination |

Each workspace-scoped thread and messages GET returned the saved thread and one user message. Read-only SQL matched the workspace, thread, message and request IDs to those responses. Each request pointed back to the same message and intent. Each send receipt contained that message and request pair. These were message receipts only. There was no proposal decision to replay.

The campaigns GET returned an empty list. Across the fresh database there were four requests, zero attempts, zero Planning Pilot Relay operations and no assistant messages, proposals, campaigns, creatives, variants or Creative jobs. The only Studio link was the generic `/studio` navigation. No target existed for a reference comparison. All four status panels also showed “signal is aborted without reason” before and after reload. The Relay UI owner should investigate the alert and retain the persisted explanation without a spurious alert.

An earlier attempt submitted through Home during navigation and received 503 from `/api/chat`. It was stopped and excluded. The fresh run above waited for the workspace composer. Both runs removed owned Clerk fixtures first, then stopped the owned app and database. Both scratch directories were absent afterward. Screenshots, ARIA, network and readback evidence stayed outside the repository.

## Controlled regression evidence

These tests isolate decision and lineage logic. The native cases use disposable PostgreSQL 16, test identity and controlled inputs. The proposal helper starts with an unavailable request and supplies a completed legacy worker result. It cannot establish live generation or a browser decision.

- The issue's `relay-runtime.test.ts` passed 15 tests. `relay-visibility.integration.test.tsx` and `relay-worker.test.ts` passed 47 together, including the accepted campaign link, stale selection, denied access and retry behavior.
- In [campaign-lifecycle.postgres.integration.test.ts](../../../apps/web/src/modules/planning/infrastructure/campaign-lifecycle.postgres.integration.test.ts), the `campaign proposal` filter passed seven cases (37 excluded). Concurrent accepts and a receipt replay returned the same accepted v2 and campaign ID. A new session read the draft with its original audience and angle. Editing its goal and replaying acceptance left one edited draft, no review brief, one creation audit and one used unit with zero held.
- A stale version and changed replay returned 409. Archived selections blocked acceptance with 422. Repeating rejection returned the same rejected v2, subsequent acceptance returned 409 and no draft existed. Full capacity returned 429 without a creation audit. The suite also checked capture recovery, mismatched output, foreign workspace, wrong actor and revoked access.
- The separate `pages all five workspace chat intents` filter passed one case (43 excluded). Same-key replay retained message IDs. Paging preserved intent and text. Invalid paging returned 422 and foreign or revoked reads returned 404. Both disposable native fixtures were removed.

## Remaining live proof

After the dependencies above clear, repeat on a fresh authorized instance. Generate and edit a proposal, reload its version, reject it and confirm zero drafts. Accept another proposal, replay the same receipt and compare the saved request, proposal and campaign IDs with the single draft reopened through its link and Strategy. Follow each supported Creative action from its original message and compare the reloaded Studio target with the stored source and destination IDs. Retain scoped readbacks and negative controls, then remove owned Clerk fixtures before local cleanup. Independent review and these live results are still required.
