# Creative ↔ Brand media contract request

Status: the server readiness contract is now implemented by Creative at checkpoint `1b91bdc` and bound into Brand's lazy default composition through `createCreativeReadyAssociationPort()`. Bound PGlite route coverage verifies product photos, pronunciation audio, stale/revoked/foreign state, transaction rollback and the private preview proxy path. Native verification of this latest Brand-Creative route path and upload/storage-provider execution remain pending.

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

Creative exports the client upload helper and ready-reference shape in its published client package. Brand's separate B8 UI consumes the ready-reference DTO; live upload/storage execution still requires Creative provider configuration:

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
| `pronunciation` | Implemented: MPEG/MP4/WAV/Ogg/WebM audio, max 10 MiB and 60 seconds, measured after probe. Private playback/preview only. |
| `demo` | Implemented: MP4 or MOV, max 100 MiB and 30 seconds in `demo_video` context. |
| `logo`, `product_image`, `general_photo` | Implemented: JPEG/PNG/WebP, max 10 MiB with decoded dimension/pixel bounds; private proxy preview. Antivirus scanning is not provided by the published adapter. |
| `general_footage` | Implemented: MP4 or MOV, max 50 MiB and 600 seconds. |
| `past_ad` | Current server adapter permits MP4/MOV only, max 50 MiB and 600 seconds. General upload UI accepts images and videos, but its current upload/list/hide flow does not implement past-ad attachment or classification. The reviewed plans delegate final usage allowlists to Creative; still-image support needs root's explicit policy decision and Creative's matching implementation. See [past-ad policy handoff](past-ad-policy-handoff.md). |

Usage validation must occur in `withReadyAssociation` as well as upload processing. A ready asset that is not allowed for the requested usage is rejected. Brand's manual classification command uses the same policy and cannot be used to bypass probing or usage restrictions.

## Integration evidence required before enablement

Remaining integration evidence and decisions:

- Run the new bound Brand-Creative route integration test on native PostgreSQL; current PGlite evidence is 9/9.
- Ratify the `past_ad` MIME-family policy and complete the Creative-owned association/classification/detach UI; the current general image/video upload UI alone does not establish image past-ad support.
- Wire and verify configured upload/storage providers. Brand tests seed Creative-ready fixtures directly and do not claim bytes were uploaded.
- Preserve the Creative lock/revocation native test and the Brand's non-disclosing 404 mapping for stale, revoked, foreign, or otherwise unavailable assets.

Brand's ready associations use the actual published Creative server adapter; upload/provider configuration remains a separate gate. An absent upload provider must return Creative's provider-unavailable response. Test fixture seeding is not upload evidence.
