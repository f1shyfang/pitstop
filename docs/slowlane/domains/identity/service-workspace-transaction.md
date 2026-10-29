# Service workspace transaction handoff

## Exact API and provenance

Implementation: `apps/web/src/lib/jobs/service.ts`, added as an additive API on top of the existing branded `ServiceCapability` and `ServiceWorkspaceContext` types. The helper takes an existing `AppTx`, a genuine capability, persisted job workspace and initiator IDs, and a `member | owner` requirement. It returns the existing context shape.

## Guarantees

- The runtime private-symbol brand, capability purpose, and current `INTERNAL_JOB_SCOPES` setting are checked before database work.
- The workspace row is locked before reading workspace ownership and membership.
- Workspace and membership are both re-read through the supplied transaction. Role is recomputed from the current owner ID, not copied from a job payload.
- A missing workspace or membership fails with `NOT_FOUND`; an unmet owner requirement fails with `FORBIDDEN`.
- The helper performs no transaction creation or commit. Any later caller mutation through the same `AppTx` rolls back with the outer transaction.
- The legacy wrapper still owns its transaction and delegates to the helper. The nonblocking wrapper keeps `SKIP LOCKED` and its `undefined` skip result.

## Caller obligations and limitations

The handler must select its expected `JobPurpose` and call `assertServiceCapability(capability, expectedPurpose)` at the boundary before invoking the helper. The helper accepts any valid enabled capability purpose because it does not infer the job's domain from generic persisted workspace/initiator fields. Job payload IDs must already be validated by the caller. The helper confirms membership for the supplied initiator but does not establish who enqueued the job or validate queue authenticity. Authorization remains valid only for the enclosing transaction; callers must not use the returned context after that transaction ends.

## Verification target

The focused native PostgreSQL case is in `apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts`. Run:

```sh
pnpm --filter @repo/web exec vitest run src/modules/identity/infrastructure/native-postgres.integration.test.ts -t 'reauthorizes a genuine service capability in the supplied transaction|returns the inserted audit UUID and preserves transaction validation and rollback'
pnpm --filter @repo/web exec vitest run src/lib/audit.test.ts
pnpm --filter @repo/web exec vitest run src/lib/jobs/service.test.ts
```

The suite is skipped unless `TEST_DATABASE_URL_UNPOOLED` identifies an isolated nonproduction database. The integration test covers a genuine request-issued capability, forged capability rejection, disabled scope rejection, membership denial, owner-role recomputation, owner gating, and outer-transaction rollback. The older reviewed source and prior verification do not cover this additive helper; its independent review and native execution remain pending.

## Audit receipt addition

`apps/web/src/lib/audit.ts` now exports `appendAuditReturningId(tx, event): Promise<string>`. It preserves the existing registered-action and metadata validation byte-for-byte, inserts on the supplied transaction, and returns the row's actual database UUID. The old `appendAudit` API remains source-compatible and discards that returned ID. It does not supply authorization context: callers must use their current authorized `AppTx` and current context to build the event. Focused native coverage checks the returned ID against the inserted row, confirms rollback removes a row whose ID was returned inside the transaction, and rejects unregistered actions through both APIs. This additive change has not yet been independently reviewed or executed in native PostgreSQL.
