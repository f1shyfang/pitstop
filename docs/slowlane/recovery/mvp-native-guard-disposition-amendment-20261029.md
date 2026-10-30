# Native guard disposition and savepoint source-plan amendment

Status: Root accepts this direction for SOURCE PLAN ONLY. Independent plan review is required before B0 or guard contract source changes. This document issues no grant, admits no target, authorizes no SQL or installation, and establishes no native test result. Unrelated guard defects may be corrected within their existing allocation.

The governing Root ratification remains `docs/slowlane/recovery/mvp-pilot-authority-contract-root-ratification-20261029.md` and its pinned private proposal. Existing exact source, target, invocation, predecessor, budgets and artifact bindings continue to apply. B0 owns authority parsing and opaque facts; the guard consumes those facts through the existing one-way API. No production AppDb, AppTx, database factory, producer or schema changes are allocated here.

## Strict table-disposition profile

Proposed location: `grant.authority.sqlScope.tableDispositions`. This is a new strict object in the existing grant authority, not a caller option or a separate author-issued authority. Its exact recursive fields are:

```typescript
type TableDispositions = {
  version: 1;
  tableUniverseSha256: string;
  profileSha256: string;
  tables: Array<{
    schema: string;
    name: string;
    mode: "exact" | "preserve-predecessor" | "review-mutations";
    operations: Array<{
      role: "application" | "fixture-setup";
      operationId: string;
      sourcePath: string;
      export: string;
      fixtureIdsReceiptSha256: string;
      verbs: Array<"insert" | "update" | "delete">;
    }>;
  }>;
};
```

Reject missing or extra keys at every level, unknown enums, invalid digests, duplicate identities, empty operation identities and unpinned source paths. Tables sort lexically by schema then name. Operations sort lexically by role, operationId, sourcePath, export and fixture receipt digest; duplicate bindings deny. Verbs sort lexically, reject duplicates, and are nonempty for every operation binding. These arrays have source-defined order rather than caller-selected order.

`profileSha256` hashes UTF-8 canonical JSON of the complete profile with only `profileSha256` omitted, using the existing recursively sorted object-key convention. `tableUniverseSha256` must equal the complete accepted predecessor data-image universe digest and the independently accepted current catalog's application-table universe. The profile must enumerate that universe exactly once. Unknown, omitted, additional or unclassified tables deny; no wildcard, prefix, namespace-wide exemption or implicit default is permitted. The existing complete source manifest and authority raw-byte/invocation bindings must include the amended parser and exact authority object. No digest may be filled with a guessed value.

Every operation binding must match an existing finite `sqlScope.applicationEntrypoints` sourcePath/export/allowedOperationId/fixtureIdsReceiptSha256 tuple. Its verbs describe reviewed source effects; this does not create arbitrary SQL authority or claim that terminal differences alone prove which operation changed a row. The original query ledger, source scope and independent Root afterimage review remain required. Fixture setup has separate explicit source bindings and role; it cannot inherit a general business operation's permissions. The implementation plan must specify and review how that role is enforced before adding a setup path.

B0 exposes the deep-frozen, validated profile through existing `NativeFacts.grant.authority.sqlScope`; no caller supplies or mutates a disposition map. Adding an opaque-context bypass, broad new SQL API or author-issued acceptance is outside this amendment.

For `exact`, operations must be empty and terminal canonical row multisets must equal the accepted predecessor exactly, including counts and duplicate multiplicity. For `preserve-predecessor`, predecessor row multiplicity must remain present; bindings may contain only `insert`. For `review-mutations`, insert/update/delete dispositions are limited to explicitly reviewed source bindings and their finite fixture identities; retain the complete actual afterimage for Root review. This mode is not an automatic business-correctness acceptance.

The finite mutable map must be established from actual pinned B1 Pilot and B2 Identity enrollment source, including legitimate pilot grants/usage changes and Identity preferences/profile changes. This document does not guess the entire map or classify other domain tables. Missing source effects or an unresolved table classification remain HOLD.

## All 26 legacy financial tables remain exact

Bind the financial declaration set to the exact pinned bytes of `apps/web/drizzle/0010_billing.sql`, already in the canonical schema closure. Independent review must verify that its CREATE TABLE declaration set has exactly these 26 public tables, without omissions, duplicates or additional declarations. This list is not a `billing_*` pattern:

```text
billing_accounts
billing_adjustments
billing_allocations
billing_catalog_versions
billing_checkout_intents
billing_credit_lots
billing_feedback
billing_ledger
billing_media_quota_deletions
billing_media_quota_reservations
billing_occupancy
billing_operations
billing_provider_inbox
billing_provider_outbox
billing_provider_reconciliation_leases
billing_purchase_effects
billing_purchase_payments
billing_quotes
billing_referral_attributions
billing_referral_codes
billing_referral_commissions
billing_resource_allocations
billing_subscription_grant_schedules
billing_subscriptions
billing_usage_buckets
billing_workspace_links
```

Every listed table must have `mode: "exact"` and `operations: []`. Native application or fixture-setup bindings cannot override this rule. Exact equality forbids financial insertions as well as updates and deletions.

