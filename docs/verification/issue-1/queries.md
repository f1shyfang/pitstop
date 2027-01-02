# Radar customer and trend sources

**Partial evidence for [#380](https://github.com/f1shyfang/pitstop/issues/380) · [#1](https://github.com/f1shyfang/pitstop/issues/1) Intelligence-I06 / AC15.**
Both controlled jobs returned their own persisted citations. Configured discovery
and reopening those live findings in Radar remain blocked.

Tested [92c6030b11e3281636199aeff78d332b4ff4c92b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b).
[#452](https://github.com/f1shyfang/pitstop/pull/452) completed the
[#363 sign-in prerequisite](login.md). The [reviewed #160 checks](../../slowlane/backend-completion-20261211/w03-public-source-findings.md)
covered controlled transport and corrections to stale history and detail reads.
Neither grants source access.

## Signed-in Radar baseline

On 2 January 2027 the [isolated launcher](../../../.cursor/skills/verify-slowlane/SKILL.md)
and Doctor verified the owned listener, Node 24.22.1, PostgreSQL 17.12,
52 migrations and zero workspaces at launch. The final pre-drive Doctor
counted three workspaces from earlier attempts on this cluster. The new
identity had access to none of them. A private Playwright extension
used the development Clerk form and the Cloud proxy and CA for external
auth traffic. No producer, AI or worker profile was enabled.

1. Sign in and open Home. The app's bootstrap POST returned 200. The new
   user had no workspaces. In Settings, create and rename a workspace.
   After reload the selector and workspace GET agreed on its name and
   the signed-in user's owner role.
2. Read the workspace's Intelligence endpoints, then open Radar → Public
   source research. Select **Customer sources**, enter the local fixture text
   `synthetic routed source query`, clear it and repeat for **Trend sources**.
   **Search public sources** stayed disabled with valid-length input.
3. Click **Refresh research history**, reload Radar and repeat both selections.
   All four captures showed the corresponding unavailable message, disabled
   search and empty history. Before and after reload, the capabilities GET
   returned 200 with both `research.sourceDiscovery` entries unavailable.
   Each cited missing research and erasure keyrings, research digest, Tavily,
   durable worker and public-source policy. The research-jobs GET returned
   200 with an empty list both times.
4. The browser recorded only GETs to Intelligence. Read-only SQL against
   the attested cluster found zero jobs, request bindings, batches, deliveries,
   aggregates, evidence rows and evidence revisions in this workspace.

Earlier attempts hit a sign-in timeout, transient Doctor timeouts, 401s
and a failed history read (500). The successful retry used a fresh Clerk
user, read-only route preflight and waits for capability and history loading.
Separate manual evidence and insight reads returned 503 and a competitors
read returned 500. This baseline covers the source panel only. Each owned
Clerk fixture was removed before local cleanup. The launcher's scratch
directory was gone and the private Doctor, network, SQL, screenshot and
ARIA records survived outside the checkout.

## Controlled route and worker trace

A disposable PostgreSQL 17.12 run extended the [native route fixture](../../../apps/web/src/modules/intelligence/infrastructure/pilot-research-route.postgres.integration.test.ts)
in a private test copy. The extra assertions ran in one owner workspace.
Authentication, policy, allowance and the Tavily response were controlled.
The mounted routes, worker and persistence ran locally. These are API rereads,
separate from the browser run.

| Type | Job prefix | Evidence prefix | Revision | Reference URL | Capture time (UTC+11) on 3 Jan 2027 |
| --- | --- | --- | ---: | --- | --- |
| customer_sources | `47c9e1ac` | `e14b5953` | 1 | `https://example.test/customer_sources` | 01:01:55.105818 |
| trend_sources | `0f9c0f91` | `4f7a545f` | 1 | `https://example.test/trend_sources` | 01:01:57.355082 |

1. For each row, admit `synthetic routed <type> query` with a fresh key.
   The POST and exact replay returned 202 with the same job ID. Changing the
   query under that key returned 409. The initial detail had no deliveries
   or findings. One fixture unit was held.
2. Run the worker once per job. It claimed and finished one job on attempt 1.
   Each intercepted Tavily search body matched that row's query exactly.
   The response supplied one result with the listed URL and excerpt
   `Persisted source observation for <type>.` Each job succeeded and settled
   with a final capture decision. Held units returned to zero and cumulative
   fixture usage rose from zero to one to two.
3. Read history after both completions. It listed both IDs and types without
   findings. Reopen each ID twice. All four detail GETs returned 200 with
   one delivery and zero unavailable findings. The two evidence IDs differed.
4. Compare each detail with SQL scoped by workspace and full job ID. The
   request binding matched the job, and the operation selected its final
   aggregate. The batch and delivery matched the observation on target
   type, ID, version, evidence ID and revision. Each join produced one row.
   The full evidence ID, current revision, URL, excerpt, capture timestamp,
   provider `tavily`, version `search` and class `discovered_source` matched
   the returned finding exactly.

### Verification limits

The table records the final focused run after the full gate finished.
Both the two-kind trace and existing exact-reopen test passed (39 filtered)
with the same five-second worker budget. The schema check returned zero
remaining fixture namespaces. The owned server stopped and its data
directory was removed.

In the first run six selected tests passed their assertions
(35 filtered), then schema teardown hit a PostgreSQL statement timeout.
The owned schema was removed and its absence checked. Two subsequent
runs failed the trace and existing exact-reopen case. Under the fixture's
five-second worker budget, the trace claimed one job but finished none on
the first retry and claimed none on the focused retry. The latter also hit
a statement timeout. The disposable clusters were stopped and removed.
The focused result does not clear the wider native gate.

The prescribed component suite passed 31/31. Its trend submission receives
a customer job fixture, so it cannot establish matching trend provenance.
Eight portable infrastructure suites passed 224/224. A separate agent
checked the browser captures, capability and history snapshots, SQL counts,
trace assertions and both the initial and final output. Configured discovery had no evidence
to review.

## Configured discovery still required

The Intelligence operator needs to confirm an approved development Tavily
binding, usage allowance and permitted public query for each kind. The isolated
app and worker also need the reviewed public-source policy digest, research
and erasure keyrings, idempotency key and enabled runner with
`intelligence.jobs.run`. No live opt-in, source call or spend was attempted.

On a fresh isolated launch, run Doctor and sign in as the owner. Check both
capabilities and allowance. For each approved query use **Search public
sources** once. Match the admitted workspace, type and job ID to the worker
attempt, terminal accounting and deliveries. Refresh history, reload Radar
and reopen each job. Compare every citation field above with the job's own
observation and revision. Check that a different workspace cannot read it. Retain
private captures and scoped readbacks, then clean up owned Clerk fixtures
before the instance. Review the baseline and configured discovery separately.
