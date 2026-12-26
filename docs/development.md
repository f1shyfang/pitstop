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
| `OPENAI_API_KEY` | Optional general Relay provider credential; also the fallback dataset credential |
| `CHAT_MODEL` | Optional general Relay model override; code default is `gpt-6.1-sol` |
| `DATASETS_ENABLED` | Dataset feature flag; example defaults to `false` |
| `DATASET_MAX_AI_CALLS` | Dataset call ceiling; example defaults to `0`, blocking external attempts |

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
