# Creative integration contracts

This note records the exact shared service surfaces used by Creative and the contracts that still need a concrete binding. It is a delivery checklist, not an implementation of Identity, Billing, object storage, or provider auth.

## Identity and application runtime

Creative uses the Identity checkpoint `MichaelF/slowlane-identity` at `e835c14e1433015b1683f87c53844107c62e0c2b` for:

- `@/lib/db`: `getDb`, `AppDb`, and `AppTx`.
- `@/lib/auth/actor`: `requireActor`.
- `@/lib/auth/workspace`: `withWorkspaceMutation(actor, workspaceId, role, callback)`.
- `@/lib/api/errors`: `IdentityError` and `notFound`.
- `@/lib/api/route`: `guardMutation`.
- `@/lib/jobs/service`: service capability and workspace-scoped runner transactions.
- `@/lib/client/api-fetch` and `@/components/providers/workspace-provider`: browser workspace API and selection.

Workspace reads use the shared member check and query within the same transaction. Writes use the shared workspace-lock-first transaction. The Creative SQL repository adapter translates parameter placeholders into Drizzle `sql` fragments and calls the supplied `AppTx.execute`; it does not open a second database client for user reads or writes.

The root app still needs to mount `WorkspaceProvider` from its app shell. The Creative frontend uses `useWorkspace` and `useWorkspaceApi`; it does not provide another authentication path.

The current Identity checkpoint contains a runner capability construction issue: `capabilityTag` is declared but not emitted as a runtime symbol value, while `requireServiceCapability` and `serviceCapabilityForCli` construct an object using that symbol. Identity needs to correct this shared implementation before the authenticated Creative worker can run. Creative does not patch or duplicate that auth code.

## Billing: generation credits

Creative currently defines `GenerationBillingPort` in `apps/web/src/modules/creative/application/generation-jobs.ts`. Its operations are:

| Creative operation | Required stable behavior |
| --- | --- |
| `quote` | Create a durable, expiring quote for workspace, actor, operation, canonical input hash/snapshot, capability version, and price. |
| `reserve` | Idempotently hold the quote’s cost before any provider submission; return reserved, denied, or unknown plus the reservation reference. |
| `lookup` | Resolve an operation by its idempotency key after a timeout without repeating a non-idempotent side effect. |
| `capture` | Settle only after verified output is durably stored; idempotent by operation key and evidence reference. |
| `release` | Release a reservation after definitive failure/cancellation; idempotent by operation key. |

The Billing checkpoint currently available to Creative exposes `createCreditLedger(db, authorization)` and `createEntitlementResolver(db, auth)`. Its ledger API accepts a `WorkspaceContext` and `reserve(context, { action, idempotencyKey, canonicalPayload, quoteId, cost: bigint })`, returning `{ operationId, state, units }`; `capture(operationId, { evidenceId, authority })` and `release(operationId, { evidenceId, authority })` require settlement evidence and authority. The published tree has no quote issuance or idempotency lookup method yet.

Before binding these APIs, Billing must publish the exact operation-state union, durable lookup by action/idempotency key, quote creation/expiry/price contract, evidence types, and an Identity-authorized service facade that can be called outside the workspace transaction while preserving current workspace ownership/membership versions. Creative must map its `billing_quote_id` to Billing’s quote identifier and its reservation operation ID to the durable reservation reference. It must not infer an authorization version, settlement authority, or result from an untyped string.

## Billing: media byte quota

The media upload service requires a byte quota interface with stable reserve, lookup, commit, and release semantics. Its current port is `MediaQuotaPort` in `application/media-service.ts`:

- `reserve({workspaceId, actorId, bytes, reservationKey})` returns a durable reservation ID.
- `lookup({workspaceId, reservationId?, reservationKey})` returns `held | committed | released | absent | unknown`.
- `commit(reservationId, actualBytes, idempotencyKey)` commits inspected actual bytes.
- `release(reservationId, idempotencyKey)` releases unused quota.

The Billing checkpoint has no byte-quota ledger or lookup API. Upload routes therefore remain unavailable until the real service is bound; the Creative adapter must not translate image bytes into generation credits.

## Private object storage and media probe

Media storage must provide private, immutable objects, bounded reads, immutable object versions, and short-lived authorized reads. Upload finalize uses `sealAndReadForVerification({workspaceId, objectKey, uploadToken, maxBytes}) -> {bytes, objectVersion}`. A ready row requires committed quota, verified metadata, immutable `storage_version`, and completed upload state. Browser responses never expose object keys or object versions.

The media implementation is being built against an S3-compatible private object store using the AWS SDK and presigned operations. Required environment values and exact fail-closed behavior are owned by the media adapter documentation. Configuration absence must return a provider-unavailable response. Generated output materialization must use the same private immutable storage boundary when exported by that adapter.

The media probe must inspect bounded bytes and verify file signature, actual MIME type, image dimensions, or video duration; client MIME and size declarations are hints only. Recovery scans durable upload phases and quota state. External storage and Billing calls must occur outside the workspace database transaction, with durable intent recorded before the call.

## Generation providers

The implemented Replicate adapter is configured from `REPLICATE_API_TOKEN` and explicit immutable model-version identifiers. Unsupported operations/models have no capability. Ambiguous create requests remain in reconciliation; they are never automatically resubmitted because Replicate does not expose a client-reference lookup/idempotency guarantee in this adapter. Output candidates are fetched only through the adapter’s bounded allowlisted artifact download and then verified/materialized into private storage.

The manual uncertainty gate remains disabled unless the documented administrative reconciliation procedure is available. Replicate training protocol support does not make persona training live: Creative does not enable persona training until an authorized staged workflow, verified artifact materialization, and quote/reserve/capture settlement are connected.

## API envelope and route scope

Workspace Creative routes are nested under `/api/workspaces/[workspaceId]/creative/...`. The path workspace ID is a selector only; Identity resolves and validates the actor’s membership inside the transaction. Success bodies use `{ data, meta: { requestId } }`. Error bodies use `{ error: { code, message, requestId, fields? } }`. Internal runner routes use the Identity service capability for `creative.jobs.run`, not a user session.
