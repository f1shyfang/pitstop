# Connection recovery and workspace isolation

Partial evidence for [#423](https://github.com/f1shyfang/pitstop/issues/423)
under [#1](https://github.com/f1shyfang/pitstop/issues/1) (Provisioning E3, E5,
E6 and Publishing P02). **Live recovery remains blocked by
[#422](https://github.com/f1shyfang/pitstop/issues/422).** An unavailable
YouTube connection left both workspaces empty. Neither workspace had a
provider subject against which to verify a reconnect.

## Signed-in negative control

Tested [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b)
with Node 24.22.1, pnpm 12.14.0, PostgreSQL 17.12 with pgvector and
Chromium. Each default [verify-slowlane](../../../.cursor/skills/verify-slowlane/SKILL.md)
launch copied tracked sources into a new isolated checkout. Doctor verified
the owned listener, 52 migrations and zero workspaces before each drive.
Only development Clerk was enabled. No producer, worker or social provider
profile was selected.

The first run reached Home but displayed a workspace identity error.
Playwright logged failed direct Clerk requests. Bootstrap UI, workspace setup
and the connection check failed. The cookie-free service checks passed,
including HTTP 401 from the Publishing expiry and runner endpoints. SQL found
no workspace, flow or credential.

For the fresh run, pass Cloud proxy and CA settings to Next and configure
Playwright's launch proxy for Chromium and request contexts, bypassing
loopback. A temporary copy of the authenticated driver used the connections
focus, allowed 120 seconds for cold routes, handled a visible identity Retry
control if needed and omitted the completed service probe. The original
[connection checks](../../../.cursor/skills/verify-slowlane/scripts/publishing-connections.mjs)
ran unchanged. No identity or provider response was substituted.

| Owner action in the fresh run | Observation |
| --- | --- |
| Sign in through the real Clerk test form and open Home | The app's bootstrap POST returned 200. The workspace list was empty. |
| Create A, rename it, reload, create B and switch through the sidebar and Settings | Both creates and the rename returned 200. The workspace list and selected name agreed after returning to A and reloading. |
| Open Settings → Integrations in A and reload | The meter showed zero connected and zero pending out of five. The verified capacity GET was identical after reload. The flow list had no items or next page. |
| Click YouTube Connect once | The start POST returned 503. The UI reported unavailable setup and stayed on the app origin. The capacity response was unchanged and the recovery list was still empty. |
| Open Account setup, switch to B, then return to A and reload | B had its own verified zero used and zero held. A's full capacity response still matched its initial value. The browser recorded no page errors. |

After the drive, a read-only transaction on the Doctor-checked cluster
found two workspaces and two Pilot grants. For each workspace,
`billing_pilot_usage` reported `publishing.connections` verified at limit 5,
used 0 and held 0. There were zero commercial accounts, OAuth flows,
Publishing accounts, vault credentials, connection results, Publishing jobs
and platform requests. This only checks isolation before allocation.

Both runs recorded successful owned Clerk cleanup before local cleanup.
The launcher stopped each owned Next server and PostgreSQL cluster. Both
manifests marked cleanup complete and both scratch directories were absent.
Doctor, network, action, SQL and cleanup records and five failed-run and
eight fresh-run screenshot/ARIA pairs stayed outside the repository.

## Credential and consumer checks

All 251 focused Vitest cases passed across 13 files with no skips on the
source above. Run from the repository root with
`pnpm --filter @repo/web exec vitest run` and the following file groups
under `apps/web/src/modules` (use paths starting with `src/modules/`).

| Files grouped by module | Passed | Boundary |
| --- | ---: | --- |
| Publishing application `oauth-maintenance` | 4 | Single callback claim, no uncertain code replay, pending expiry and owner-only selection. |
| Publishing application `oauth-connections`, `pilot-oauth-expiry-worker` and infrastructure `advertising-credential-reference`, `pilot-oauth-cryptography` | 16 | Controlled OAuth, expiry and scoped references. |
| Publishing infrastructure `pglite` and application `pilot-connection-contract` | 18 | The test vault kept the bound reference readable after rotation to key v2 at revision 2. Reads failed for a mismatched purpose or subject, expiry and revocation. |
| Publishing infrastructure `bound-routes.integration`, `account-summary-routes.integration`, `secrets`, Planning infrastructure `relay-policy-authorization.integration`, Publishing client `connections-client` and Provisioning client `existing-account-setup` | 213 | Readiness, stale selection denial, retry UI and current access projections with controlled inputs. |

## Isolated PostgreSQL observations

The following are automated integration checks with test keys, controlled
identity and provider transports on disposable PostgreSQL 16. They do not
use the signed-in workspaces above. Each result below refers to a completed
case, even where the containing command failed.

| Action | Persisted result or negative control |
| --- | --- |
| Refresh twice, then disconnect at account revision 3 | The account ID was stable with one used slot and zero held. Disconnect returned local revocation, the vault row had a revocation timestamp and the original reservation line showed one release. Used and held returned to zero. |
| Make v2 active, retain v1 and retry the original disconnect without provider configuration | The receipt replayed. Another session received 409. Removing v1 produced 503. Replay alone cannot show present access. |
| Restore with both keys available and check a late original refresh | Restore reused the account ID at allocation generation 2 with one used slot and zero held. A separate late-refresh case left the restored generation, account and credential unchanged. |
| Expire an offered selection or a pending refresh after disconnect | The recovery suite verified revocation of candidate references before releasing held capacity and no reactivation of the disabled account. All 14 recovery and 10 expiry-progress cases passed individually by file. |
| Ask the read-only service vault to load another tenant's reference, an expired credential and a revoked credential | Each returned no credential. A missing key rejected the read. All seven service-vault cases passed, as did five metadata and four Advertising reference cases. |

Reproduce with the [native core groups](../../../tools/ci/brand-core.sh)
for Publishing connection ownership and existing-account OAuth. The
supplemental run used the same disposable database checks, migrations,
extensions, opt-ins and serial Vitest settings, one file at a time. The
first separate attempt missed extension initialization and failed database
attestation. After enabling the standard extensions the combined command
hit its five-minute limit with an overlapping-lease failure. That case
passed in the separate expiry file. No production timeout was changed.

The file-by-file run passed 135 of 138 cases. The 100 ms cancellation case
twice stopped before dispatch instead of observing an ambiguous exchange.
A fresh run without other CI jobs passed all 18 OAuth route cases, including
cancellation, with the same deadline. This does not establish reliable
timing under load. The separate Metrics file timed out on the 200-row page
and partial final day. Its next full run passed 38 of 41, with both timeouts
and a queued run where a running lease was expected. A fresh three-case
filter (38 excluded) passed the partial-day check. The 200-row page again
exceeded 30 seconds and the delayed claim again remained queued. The
Performance owner should isolate page cost and claim timing in
`metrics-configuration.postgres.integration.test.ts` before relying on
these consumer checks. Neither failure establishes a credential leak.

## Remaining acceptance

Merged [#153](https://github.com/f1shyfang/pitstop/pull/153) covers retained
keys and readiness, [#169](https://github.com/f1shyfang/pitstop/pull/169)
covers selection and cancellation retries, and
[#183](https://github.com/f1shyfang/pitstop/pull/183) separates the original
disconnect receipt from current access. In-memory retries can be lost on
reload. [#345](https://github.com/f1shyfang/pitstop/pull/345) exercises
controlled transports. [#452](https://github.com/f1shyfang/pitstop/pull/452)
establishes Clerk access. None provides a live selected provider subject.

The [#422 handoff in draft #512](https://github.com/f1shyfang/pitstop/pull/512)
reports unavailable starts and controlled selection only. Five pending
starts cannot establish five connected subjects. The [#429 readiness
report](https://github.com/f1shyfang/pitstop/pull/510) is also partial.
Through [64a3d344](https://github.com/f1shyfang/pitstop/commit/64a3d3444e7e21d049baf5512d229ad08408df95)
main added eight reports and changed a scheduling test clock. The lifecycle
runtime and the checks cited above were unchanged.

1. The #422 owner and provider administrator must confirm an already
   authorized development grant and matching callback, then record discovery,
   exact subject after reload, readiness and five-slot capacity at and over
   the limit. The default launcher omits social credentials. Controlled
   Instagram or seeded YouTube cannot satisfy this prerequisite.
2. With an authorized isolated provider setup and test keyring, record A's
   subject, current generation, readiness and capacity alongside B's baseline.
   Exercise refresh, expiry, revocation and reconnect. Compare the subject
   after each reload. Distinguish rotation of the same bound record from
   replacement or revocation of a credential.
3. Verify selection and cancellation recovery, disconnect and exact retry.
   Compare the original receipt with a fresh account read before and after
   reconnect. Confirm superseded references cannot authorize reads by
   Planning, Metrics or Advertising. Recheck B after each change and confirm
   A's active account and slot count after recovery. Retain sanitized
   readbacks and cleanup evidence. These live steps remain unrun.
