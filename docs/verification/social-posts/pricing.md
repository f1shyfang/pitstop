# Social generation pricing and settlement

**NO-GO for both modes.** The [production decisions](../../social-production-decisions.md)
require dated Billing and funding approvals. No live catalog, workspace, cash
limit, or credit ceiling is approved here. Keep production off and do not
authorize provider spend from this record.

## Required approval register

| Decision                   | Required evidence                                                                                                                                | Owner and reference                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| Authorization              | Workspace, funding account and active link, mode, platform, release, time window, authorized reviewers                                           | Pending workspace and funding owners  |
| Catalog                    | Version, source digest, enabled feature, approval and enablement dates, paid subscription period                                                 | Pending Billing owner                 |
| `creative.social.prepare`  | Price per preparation, including historical recovery, fixed output count 1                                                                       | Pending Billing and funding owners    |
| `creative.social.generate` | Price per set, fixed output count 3                                                                                                              | Pending Billing and funding owners    |
| `creative.social.refine`   | Price per refinement, fixed output count 1                                                                                                       | Pending Billing and funding owners    |
| `creative.social.validate` | Price per standalone validation, fixed output count 1                                                                                            | Pending Billing and funding owners    |
| Cumulative ceiling         | Maximum counts, credit total, monetary cap and currency, provider limits, emergency stop threshold                                               | Pending funding owner                 |
| Negative results           | Policy version and treatment of conflicts, sparse results, unusable previews, local blocks, exhausted checks, invalid responses and partial sets | Pending Billing and funding owners    |
| Reconciliation             | Original policy pins, accepted proof, monitoring, time to escalate, named operator, stop and restore runbook                                     | Pending Billing and operations owners |

Attach dated approval links to the exact build and catalog. Do not store
private account identifiers, raw requests, provider credentials or draft text
in this report.

## Checking affordability

Record separate maximum counts for initial preparation, recovery preparation,
full generation, refinement and standalone validation across the whole
authorized window. Use approved prices to compute the maximum credit cost.

```text
(prepare_count + recovery_count) × prepare_price
+ set_count × generate_price
+ refinement_count × refine_price
+ standalone_validation_count × validate_price
```

A generation quote covers the set and its included checks. Recovery attempts
within one operation never authorize a second hold. Budget all approved
provider calls, including retries and RAG embedding allowance, within the
separate monetary cap. Readiness compares each action with the same current
balance. It cannot guarantee the sum or protect against competing use.
Count captures, outstanding holds including unresolved ones, and proposed
work against the ceiling. Stop if costs are unknown, authorization expires,
a hold is stuck, or the next operation would exceed an approved limit.
The ledger enforces available credits. It does not enforce a separate
campaign ceiling. Verify an independent spending control before any live run.

## Required behavior

- Require a current approved paid catalog and an active funding link matching
  workspace ownership. The pilot has no social allowance.
- Every price must name an enabled feature, positive integer credit units,
  and a fixed output count. The only allowed input is the required
  `requestHash` string with minimum and maximum length 64. Additional
  properties and narrower whitelists are invalid.
- Bind quotes to actor, workspace, link, action, catalog, units and the
  server-derived request hash. A retry of the same unused live quote keeps
  its expiry. Recheck the balance during reservation. A replay of the
  original reservation returns the same hold without a second debit.
- Capture verified delivery once or release verified terminal failure once
  under the original approved policy. Unclassified negative outcomes and
  ambiguous evidence stay pending for independent review. Never infer
  non-submission from timeout or retry a pending provider call.

## Isolated checks

Use a disposable loopback PostgreSQL database named `test_social_cat` via
`TEST_DATABASE_URL_UNPOOLED`. Both suites use synthetic subscriptions,
prices and credits. The PGlite suite tests the ledger boundary with isolated
evidence inputs. It cannot prove a real provider receipt or determine an
unapproved settlement outcome.

```sh
pnpm --filter web exec vitest run src/modules/billing/application/consumer-contracts.pglite.test.ts src/modules/billing/application/social-pricing.postgres.test.ts
```

Require both suites with zero skips. Separately verify the production
evidence resolver, historical settlement, approval register and spending
controls on the named staged build before releasing either mode.
