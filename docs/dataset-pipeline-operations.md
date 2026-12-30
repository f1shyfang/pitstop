# Dataset pipeline: implementation and operations

The internal dataset workspace is available at `/datasets` (also linked in the Slowlane sidebar). Implementation follows [issue #25](https://github.com/f1shyfang/fastlane-proj/issues/25). Existing demo Library records are unchanged.

## What is implemented

- Trusted Clerk-ID memberships and cumulative roles; operator-only initial administrator provisioning.
- Private local-disk development storage and S3-compatible production adapter, immutable finalized sources, upload validation and permission review before upload/model use.
- PostgreSQL durable stage jobs with leases, heartbeats, generation fencing, retries, per-workspace call allowance, resumable checkpoints and bounded adaptive OpenCV sampling.
- AI SDK 7 with the Mistral and OpenAI providers. It uses `generateText` with `Output.object` for vision extraction/classification and `embed` for vectors; credentials stay in ignored local environment files.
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

## Heroku worker and Cloudflare R2 deployment

The repository includes `Dockerfile.dataset-worker` and `heroku.yml` for a
worker-only Heroku application on the `container` stack. The image includes
FFmpeg/FFprobe, Python/OpenCV and the pinned Node/pnpm runtime. Deploy the
worker from the GitHub Actions **Dataset worker image** workflow. The workflow
runs only when dispatched manually; pull requests and pushes do not trigger it.
Use `./tools/ci/pr.sh --only worker` for a local cache-only build. Use
**Run workflow** on `main` to push and release it to Heroku. Configure the
repository Actions secret `HEROKU_API_KEY` before using the manual release.
Heroku's `heroku.yml` source-build path does not cache Docker layers. The worker
process should remain at one dyno; no web process is required.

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

## Mistral and existing post libraries

Set `MISTRAL_API_KEY` in the ignored `apps/web/.env.local` and restart the app and worker. This selects [Mistral Small 4](https://docs.mistral.ai/models/mistral-small-4-0-26-03) for library routing, grounded answers, frame extraction and classification. Set `DATASET_AI_PROVIDER=openai` to keep those calls on OpenAI. The dataset path requires enabled datasets, approved inputs, workspace call allowance, dollar reservations and verified pricing. The web app and workers should use the same settings.

With only a Mistral key, indexing and semantic search use [Mistral Embed](https://docs.mistral.ai/models/mistral-embed-23-12). If an OpenAI key and `DATASET_EMBEDDING_MODEL=text-embedding-3-small` are present, the existing OpenAI index stays active and embeddings still incur OpenAI usage. Keyword queries can use Mistral synthesis without embedding calls.

To prepare a separate Mistral index for an existing JSONL corpus or an uploaded recording, preview one source using its dataset administrator ID, workspace ID and source ID. Use the recording UUID for MP4 or QuickTime sources. The command embeds eligible approved revisions directly, without repeating video extraction or approval. The command uses the direct database URL when available and otherwise uses `DATABASE_URL`.

```sh
DATASET_AI_PROVIDER=mistral DATASET_EMBEDDING_MODEL=mistral-embed \
  pnpm --filter @repo/web dataset:reindex-corpus \
  --actor user_ID --workspace WORKSPACE_UUID --source SOURCE_UUID
```

Append `--admit` only with permission to send eligible posts and spend the workspace allowance. The command skips matching vectors and retains existing OpenAI vectors. Repeat for every recording and JSONL source, confirm indexed and eligible counts match, then set `DATASET_EMBEDDING_MODEL=mistral-embed` in the app and worker environments and restart both. To switch back, restore the previous model and its credentials.

## OpenAI API configuration

Keep `OPENAI_API_KEY` in `apps/web/.env.local` or the host secret manager, never chat or committed config. The web app loads `.env.local` automatically; the worker loads `.env` and then `.env.local`. Requests go directly to OpenAI and are billed to the selected OpenAI project.

Configure `DATASET_VISION_MODEL`, `DATASET_CLASSIFICATION_MODEL`, `DATASET_EMBEDDING_MODEL` and `DATASET_ANSWER_MODEL`. The starter example uses `gpt-6-luna` for vision/classification/answers and `text-embedding-3-small` for embeddings. Choose models available to your API project; vision needs image input and structured outputs, and classification needs structured outputs. Keep the embedding model and dimensions consistent across indexing and queries. Missing credentials/models produce actionable errors; fixtures are test-only and are never silently served to application users.

Set an approved positive `DATASET_MAX_AI_CALLS` before external calls. A workspace's initial persistent allowance is created on its first call; retries and query embeddings count, and uncertain request outcomes are charged conservatively. The ledger is a lifetime call ceiling, not measured dollar spend. Set a separate spend limit or alert for the OpenAI project before production. The effective ceiling is the smaller of the environment allowance and the persisted workspace allowance. Lowering the environment value immediately limits new reservations. Raising it does not reset or enlarge an existing workspace allowance; operators must review/update the ledger deliberately.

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

## Relay grounded answers

Open `/datasets` and choose **Ask Relay**. Choose X or LinkedIn, ask an independent question, then open the numbered source links to inspect the exact excerpt and revision. **Meaning + words** uses hybrid retrieval and at most one embedding plus one synthesis call. **Exact keywords** uses PostgreSQL lexical retrieval and at most one synthesis call. No matching eligible sources means no synthesis call. No eligible collection means no embedding call either. An embedding attempt that fails or finds no usable index entries consumes only its own allowance unit. Concurrent requests can exhaust the remaining allowance between embedding and synthesis; the latter is then refused without a provider attempt.

`POST /api/datasets/answers` accepts `{workspaceId, question, platform: "x" | "linkedin", mode: "keyword" | "hybrid"}`. Question length is capped at 2,000 characters. The service retrieves up to five current approved sources, with at most 4,000 body characters each. The one-step SDK agent has no action tools, no automatic retries, a 1,500 output-token cap, low reasoning effort, and a 45-second request signal. The response is buffered until citation and freshness checks pass. It returns structured statements, server-mapped source IDs/excerpts, model/prompt version and synthesis token usage. Invalid citations fail closed. Empty evidence is explicit. This uses retrieval with an existing model; it does not fine-tune a model on the posts.

RAG uses the stricter generation eligibility rules, including external-model permission on every evidence source. Normal post search continues to use its own downstream/internal-review eligibility. Before synthesis, the service reauthorizes membership and checks workspace epoch and current source revisions under the workspace lock. Committing that snapshot authorizes one external attempt. A later permission revocation can suppress the eventual response, but cannot recall an already authorized/in-flight provider request. On completion, membership, eligibility, revisions, source permission versions and epoch are checked again. There is no answer persistence or browser local-storage write. Changing workspace or leaving the Relay tab aborts its request and discards late replies.

Citations prove which supplied excerpt was referenced. They do not mechanically prove that every generated statement follows from that excerpt. The prompt constrains answers to source content, and the interface labels authors' claims as unverified. The initial UI intentionally answers each question independently; multi-turn memory and publishing actions are future work.

Low-cost defaults were checked against the official [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) and [embedding model](https://developers.openai.com/api/docs/models/text-embedding-3-small) documentation on 2026-10-30. Recheck availability and prices before changing providers/models. The allowance is a call ceiling, not a project-wide dollar cap; this implementation does not change OpenAI project billing settings.

## Reproduce the isolated browser and live-model check

The test-only harness uses the production DatasetWorkspace, HTTP handler, DatasetService, worker and media tools with an isolated embedded PostgreSQL/pgvector database and a fixture identity. It creates its own synthetic X recording and never opens the configured remote database. It is not an auth bypass in a Next.js route. It checks real video upload/decoding/sampling, review, indexing, browser search, a hybrid question, source inspection, and desktop/mobile rendering. A computed-style assertion prevents accepting unstyled screenshots.

Install Playwright in your test environment if unavailable, then run from `apps/web`:

```sh
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/package.json pnpm exec tsx test-harness/dataset-relay-e2e.ts
```

The default uses deterministic AI adapters and makes no provider requests. To run the real configured OpenAI models, use the ignored environment file and explicit live flag:

```sh
DATASET_LIVE_SMOKE=true PLAYWRIGHT_MODULE=/absolute/path/to/playwright/package.json pnpm exec tsx --env-file=.env.local test-harness/dataset-relay-e2e.ts
```

The one-post live smoke uses six provider calls, including the separate semantic-search check. Each fresh harness has a ten-call ceiling and refuses worker retries in the smoke path. Output defaults to ignored `test-harness/artifacts/relay`; use `DATASET_EVIDENCE_DIR` for a review artifact directory. This verifies integration on synthetic content, not feed extraction accuracy across real accounts, native PostgreSQL lock behavior, live Clerk sessions, or a production deployment.

For a previously exported version-1 X JSONL, set `DATASET_JSONL_FILE=/absolute/path/to/export.jsonl` on the same harness command. This test-only mode validates and replays existing observations/patterns through worker ingestion, review, indexing, search and Relay. It skips paid vision/classification requests and does not import source workspace authority or approval state. The browser smoke admits at most two posts. The two-post live replay uses five actual provider attempts; the worker allowance also counts the replay extraction/classification adapters. It does not install a production JSONL import endpoint. See `docs/verification/x-rag-20261030/jsonl-verification.md` for the located export and exact evidence.

For the committed Git LFS recording regression, hydrate `vods_to_process/X_posts_only.mp4`, then use `DATASET_VIDEO_FILE=/absolute/path/to/X_posts_only.mp4` with `DATASET_LIVE_SMOKE=true`. This mode checks the known source hash and processes only a one-second excerpt using real vision/classification. It keeps detailed real-post artifacts in the ignored harness directory. See `docs/verification/x-rag-20261030/committed-vod-verification.md` for provenance, cost bounds and limits.

The canonical 233-record complete-distinct X corpus is included at `apps/web/.dataset-storage/X_posts_only_complete_distinct.jsonl`. It preserves the exact bytes from source commit `10bf1d30e634c2ad13881ac3445f6fd60a22f1b0`, with SHA-256 `97bb4a8bea699da3714be1bf35d208e5b5e87d1e2bda932b2d3e53c8f38285a9`. Validate it without database writes or provider calls from the repository root:

```sh
pnpm --filter @repo/web dataset:import-corpus --file .dataset-storage/X_posts_only_complete_distinct.jsonl
```

All 233 source records retain `reviewState: needs_review`; including the file does not admit, approve, index, or reimport posts. The existing corpus admission and source-provenance checks still apply. Intermediate extraction exports remain in the original source commit. See [the full-corpus verification record](verification/x-rag-20261030/all-233-verification.md) for prior admission evidence.

The replay parser also accepts the nested extraction-review JSONL on `feat/social-post-dataset-pipeline`. Set `DATASET_JSONL_INDICES=0,7` to validate the full file and replay two explicit records. Set `DATASET_KEYWORD_QUERY`, `DATASET_SEMANTIC_QUERY`, `DATASET_EXPECTED_SEMANTIC_POST_ID` and `DATASET_ANSWER_TERMS` to assert corpus-specific retrieval and answer behavior. `DATASET_INPUT_REF` records the original Git commit in test evidence. All records remain subject to normal approval; the corpus's `reviewState` is not imported as authority. See `docs/verification/x-rag-20261030/branch-jsonl-verification.md`.
