# Creative integration contracts

This note records the exact shared service surfaces used by Creative and the contracts that still need a concrete binding. It is a delivery checklist, not an implementation of Identity, Billing, object storage, or provider auth.

## Identity and application runtime

Creative uses the Identity checkpoint `MichaelF/slowlane-identity` at `c5ebf852a48513bf55a01fa99ac0bacd9d36b148` for:
- `@/lib/db`: `getDb`, `AppDb`, and `AppTx`.
- `@/lib/auth/actor`: `requireActor`.
- `@/lib/auth/workspace`: `withWorkspaceMutation(actor, workspaceId, role, callback)`.
- `@/lib/api/errors`: `IdentityError` and `notFound`.
- `@/lib/api/route`: `guardMutation`.
- `@/lib/jobs/service`: service capability and workspace-scoped runner transactions.
- `@/lib/audit`: `registerAuditActions` and `appendAudit` on the same `AppTx` as the workspace mutation.
- `@/lib/client/api-fetch` and `@/components/providers/workspace-provider`: browser workspace API and selection.

Workspace reads use the shared member check and query within the same transaction. Writes use the shared workspace-lock-first transaction. The Creative SQL repository adapter translates parameter placeholders into Drizzle `sql` fragments and calls the supplied `AppTx.execute`; it does not open a second database client for user reads or writes.

Uploads use a small JSON session request and direct presigned multipart part URLs to avoid the application host's request body limit. The application never accepts the full file body and never gives the browser permission to complete or abort a multipart upload. Parts are bounded to the configured count and size; finalize compares ordered submitted ETags with server-side `ListParts`, verifies aggregate actual size and checksum, records completion intent before server-side `CompleteMultipartUpload`, then verifies the immutable object version. Session key and multipart state are durable before external calls. Cleanup confirms both multipart absence and completed-object absence before releasing quota, including after uncertain multipart creation.

The root app still needs to mount `WorkspaceProvider` from its app shell. The Creative frontend uses `useWorkspace` and `useWorkspaceApi`; it does not provide another authentication path.

Identity's `requireServiceCapability`, `assertServiceCapability`, and workspace runner transaction are used with the exact `creative.jobs.run` purpose. Normal worker writes use `withServiceWorkspaceMutation`; already-started reserve/provider/capture/release/cleanup effects use a domain-owned, action-typed helper that verifies the persisted job, workspace, initiator, exact operation key, live lease, reservation/provider binding, and state while locking workspace → job → outbox. It cannot create a job, start a reserve, or submit a queued provider request for a removed initiator. In that case reserve reconciliation is lookup-only; a confirmed held reservation may be settled, and an absent reserve is terminal without retry. Multipart uploads use bounded JSON session/finalize requests and direct presigned S3 part URLs, so the full file does not pass through an application binary route.

## Billing: generation credits

Creative currently defines `GenerationBillingPort` in `apps/web/src/modules/creative/application/generation-jobs.ts`. Its operations are:

| Creative operation | Required stable behavior                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `quote`            | Create a durable, expiring quote for workspace, actor, operation, canonical input hash/snapshot, capability version, and price.        |
| `reserve`          | Idempotently hold the quote’s cost before any provider submission; return reserved, denied, or unknown plus the reservation reference. |
| `lookup`           | Resolve an operation by its idempotency key after a timeout without repeating a non-idempotent side effect.                            |
| `capture`          | Settle only after verified output is durably stored; idempotent by operation key and evidence reference.                               |
| `release`          | Release a reservation after definitive failure/cancellation; idempotent by operation key.                                              |

The Billing checkpoint currently available to Creative exposes `createCreditLedger(db, authorization)` and `createEntitlementResolver(db, auth)`. Its ledger API accepts a `WorkspaceContext` and `reserve(context, { action, idempotencyKey, canonicalPayload, quoteId, cost: bigint })`, returning `{ operationId, state, units }`; `capture(operationId, { evidenceId, authority })` and `release(operationId, { evidenceId, authority })` require settlement evidence and authority. The published tree has no quote issuance or idempotency lookup method yet.

Before binding these APIs, Billing must publish the exact operation-state union, durable lookup by action/idempotency key, quote creation/expiry/price contract, evidence types, and an Identity-authorized service facade that can be called outside the workspace transaction while preserving current workspace ownership/membership versions. Creative must map its `billing_quote_id` to Billing’s quote identifier and its reservation operation ID to the durable reservation reference. It must not infer an authorization version, settlement authority, or result from an untyped string.

