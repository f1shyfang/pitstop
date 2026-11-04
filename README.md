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

## Verification skills

Use the project-local [verify-slowlane skill](.cursor/skills/verify-slowlane/SKILL.md) to launch an isolated app and drive real browser journeys. Ask your agent to load that file, then select a recipe from its [feature map](.cursor/skills/verify-slowlane/features/README.md).

The recipes cover landing/auth navigation, workspace identity, Relay chat, Studio/Library, campaign review and approval, and Publishing scheduling with Calendar persistence. The [verification guide](docs/verification/README.md) explains setup, anonymous and authenticated runs, live Relay opt-in, synthetic producer prerequisites, evidence and cleanup.

These journeys complement the quality checks above. The [existing Identity UI harness](apps/web/test-harness/README.md) uses mocked Clerk and API responses for component/layout regressions; use the verification skill for real Clerk sessions and application API/database proof.

## Vercel deployments

The `slowlane` Vercel project deploys `main` to production automatically.
Automatic feature branch previews are disabled at the project level
(`previewDeploymentsDisabled: true`) to conserve the build allowance. Opening a
PR, marking it ready for review, or pushing more commits does not request a preview.

When a PR is ready to merge, create a preview manually:

1. Open the `slowlane` project in Vercel and select **Deployments → Create Deployment**.
2. Enter the PR's full feature branch name (for example, `MichaelF/my-feature`)
   or its latest commit SHA, selecting the feature branch configuration if prompted.
3. Confirm the target is **Preview**, then create the deployment and test its URL.
4. If the PR changes, manually deploy the new commit when it is ready to test again.
5. Merge the reviewed PR into `main` to trigger the automatic production deployment.

Use [Vercel's Git-reference deployment workflow](https://vercel.com/docs/git#creating-a-deployment-from-a-git-reference)
to build the pushed PR code. The preview policy is a live project setting and
also covers existing branches; no separate staging or preview branch is required.

## Fastlane replica

Open `/home` (or `/`) after starting the web app. The replica includes Home and chats, Strategy and calendar, campaign planning, Studio's format catalog and creation forms, Library, Influencers, Radar, Analytics, all Brand tabs, referrals, Support, and Settings.

The captured `harbourhack` workspace, 610-credit balance and 24-post Library are historical visual references, not seed data for a fresh database. Authenticated verification creates its workspace and application records through the UI. Campaign review, approval and scheduling use persisted backend state; external account, Billing and ready-media prerequisites for the isolated scheduling proof are explicitly synthetic. See the verification guide for what each journey proves.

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
