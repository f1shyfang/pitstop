# Identity foundation and Dataset workspace bridge

Date: 2026-10-29, Australia/Sydney.

This is the next dependency in the [social-post implementation plan](https://github.com/f1shyfang/fastlane-proj/issues/16#issuecomment-6495415619),
stacked on the policy/SDK work in PR #28. It integrates the existing Identity
owner implementation; it does not introduce another authentication provider,
workspace authority or background-job framework.

## Source and changes

The bounded source is `MichaelF/slowlane-identity` at
`c302c961427fec38ff9d6ec7c6bf8ffb72294ab7`. Imported paths are the backend
`modules/identity/{application,domain,infrastructure}`, shared API/auth/audit/DB/job
contracts, Identity API routes, their tests, and the corresponding user-schema
and optional environment additions. No other domain branch was merged and the
Identity client/settings UI was not copied or declared integrated.

The runtime now supplies:
- Clerk-subject-only actor mapping and provisioning. Legacy email rows remain
  unlinked; knowing an email never grants an account or workspace.
- Canonical workspace/membership/owner checks, persistent preferences,
  workspace and invitation lifecycle APIs, safe errors/audit and genuine scoped
  service capabilities.
- The actual shared Drizzle `AppTx`, plus `queryInTransaction` for owned SQL.
  It opens no connection or nested transaction, preserves arrays as one
  parameter, encodes Dates as ISO, and leaves quoted/commented placeholders
  alone. Native tests exercise the real postgres.js/Drizzle path.
- Owner-provisioned one-to-one active Identity/Dataset workspace bindings,
  enabled/version CAS, approving user and atomic content-free audit receipts.
  Grant/rebind requires Identity owner and destination Dataset administrator.
  An owner may disable an existing binding after losing Dataset authority;
  granting it again still requires both domains' current authorization.
- Read/dispatch consumers resolve the bridge in their supplied AppTx and must
  hold it for the protected work. Current Identity membership, stored
  actor-to-Clerk mapping, Dataset membership/enabled state, workspace enabled
  state and binding version are checked. Names/Clerk organizations do not link
  workspaces automatically.

The binding endpoints are
`GET/PUT /api/identity/workspaces/:workspaceId/dataset-binding`. PUT accepts only
`datasetWorkspaceId`, `expectedVersion` and `enabled`. Identity guards enforce
same-origin JSON mutations; permission fields and caller actor IDs are not
accepted. Capability reads now require a canonical workspace UUID and verify
this actual binding, while reporting the remaining Brand/Creative/Billing
integrations unavailable. An API key cannot enable generation.

### Compatibility

`POST /api/users` is retired using the Identity owner's authenticated 410
response. Clients must use `POST /api/identity/bootstrap` with `{}` to provision
the signed-in Clerk subject. This prevents the legacy public email-creation
endpoint from becoming a second actor-provisioning path. Existing rows/IDs are
preserved; email becomes nullable/nonunique and `clerk_user_id` is unique.

Configure `APP_ORIGIN` to the actual application origin for Identity mutations.
Invitation signing/delivery and internal job credentials are optional and remain
unavailable unless explicitly configured. No invitation, live Clerk verification,
paid model request or publishing action was performed during these checks.

### Invitation delivery operations

The existing service entrypoints are `POST /api/internal/jobs/identity-invitations/run`
and `pnpm --filter @repo/web identity:deliver-invitations -- --once` (CLI
arguments may be passed according to the existing command's help). The POST
requires the exact `identity.jobs.run` bearer capability, JSON, and a strict
body of at most 1 KiB. Existing defaults remain disabled: configure the trusted
internal runner token/scope, invitation signing key, `INVITATION_DELIVERY=clerk`,
and `CLERK_WORKSPACE_INVITES_VERIFIED=true` only after separately authorized
controlled proof. Delivery acceptance records provider acceptance; it does not
prove inbox arrival or grant workspace membership.

The runner recovers expired `started` leases to `unknown` before considering
queued work. An `unknown` result can mean a send may have succeeded; do not retry
it automatically. Preserve attempts, invitations, and audit evidence during an
incident. Disable the affected runner/configuration, inspect the durable attempt
and provider evidence, and use only the existing owner-confirmed resend flow
with its duplicate-risk warning. Recovery does not purge or reset rows.

Local telemetry emits content-free, allowlisted structured events after the
corresponding database commit. Queue/oldest-age, expired-started, and unknown
values are service-only aggregate snapshots; gauges count attempts, not unique
invitations or sends. Sink failure and process death between commit and emission
can lose an event. Persisted attempts and audit records remain authoritative.
There is no external telemetry backend or alert configured by this change.

**Scheduler: UNCONFIGURED/UNVERIFIED. Live delivery: UNVERIFIED.** No schedule
was created. A future operator must separately authorize and configure an
existing authenticated POST or once-only CLI invocation on the actual host,
then prove authentication, queue persistence while unavailable, restart
recovery to unknown without resend, and safe event collection. Do not point an
unauthenticated GET-only scheduler at the bearer-protected POST or create an
authentication bypass. Record observed queue-age/unknown samples and interval
before proposing alert thresholds. Controlled provider proof must use owned
synthetic staging/development recipients and verify existing/new verified-email
and redirect behavior; no normal test sends email.

## Additive migrations and locking

Published migrations/snapshots 0000–0002 remain byte-for-byte unchanged.

| Migration                      | Purpose                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `0003_identity_foundation`     | Existing owner schema after Dataset's 0002; user-subject columns, Identity persistence and constraints |
| `0004_identity_dataset_bridge` | Explicit workspace binding with positive version and partial unique active Dataset target              |

Metadata was generated from the combined users/Identity/Dataset schema. The
owner's representable manual checks and tenant preference FK are now expressed
in Drizzle. The deferred owner-membership FK remains explicit SQL because
Drizzle 0.44 cannot express its deferrability; tests verify both flags and reject
an owner without membership. Future migrations must preserve it.

Bridge commands lock the Identity workspace first, then sorted old/new Dataset
workspaces. Competing grants share the Dataset row lock before checking the
active target; the partial unique index is the final invariant. Ordinary bridge
reads hold the same Identity and Dataset workspace fences. Existing Dataset
membership mutations lock their Dataset workspace, so revocation cannot bypass
these fences. No network work happens inside these transactions.

This establishes the Identity/Dataset portion of the lock protocol, not the
future Brand guard or Billing account ordering. Full cross-owner rollback and
generation integration remain P5+ gates.

No migration was applied remotely. An operator must validate/apply the additive
chain in the target environment through the repository's normal migration flow;
committing these files is not a deployment.

## Verification

The original Identity fixture tests run against the renumbered migration. A new
PGlite/pgvector upgrade test runs **all five migrations in order**, preserves a
pre-existing user and Dataset membership, verifies no automatic bridge, and
checks the deferred owner invariant. This is supplemental full-chain evidence.

Native PostgreSQL 18.4 was started in the executor, bound to loopback with a
disposable data directory outside the repository. No remote database or network
policy was changed. Run with an explicit isolated URL:

```sh
TEST_DATABASE_URL_UNPOOLED=postgresql://social_test@127.0.0.1:55432/postgres \
  pnpm --filter @repo/web exec vitest run \
  src/modules/identity/infrastructure/native-postgres.integration.test.ts \
  src/modules/identity/infrastructure/dataset-bindings.postgres.test.ts
```

Fifteen native tests pass: nine existing Identity cases and six new bridge
cases. They cover authentic shared transactions, rollback, role/foreign-subject
denial, revocation, stale version/audit atomicity, and competing bindings on
independent connections held behind an explicit lock barrier. Array, Date and
JSON serialization are checked through the actual supplied AppTx adapter.

Repository verification also passes: 114 deterministic/supplemental tests,
typecheck and production build. The default test command explicitly skips the
15 native cases without a supplied URL; they were run separately as above.
Lint passes with 96 warnings: the previous 85 plus 11 inherited from the Identity
source. No lint errors remain.

The native bridge tier uses the **actual workspace/membership table and FK
statements** from Dataset's migration, together with both new migrations.
It does not claim native pgvector/full-journal evidence; the complete vector
migration chain is exercised by the PGlite supplement. Native tests are skipped
when their explicit test URL is absent, and skipped tests are never counted as
passes. A signed-in browser journey and live Clerk delivery remain unverified.

## Remaining social-post dependencies

F1/P1 now have implemented backend contracts and native local evidence on this
branch. This does not close the complete Identity acceptance issue #2, whose UI,
independent review and live-environment gates remain open. Formal rollout and
the other foundation owners are not inferred from these tests.

Next is F2/P2: integrate Brand's actual persistence/context service and add
fact attestations, purposes and mandatory-rule guards against this AppTx.
Creative text persistence/runner, approved Billing social-action catalog,
source cleanup consumers, Studio and real-model evaluation remain pending.
The social generator stays disabled until those dependencies are integrated.
