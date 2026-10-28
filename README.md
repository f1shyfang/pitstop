# Next.js + PostgreSQL workspace

A pnpm monorepo starter with a Next.js App Router application and shared environment package.

## Requirements

- Node.js 24.22.1
- pnpm 12.14.0
- PostgreSQL for database migrations and application data

## Install and configure

```sh
pnpm install
cp apps/web/.env.example apps/web/.env
```

Set `DATABASE_URL` in `.env` to a PostgreSQL connection string. The application build uses this variable when validating its environment. A local example is included in `apps/web/.env.example`; remote databases must include `sslmode=verify-full`.

## Run locally

```sh
pnpm dev
```

## Database commands

Database commands are provided by the `@repo/web` workspace package:

```sh
pnpm db:generate
pnpm db:migrate
pnpm db:studio
```

## Quality checks

```sh
pnpm lint
pnpm format
pnpm typecheck
pnpm test
pnpm build
```

## Fastlane replica

Open `/home` (or `/`) after starting the web app. The replica includes Home and chats, Strategy and calendar, campaign planning, Studio's 46 format entries and creation forms, the 24-post Library, Influencers, Radar, Analytics, all Brand tabs, referrals, Support, and Settings.

The UI reproduces the observed `harbourhack` workspace with 610 credits and an ended plan. Brand edits, captions, preferences, and other supported local edits use browser storage. The workspace fixture is independent of your signed-in Fastlane account. AI generation, social publication, billing, invitations, and account-security actions require live integrations; the interface identifies those boundaries rather than executing them.

Captured media origins are recorded in `apps/web/public/media/PROVENANCE.json`. The app's product and visual-system records are `apps/web/PRODUCT.md` and `apps/web/DESIGN.md`.

## Social post datasets

The internal `/datasets` workspace adds recording ingestion, asynchronous extraction with the Vercel AI SDK, evidence-backed review, hybrid retrieval and dataset export. It is disabled by default and requires trusted workspace provisioning, private storage and a separate media worker. See [setup, verification and production prerequisites](docs/dataset-pipeline-operations.md).
