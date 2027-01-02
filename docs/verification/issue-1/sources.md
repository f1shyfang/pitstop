# Analytics source synchronization

Partial evidence for [#432](https://github.com/f1shyfang/pitstop/issues/432)
under [#1](https://github.com/f1shyfang/pitstop/issues/1), Performance P2 and P3.
**Live synchronization remains blocked for both providers.** No approved
YouTube channel or Meta Ads account with a genuine binding revision was
available to this run.

## Evidence boundary

Tested [92c6030b11e3281636199aeff78d332b4ff4c92b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b)
with Node 24.22.1 and pnpm 12.14.0. The default verify-slowlane profile
used disposable PostgreSQL 17.12 with pgvector and Next.js on loopback.
No worker, provider or synthetic producer profile was enabled.

## Signed-in observations

Doctor returned `ready-public` with all 52 migrations and zero workspaces on
each fresh launch. The first launch could not complete the Clerk handshake
over a direct connection. The second retained Cloud proxy and CA settings
for Next.js and Chromium, keeping loopback local. The private Playwright
driver extended the skill's authenticated flow. A cold sign-in timed out
at 45 seconds. A longer wait allowed real form sign-in and bootstrap.
Each retry used a fresh context and disposable user on the owned instance.
The workspaces GET confirmed two owner memberships after creation, rename,
selection through both entries and reload.

### Negative control and interrupted reads

Open Analytics after switching back to workspace A. Across three independent
sign-ins the Decisions GET returned 401 and the app showed **Sign in to
continue** with no selected workspace. On the first visit Conversions also
returned 500 and a separate YouTube options read returned 401. On the
second, Learnings returned 401. On the third, both workspaces' authenticated
GETs before navigation returned 200 for `sources` and `source-options` with
each of `provider=youtube` and `provider=meta`. All six lists were empty
with null cursors. Analytics in A displayed no configured source, YouTube
selected, only the account placeholder, and disabled **Configure Analytics**
and **Queue sync** before the controls disappeared.

The Performance and Identity owners should reproduce the Decisions 401 on a
cold development route and correlate request timing with session validity
before changing authorization. The client clears the workspace on 401 in
`apps/web/src/lib/client/api-fetch.ts`. None of these failures demonstrates
revocation of a provider grant. The one Conversions 500 did not repeat on
the third visit.

### Recovery and workspace boundary

A separate retry stopped in the private driver before navigation. After
correcting the driver, a fresh identity reproduced the six empty lists.
Direct Decisions and Learnings GETs returned 200. Opening Analytics then
returned 401 on both and showed the sign-in prompt. Reloading restored the
selected workspace without another sign-in. The following records cover
that recovery only.

| Owner action | Observed result |
| --- | --- |
| Reopen Analytics in A, select YouTube and then Meta Ads | The connected account control had only **Choose account**. Both options GETs returned 200 with no items or next page. **Configure Analytics** and **Queue sync** were disabled for both providers. **Refresh Meta account metadata** was disabled. |
| Choose **Refresh sources**, then reload | The source GET returned 200. A remained selected with no configured source. An independent GET confirmed zero items and no next page. Other dashboard reads were intermittent, including a Decisions 500 and a YouTube options 500. |
| Switch to B in the sidebar | B became selected. Sources, YouTube options and Conversions returned 500. Analytics, Learnings and Decisions returned 200. The UI showed a request failure and unavailable choices. The expected empty state did not appear within 180 seconds. The return to A was not exercised in this sequence. |

The only observed Performance requests in this attempt were GETs.
Read-only SQL scoped to each final workspace returned zero rows in each of
`performance_sources`, `performance_metrics_configurations` and
`performance_sync_runs`. No source, configuration or run remained in either workspace.
There was no populated status to test for cross-workspace disclosure.
Performance should reproduce B's failed reads after an owner switch and
correlate the server errors with Identity. The run does not isolate the cause.

The harness confirmed owned Clerk cleanup before each local teardown.
Both launch manifests reported cleanup and both scratch directories were
absent. Doctor, action records, screenshots and ARIA remained outside Git.

## Local regression checks

From the repository root, run `pnpm --filter @repo/web exec vitest run` with
the following paths under `src/modules/performance/`. These tests use
controlled inputs and responses.

| Path | Result | What the checks distinguish |
| --- | --- | --- |
| `client/MetricsSources.test.tsx` | 77 passed | Source ID versus an ambiguous account match, original receipt versus current revision, selected Meta metadata, member visibility and stale workspace responses |
| `client/analytics-sync.integration.test.tsx` and `infrastructure/{provider-adapter,provider-identity,source-configuration,source-connection}.test.ts` | 103 passed across five files | Exact source, interval and key on replay, status-only recovery after acknowledgement, stale actor responses and provider binding checks |

### Guarded PostgreSQL checks

A separate PostgreSQL 16 container used the Brand CI identity checks,
extensions and migrated fixture. These tests control the actor and HTTP
transport. The first focused allocation lacked extensions. Enabling both
extensions exposed 120-second migration hook timeouts, skipping 53 cases.
On fresh containers with the data directory in memory, the following ran.

- All 11 pilot Analytics access cases passed. The combined access, Metrics
  configuration and Meta run passed 37 of 53. Failures included timeouts
  and mismatches in dispatch, lease state, erasure and deadline checks.
  Separately, all 16 source-state and sync-lease cases passed, including
  rollback, superseded generations, retry timing and expired leases.
- A targeted rerun of `metrics-configuration.postgres.integration.test.ts`
  and `metrics-owner-meta-oauth.postgres.integration.test.ts` passed nine
  selected cases with `--testTimeout=120000`. The filter excluded 33.
  Application deadlines were unchanged. These results overlap the wider run.
- Competing saves against revision one yielded 200 and 409 and two total
  configuration rows. Disabling after the provider GET left zero metric
  revisions. Concurrent same-key enqueue produced a single run and one
  provider call. A changed range returned 409. Status retained source and
  range, returned 404 to a nonmember, became readable with membership and
  returned 404 after removal.
- The controlled Meta flow used the selected account and upstream binding,
  made one metadata and one insights call and recorded 123 AUD minor units
  in the revision and summary. The YouTube vault test retained nine historical
  rows after revocation, changed coverage from complete to missing and
  refused a new sync with 503. No provider was contacted.

### Credential withdrawal while a read was in flight

A temporary test outside the repository extended the Metrics configuration
suite in memory. It ran alone with a 240-second test timeout and passed
(41 other cases excluded). To reproduce on the same disposable fixture,
use the suite's `configured` and `queued` helpers, then run `drain`. In the
`providerFetch` callback, verify the run is running and revoke only that
fixture's YouTube credential through the owner-authorized vault transaction
before returning the controlled page. Wait until the database's actual
retry time and drain the same run again. No clock or queue state was reset.

| Scoped read | Attempt | State | Configuration and upstream binding | Metric revisions | Total HTTP calls |
| --- | --- | --- | --- | --- | --- |
| Before dispatch | 0 | queued | Revision 1, matching binding | 0 | 0 |
| After withdrawal | 1 | queued, lease released, retry scheduled | Unchanged | 0 | 1 |
| After due retry | 2 | queued, lease released, retry scheduled | Unchanged | 0 | 1 |

The owner read attempt two against the original source and run. A separate
workspace owner received 404. The fixture namespace was removed. This
demonstrates requeue and rejection of the stale page with a local credential.
Successful resumption, terminal exhaustion and withdrawal at the provider
remain unverified.

## What still blocks acceptance

- [#422](https://github.com/f1shyfang/pitstop/issues/422) remains open.
  Provisioning and Publishing need to demonstrate callback, discovery and
  exact channel selection after reload with an approved existing grant.
- [#428](https://github.com/f1shyfang/pitstop/issues/428) remains open.
  Advertising and the Meta app administrator need the approved confidential
  development flow, registered redirect and eligible test account.
  [Draft #500](https://github.com/f1shyfang/pitstop/pull/500) records disabled
  Connect and a controlled selected-account count discrepancy. Advertising
  should reconcile the count against the selected row separately. Neither
  observation establishes an approved paid source.
- [#452](https://github.com/f1shyfang/pitstop/pull/452) covers development
  identity. [#189](https://github.com/f1shyfang/pitstop/pull/189),
  [#190](https://github.com/f1shyfang/pitstop/pull/190) and
  [#291](https://github.com/f1shyfang/pitstop/pull/291) cover source commands,
  selected-run recovery and database fences. None supplies live provider
  authorization. The default launcher omits social credentials and workers.

## Remaining manual checks for the Performance owner

Use a fresh isolated run with separately approved read-only access, an
authorized isolated worker and permission to withdraw the disposable grant.
Keep provider identifiers, raw screenshots, ARIA and request records private.
Run the following for each provider.

1. Select the exact subject in Analytics. Compare the provider identity and
   current upstream revision with the approved account record. For Meta,
   refresh metadata and check account ID, revision, availability and
   verification time against that selection. Check reporting time zone and API
   version on the binding, and currency on the resulting paid observations.
   Confirm another account did not change. Configure Analytics and compare the receipt with a reloaded
   source and its immutable configuration.
2. From two sessions submit competing saves against one revision. Check for
   one successor and one conflict. Race a queue request with the change.
   Inspect the admitted run's source, configuration and upstream revision.
   A first admission binds the revision current at admission. Record which
   operation won.
3. Withhold the first response after commit in the test client. Retry the
   original command and verify the same key, target, body and receipt.
   For sync, compare source and range and require one run. Refresh status
   after acknowledgement without another enqueue. Check the same run after
   reload and check measurements for its exact range.
4. Withdraw the authorized test grant during the provider read. Check for
   rejected stale results, no new observations, preserved history and the
   recorded attempt, retry deadline or terminal state. Observe queue recovery
   without acquiring new permissions. Verify a member can read status but
   cannot configure, queue or replay.
   Require denial for a foreign workspace and check that source choices,
   recovery and status stay isolated. Corroborate each change with scoped reads, then remove owned auth fixtures before
   cleaning up the isolated app and database.
