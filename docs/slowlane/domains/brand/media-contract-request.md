# Creative ↔ Brand media contract request

Status: integration request for Creative. Brand associations are implemented behind these explicit ports, but media stays unavailable until Creative provides and verifies the production adapters. This document does not claim that an upload provider, private preview or revocation adapter is configured.

## Ownership

Creative owns upload bytes, object storage, probing and validation, generated previews, processing state, asset versioning, revocation, deletion and the upload UI/API. Brand stores only a workspace-scoped association to a Creative asset and its authoritative version. Brand detach removes the association and never deletes bytes. The shared `MediaUpload` component remains Creative-owned; Brand consumes Creative's exported upload and ready-asset interfaces.

Identity remains the authorization owner. Every server operation receives the `AppTx` and authorized workspace created by Identity's callback. Creative must not open a nested connection, manufacture an actor, infer membership, or use a global workspace context.

## Required server adapter

Brand expects a server-only implementation matching this interface (or a type-compatible adapter exported by Creative):

```ts
type BrandUsage =
  | "logo"
  | "product_image"
  | "general_photo"
  | "general_footage"
  | "past_ad"
  | "demo"
  | "pronunciation";

type BrandReadyAsset = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready";
  usage: BrandUsage;
  mimeType: string;
  measuredBytes: number;
  durationSeconds: number | null;
};

type BrandAssetInspection = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready" | "pending" | "failed" | "revoked" | "foreign";
  mimeType: string | null;
  measuredBytes: number | null;
  durationSeconds: number | null;
};

interface BrandReadyAssociationPort {
  associationLimit(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    usage: BrandUsage,
    productId: string | null,
  ): Promise<number>;

  withReadyAssociation<T>(
    transaction: AppTx,
    assets: Array<{
      workspaceId: WorkspaceId;
      assetId: string;
      usage: BrandUsage;
      expectedVersion?: string;
    }>,
    persist: (ready: BrandReadyAsset[]) => Promise<T>,
  ): Promise<T>;

  inspect(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    assets: Array<{ assetId: string; version: string }>,
  ): Promise<BrandAssetInspection[]>;

  privatePreview(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    assetId: string,
    version: string,
  ): Promise<string | null>;
}
```

`AppTx` and `WorkspaceId` above refer to Identity's actual server exports. The snippet documents the shape, not substitute local types or a second authentication contract.

### Lock and revocation semantics

`withReadyAssociation` must, using the exact supplied transaction:

1. Resolve each asset in the authorized workspace and validate current readiness, version and usage policy from Creative's authoritative metadata.
2. Lock all asset rows in deterministic `(workspaceId, assetId)` order. A missing or foreign asset returns the same non-disclosing result.
3. Invoke `persist` with exactly one ready descriptor per requested asset, in request order, retaining the locks until the callback returns and the caller's transaction commits.
4. Require revocation or replacement to take a conflicting lock on the same asset row. A readiness check followed by an unlocked write does not satisfy this contract.

The ready descriptor's `version`, MIME, byte count and duration come from Creative's completed probe. Ignore any client claim of readiness or metadata. An optional `expectedVersion` is a compare-and-set precondition; it does not replace the returned authoritative version.

The callback already runs after Identity's workspace lock and Brand's profile lock. Creative should follow that order and must not acquire a profile lock before an asset lock in a way that can deadlock against this callback.

`inspect` and `privatePreview` must scope by the supplied workspace and exact version. `inspect` distinguishes pending, failed and unavailable/revoked associations without disclosing a foreign asset. `privatePreview` returns only an expiring/private preview for the currently usable version and returns `null` when access is unavailable. Do not persist the preview URL in Brand tables.

### Collection limits

`associationLimit` is the configured total for the particular `(workspace, usage, product)` collection, sourced from Creative's validated policy and any applicable entitlement. Brand fails closed if no policy is configured. Return an integer from 1 through 50: Brand's complete-order command is bounded to 50 IDs, so a larger collection would not be orderable through the agreed request contract. Attach, reclassification and reorder enforce this returned limit while the Brand profile is locked. The request limit of 50 assets is separately enforced on each bulk attach.

## Upload and ready-reference contract

Creative should export a client upload helper/component and a ready reference usable by Brand submissions:

```ts
type CreativeReadyAssetRef = {
  assetId: string;
  version: string;
  status: "ready";
};

type CreativeUploadState =
  | { status: "uploading"; progress: number }
  | { status: "processing" }
  | { status: "failed"; code: string }
  | { status: "ready"; asset: CreativeReadyAssetRef };
```

The exported upload contract must:

- Keep workspace selection explicit and clear prior workspace uploads/previews on a switch.
- Return a `CreativeReadyAssetRef` only after the server finishes upload, scanning/probing and ready-state commit. File selection, local object URLs and pending uploads cannot be attached as ready media.
- Retain pending/failed state so Brand can keep a product draft and require retry or removal before reporting a combined save as complete.
- Expose a same-workspace private preview and a safe remove/detach action owned by Creative for its upload UI. Brand's own association removal calls Brand's detach endpoint and does not delete the asset.
- Never return bytes, data URLs or public storage URLs to Brand for persistence.

Brand accepts only `{assetId, expectedAssetVersion?}` from a client attach request. The saved association uses the version returned by `withReadyAssociation`, never a client-supplied version.

## Media policies to implement and report

| Usage | Required Creative validation |
|---|---|
| `pronunciation` | Audio only; max 10 MiB and max 60 seconds, measured after decode/probe. Creative must publish the exact supported audio format allowlist and reject malformed or unsupported files before ready state. Private playback/preview only. |
| `demo` | MP4 or MOV only; max 100 MiB and max 30 seconds, measured from completed upload/probe. |
| `logo`, `product_image`, `general_photo` | Creative owns and must publish the final image allowlist, size/dimension/pixel limits, scanning and preview policy before enabling these associations. |
| `general_footage`, `past_ad` | Creative owns and must publish the final video allowlist, size/duration/probe and preview policy before enabling these associations. |

Usage validation must occur in `withReadyAssociation` as well as upload processing. A ready asset that is not allowed for the requested usage is rejected. Brand's manual classification command uses the same policy and cannot be used to bypass probing or usage restrictions.

## Integration evidence required before enablement

Creative should provide:

- The actual server-only export and runtime composition wiring for the four port methods above.
- The actual client upload export and ready-reference type, with pending/failed/ready states.
- Final image and general video policies, plus the supported audio allowlist.
- Evidence that the lock remains held through association commit and that revocation conflicts with it.
- Tests for ready, pending, failed, revoked, foreign-workspace and stale-version assets; exact descriptor cardinality/order; measured MIME/bytes/duration; usage rejection; collection limits; and private-preview denial after revocation.
- A clear response code for unavailable/unconfigured Creative policy so Brand never reports a successful upload or association when the provider is absent.

Until those exports and checks exist, Brand's media operations return dependency-unavailable. A test-only adapter is not production integration evidence.
