# Performance consent withdrawal and erasure

Partial evidence for [#434](https://github.com/f1shyfang/pitstop/issues/434) under [#1](https://github.com/f1shyfang/pitstop/issues/1). The application revision was `15e891c239538d241191e8dbadada2243ed7f8e1`. The evidence PR changes this report only.

## Scope and setup

Doctor verified the owned Next.js listener, landing page, all 52 migrations and zero workspaces on fresh loopback PostgreSQL 17.12 with pgvector 0.8.0. The [Performance profile](../../../.cursor/skills/verify-slowlane/features/performance-consent.md) enabled only local Performance jobs. A temporary driver outside Git preserved the Cloud proxy and CA settings for Clerk and extended the mapped Playwright journey. No provider response was simulated.

The disposable development user signed in through Clerk in Chromium. The app's bootstrap POST returned 200 and Home opened empty. The owner created A in Settings, renamed it, created B and switched through both workspace controls. Reload and the workspace API confirmed the selection. Both workspaces belong to the same actor.

## Populated browser run

On Analytics, each workspace started disabled at generation 0. The owner enabled each separately. Reload and scoped consent GETs confirmed generation 1. B was deliberately populated to detect deletion across workspaces.

After checking the database name, data directory and enabled consent under lock, the driver used the [native consent-jobs fixture, lines 119–124](https://github.com/f1shyfang/pitstop/blob/15e891c239538d241191e8dbadada2243ed7f8e1/apps/web/src/modules/performance/infrastructure/consent-jobs.postgres.integration.test.ts#L119-L124) in each workspace. It extended coverage from seven to eight days before insertion to include the entire seven-day window and omitted the precomputed result and head on lines 125–126. It inserted a synthetic active source, a signup revision and head, a token epoch, coverage spanning the lookback and a click one hour before signup. Both workspaces used the same dummy token value with separate namespaces. The source's fixture provider label makes no claim about Meta. No consent, attribution result, membership or job was inserted by the browser driver.

Read-only SQL counted rows by workspace. A linked revision has a token hash or namespace. The result column describes the current attribution head.

| Checkpoint | Generation | Conversions | Linked revisions | Clicks | Coverage | Epochs | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Both, each before setup | 1 | 0 | 0 | 0 | 0 | 0 | None |
| Both, each after setup | 1 | 1 | 1 | 1 | 1 | 1 | None |
| Both, each after first dispatch | 1 | 1 | 1 | 1 | 1 | 1 | Attributed |
| A, withdrawn and pending | 2 | 1 | 0 | 0 | 0 | 0 | Disabled |
| A, erasure complete | 2 | 1 | 0 | 0 | 0 | 0 | Disabled |
| A, re-enabled and recomputed | 3 | 1 | 0 | 0 | 0 | 0 | Unknown history |
| B, at all three A checkpoints | 1 | 1 | 1 | 1 | 1 | 1 | Attributed |

1. Before recomputation, an unauthenticated POST to `/api/performance/jobs` returned 401. Counts, results and queued jobs were unchanged. The local service credential then yielded 200 with both generation-one recomputations and both retention sweeps done. Each result referenced one click.
2. The owner disabled A. Reload and GET showed generation 2 pending. The UI blocked enabling. Switching to B showed enabled with no pending notice. Switching back and reloading preserved A's pending state. SQL already showed both token fields null and zero click references. Withdrawal itself cleared linkage while erasure and recomputation were queued.
3. Another unauthenticated POST returned 401 and A remained pending. One authorized POST with limit 20 completed both generation-two jobs. Refresh showed erasure complete with consent still off. The disabled result had no touchpoint. The worker accepted the privacy recomputation. The denial observed here was unauthorized dispatch, with no linked attribution while disabled.
4. The owner explicitly enabled A again and reloaded. GET showed generation 3 and completed erasure. Another authorized dispatch completed recomputation. The old result remained disabled and the current head was `unknown_history`. Neither result referenced a click. B's GET stayed identical. Read-only comparisons of B's consent, conversion revisions and heads, touchpoints, coverage, epochs, results and attribution heads matched between pending withdrawal and final recomputation.

All four consent PUTs, 28 consent GETs and 15 observed bootstrap POSTs returned 200. The browser recorded no page errors.

## Separate native controls

A second isolated cluster hosted a manifest-pinned test database. The [consent jobs](../../../apps/web/src/modules/performance/infrastructure/consent-jobs.postgres.integration.test.ts) and [recovery](../../../apps/web/src/modules/performance/infrastructure/consent-recovery.postgres.integration.test.ts) suites used controlled actors and database bindings. These are separate from the Clerk session.

- In the revoked-owner case, the fixture supplied linked history, withdrew through the exported route, installed a successor, removed the original membership and revoked the pilot grant. The default jobs handler returned 200. All consent jobs finished, the result stayed disabled without a click, linkage counts stayed zero and the Billing and audit snapshots were unchanged.
- To exercise actual batch deletion, the suite supplied 501 residual token-bearing revisions after withdrawal. The first worker pass left one and returned queued. After the fixture advanced retry eligibility, the second left zero and returned done. Foreign consent and accounting were unchanged.
- The recovery suite checked member and outsider denial, pending re-enable conflict and no restoration of erased linkage. Its eligibility setup includes a synthetic subscription.

The first run passed 14 of 15. The 40 ms commit-acknowledgement case observed a queued job instead of a running lease. Both files passed on an unchanged serial rerun, 15 of 15 with no skips. The focused `AttributionConsent.test.tsx` run passed 10 of 10.

## Cleanup and remaining proof

The driver closed its browser context and browser, completed exact-owned Clerk cleanup and removed its recovery manifest. Both owned Next.js and PostgreSQL instances were stopped. Both scratch directories were absent and the four listeners were closed. Doctor records, action and network logs, SQL observations, cleanup records and 13 screenshot and ARIA pairs remained outside Git.

Initiator removal was exercised in the native fixture only. The browser profile excludes the multi-member opt-in, so a same-run Clerk transfer and removal before dispatch remains unverified. No real visitor data, paid services or deployment were used.

## Handoff to #435

The rows above came from SQL setup. They establish populated withdrawal, purge and workspace isolation. They did not pass through signed imports. The local jobs credential alone cannot authorize a source.

- **Independent checks.** The wrapped-request test can check unauthenticated rejection for all three operations. With separately approved test signing authority, an authorized persisted source and fixture transport, #435 can exercise signed conversions, adjustments and touchpoints, replay and duplicate prevention, changed consent, stale source revisions and recomputation. Public credit timing requires local publication confirmation. Unsupported Meta attribution can be checked separately. Preserve the #432 dependency.
- **Website collection still open.** The jobs profile supplies no approved website, collection sender or import grant. Proving end-to-end collection requires an observed test visit and matching conversion from the [authorized sender](../../slowlane/recovery/mvp-provider-access-setup-20261029.md), persisted readback, and confirmation that withdrawal stops linkage for subsequent traffic. Keep #434 open for the remaining evidence. This gap does not prevent independent import checks.