## Billing: media byte quota

The media upload and generated-output services require a byte quota interface with stable reserve, lookup, commit, and release semantics. Its current port is `MediaQuotaPort` in `application/media-service.ts`:
- `reserve({workspaceId, actorId, bytes, reservationKey})` returns a durable reservation ID.
- `lookup({workspaceId, reservationId?, reservationKey})` returns `{state: held | committed | released | absent | unknown, reservationId?}`.
- `commit(reservationId, actualBytes)` commits inspected actual bytes.
- `release(reservationId)` releases quota only after the exact private object is confirmed deleted when cleaning up.

Creative uses a stable per-output quota key and looks up by key even if the reserve response was lost before its ID could be persisted. Generated outputs get a deterministic asset ID and immutable object key. `creative_media` becomes ready only in the same AppTx that confirms the generation-credit capture; an output cannot appear in Library or be associated with Brand while capture is pending. Invalid outputs transition to failed and receive cleanup outbox items. Cleanup confirms exact object/version deletion before releasing byte quota.

The Billing checkpoint has no byte-quota ledger or lookup API. Upload and generated-output routes therefore remain unavailable until the real service is bound; the Creative adapter must not translate image bytes into generation credits.

## Private object storage and media probe

Media storage must provide private, immutable objects, bounded reads, immutable object versions, and short-lived authorized reads. Upload finalize uses `sealAndReadForVerification({workspaceId, objectKey, uploadToken, maxBytes}) -> {bytes, objectVersion}`. A ready row requires committed quota, verified metadata, immutable `storage_version`, and completed upload state. Browser responses never expose object keys or object versions.

The media implementation uses the AWS SDK and S3-compatible private object storage. It requires `CREATIVE_MEDIA_S3_BUCKET`, `AWS_REGION` (or `AWS_DEFAULT_REGION`), and a 32-byte-or-longer `CREATIVE_MEDIA_SESSION_SECRET`; `CREATIVE_MEDIA_S3_ENDPOINT` and paired AWS access key settings are optional for S3-compatible services. Configuration absence returns provider-unavailable for external operations. Generated output materialization uses the same private immutable storage boundary. Media recovery stores a dedicated lease token, expiry, and monotonic fence on each upload row; its separate media-owned helper authorizes only named terminal actions for exact persisted upload/quota/session/object intents.

The media probe must inspect bounded bytes and verify file signature, actual MIME type, image dimensions, or video duration; client MIME and size declarations are hints only. Recovery scans durable upload phases and quota state. External storage and Billing calls must occur outside the workspace database transaction, with durable intent recorded before the call.

## Transaction-bound ready-asset associations

Creative exports the production readiness engine at `apps/web/src/modules/creative/infrastructure/creative-asset.ts` as `createCreativeAssetPort(): CreativeAssetPort`. It receives Identity's actual `AppTx` on every operation and does not call `getDb()` or open another connection.

`withReadyAssets(tx, requests, persist)` accepts `CreativeAssetRequest[]` (`workspaceId`, `assetId`, caller-validated `usage`, optional string `expectedVersion`, and a bounded `CreativeAssetConstraint`). It selects rows in deterministic `(workspace_id, id)` order using `FOR UPDATE`, validates exact current version, `status='ready'`, completed upload, committed quota, checksum, immutable storage version, and the supplied measured-MIME/size/duration/dimension/context constraints. It calls `persist(CreativeReadyAsset[])` in request order and awaits it before returning, so the asset locks remain held through the caller's transaction commit. Each internal manifest includes workspace/asset/version/status/usage/context, measured MIME/bytes/duration/dimensions, checksum, and immutable object key/version. It contains no signed or public URL and must remain server-side.

The generic constraint layer only accepts Creative's published media MIME allowlist. It caps image/audio at 10 MiB, general video at 50 MiB/10 minutes, and demo video at 100 MiB/30 seconds only with `requiredContext: 'demo_video'`. Advertising and other consumers must derive constraints from their validated request/policy; they must not add unsupported formats or relax these bounds.

