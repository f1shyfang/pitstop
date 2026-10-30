# Dataset pipeline: implementation and operations

The internal dataset workspace is available at `/datasets` (also linked in the Slowlane sidebar). Implementation follows [issue #25](https://github.com/f1shyfang/fastlane-proj/issues/25). Existing demo Library records are unchanged.

## What is implemented

- Trusted Clerk-ID memberships and cumulative roles; operator-only initial administrator provisioning.
- Private local-disk development storage and S3-compatible production adapter, immutable finalized sources, upload validation and permission review before upload/model use.
- PostgreSQL durable stage jobs with leases, heartbeats, generation fencing, retries, per-workspace call allowance, resumable checkpoints and bounded adaptive OpenCV sampling.
- Vercel AI SDK **7.0.153** with the official OpenAI provider. It uses `generateText` with `Output.object` for vision extraction/classification and `embed` for vectors; credentials stay in ignored local environment files.
- Reviewable revisions, provenance/metric observations, duplicate comparison/resolution, approval/rejection/reopening, reprocessing/cancellation, filtered keyword/semantic/hybrid retrieval, asynchronous CSV/JSONL export and authenticated evidence/download streams.
- Immediate tombstone exclusion, dependent content erasure, retryable cleanup, 24-hour export expiry and hourly orphan/idempotency maintenance. Cleanup-only worker mode remains usable during rollback.
- An offline occurrence/CER evaluator, deterministic AI SDK tests and embedded PostgreSQL/pgvector workflow tests. These do not prove extraction accuracy on real social feeds.

## Start on an isolated database

1. Use the repository's Node/pnpm versions. Configure a development/preview `DATABASE_URL` and direct `DATABASE_URL_UNPOOLED` through the established secure environment mechanism. Do not point the first migration at a shared production database.
2. Review and apply the checked-in Drizzle migrations with `pnpm db:migrate`. The dataset migration installs pgvector and adds dataset tables; it does not modify existing user data. Confirm the database role can create the extension. The implementation task did not apply these migrations to the configured remote database.
3. In the ignored application environment file set `DATASETS_ENABLED=true`. For a single-machine development setup use `DATASET_STORAGE=local`; web and worker must share `DATASET_STORAGE_ROOT`. Local disk is unsuitable for ephemeral/serverless deployments. Production uses `DATASET_STORAGE=s3`, a private `DATASET_S3_BUCKET`, region and optional endpoint with the normal AWS SDK credential chain. Configure bucket CORS for the app's PUT origin and private read/list/copy/delete access for server/worker only.
4. Provision a real signed-in Clerk user as administrator: `pnpm --filter @repo/web dataset:bootstrap user_YOUR_CLERK_ID "Internal curation"`. This is an explicit operator command, not an API available to arbitrary visitors. A user belongs to no dataset workspace until provisioned. Administrators manage later memberships through the authorized API; last-admin removal is blocked.
5. Install FFmpeg/FFprobe and Python 3.12, then install the pinned `packages/datasets-infrastructure/requirements.txt` in the worker environment. Run media processes under host/container CPU/memory/disk limits; the helper is bounded by 30 minutes, 4K source dimensions and 7200 frames.
6. Start the existing web app using `pnpm dev` and the separate worker using `pnpm --filter @repo/web dataset:worker`. The worker reads the application's `.env` followed by `.env.local`, uses the direct database connection where supplied, and needs persistent shared storage access. It is a long-lived process, not work executed inside web requests.

## OpenAI API configuration

## Heroku worker and Cloudflare R2 deployment

The repository includes `Dockerfile.dataset-worker` and `heroku.yml` for a
worker-only Heroku application on the `container` stack. The image includes
FFmpeg/FFprobe, Python/OpenCV and the pinned Node/pnpm runtime. Deploy the
reviewed commit to that application's Heroku Git remote, then scale the
`worker` process to one dyno. No web process is required.

Set the following independently in Vercel production and the Heroku worker:

- `DATASETS_ENABLED=true`, `DATASET_STORAGE=s3`, and `DATASET_S3_REGION=auto`.
- `DATASET_S3_BUCKET` and the account's `https://<account-id>.r2.cloudflarestorage.com`
  endpoint in `DATASET_S3_ENDPOINT`.
- Bucket-scoped object read/write credentials as `AWS_ACCESS_KEY_ID` and
  `AWS_SECRET_ACCESS_KEY`. Keep the bucket private and its public development
  URL disabled. Allow browser PUT requests only from the canonical app origin
  through bucket CORS, with `Content-Type` and the SDK checksum headers.
- The same production database and OpenAI project, with the worker using the
  direct PostgreSQL URL and verified TLS. Configure dataset model IDs and a
  bounded positive `DATASET_MAX_AI_CALLS` allowance.

Provision the initial dataset administrator with `dataset:bootstrap` before
testing. Test a synthetic recording through upload, validation and sampling,
then inspect the job results and stored evidence. Keep external-model permission
separate from storage permission; do not process real recordings without it.

## OpenAI API configuration

Keep `OPENAI_API_KEY` in `apps/web/.env.local` or the host secret manager, never chat or committed config. The web app loads `.env.local` automatically; the worker loads `.env` and then `.env.local`. Requests go directly to OpenAI and are billed to the selected OpenAI project.

Configure `DATASET_VISION_MODEL`, `DATASET_CLASSIFICATION_MODEL` and `DATASET_EMBEDDING_MODEL`. The starter example uses `gpt-5.4-mini` for vision/classification and `text-embedding-3-small` for embeddings. Choose models available to your API project; vision needs image input and structured outputs, and classification needs structured outputs. Keep the embedding model and dimensions consistent across indexing and queries. Missing credentials/models produce actionable errors; fixtures are test-only and are never silently served to application users.

Set an approved positive `DATASET_MAX_AI_CALLS` before external calls. A workspace's initial persistent allowance is created on its first call; retries and query embeddings count, and uncertain request outcomes are charged conservatively. The ledger is a lifetime call ceiling, not measured dollar spend. Set a separate spend limit or alert for the OpenAI project before production. Changing the environment value does not silently reset an existing workspace's allowance; operators must review/update the ledger deliberately.

No live AI request, credit purchase, spend-limit change or model benchmark was performed during implementation.

## Workflow

Register a recording with its source/use declaration. An administrator reviews the independent internal-storage, external-AI and downstream-reuse permissions. Only after internal review is allowed can the curator upload and finalize. External processing permission is required before vision/classification; downstream example permission independently controls retrieval/export. Unknown rights do not default to allowed.

Monitor stages in recording detail. Compare draft text/metrics/patterns to the authenticated video and frame links. Save corrections before approving. Partial posts can receive reasoned archival approval but never enter v1 dataset retrieval/export. Open duplicate candidates block approval. Merging conservatively suspends canonical records for another explicit review; quote/repost merges are blocked. A source reprocess suspends dependent records and creates new candidates rather than overwriting reviewed text.

Keyword search works for eligible approvals even before embeddings are ready. Semantic and hybrid search require live embedding configuration and matching model vectors. Exports snapshot current eligible revisions and become stale on relevant workspace changes. Downloaded bytes cannot be recalled. New stream pulls recheck membership and the workspace epoch.

## Recovery, deletion and rollback

- Poll recording/job detail for safe errors. Correct credentials/permissions/allowance before reprocessing the failed stage. Retry exhaustion is visible as a failed job. Reprocessing extraction/classification increments the recording generation and cancels old pending/running jobs; stale workers cannot publish.
- Reapproving or restoring the same revision retries a failed embedding job after its configuration/permissions have been corrected; pending, running and successful embedding jobs are preserved.
- Human edits create a fresh draft and revoke eligibility. The worker only publishes classification if its expected revision is still current. Restoration of an unchanged previously approved revision requires reviewer reason and no active source jobs.
- Deleting a recording immediately blocks evidence and suspends its dependent posts. Cleanup erases all dependent post revisions, including retained aliases across merge chains, conservatively even if another occurrence exists: the implementation does not infer that remaining sources fully support every retained field. Re-extract still-permitted remaining recordings to recover examples. Other original recordings are not deleted merely because they contained a duplicate.
- Cleanup removes every object under the deleted recording prefix, including older runs, then erases content-bearing database rows and invalidates exports. Failed cleanup is retried. Hourly maintenance erases unreferenced objects older than 24 hours and expired exports; idempotency entries expire after 24 hours.
- Run `pnpm --filter @repo/web dataset:worker --cleanup-only` when normal ingestion/search are disabled for rollback. Cleanup-only initialization bypasses the ingestion enablement flag while leaving application endpoints disabled and external AI calls blocked. Keep database/storage available for cleanup. Content-bearing backups require a separate approved retention/restore process; replay tombstones before restored data is exposed. Backup automation is not provisioned by this change.
- Query `dataset_jobs` by workspace/stage/status/attempt/lease expiry for operational diagnosis. No metrics service, paid monitoring account or alert destinations are provisioned. Use safe job/request IDs; do not dump source text, model errors or credentials.

## Verification

`pnpm typecheck`, `pnpm test`, `pnpm build`, and focused Biome checks cover the change. Embedded PostgreSQL/pgvector tests execute the actual dataset migration and workflow without touching the configured remote database. They validate transaction semantics but do not replace testing independent workers against the chosen production PostgreSQL host.

Run `pnpm --filter @repo/web dataset:media-smoke` with FFmpeg/Python/OpenCV installed to create, inspect and sample a temporary synthetic MP4. No external AI or permissioned feed data is involved. Run `pnpm --filter @repo/web dataset:evaluate /path/to/annotations.json` for recording-level per-platform occurrence/CER scores. Input is an array of `{recordingId,gold,predictions}` with occurrence `id`, `platform`, `frameId`, normalized `box`, millisecond `ranges`, `text`, `readable`. The evaluator does one-to-one matching and includes missed readable bodies as deletions; real-corpus adjudication and recording-level confidence intervals remain part of the technical spike.

## Remaining production gates and deviations

The code provides the internal end-to-end foundation, not a validated production extraction service. Real permitted recordings/annotation, >=95% target evidence, OpenAI data terms, API project credentials/current models, S3/worker deployment, approved limits/dollar budget, named operational owners and retention/backup policies remain prerequisites. Do not enable production processing before resolving them.

The first implementation uses a worker entrypoint in the existing web package rather than a new deployable workspace, while keeping shared code in `packages/datasets` and `packages/datasets-infrastructure`. Occurrences/field evidence and engagement observations are grouped in versioned JSONB evidence rows instead of separate metric tables; patterns are immutable revision payloads. Extraction combines segmentation/reconstruction in a bounded vision batch after adaptive sampling. Duplicate detection uses visible IDs/exact normalized body candidates, with automatic continuation only for matching identity/body and overlapping body boxes in the same source frame. Fuzzy similarity requires held-out evaluation before addition. Export request batching is capped at fewer than 10,000 records. Exact filtered vector search avoids an unmeasured approximate index. Embedding-model migration requires explicit reindexing and configuration rollout; automated active-model backfill/switch is not yet implemented.

These boundaries must stay visible in issue #25. No feature task is declared production-complete merely because fixture tests pass.
