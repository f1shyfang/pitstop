# Account readiness across Planning, Publishing and Performance

Partial evidence for [#429](https://github.com/f1shyfang/pitstop/issues/429) · Provisioning-E4 and Planning-P07 in [#1](https://github.com/f1shyfang/pitstop/issues/1). Tested [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b).

**Blocked.** No approved Planning contract for Advertising accounts was established. Even a successful Meta callback would leave the paid lookup unavailable on this revision. No existing connected subject was available to compare across screens.

## Evidence carried forward

| Evidence | What it establishes | Remaining boundary |
| --- | --- | --- |
| [#153](https://github.com/f1shyfang/pitstop/pull/153) at 095b4dce and [#183](https://github.com/f1shyfang/pitstop/pull/183) at 968dece3 | Controlled checks for retained vault keys and disconnect receipt recovery | Recheck the current grant and subject after a real disconnect. A historical receipt cannot prove current access. |
| [#189](https://github.com/f1shyfang/pitstop/pull/189) at 45285813 | Controlled Performance source selection and recovery | Verify live provider identity and analytics permissions independently of publishing access. |
| [#332](https://github.com/f1shyfang/pitstop/pull/332) reviewed at 372ebb2f and merged as 129947c6 | Lookup races, partial Both recovery and stale organic reference rejection in native tests | Paid binding was deferred. Preserving a legacy selection does not authorize a new one. |
| [#452](https://github.com/f1shyfang/pitstop/pull/452) at 2b0b16c2 | Development Clerk sign-in and actor mapping for #363 | Separate provider authorization is still required. |
| [#422 evidence branch](https://github.com/f1shyfang/pitstop/blob/e71162037c32ff9d5c55dd57a0758f77ca2082a8/docs/verification/issue-1/connect.md) and [#428 draft #500](https://github.com/f1shyfang/pitstop/pull/500) | Unavailable provider starts and controlled Meta checks | Both issues remain open. No approved callback, existing account or paid revision was inherited. Advertising owns the reconnect count discrepancy tracked in #500 and its integrated retest. |

## Contract check on the tested build

- [Planning](../../../apps/web/src/modules/planning/infrastructure/identity-runtime.ts#L393-L420) reads organic options from Publishing. Paid lookup always raises 503. The same runtime rejects paid references at save, with additional guards in the [repository](../../../apps/web/src/modules/planning/infrastructure/postgres-repository.ts#L724) and [review adapter](../../../apps/web/src/modules/planning/infrastructure/campaign-review-references.ts#L88). The [editor](../../../apps/web/src/components/fastlane/strategy.tsx#L1038-L1074) avoids resubmitting retained paid bindings.
- [Performance](../../../apps/web/src/modules/performance/presentation/metrics-sources.ts#L99-L128) reads YouTube options from Publishing and Meta options from Advertising. Compare an approved YouTube channel across organic consumers. A Publishing Instagram ID cannot stand in for a Meta ad account. Match each provider subject to its own selected resource and credential, then compare the relevant permissions and versions within that scope.
- **Follow-up outside this report.** Advertising owns approval of the workspace-scoped paid options and current-reference validation contract. Planning owns wiring it into lookup, save and review, including rejection of foreign, stale and disconnected selections. Recheck the contract against the integrated revision before attempting paid acceptance.

## Isolated method

The default verify-slowlane launcher copied tracked files into disposable storage. Node 24.22.1, pnpm 12.14.0 and PostgreSQL 17.12 with pgvector ran locally. Doctor verified the owned listener, 52 migrations and zero initial workspaces. The first attempt failed during Clerk sign-in because direct connections were refused. The disposable identity and instance were removed. A fresh run preserved Cloud proxy and CA settings for Next.js and Playwright with loopback excluded, following [the Cloud login procedure](login.md#codex-cloud-rerun-and-capture-index).

An external copy of the authenticated driver added owner GETs and channel checks to the mapped journeys. It used a fresh Chromium context, real development Clerk form sign-in and UI workspace creation. No producer fixtures, provider credentials, workers, external grant changes, publications or ad operations were enabled.

## Controlled regression checks

The required `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/account-options.test.ts` passed 1/1 for safe workspace options and stable source versions. Nine companion files passed 383/383 with no skips.

| Area | Files | Passed |
| --- | --- | ---: |
| Publishing and setup | account-summary-routes.integration, connections-client, existing-account-setup | 190 |
| Performance | MetricsSources, source-connection, source-configuration | 92 |
| Planning | campaign-review-references, strategy, strategy-access-mounted | 101 |

These controls exercise mismatched bindings, scope loss, stale revisions, disconnect races, partial lookup failure and draft navigation using test inputs. They cannot establish provider consent or access.

## Owner readbacks

The app's bootstrap returned 200. The owner created and renamed a workspace, created a second one, switched through both navigation paths, then reloaded the first. The workspace list confirmed the selection. The driver opened each screen, checked the workspace, made uncached same-origin GETs, reloaded and repeated. Each pair agreed.

| Screen | Scoped read | On open and after reload |
| --- | --- | --- |
| Strategy | `/api/planning/accounts?workspaceId=W&kind=organic` | 200, available, zero options |
| Strategy | Same query with `kind=paid` | 503 `PROVIDER_UNAVAILABLE`, paid bindings unavailable through Planning |
| Settings → Integrations | `/api/publishing/workspaces/W/accounts` | 200, zero items and no next page |
| Analytics | `/api/workspaces/W/performance/sources` | 200, zero configured sources. The screen showed no active source. |
| Analytics | Same prefix with `source-options?provider=meta` and separately `provider=youtube` | Both 200, zero options and no next page |

Here `W` denotes the selected owner workspace. The public [error mapping](../../../apps/web/src/modules/planning/presentation/http.ts#L255) explains why Planning's internal dependency error appears as a provider error. The 503 came from the Planning guard without an attempted Meta transaction.

## Paid and Both with no eligible account

The owner created a campaign via a new audience, entered five manual angles and continued. After reload the campaign detail showed the same audience, five distinct ordered angle IDs and step 2. For each channel the owner chose **Save and continue**, reloaded step 3 (accounts) and used **Back** to return to step 2 (channel). Each read below came from the workspace-scoped campaign detail.

| Choice | Saved | Reopened by reload | Back |
| --- | --- | --- | --- |
| Paid | Step 3, v3 | Paid, step 3, v3 | Paid, step 2, v4 |
| Both | Step 3, v5 | Both, step 3, v5 | Both, step 2, v6 |

All six reads were drafts with zero account references. Paid showed the unavailable warning. Both also showed the empty organic list. A read-only transaction in this run's cluster found two workspaces and one campaign at Both, step 2, v6. Campaign bindings, Publishing accounts and vault entries, Advertising connections, accounts and campaigns, and Performance sources all counted zero. This proves incomplete channel persistence only.

## Missing-provider control and cleanup

The separate Integrations journey timed out at its 30-second capacity assertion. The earlier reload capture showed an empty five-slot meter. A fresh isolated run with a 120-second wait passed the mapped journey after Doctor and real Clerk sign-in.

- Open Integrations and reload. Both capacity reads reported zero used and zero held. Recovery listed no pending flow.
- Choose YouTube Connect without provider configuration. The local POST returned 503 and the UI stayed on the app origin. Capacity and recovery were unchanged. This tests unavailable configuration only. It never reached a provider or attempted a mismatched account.
- Open Account setup, switch to the second workspace, return to the first and reload. Both inventories remained empty. Read-only SQL showed two pilot grants, two verified five-slot meters with zero used and held, and zero commercial accounts, OAuth flows, Publishing accounts and vault entries.

For each attempt the browser closed and exact-owned Clerk cleanup completed before local removal. The launcher removed each owned listener and disposable cluster. For the two signed-in runs the cleanup flags and absence of scratch directories were checked with Doctor and result files retained. Raw screenshots, ARIA and network evidence stayed outside Git. Capture stems include `audit-0`, `audit-1`, `audit-2` (open and reload), `paid` and `both` (save, reload and back), and `publishing-connections-empty-reloaded`.

## Remaining acceptance

1. The #422 provider operators must supply approved retained grants and registered callbacks for an existing test subject. The #428 Meta administrator must confirm the confidential flow, exact registered redirect, existing permissions and eligible test account. Require an authorized second subject and a scoped disconnect before the corresponding controls. Keep all credentials outside the report.
2. After contract integration, select the permitted account in each applicable screen. Compare the workspace, provider subject, resource, credential binding, scopes, usability and source revision against scoped owner reads. Reload and compare again. Save Organic, Paid and Both with their required references, use Back and resume from the campaign list. Check the exact saved versions.
3. Attempt the mismatched selection and verify denial with no change in persisted references. Disconnect the designated connection, reload each screen and check current access and stale-reference rejection independently of historical receipts. Preserve read-only evidence and stop before any publication, purchase, ad creation or spend.

None of those live checks passed in this run. Keep #429 open for those results and independent review.
