# Advertising integration requests

This file records shared-owner changes required for complete production integration. Advertising does not shadow or fork the Identity implementation.

## Shared audit registration

Advertising now registers the following bounded action names at server module initialization and calls Identity's `appendAudit` in the same supplied transaction for the reachable draft mutations. The latest Identity registration API is in source commit `2fe6c95`; it must be included by root when integrating this branch. Remaining action registrations are reserved for the pending durable review/operation/connection endpoints.

- `advertising.campaign.created`
- `advertising.campaign.updated`
- `advertising.adset.created`
- `advertising.ad.created`
- `advertising.review.created`
- `advertising.operation.enqueued`
- `advertising.activation.reviewed`
- `advertising.activation.confirmed`
- `advertising.connection.updated`
- `advertising.account.selected`

Campaign and child draft mutations now use the shared audit stream; Advertising's local append-only table remains reserved for provider-operation evidence. It does not substitute for shared user-action audit.

## Request body limit

The approved Advertising specification allows 256 KiB. Identity's shared `readJson` currently enforces 16 KiB. Routes intentionally use the stricter shared 16 KiB limit. This safely narrows current drafts but limits targeting/placement payloads; a future shared validation change may raise the limit only if it preserves the global request-size policy.

## Settings integration transport

The permitted Settings change is exactly the import and the `Integrations` `ad-account` branch replacement in `settings-entry.patch`. The GitHub connector's automatic review rejected uploading the complete `settings.tsx` blob because it also contains unrelated UI and a personal email. No retry with the complete file was made. Root can apply the two-hunk patch to its owned settings integration; until then the Advertising component/API are implemented but the UI entry remains unintegrated on the remote branch.
# Advertising integration contract requests

The Advertising domain deliberately does not persist provider plaintext credentials, call shared identity internals directly, or guess at cross-domain exports. The following typed boundaries are needed to bind OAuth, review, and worker effects safely. Parent has assigned the concrete server-only vault to Publishing and Creative already has a ready-asset/version lookup in progress; bind to their published exports when available.

## Provider credential vault

Required capabilities for a Meta user token:

```ts
interface AdvertisingCredentialVault {
  store(input: {
    workspaceId: WorkspaceId;
    actorUserId: UserId;
    provider: "meta";
    credentialKind: "user_access_token";
    plaintext: string;
    expiresAt?: Date;
  }): Promise<{ secretRef: string }>;

  read(input: {
    workspaceId: WorkspaceId;
    secretRef: string;
    provider: "meta";
    credentialKind: "user_access_token";
    purpose: "advertising.oauth.verify" | "advertising.jobs.run";
  }): Promise<{ plaintext: string; expiresAt?: Date } | null>;

  revoke(input: {
    workspaceId: WorkspaceId;
    secretRef: string;
    provider: "meta";
    credentialKind: "user_access_token";
  }): Promise<void>;
}
```

The concrete service must enforce caller service capability/actor scope, keep values server-only, return opaque references, and support revocation. Advertising stores only `secretRef`; refresh/rotation must bump connection revision and invalidate outstanding review evidence. Account discovery and the token read that verifies ownership must be authorized for the same workspace connection. No domain-owned vault or fallback plaintext column is acceptable.

## Creative approval lookup

Required same-transaction lookup, under workspace lock before campaign lock:

```ts
resolveReadyCreative(tx: AppTx, input: {
  workspaceId: WorkspaceId;
  actorUserId: UserId;
  creativeId: CreativeId;
  expectedVersion: string;
}): Promise<{
  id: CreativeId;
  version: string;
  approvalState: "ready";
  imageAssetRef: string;
  pageId: string;
  message: string;
  destinationUrl: string;
}>;
```

It must validate tenant ownership, ready approval, and exact version in the same `AppTx` used to create/review the ad. Provider image upload additionally needs an authorized server-only asset read capability; a client-supplied image hash is not a substitute for a creative asset binding. Until this resolver and asset capability are published, non-null creative references and paid dispatch remain fail-closed.

## Shared service job

Advertising worker authorization must use the shared `advertising.jobs.run` capability and the shared service-workspace mutation helper with the initiating owner user ID, acquiring the workspace lock first. The domain must not create a second service token, membership lookup, database client, or auth model. The worker's owned adapter wraps each short repository transaction separately and keeps provider I/O outside transactions.

## Performance connection lookup export

Advertising exports `createPerformanceConnectionLookup` from `apps/web/src/modules/advertising/application/performance-lookup.ts`. The resolver accepts the caller's exact `AppTx`, the verified `ServiceWorkspaceContext` created by Identity's `withServiceWorkspaceMutation`, and `{ workspaceId, sourceId, initiatorUserId }`. It requires `service.purpose === "performance.jobs.run"`, matches workspace and initiator bindings, and resolves `sourceId` only as a connected Advertising ad-account row in that same workspace with a connected Meta parent connection. It returns no result for missing, revoked, expired, or unsupported account grants. It supplies the provider account identifier, `v26.0`, account reporting timezone, connection revision, token expiry, and a short-lived access token from the injected server-only secret port.

The current Performance contract request on `MichaelF/slowlane-performance` predates the root's latest result shape. The export includes both aliases (`reportingTimeZone`/`timeZone`, `connectionVersion`, `tokenExpiresAt`) to remain compatible while keeping the root-approved primary fields (`sourceId`, `provider`, `externalAccountId`, `accessToken`, `apiVersion`, `reportingTimeZone`). Its `AdvertisingMetricSecretPort` still must be bound to Publishing's real vault export; no token fallback, environment token, or plaintext DB field is provided. `sourceId` means the stable workspace Advertising account UUID. Advertising currently has no independent placements table, so callers must not claim placement-level authority from this account lookup.

## Shared audit actions

The domain registers the exact reviewed `advertising.*` action definitions through Identity's `registerAuditActions` and appends audit rows in the caller's existing transaction. No direct insert into the Identity audit table is allowed. OAuth token material, raw callback values, idempotency keys, and unreviewed provider error payloads are excluded from audit metadata.
