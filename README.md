# Slowlane

Slowlane is a marketing workspace with Relay chat, brand management, campaign planning, creative workflows and an internal social-post dataset pipeline. It is a pnpm monorepo built with Next.js 16, React 19, PostgreSQL/Drizzle and Clerk.

This README describes the checked-in implementation as of **5 November 2026**. Provider-dependent features require their own configuration; source code and fixture tests alone do not establish production readiness.

## Get started

Use **Node.js 24.22.1**, **pnpm 12.14.0**, and a development PostgreSQL database with permission to install the `vector` extension.

```sh
pnpm install
cp apps/web/.env.example apps/web/.env
```

In `apps/web/.env`, configure `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and `APP_ORIGIN=http://localhost:3000`. Remote PostgreSQL URLs must include `sslmode=verify-full`. Put Clerk credentials for your development instance and optional provider secrets in the ignored `apps/web/.env.local`. See [local development](docs/development.md) for environment loading and authentication details.

Apply the checked-in migrations to your development database, then start the app:

```sh
pnpm db:migrate
pnpm dev
```

Open [localhost:3000](http://localhost:3000). `/` is the public landing page; sign in or sign up to enter `/home`. `/datasets` is a separate internal workspace, disabled by default and requiring explicit administrator provisioning.

## Commands

Run these from the repository root:

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the web application |
| `pnpm build` | Build workspace packages; web build also bundles the Creative decoder |
| `pnpm lint` | Run workspace Biome checks |
| `pnpm format` | Rewrite formatting in workspace packages |
| `pnpm typecheck` | Generate Next.js route types and check workspace TypeScript |
| `pnpm test` | Run workspace Vitest suites |
| `pnpm db:generate` | Generate Drizzle migration artifacts after schema changes |
| `pnpm db:migrate` | Apply journaled migrations using the direct database URL when supplied |
| `pnpm db:studio` | Open Drizzle Studio |

Database tests can create or alter fixture tables. Use isolated test databases and the explicit variables required by each native suite. See [verification guidance](docs/development.md#verification).

## Verification skills

Use the project-local [verify-slowlane skill](.cursor/skills/verify-slowlane/SKILL.md) to launch an isolated app and drive real browser journeys. Ask your agent to load that file, then select a recipe from its [feature map](.cursor/skills/verify-slowlane/features/README.md).

The recipes cover landing/auth navigation, workspace identity, Relay chat, Studio/Library, campaign review and approval, and Publishing scheduling with Calendar persistence. The [verification guide](docs/verification/README.md) explains setup, anonymous and authenticated runs, live Relay opt-in, synthetic producer prerequisites, evidence and cleanup.

These journeys complement the quality checks above. The [existing Identity UI harness](apps/web/test-harness/README.md) uses mocked Clerk and API responses for component/layout regressions; use the verification skill for real Clerk sessions and application API/database proof.

## Current capabilities

- **Identity:** Clerk-backed actor provisioning, workspaces, memberships, preferences and invitation lifecycle APIs. Invitation delivery needs explicit configuration. Dataset workspace access uses a separate membership model and an explicit Identity binding where required.
- **Relay:** streamed text replies, cancellation/retry and PostgreSQL chat history scoped by Clerk user and selected workspace. Set `OPENAI_API_KEY`; `CHAT_MODEL` defaults to `gpt-6.1-sol` in the code. Cross-device history requires the same database and Clerk instance. Version checks reject stale updates.
- **Post library:** Relay can answer from an authorized dataset corpus with source citations. This path uses dataset retrieval and model configuration; historical source access is rechecked when answers are read. General chat has no tools for editing workspace records, publishing or generating media.
- **Marketing domains:** Brand, Intelligence, Planning, Creative, Publishing, Advertising, Performance, Billing and Provisioning have modules, schemas and API surfaces. Provider availability, credentials, workspace permissions and operational workers determine which actions can execute. Some UI surfaces retain fixture or local state; the original replica is not a complete description of current persistence.
- **Datasets:** recording ingestion, durable extraction jobs, review, retrieval, grounded answers and export. Enable only after storage, memberships, source permissions, model allowance and a separate worker are configured. Follow the [dataset operations runbook](docs/dataset-pipeline-operations.md).
- **Social-post generation:** policy/SDK components and a capability endpoint exist, but the endpoint still reports missing owner integrations. See the [implementation checkpoint](docs/social-post-generation-implementation.md) before wiring generation dispatch.

Relay chats use `/home/:id`; planning conversations use `/home/planning/:id`.

## Repository map

| Path | Responsibility |
| --- | --- |
| `apps/web` | Next.js application, API routes, domain modules, Drizzle migrations and test harnesses |
| `packages/env` | Shared server and dataset environment validation |
| `packages/datasets` | Dataset domain contracts, corpus parsing and offline evaluation |
| `packages/datasets-infrastructure` | Dataset persistence, storage, AI adapters, media processing and workers |
| `ops/brand-jobs` | Scheduled Cloudflare Worker for Brand refresh and Creative media recovery |
| `docs` | Developer references, runbooks, plans and dated verification evidence |

See the [architecture reference](docs/architecture.md) and [documentation index](docs/README.md). Product and visual records are [PRODUCT.md](apps/web/PRODUCT.md) and [DESIGN.md](apps/web/DESIGN.md); captured media origins are in [PROVENANCE.json](apps/web/public/media/PROVENANCE.json).

## Verification data

The captured `harbourhack` workspace, 610-credit balance and 24-post Library are historical visual references, not seed data for a fresh database. Authenticated verification creates its workspace and application records through the UI. Campaign review, approval and scheduling use persisted backend state; external account, Billing and ready-media prerequisites for the isolated scheduling proof are explicitly synthetic. See the verification guide for what each journey proves.

## Deployment

The web application has Vercel configuration; dataset media work runs separately using [Dockerfile.dataset-worker](Dockerfile.dataset-worker) and [heroku.yml](heroku.yml). Brand refresh and media recovery scheduling are documented in the [Brand scheduler runbook](ops/brand-jobs/README.md). Deploying the web app does not start these workers or apply database migrations.

Production `*.vercel.app` requests redirect to `https://slowlane.michaelfeng.me` in the checked-in Next.js configuration. Configure `APP_ORIGIN` and Clerk for the actual origin. Keep server credentials in the host secret manager.

The documented Vercel project policy is automatic production deployment from `main` with automatic feature previews disabled. That policy is a project setting, not enforced by this repository. Check the current setting before relying on it. For a preview, create a deployment from the pushed feature branch or commit in the Vercel dashboard and select the Preview target. Recreate the preview after relevant changes.

## Work tracking

Use [GitHub Issues](https://github.com/f1shyfang/fastlane-proj/issues) and the [Fastlane delivery project](https://github.com/users/f1shyfang/projects/2). Follow the [tracking workflow](docs/issue-tracking.md). New branches on this computer use the `MichaelF/` prefix.
