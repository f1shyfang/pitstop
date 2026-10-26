# Past-ad media policy and verification handoff

Status: decision request to root and Creative, not an implemented policy expansion. Brand source remains `6ef23b1ccb7881a88ee68d87336e3164ec075e59`; docs-only checkpoint `71fdde5f7161076225cd7ed680f29dd1ff2b4a1a` was verified before this handoff. Creative source inspected at `6dc473882e8605fa31f29f0bbd729002d6bdd51e`.

## Recovered requirement

Brand PRD B9/B10 (`docs/slowlane/domains/brand/prd.md:33`) requires real media associations and manual classification including past ads. It delegates final general image/video allowlists to Creative. Brand technical specification (`:61`) requires usage validation and revocation fencing, not a special video-only past-ad restriction.

Creative PRD (`docs/slowlane/domains/creative/prd.md:38`) permits JPEG/PNG/WebP images and MP4/MOV videos for general uploads. Its specification (`:83`, `:157`, `:161`) defines separate image/video constraints and acknowledges Brand's usage-specific association contract. Neither approved plan explicitly ratifies the final MIME family for `past_ad`.

The Creative-owned current `apps/web/src/components/fastlane/brand.tsx` MediaUploadContent accepts both image and video uploads in library context. It lists private previews and offers “Hide preview”; it does not expose Brand attach/reclassification/detach commands. Thus the prior shorthand “UI offers image assets for this usage” is too strong: general image assets and past-ad wording exist, but an explicit image-to-past-ad UI mutation is not yet connected. Root should coordinate that remaining Creative-owned UI work; Brand must not overwrite the active Creative asset writer.

## Exact requested contract

Recommended decision for root to ratify and relay to Creative: permit image and video past-ad associations using the existing family-specific general-media policies below. This is a proposed technical reconciliation, not a claim that the approved plans already mandate these exact values.

| Authoritative measured MIME | Proposed past-ad policy |
| --- | --- |
| image/jpeg, image/png, image/webp | At most 10,485,760 bytes, positive decoded width/height at most 4096 each, at most 40,000,000 pixels, existing Creative readiness/probe checks |
| video/mp4, video/quicktime | At most 52,428,800 bytes, positive measured duration at most 600,000 ms, existing Creative readiness/probe checks |
| Audio, unsupported/spoofed formats, non-ready/foreign/stale/revoked assets | Reject; no metadata or usable preview disclosure |

Keep the public `createBrandReadyAssociationPort()` and `withReadyAssociation(AppTx, assets, persist)` signatures. Requests still carry `usage: "past_ad"` and optional `expectedVersion`; authoritative version/MIME/size/duration must come from the locked Creative row, never client input. Keep deterministic asset locking, exact supplied Identity AppTx, callback-before-commit retention, current version/readiness, completed upload, committed quota and immutable storage/checksum checks. Existing collection limit 50, ordered inspection batches of at most 50 and nondisclosing Brand 404 mapping remain.

Creative's `infrastructure/brand-media.ts:123` currently permits VIDEO_MIMES only. Its generic `creative-asset.ts:143`/`:161` requires a single MIME family per constraint. Combining image/video allowlists into the current constraint object will fail validation and must not be used as a patch. Creative owns the implementation choice: select and apply the family-specific policy against authoritative rows while retaining the same asset lock and logical usage, or publish a separately reviewed equivalent. Do not weaken the generic validator, trust a pre-lock/client MIME, open a nested connection, or substitute an unlocked inspection before persistence. No new public port is currently required.

Brand already publishes GET/POST `/api/brand/[workspaceId]/media`, PATCH/DELETE `/media/[linkId]`, and PUT `/media/order` for the Creative-owned media UI to consume. The producer should preserve uploaded ready asset ID/version and use these actual association commands under the shared workspace helper; “Hide preview” alone is not persistent detach. Exact command DTOs remain in Brand's route/service schemas, not inferred from Creative upload context.

## Required closure evidence

After root's decision and Creative's reviewed policy checkpoint: exercise actual factory acceptance of ready JPEG/PNG/WebP and MP4/MOV as past_ad; reject wrong type, over-limit bytes/duration/dimensions, foreign/revoked/stale versions and forged client metadata. Mixed-family bulk association must preserve request order and deterministic locks. Include exact replay, rollback when one asset fails and association-versus-revocation native locking evidence. Bound Brand route tests should consume the published production factory; direct fixture seeding is readiness/association evidence, not storage-upload proof.

No business/runtime source changed in this handoff. No tests ran. Task-specific usage and cloud_environment.environment_status tools are not exposed. One harmless checkout read returned `No usable execution environment is available. Wait for an environment to become available before using this tool.` No proxy/CA/auth configuration changed; no secrets or environment dump was read.

## Root's sequential native queue

Run in root's isolated integrated worktree containing Brand source `6ef23b1` (later Brand commits so far are documentation only), the actual integrated Identity/Creative sources, and root's separately owned fixture/schema corrections. Record those exact dependency/integration SHAs alongside results. Use only verified isolated native `TEST_DATABASE_URL` and, if supplied, `TEST_DATABASE_URL_UNPOOLED`; do not use production configuration.

Prioritize the latest actual bound route and adapter suites:

```sh
pnpm --filter @repo/web exec vitest run src/modules/brand/presentation/brand-route.integration.test.ts src/modules/brand/infrastructure/creative-ready-association-adapter.test.ts src/modules/brand/client/creative-media-upload.test.ts --no-file-parallelism
```

Then, sequentially when scheduled:

```sh
pnpm --filter @repo/web exec vitest run src/modules/brand --no-file-parallelism
```

The bound route suite requires TEST_DATABASE_URL, creates/drops only its random schema, applies canonical `apps/web/drizzle/0003_brand.sql` with explicit Identity/Creative table fixtures, and mocks Clerk auth only. It seeds ready Creative rows and does not upload bytes. The native-only concurrency file prefers TEST_DATABASE_URL_UNPOOLED and skips PGlite. Existing evidence remains scoped: root's native prebinding57 + concurrency3 passed; latest binding11 focused tests and initial9 bound-route PGlite cases passed, but the current full native suite remains pending. Root's fixture corrections, full canonical DDL integration and heavy runs remain root-owned.

## Independent source review

Fresh follow-up by the existing `resume_binding_source_review` agent, launched as `gpt-6.1-sol` with `reasoning_effort: medium` and `fork_turns: none`: proposed clarification sound, with correction that still-image past-ad support is not already ratified. Reviewer independently checked the approved plan ambiguity, current upload/hide-only UI, public port signature, single-family validator, actual deterministic FOR UPDATE ordering and requirement for same-lock policy selection. The correction is reflected above and in the linked contract/status documents. Review was source-only; no new executable evidence.
