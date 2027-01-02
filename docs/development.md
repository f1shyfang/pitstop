# Local development

Checked against repository source on **5 November 2026**.

## Runtime and installation

The root `package.json` pins Node.js **24.22.1** and pnpm **12.14.0**. Workspace packages live under `apps/*` and `packages/*`.

Before installing dependencies, check the active versions:

```sh
node --version  # v24.22.1
pnpm --version  # 12.14.0
```

If Node differs, use your existing Node version manager to select `24.22.1`. For example, with nvm, run `nvm install 24.22.1` and then `nvm use 24.22.1`. Select or install pnpm `12.14.0` with your usual package manager setup and check both versions again in the same shell. The repository enforces the Node pin through `.npmrc`.

With both versions active, run these commands from the repository root:

```sh
pnpm install
cp apps/web/.env.example apps/web/.env
```

Use an isolated development PostgreSQL database. Dataset migrations require the `vector` extension. Configure both database URLs before migrating; `pnpm db:migrate` prefers `DATABASE_URL_UNPOOLED`, falling back to `DATABASE_URL`.

## Environment

Next.js loads app environment files from `apps/web`. Keep local secrets in the ignored `apps/web/.env.local`; do not commit them. Shell environment values can override file values.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Required application PostgreSQL URL |
| `DATABASE_URL_UNPOOLED` | Optional direct URL used by migrations and dataset operator/worker connections |
| `APP_ORIGIN` | Exact application origin used by Identity mutation guards; locally `http://localhost:3000` |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Browser key for the same Clerk development instance |
| `CLERK_SECRET_KEY` | Server credential for the selected Clerk instance |
| `CLERK_DISABLE_AUTO_PROXY` | Example configuration sets `true`; keep aligned with Clerk/hosting setup |
| `MISTRAL_API_KEY` | Server credential for direct Mistral chat and dataset processing |
| `CHAT_PROVIDER`, `DATASET_AI_PROVIDER` | Independent overrides accepting `mistral` or `openai`. Both prefer Mistral when its key is present |
| `MISTRAL_CHAT_MODEL` | General chat model, defaults to `mistral-small-2603` |
| `OPENAI_API_KEY` | OpenAI chat, datasets, existing OpenAI indexes and configured Creative image generation |
| `CHAT_MODEL` | OpenAI general chat model, defaults to `gpt-6.1-sol` |
| `DATASETS_ENABLED` | Dataset feature flag; example defaults to `false` |
| `DATASET_MAX_AI_CALLS` | Dataset call ceiling; example defaults to `0`, blocking external attempts |

