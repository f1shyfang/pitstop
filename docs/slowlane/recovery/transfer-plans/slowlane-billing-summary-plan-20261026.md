# Billing summary: bounded repair proposal

Status: proposed plan for fresh independent Sol 6.1 medium review. NOT implementation GO. Root coordinates Billing/Identity contracts and implementation assignment.

## Provenance

- Canonical source: `385d07d4fdd50d714aa4347400fdffe77394f78a`.
- Inspected integration/report commit: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390` in `/tmp/slowlane-program-integration-20261025`.
- Runtime diagnostic harness: `a25f659`; actual Clerk TEST suite yielded four passing tests and one final aggregate unexpected-local-5xx/page-error failure.
- Both failing requests were summary HTTP 503 / `CONFIGURATION_UNAVAILABLE`, diagnostic category `owner_link_required`, phase `/brand/products`, `hadPrior200=false`. All other route/API/direct-selected-summary/supplier-fallback checks passed.
- This plan author performed read-only source inspection. No source, authentication, browser, database, migration, or environment mutation was performed. This scratch planning document is the only requested write.

Confirmed cause: the Brand products navigation requested a summary for an authorized, unlinked second workspace. The existing owner-account policy raised `CONFIGURATION_UNAVAILABLE` before the summary query. This is deterministic; no evidence implicates database concurrency.

## Contract assessment

No product or linking-policy change is required. Preserve these obligations:

- PRD §3 and `runtime-binding.md:7`: additional workspace links require explicit authority; do not attach an existing account automatically.
- `tech-spec.md:132`: summary must resolve current workspace membership and expose only the permitted projection.
- `tech-spec.md:134`: `CONFIGURATION_UNAVAILABLE` remains HTTP 503.
- PRD §§1/4: missing configuration is a supported unavailable state; unavailable capabilities never authorize execution.

The additive contract distinguishes a successfully read **unconfigured summary** from an operational configuration error. Document that distinction. Do not change the error-status mapping.

## Options and selected approach

1. Change shared `resolveWorkspace` to accept unlinked workspaces: reject. It is used by other reads and mutations.
2. Extract a discriminated union from the entire shared scope resolver: viable, but forces a larger strict-caller refactor.
3. Add a dedicated summary entry point and a narrowly typed internal error: **selected**, because it preserves existing strict-caller behavior with the smallest change.

Introduce a private `UnconfiguredBillingScopeError extends BillingError`. It retains `CONFIGURATION_UNAVAILABLE` and the existing messages, and is raised only at the two branches reached after finding **no active workspace link**:

- Workspace has no link and cannot bootstrap, including member access.
- Owner already has an account, so a second workspace requires explicit linking.

The dedicated summary entry point catches only this class, immediately around its own `resolveScope` call. Other callers continue to receive the existing 503. Missing account, stale ownership, inactive account, audit failure, and unknown exceptions remain errors. No message matching or broad catch.

## Exact implementation scope

Implementation worker owns only these files under `/tmp/slowlane-program-integration-20261025`, or its approved isolated implementation checkout:

- `apps/web/src/modules/billing/domain/contracts.ts`
  - Add an explicit `BillingSummaryReadResult` discriminated union.
  - Configured branch adds `availability: { state: "configured" }` to the current projection. “Configured” means a resolved funding relationship; it does not imply a paid subscription or allowed capabilities.
  - Unconfigured branch:
    ```ts
    {
      availability: {
        state: "unconfigured";
        reason: "workspace_billing_unconfigured";
      };
      scope: "workspace";
      plan: null;
      credits: null;
      capabilities: Array<{
        capability: BillingCapability;
        decision: "unavailable";
        reason: "workspace_billing_unconfigured";
      }>;
      asOf: string;
    }
    ```
  - Do not include account/link identifiers, account hold, financial values, or provider information. Use the same public reason for owner and member; do not reveal that an owner has an account elsewhere.

- `apps/web/src/modules/billing/application/queries.ts`
  - Type the configured query result against the configured union branch.
  - Add the configured availability discriminator.
  - Preserve every existing account-state, subscription, balance, capability, and privacy check.

- `apps/web/src/modules/billing/infrastructure/identity-runtime.ts`
  - Add the private typed error and use it only at the two no-active-link branches.
  - Add required `workspaceSummary(request, workspaceId): Promise<BillingSummaryReadResult>`.
  - Resolve `currentActor()`, enter `identityFence(..., "member", ...)`, derive `contextFromIdentity`, resolve funding, and generate the result in that **same locked transaction**.
  - Keep existing first-owner bootstrap: owner without any account can create its first account/link and receive the configured summary.
  - Return the unconfigured projection only for the narrowly typed no-link result.
  - Preserve `resolveWorkspace`, `summary(context)`, all other reads, commercial operations, service consumers, and effect composition.

- `apps/web/src/modules/billing/presentation/http.ts`
  - Add the required `workspaceSummary` binding.
  - After existing UUID validation, route `kind === "summary"` directly through this dedicated method.
  - Other kinds retain the existing `resolveWorkspace` path.
  - Preserve success envelope, correlation ID, private/no-store headers, and the entire failure mapper.
  - No optional legacy fallback: production summary must exercise the new seam.

- `apps/web/src/modules/billing/infrastructure/identity-runtime.test.ts`
  - Extend existing deterministic tests around the typed state and unchanged strict callers.

- New `apps/web/src/modules/billing/infrastructure/summary.postgres.integration.test.ts`
  - Native PostgreSQL regression tests described below.

- New `apps/web/src/modules/billing/presentation/http.test.ts`
  - Focused transport cases described below.

- `docs/slowlane/domains/billing/runtime-binding.md`
  - Record unconfigured summary behavior, dedicated atomic authorization, privacy, unchanged bootstrap/link policy, and unchanged strict errors.

- `docs/slowlane/domains/billing/tech-spec.md`
  - Add the summary availability union under §8; explicitly retain existing error mappings.

No migration, Identity implementation, provider adapter, frontend redesign, supplier fallback, or browser assertion relaxation is needed. Existing clients already render `plan:null`, `credits:null`, and unavailable capability decisions safely.

## Regression plan

Use an explicitly verified local test PostgreSQL database with canonical schema; never fall back to the normal environment database. Use independent connections for lock tests. The dedicated native suite should exercise the actual summary route module and default factory: **do not call `configureBillingHttp` or replace the runtime with a fake binding**. For agent-runnable integration tests, mock only the external Clerk session boundary; retain real `requireActor`, persisted users, `getDb`, workspace locking, audit, and Billing composition. Restore environment state and close connections after the isolated suite.

Required cases:

1. Owner’s first workspace, no Billing account:
   - Actual route returns configured HTTP 200.
   - Exactly one account/link and corresponding existing bootstrap audits.
   - Repeated/concurrent requests cannot create duplicates.

2. Same owner’s second unlinked workspace:
   - Actual route returns typed unconfigured HTTP 200, sequentially and concurrently.
   - Exactly the five known capabilities are unavailable.
   - Exact allowlist shape; no financial hold, identifiers, balances, provider information, or first-workspace values.
   - Account/link/audit counts remain unchanged; zero automatic linking.

3. Member of an unlinked workspace:
   - Unconfigured HTTP 200 with identical safe shape.
   - No account/link/bootstrap audit creation.

4. Configured owner/member:
   - Existing summary behavior remains intact, including member `credits:null`.
   - Genuine missing subscription/catalog stays unavailable through existing capability decisions.

5. Authorization under real row locks:
   - Block a pending summary at the workspace row; remove its membership before releasing that lock.
   - Pending request returns the existing forbidden response, never unconfigured success.
   - Repeat with current ownership/role change; the response must reflect the committed current role and never expose former-owner finances.
   - Linked workspace ownership transfer retains the existing reconciliation 503.

6. Real error preservation:
   - Active link with stale ownership: existing 503.
   - Inactive linked account: existing 503.
   - Unexpected execution failure: existing 500.
   - Transport tests cover reconciliation errors and unknown errors separately; assert original code/status and no success envelope.

7. Strict paths remain closed:
   - Second unlinked workspace still fails existing catalog/usage/ledger and authorized mutation scope checks as before.
   - Cover quote/reservation/checkout/feedback and an existing consumer authorization seam with valid prerequisite inputs.
   - Assert no operation, effect, payment, or provider activity is created.

Finally rerun the complete real Clerk TEST browser suite that produced `a25f659`. Require all five tests to pass, retain the aggregate unexpected-5xx/page-error check unchanged, and verify Brand products plus selected-workspace summary now receive the typed response. Repeat the previously passing workspace, isolation, member, and supplier-unavailable journeys.

Implementation requires the fresh independent Sol plan review requested by root before Luna starts. No source or environment writes were made during this planning pass.