The same port exposes `inspect(tx, workspaceId, [{assetId, version}])`, which reports `ready | pending | failed | revoked | foreign | stale` while suppressing measured metadata for unavailable/noncurrent assets, and `privatePreview(tx, workspaceId, assetId, version)`, which checks the exact current ready version under `FOR SHARE` and returns only a same-origin, workspace-authorized `/preview?version=...` path. That endpoint responds with a 302 redirect to a short-lived private storage URL after the database callback, outside the asset lock transaction; it must recheck the exact version and return `Cache-Control: no-store` and `Vary: Cookie`. Revocation/archive must update the same `creative_media` row and use a conflicting lock.

Brand's usage-specific adapter is `apps/web/src/modules/creative/infrastructure/brand-media.ts`, exported as `createBrandReadyAssociationPort(): BrandReadyAssociationPort`. It delegates row locking and readiness to the generic engine; Brand's static constraints are image JPEG/PNG/WebP ≤10 MiB with decoded dimension/pixel bounds, general video MP4/MOV ≤50 MiB/600 seconds, demo MP4/MOV in `demo_video` context ≤100 MiB/30 seconds, and pronunciation audio MPEG/MP4/WAV/Ogg/WebM in `pronunciation_audio` context ≤10 MiB/60 seconds. Collection defaults currently exist only as code policy: logo and pronunciation are limited to 1, other usages to 50. These are technical limits, not billing prices or entitlements, and need review when Billing supplies an authoritative collection policy.

The browser exports `CreativeReadyAssetRef`, `CreativeUploadState`, `toCreativeReadyAssetRef`, and `uploadCreativeMediaWithState` from `apps/web/src/modules/creative/client/workspace-client.tsx`. A ready ref is only `{assetId, version, status:'ready'}` after successful server finalization; the state helper reports uploading progress, processing, failed with a bounded code, or ready. Browser code receives no object key/version or storage credentials. Creative's probe validates decoded content; there is currently no antivirus scanning adapter, so this contract does not claim malware scanning.

`creative-asset.test.ts` checks deterministic SQL, request-order manifests, measured-policy enforcement, and private nonrevealing states. `creative-asset.postgres.integration.test.ts` adds a native PostgreSQL lock-concurrency check: it is enabled only with `TEST_DATABASE_URL`/`TEST_DATABASE_URL_UNPOOLED` pointing to a dedicated test database, and verifies an archive/revocation update waits until the association callback returns and its transaction commits.

## Generation providers

The implemented Replicate adapter is configured from `REPLICATE_API_TOKEN`, `CREATIVE_REPLICATE_IMAGE_VERSION` and/or `CREATIVE_REPLICATE_VIDEO_VERSION`, plus optional comma-separated `CREATIVE_REPLICATE_IMAGE_OPTION_KEYS` and `CREATIVE_REPLICATE_VIDEO_OPTION_KEYS`. Versions must be immutable hashes. Unsupported operations/models have no capability. Ambiguous create requests remain in reconciliation; they are never automatically resubmitted because Replicate does not expose a client-reference lookup/idempotency guarantee in this adapter. Output candidates are fetched only through the adapter’s bounded allowlisted artifact download and then verified/materialized into private storage.

The manual uncertainty gate remains disabled unless the documented administrative reconciliation procedure is available. The Replicate training transport is separate from prediction transport. Creative now has a deterministic single-image ZIP builder and persona training job binding fields, but live training must remain unavailable until the provider model policy explicitly confirms `minImages <= 1`, the exact reviewed persona/base snapshot is authorized and revalidated, and Billing supplies quote/lookup/byte quota/evidence APIs. A training artifact is not ready when the provider returns success: the workflow must verify and durably store the returned artifact, confirm generation-credit capture, and only then mark that same persona/base snapshot ready. These gates are distinct from live credentials/configuration.

## API envelope and route scope

Workspace Creative routes are nested under `/api/workspaces/[workspaceId]/creative/...`. The path workspace ID is a selector only; Identity resolves and validates the actor’s membership inside the transaction. Success bodies use `{ data, meta: { requestId } }`. Error bodies use `{ error: { code, message, requestId, fields? } }`. Internal runner routes use the Identity service capability for `creative.jobs.run`, not a user session. The bounded scheduler CLI is `pnpm --filter @repo/web creative:runner -- --batches 1..20 --limit 1..20`; configure `CREATIVE_RUNNER_URL`, `INTERNAL_JOB_TOKEN`, and the server's `INTERNAL_JOB_SCOPES=creative.jobs.run`. Direct Node invocations of server-side modules must use `node --conditions=react-server` so the `server-only` boundary resolves to its server condition.
