# Pitstop

Pitstop is a marketing workspace for managing brands, planning campaigns, creating content and scheduling social posts. It includes Guido, an AI chat assistant, and a separate internal pipeline for collecting and searching social-post datasets.

The app is a pnpm monorepo built with Next.js 16, React 19, PostgreSQL, Drizzle and Clerk. Provider-backed features need their own credentials and services; enabling a feature flag alone does not configure them.

## Run locally

### Requirements

- Node.js `24.22.1`
- pnpm `12.14.0`
- PostgreSQL for development, with permission to install the `vector` extension

Use an isolated development database. Dataset migrations install or use `vector`.

### Setup

Before installing dependencies, run `node --version` and `pnpm --version`. Continue once they report `v24.22.1` and `12.14.0`. If they differ, see [how to select the pinned versions](docs/development.md#runtime-and-installation).

From the repository root:

```sh
pnpm install
cp apps/web/.env.example apps/web/.env
```

Set `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and `APP_ORIGIN=http://localhost:3000` in `apps/web/.env`. For remote PostgreSQL, use `sslmode=verify-full`. Add both development Clerk keys (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`) to the ignored `apps/web/.env.local`; add `OPENAI_API_KEY` there if you want to use Guido. Configure Clerk for `http://localhost:3000`.

Apply migrations and start the web app:

```sh
pnpm db:migrate
pnpm dev
```

Visit [http://localhost:3000](http://localhost:3000). The root route is a public landing page. Sign in or sign up to open `/home`. Dataset tools live at `/datasets`; they are disabled by default and require separate administrator provisioning.

See [local development](docs/development.md) for environment variables, worker setup, database guidance and verification details.

## Common commands

Run these from the repository root:

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the web app |
| `pnpm build` | Build workspace packages and the web app |
| `pnpm lint` | Check workspace code with Biome |
| `pnpm typecheck` | Generate Next.js route types and check TypeScript |
| `pnpm test` | Run workspace Vitest suites |
| `pnpm db:generate` | Generate Drizzle migrations after schema changes |
| `pnpm db:migrate` | Apply journaled database migrations |
| `pnpm db:studio` | Open Drizzle Studio |

Database tests can create or change fixture tables. Use an isolated test database and follow the database variables required by each suite in the [verification guide](docs/development.md#verification).

## What is included

- **Workspace and identity:** Clerk authentication, workspaces, memberships, preferences and invitation APIs.
- **Guido:** streamed chat with retry and cancellation, PostgreSQL history, and optional answers grounded in an authorized post dataset. General chat cannot edit workspace records, publish posts or generate media.
- **Marketing tools:** Brand, Intelligence, Planning, Creative, Publishing, Advertising, Performance, Billing and Provisioning modules. Connected providers, credentials, permissions and workers determine which actions are available.
- **Dataset pipeline:** recording ingestion, extraction jobs, review, search, grounded answers and export. It needs separately configured storage, permissions, model access and a worker. See the [dataset operations guide](docs/dataset-pipeline-operations.md).

Guido chats use `/home/:id`; planning conversations use `/home/planning/:id`. Dataset access at `/datasets` has its own membership and authorization requirements.

## Project structure

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js app, API routes, domain modules and database migrations |
| `packages/env` | Shared server and dataset environment validation |
| `packages/datasets` | Dataset contracts, parsing and offline evaluation |
| `packages/datasets-infrastructure` | Dataset storage, AI adapters, media processing and workers |
| `ops/brand-jobs` | Cloudflare Worker for Brand refresh and Creative media recovery |
| `docs` | Developer guides, operations runbooks and verification records |

See the [architecture guide](docs/architecture.md), [documentation index](docs/README.md), [product behavior](apps/web/PRODUCT.md) and [visual system](apps/web/DESIGN.md).

## Workers and deployment

Workers run as separate processes; `pnpm dev` does not start them. The dataset worker, Brand refresh runner, Creative runner, Intelligence worker and invitation delivery command are listed in [local development](docs/development.md#worker-commands). Review each runner's configuration before starting it.

The web app has Vercel configuration. Dataset media processing and scheduled Brand/Creative jobs run separately. Deploying the web app does not run workers or apply migrations. See the [Brand scheduler runbook](ops/brand-jobs/README.md) and the [dataset operations guide](docs/dataset-pipeline-operations.md).

## Browser verification

For real browser journeys, use the project-local [verify-slowlane skill](.cursor/skills/verify-slowlane/SKILL.md) and choose a recipe from its [feature map](.cursor/skills/verify-slowlane/features/README.md). The [verification guide](docs/verification/README.md) covers setup, provider opt-ins, evidence and cleanup. The [Identity UI harness](apps/web/test-harness/README.md) provides deterministic checks with mocked Clerk and API responses.

## Contributing

Track work in [GitHub Issues](https://github.com/f1shyfang/pitstop/issues) and the [Fastlane delivery project](https://github.com/users/f1shyfang/projects/2). Follow the [issue-tracking workflow](docs/issue-tracking.md). New branches use the `MichaelF/` prefix.
