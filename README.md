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

The UI reproduces the observed `harbourhack` workspace with 610 credits and an ended plan. Brand edits, captions, preferences, and other supported local edits use browser storage. The workspace fixture is independent of your signed-in Fastlane account. Media generation, social publication, billing, invitations, and account-security actions require live integrations; the interface identifies those boundaries rather than executing them.

Captured media origins are recorded in `apps/web/public/media/PROVENANCE.json`. The app's product and visual-system records are `apps/web/PRODUCT.md` and `apps/web/DESIGN.md`.

## Social post datasets

The internal `/datasets` workspace adds recording ingestion, asynchronous extraction with the Vercel AI SDK, evidence-backed review, hybrid retrieval and dataset export. It is disabled by default and requires trusted workspace provisioning, private storage and a separate media worker. See [setup, verification and production prerequisites](docs/dataset-pipeline-operations.md).

## Relay chat

Relay uses Vercel AI SDK 7 (`useChat`, `DefaultChatTransport`, and streaming UI messages) with the OpenAI provider. Set `OPENAI_API_KEY` in the ignored `apps/web/.env.local`; `CHAT_MODEL` optionally overrides the default `gpt-6.1-sol`. Production needs the same server-side environment variables configured in its hosting environment.

Send from Home, Studio, or a new chat. Replies stream in place, Stop cancels a response, and Try again retries a failed response. Conversations are stored in PostgreSQL, scoped to the signed-in Clerk user and selected workspace, and sync across devices using the same account. The sidebar shows the 30 most recent conversations (eight at a time); older conversations remain available by URL. History refreshes on window focus and every ten seconds. Existing browser-only chats import automatically without overwriting newer database history; the local copies remain as backups. The API requires authentication and validates text-only messages and conversation size. Relay drafts content and plans; media attachments, generated images/videos, publishing, and workspace data access are not connected.


Apply the chat-history schema with `pnpm db:migrate` before running this version. Every deployment must use the same PostgreSQL database and Clerk instance for cross-device history. The chat API saves submitted messages before generation and saves assistant replies on the server, including partial replies when a stream is cancelled. Version checks reject simultaneous or stale device updates rather than overwriting conversations; abandoned generation locks expire after two minutes. Database failures are shown in the UI. Browser storage is only used to import older chat history, never as the source of truth for new messages.

### Reconciled recovery migrations and native tests

The migration journal preserves main's six applied migrations, then applies
`0006_recovery_domains.sql` for Brand, Intelligence, Planning, Creative, Publishing,
Advertising, Performance, Billing and Provisioning. The older domain SQL files
remain as immutable historical test fixtures; only journal entries are deployed.
The schema generator includes every domain and the combined snapshot.

`pnpm test` runs embedded migration tests for both fresh databases and upgrades
from main, including preserving existing chat history. CI also sets
`TEST_DATABASE_URL_UNPOOLED` to its isolated `test_fastlane` PostgreSQL database.
The historical Billing native suites require separate explicit variables:
`BILLING_CAPTURE_TEST_DATABASE_URL`, `BILLING_CAPTURE_TERMINAL_TEST_DATABASE_URL`,
and `BILLING_SUMMARY_TEST_DATABASE_URL`. Their original database identity and
port guards still apply; they are not enabled by the generic CI database URL.
Other historical native fixture authority requirements remain in their tests.

Relay chats retain `/home/:id`; workspace planning conversations use
`/home/planning/:id` so both histories remain accessible.

## Work tracking

Use [GitHub Issues](https://github.com/f1shyfang/fastlane-proj/issues) and the
[Fastlane delivery project](https://github.com/users/f1shyfang/projects/2).
See [the tracking workflow](docs/issue-tracking.md) for intake, triage, acceptance,
and project synchronization.