To use Mistral, add `MISTRAL_API_KEY` to `apps/web/.env.local` and restart the app and any dataset workers. General chat uses the selected provider directly. When an authorized post library is available, the dataset provider handles routing and synthesis under the existing workspace budget. The app never retries a failed Mistral call with OpenAI. See [index migration](dataset-pipeline-operations.md#mistral-and-existing-post-libraries) before changing embedding providers. Creative social drafts require a [reviewed model configuration](social-generation-runbook.md). Planning's funded gateway and Intelligence permissions remain separate.

The shared server validator accepts local PostgreSQL hosts without TLS parameters; remote URLs require `sslmode=verify-full`. An empty optional direct URL should be omitted rather than set to an empty string.

Configure Clerk for your local origin and sign-in/sign-up flow. Set both Clerk keys in `apps/web/.env.local` before starting Next.js. Clerk middleware runs even on the public landing page. `/`, `/sign-in` and `/sign-up` are public; other application pages require Clerk authentication. Service routes use their own authentication guards. Signing in does not grant Dataset administrator access.

Invitation delivery is disabled in the example. Its signing keys, active key ID, verified-invite marker and delivery provider must be configured before enabling it. Internal job runners require `INTERNAL_JOB_TOKEN` and the scopes for the intended runner. The example's `identity.jobs.run` scope does not authorize Brand or Creative jobs.

Dataset configuration is defined in `packages/env/src/datasets.ts`. Follow the [operations runbook](dataset-pipeline-operations.md) for storage, model IDs, permissions and allowances. Creative media uses its own R2/session/decoder configuration; Dataset S3 settings do not configure Creative media.

## Start and migrate

```sh
pnpm db:migrate
pnpm dev
```

Open [localhost:3000](http://localhost:3000), sign in, then enter `/home`. The root page is a public landing page. Identity bootstrap maps the signed-in Clerk subject to an application actor; the legacy `POST /api/users` returns an authenticated 410 directing clients to Identity bootstrap.

Drizzle's config points to the combined schema and writes migration artifacts to `apps/web/drizzle`. Run `pnpm db:generate` only when changing schemas; applying the existing migration chain needs only `pnpm db:migrate`. Preserve applied migrations and review generated SQL and journal changes before deployment.

## Worker commands

These are separate processes, not background tasks started by `pnpm dev`:

| Root command | Entry point |
| --- | --- |
| `pnpm --filter @repo/web dataset:worker` | Durable dataset/media worker |
| `pnpm --filter @repo/web intelligence:worker` | Intelligence CLI |
| `pnpm --filter @repo/web publishing:runner` | Publication runner |
| `pnpm --filter @repo/web publishing:oauth-expiry` | Publishing OAuth expiry CLI |
| `pnpm --filter @repo/web creative:runner` | Creative runner script |
| `pnpm --filter @repo/web brand:refresh-runner` | Brand refresh runner script |
| `pnpm --filter @repo/web identity:deliver-invitations` | Invitation delivery CLI |

Inspect the selected runner's configuration before starting it. The dataset worker explicitly loads `.env` followed by `.env.local`; `dataset:bootstrap` loads only `.env` in its package script. Other standalone scripts do not inherit Next.js file loading automatically. Export the required environment to the process where needed.

## Verification

### Local PR checks

Run from the repository root with the pinned Node and pnpm versions above, Bash 5, Git, Python 3, rsync, GNU coreutils, `setsid` (util-linux), and `pgrep` and `pkill` (procps).

| Command | Checks |
| --- | --- |
| `./tools/ci/pr.sh --fast` | Frozen install, database trust, project sync policy, runner tests, lint and types. No Docker needed. |
| `./tools/ci/pr.sh` | Fast checks, all three web shards with PostgreSQL 18, non-web tests and production build. |
| `./tools/ci/pr.sh --native` | Brand core, creative deletion, research (including Billing and Provisioning), linked drafts, PostgreSQL 18 schema parity, social tests, native diagnostics and social build. |
| `./tools/ci/pr.sh --all` | Standard and native checks plus a cache-only Linux amd64 dataset worker build. |
| `./tools/ci/pr.sh --only research` | Rerun one check with a fresh install. Use `--help` for check names. |

Database checks need OpenSSL and a local Linux Docker engine with host networking and a Unix socket. The runner respects `DOCKER_CONTEXT` before `DOCKER_HOST` and rejects remote endpoints. The web shards use random loopback ports from 20000 to 29999. This avoids the default Windows dynamic range, where WSL can assign ports that Windows excludes from forwarding. Schema parity requires port 55507. Brand uses PostgreSQL 16 and social uses PostgreSQL 18 on Docker-assigned loopback ports. The core media fixture requires FFmpeg and ImageMagick (`ffmpeg`, `ffprobe`, `identify`, `convert`) in `/usr/bin` or `/bin`. The worker build needs Docker Buildx. Allow space for two parallel test copies and the Docker build cache.

The local runner pairs web-1 with web-2, then runs web-3 alone. The full Identity dependency scan currently lands on web-3. Check that placement after shard changes. Native checks pair core with creative-deletion and linked-draft with parity. Research and social each run alone. Each matrix job still gets a private installed tree. Avoid overlapping runner invocations on the same host because these limits apply per invocation.

Each web shard claims a distinct port in the run's scratch directory before starting its container. Container TCP readiness and the host connection share a 60-second startup budget. A refused host connection can be transient while Docker Desktop sets up forwarding. If it persists, check that host networking is enabled and that loopback works from the shell running the checks. The host must authenticate and match the container's PostgreSQL start time before any tests run. Authentication and identity errors fail immediately. Docker readiness probes use the remaining startup budget. The runner records the container ID in the job directory so it can also clean up a failed start that returned no ID on stdout.

The runner copies current tracked and non-ignored untracked files into temporary storage, excludes dotenv files except examples, and passes a limited environment. No development database configuration is needed. It removes disposable containers and scratch files on exit. Jobs in each parallel group print their logs together. A failed or blocked check makes the command exit nonzero.

All GitHub Actions workflows run only on manual `workflow_dispatch`; no pull request or push triggers them. The local runner is the pre-merge check, and a maintainer can dispatch a workflow from the Actions tab or with `gh workflow run` when hosted confirmation is wanted. Actions and the runner share scripts in `tools/ci/` and the existing schema parity script. Local checks test the working tree. GitHub checks the PR head for Brand and the proposed merge for the standard and social workflows. Fetch and reconcile current `origin/main` before relying on results from an older branch. Hosted checks also verify GitHub event metadata. The manual public website acceptance and worker release stay outside the local runner.

#### Reproducing the default check in Codex Cloud

The [Pro VM specification](https://learn.chatgpt.com/docs/environments/cloud-environments#vm-specifications) is 4 vCPUs, 16 GiB memory and 32 GiB disk. Check actual free space and Docker access in the environment. With a 2 GiB installed tree, allow about 6 GiB of scratch space for the snapshot and two concurrent copies, plus space for the checkout, package store, build output and Docker. File sizes can vary with Git LFS hydration.

Use the pinned tools above. Warm the Corepack and pnpm caches and make the PostgreSQL image available during setup if network access will be restricted. Run from the checkout root.

```sh
node --version && pnpm --version
df -h . "${TMPDIR:-/tmp}"
docker context inspect --format '{{.Endpoints.docker.Host}}'
docker info --format '{{.OSType}}'
docker image inspect pgvector/pgvector:0.8.7-pg18-bookworm --format '{{.Id}}'
./tools/ci/pr.sh
```

Confirm a local Unix socket and Linux host networking. The web preflight checks loopback from the test process. If Docker or host networking is unavailable, record the block and run `./tools/ci/pr.sh --fast` for the Docker-free subset. For `--all`, also prepare `pgvector/pgvector:pg16`, the native tools and Buildx inputs above.

The cache-only worker build still needs registry access when resolving its base image. The runner forwards the configured HTTP(S) proxy and bypass variables to the worker job. `CODEX_PROXY_CERT`, when set, supplies a BuildKit secret for dependency downloads inside the build.

### Individual checks

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
node --test ops/brand-jobs/worker.test.mjs
```

`pnpm format` rewrites files and is not a read-only check. The web build bundles the Creative decoder before `next build` and validates the shared server environment.

Vitest covers domain policies, mocked transports and embedded PGlite/pgvector workflows. Native suites require explicit isolated database configuration; CI supplies `TEST_DATABASE_URL_UNPOOLED` pointing to `test_fastlane`. Historical Billing suites instead require `BILLING_CAPTURE_TEST_DATABASE_URL`, `BILLING_CAPTURE_TERMINAL_TEST_DATABASE_URL` or `BILLING_SUMMARY_TEST_DATABASE_URL` and retain their own database identity/port guards. Inspect each suite before enabling it; a general test URL does not enable all native suites.

Use the [Identity browser harness](../apps/web/test-harness/README.md) for deterministic UI coverage and the [dataset runbook](dataset-pipeline-operations.md#reproduce-the-isolated-browser-and-live-model-check) for dataset/Relay browser flows. Mocked Clerk, embedded PostgreSQL and synthetic media do not establish live authentication, native concurrency, extraction accuracy or production provider readiness. Live model smoke tests require explicit configuration and consume provider allowance.