Nonempty synthetic financial data must already belong to a separately, independently Root-accepted predecessor before the native business grant. If a fixture currently inserts financial seed data during B1/B2, stop and obtain source-plan ratification for a separate bounded setup and predecessor acceptance boundary. Do not silently rebase at guard startup or after a setup callback. No separate setup execution authority, new grant purpose or permission to issue acceptance is created here. Preserve all targets and failed artifacts; no destructive cleanup is authorized.

## Startup and terminal evidence

Startup compares the entire live table universe and every complete row image exactly with the accepted predecessor, regardless of terminal disposition. The catalog remains exactly unchanged at startup and terminal. No terminal flexibility weakens predecessor acceptance.

Separate terminal capture from disposition evaluation. Attempt the complete accepted catalog and complete accepted table universe before making the terminal disposition decision; retain the full successful afterimage and all findings even when a financial difference or another violation produces HOLD. Do not throw on the first difference and lose the remaining image. Record attempted, captured and failed portions explicitly if capture itself fails; an incomplete image remains incomplete/HOLD.

An already latched HOLD does not suppress the bounded terminal evidence attempt. Use only an unforgeable evidence-only permit for the exact pinned read-only observer capture commands, under the same already latched cleanup deadline and Root cleanup expiry. It cannot reopen application/fixture work, extend a deadline, create another SQL session or dispatch mutation SQL. If no allowance remains, record the unavailable evidence honestly. Preserve the complete terminal artifact for independent Root review, including permitted mutable outcomes and policy violations. Restoration still requires all original work and transport acknowledgements; evidence collection is not a resource-finality claim.

## Exact original-driver savepoint controls

The source basis is the pinned postgres 3.4.9 `src/index.js` begin/scope/savepoint implementation and Drizzle 0.44.7 `postgres-js/session.js`. Source and dependency bytes must be reverified in the existing closure; include the exact postgres `src/types.js` bytes used for Identifier validation. This plan records inspected behavior, not a native execution result.

The driver starts the outer transaction with `sql.unsafe('begin ' + sanitizedOptions, [], { onexecute })`. With no options its exact SQL bytes are `begin `, including the trailing ASCII space. Do not normalize that grant hash to `begin`. Configured variants require their own exact source-reviewed command bytes; no broad BEGIN pattern is authorized.

Drizzle's nested transaction calls the original transaction client's `savepoint(callback)`. The driver increments one counter per original begin and generates `s0`, `s1`, and subsequent names across nested scopes in that transaction. It emits these original Query structures:

```text
create:   strings = ["savepoint ", ""],   args = [actualDriverIdentifier]
rollback: strings = ["rollback to ", ""], args = [actualDriverIdentifier]
Identifier.value = "\"sN\""
rendered exact SQL = savepoint "sN"
                     rollback to "sN"
```

The argument is the actual pinned driver Identifier instance, not a plain string, caller object or SQL parameter. Validate its actual constructor/module identity, exact escaped value and relationship to the privately registered original transaction/child scope. Preserve the original Query, args, options, handler and canceller; do not translate it into a replacement unsafe query or rewrite its template. A classifier may derive only the exact reviewed command bytes from this known original representation.

Successful nested scopes emit no RELEASE SAVEPOINT command. Failed nested scopes issue `rollback to "sN"`. Only the outer scope emits its original `commit` or `rollback`. Do not invent a RELEASE grant or permission for prepared transactions, named savepoints or arbitrary tagged control SQL.

B0's existing exact `sqlScope.commands` shape suffices for finite command entries. Proposed IDs are `transaction-savepoint:<ordinal>` and `transaction-rollback-to-savepoint:<ordinal>`, with the guard sourcePath and existing appropriate native allowedPhases. For each explicitly reviewed ordinal N, `sqlSha256` hashes the UTF-8 exact rendered bytes above. `parameterContractSha256` hashes the canonical, source-defined contract fixing the original template array, absence of bound SQL parameters, pinned Identifier identity/value, private original parent transaction and ordinal relationship, and permitted child-scope transition. The implementation must enumerate and review that exact contract object before hashing; a descriptive label is not a receipt.

Enumerate only the finite per-source/per-operation ordinals actually required by reviewed B1/B2 fixture source. The private transaction counter must agree with those permitted commands and scope transitions. Unknown counts, unexpected names, unregistered children and undeclared ordinals remain HOLD. This document chooses no numeric cap, regex permission, wildcard command or guessed command hash.

Wrap the original transaction `savepoint` method and register each authentic child Sql before its application callback. Keep the same physical backend and original child objects passed into Drizzle's authentic AppTx construction. Track the original savepoint promise, original callback promise, child query promises and original rollback-to acknowledgement separately. Before the driver may commit an outer scope or return a child scope, check its exact live case token and drain the required original child work. Late continuations cannot gain driver-finalization permission. Preserve actual errors, rollback outcomes and unresolved acknowledgements under the existing single cleanup allowance.

Independent review must settle the finite disposition map, source operation bindings, setup enforcement, command ordinals and exact parameter-contract encoding before either B0 or guard contract integration changes. Until then these unresolved paths deny and all existing exact source/target/grant requirements remain in force.
