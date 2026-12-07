# Pitstop

> **Every good marketing campaign needs a pitstop.**
> Pitstop is a marketing workspace for brands, campaign planning, content creation and social scheduling — driven by Guido, an AI assistant that streams answers and grounds them in your own post library. Built as a pnpm monorepo on Next.js 16, React 19, PostgreSQL and Drizzle.

[![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square)](https://nextjs.org)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square)](https://www.typescriptlang.org)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-pgvector-4169E1?style=flat-square)](https://www.postgresql.org)
[![Clerk](https://img.shields.io/badge/Auth-Clerk-6C47FF?style=flat-square)](https://clerk.com)
[![Runtime](https://img.shields.io/badge/Runtime-Node_24.22.1-black?style=flat-square)](https://nodejs.org)
[![Tests](https://img.shields.io/badge/Tests-Vitest-6E9F18?style=flat-square)](#testing)

---

## Demo & Visual Preview

<p align="center">
  <img src="docs/assets/pitstop-tour.gif" alt="Screen recording: the Pitstop landing page, Clerk sign-in, workspace creation, Studio format catalog, a saved Brand name, and the Guido composer" width="100%">
  <br>
  <sub><b>▶ Recorded against a local run: landing page → real Clerk sign-in → workspace created → Studio catalog → Brand detail saved → Guido composer. No mocked auth or mocked API responses.</b></sub>
</p>

<p align="center">
  <img src="apps/web/public/pitstop-workspace.png" alt="The authenticated Pitstop workspace: sidebar navigation, Home summary, and the Guido assistant entry point" width="80%">
</p>

---

## The Vision

Marketing tools split the work in two: a dashboard where nothing is written for you, and a chatbot that writes confidently about a brand it has never seen. Connecting them means copy-pasting your own positioning into a text box and hoping the output is on-message.

**Pitstop** changes the paradigm:

1. **Instant, persistent conversation:** Guido streams replies over the AI SDK, persists every turn in PostgreSQL, and reopens exactly where you left off — Stop keeps the partial output instead of throwing it away.
2. **Grounded, not just generative:** answers can be grounded in an authorized post dataset with vector retrieval, so "what worked for this audience" is answered from indexed posts rather than invention. Chat cannot edit workspace records, publish posts or generate media — those stay explicit human actions.
3. **Modular, with real approval gates:** Strategy, Studio, Library, Calendar, Radar, Analytics, Brand, Advertising and Performance share one workspace; a placement must be reviewed and explicitly approved before it is scheduled, and the approved brief stays immutable.

---

## Architecture

```mermaid
flowchart TD
    subgraph Client ["Client / Frontend"]
        UI["Next.js App Router shell<br/>Home · Strategy · Studio · Library · Calendar · Analytics"]
        PROXY["src/proxy.ts<br/>Clerk route protection"]
    end

    subgraph Core ["Core Runtime / Backend"]
        API["API routes + domain modules<br/>apps/web/src/modules"]
        COMP["Composition root<br/>src/lib/composition-root.ts"]
        GUARD["Auth guards · audit · jobs<br/>transaction-scoped authorization"]
    end

    subgraph External ["External Models / Tools / Storage"]
        MOD["OpenAI via AI SDK<br/>chat + embeddings + vision"]
        DB[("PostgreSQL 17 + pgvector<br/>Drizzle ORM · journaled migrations")]
        S3["Private media storage<br/>S3-compatible / R2"]
        WORKER["Durable workers<br/>dataset · intelligence · creative · brand"]
        CRON["Cloudflare Worker<br/>ops/brand-jobs"]
    end

    UI --> PROXY
    PROXY -->|Authenticated request| API
    API --> GUARD
    GUARD --> COMP
    COMP -->|Prompt / retrieval| MOD
    MOD -->|Stream + tokens| API
    API -->|Writes| DB
    DB -->|History · retrieval results| API
    WORKER -->|Leases · heartbeats| DB
    WORKER -->|Media| S3
    CRON -->|Scheduled refresh / recovery| WORKER
    GUARD -->|Internally delegated work| WORKER
    API -->|Result| UI
```

Chat history is scoped by Clerk user and selected workspace, with a conversation version and generation lock so concurrent writes cannot clobber each other. Dataset extraction runs in a separate long-lived process with leases and generation fencing; ephemeral web deployments therefore need the S3-compatible adapter rather than local disk.

---

## Get started

### Requirements

- Node.js `24.22.1` and pnpm `12.14.0` (pinned in the root `package.json`)
- PostgreSQL with permission to install the `vector` extension — use an isolated development database
- Clerk keys for your local origin; `OPENAI_API_KEY` if you want Guido to answer
- Python 3 and `ffmpeg` only if you run the dataset pipeline

### Setup

From the repository root:

```sh
pnpm install
cp apps/web/.env.example apps/web/.env
```

Set `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and `APP_ORIGIN=http://localhost:3000` in `apps/web/.env`. Remote PostgreSQL URLs require `sslmode=verify-full`. Put Clerk keys and `OPENAI_API_KEY` in the ignored `apps/web/.env.local`.

```sh
pnpm db:migrate
pnpm dev
```

Visit [http://localhost:3000](http://localhost:3000). The root route is a public landing page; `/`, `/sign-in` and `/sign-up` are public, everything else needs Clerk. Sign in to reach `/home`. Dataset tools at `/datasets` are disabled by default (`DATASETS_ENABLED=false`) and need separate administrator provisioning.

Full environment variables, worker commands and verification details live in [local development](docs/development.md).

---

## Common commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the web app |
| `pnpm build` | Build workspace packages and the web app |
| `pnpm lint` | Check workspace code with Biome |
| `pnpm typecheck` | Generate Next.js route types and check TypeScript |
| `pnpm test` | Run workspace Vitest suites |
| `pnpm db:generate` | Generate Drizzle migrations after schema changes |
| `pnpm db:migrate` | Apply the migration journal |
| `pnpm db:studio` | Open Drizzle Studio |

Only migrations listed in `apps/web/drizzle/meta/_journal.json` are applied — numeric filename order alone is not the chain. Worker runners (`dataset:worker`, `intelligence:worker`, `creative:runner`, `brand:refresh-runner`) are separate processes; `pnpm dev` does not start them.

---

## What is included

- **Workspace and identity:** Clerk authentication, workspace creation and switching, memberships, preferences and invitation APIs, with explicit Identity↔Dataset bindings.
- **Guido:** streamed chat with retry and cancellation, persisted PostgreSQL history, and optional answers grounded in an authorized post dataset. General chat cannot edit workspace records, publish posts or generate media.
- **Marketing modules:** Brand, Intelligence, Planning, Creative, Publishing, Advertising, Performance, Billing and Provisioning.
- **Dataset pipeline:** recording ingestion, extraction jobs, review, vector search, grounded answers and export — with its own membership, storage, model allowance and worker.

## Testing

445 Vitest test files cover modules, API guards, UI components and migration behavior, alongside CI jobs for the main build and native PostgreSQL brand-kit checks. Some database tests create or change fixture tables: point them at an isolated test database using the variables in the [verification guide](docs/development.md#verification).

For real browser journeys, load the project-local [verify-slowlane skill](.cursor/skills/verify-slowlane/SKILL.md) and pick a recipe from its [feature map](.cursor/skills/verify-slowlane/features/README.md). For deterministic Identity checks with mocked Clerk and API responses, use the [Identity UI harness](apps/web/test-harness/README.md).

---

## Project structure

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js app, API routes, domain modules, migrations, test harness |
| `packages/env` | Shared server and dataset environment validation |
| `packages/datasets` | Dataset contracts, parsing and offline evaluation |
| `packages/datasets-infrastructure` | Dataset storage, AI adapters, media processing, workers |
| `ops/brand-jobs` | Cloudflare Worker for Brand refresh and Creative media recovery |
| `docs` | Developer guides, operations runbooks, dated verification records |

---

## Capability boundaries

An API route, schema or passing test proves an implementation surface, not live provider availability. Provider credentials, current permissions, quotas, source rights and worker deployment decide which actions actually work — enabling a feature flag alone configures nothing. Deploying the web app does not run workers or apply migrations; Creative media storage is configured separately from Dataset storage. See the [architecture guide](docs/architecture.md) and [dataset operations guide](docs/dataset-pipeline-operations.md) before assuming a displayed balance or action is live.

## Contributing

Track work in [GitHub Issues](https://github.com/f1shyfang/fastlane-proj/issues) and the [Fastlane delivery project](https://github.com/users/f1shyfang/projects/2), following the [issue-tracking workflow](docs/issue-tracking.md). New branches use the `MichaelF/` prefix. See the [documentation index](docs/README.md) for the rest.
