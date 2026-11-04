# Architecture and persistence

Checked against repository source on **5 November 2026**. Runtime composition and feature configuration remain the authority for availability.

## Application and packages

`apps/web` serves Next.js App Router pages and Node.js API handlers. The public landing page is `src/app/page.tsx`; the workspace shell is reached through the catch-all page. `src/proxy.ts` applies Clerk protection, with explicit public and service-route handling. The root layout supplies Clerk and the application Workspace provider.

Domain code lives under `apps/web/src/modules`: Identity, Brand, Intelligence, Planning, Creative, Publishing, Advertising, Performance, Billing, Provisioning, Chat, Datasets and Users. Shared infrastructure under `src/lib` provides authentication, API errors/guards, audit, jobs, database access and runtime composition. Inspect `src/lib/composition-root.ts` and the specialized chat/dataset/media composition files when tracing an endpoint into its adapters.

The shared packages separate dataset contracts (`@repo/datasets`), adapters and worker implementation (`@repo/datasets-infrastructure`), and environment validation (`@repo/env`). They export TypeScript source consumed by the application and tooling.

## Data ownership

PostgreSQL holds canonical application records. The main database wrapper uses Drizzle with postgres.js; `AppTx` is the actual Drizzle transaction type. Cross-domain work that requires atomic authorization and writes must use the supplied transaction and the domain's locking protocol. Do not replace these with independent connections or caller-supplied authorization snapshots.

Identity maps Clerk subjects to actors and owns workspaces, membership and preferences. Dataset workspaces have their own Clerk-ID memberships. Identity/Dataset bindings explicitly connect those authorities; matching names or Clerk organizations do not create a binding. See the [bridge checkpoint](identity-foundation-integration.md) for the authorization and locking rationale.

Chat history is persisted separately and scoped by Clerk user and selected workspace. A conversation version and generation lock prevent stale concurrent writes. General Relay chat uses the OpenAI provider through the AI SDK, without action tools. The post-library branch uses dataset retrieval and rechecks access when reading retained answers. Relay chat routes (`/home/:id`) and planning conversation routes (`/home/planning/:id`) remain distinct.

Some retained replica views and preferences still use fixtures or browser state. Consult the owning component and API before assuming that a displayed balance, catalog entry or action represents a live provider integration.

## Migration authority

`apps/web/drizzle.config.ts` enumerates all domain schemas. **Only entries in `apps/web/drizzle/meta/_journal.json` are applied by the migration command.** Numeric filename order alone is not the migration chain.

The current journal contains fourteen entries:

| Journal order | Migration | Purpose |
| --- | --- | --- |
| 0 | `0000_create_users` | Initial users |
| 1 | `0001_sudden_salo` | Initial schema evolution |
| 2 | `0002_wakeful_mongu` | Dataset foundation, including pgvector |
| 3 | `0003_identity_foundation` | Identity persistence and Clerk-subject mapping |
| 4 | `0004_identity_dataset_bridge` | Explicit workspace binding |
| 5 | `0005_chat_history` | Persisted Relay conversations |
| 6 | `0006_recovery_domains` | Reconciled marketing domain schemas |
| 7 | `0013_brand_demo_refresh_admission` | Brand demo refresh admission |
| 8 | `0014_billing_pilot_storage_enrollment` | Pilot storage enrollment |
| 9 | `0015_publishing_scheduling` | Publishing scheduling |
| 10 | `0016_publishing_review_authors` | Publishing review authors |
| 11 | `0017_relay_spending` | Relay spending accounting |
| 12 | `0018_relay_pricing_validation` | Relay pricing validation |
| 13 | `0019_generated_output_capacity` | Generated output capacity |

Older domain SQL files remain historical fixtures. Do not apply every SQL file manually or renumber published migrations. Use the combined schema/snapshot and preserve database constraints that need explicit SQL, including deferred owner-membership constraints. Migration tests cover fresh installs and upgrades; native database tests are still needed for multi-connection behavior.

## Background work and media

The web app accepts requests and records durable work. Dataset extraction runs in a separate long-lived worker with leases, heartbeats and generation fencing. It requires FFmpeg/FFprobe, Python/OpenCV and access to the same database and private storage. Local disk is suitable only when web and worker share persistent storage; ephemeral web deployments need the S3-compatible adapter. See [dataset operations](dataset-pipeline-operations.md).

Creative media has independent storage, quota, decoder and recovery adapters. Brand refresh and Creative media recovery can be invoked by the scheduled Worker under `ops/brand-jobs`. Scheduling and internal-job scopes must be configured separately from the web deployment. Other domain worker/runner entry points are listed in [local development](development.md#worker-commands).

## Capability boundaries

An API route, schema or test fixture establishes an implementation surface, not live provider availability. Provider configuration, current permissions, quotas, source rights and worker deployment are checked by the relevant owner. The social-post generation capability endpoint still exposes missing integrations; its policy/SDK implementation record should not be read as proof of paid generation dispatch.

Use [dated verification records](verification/) for revision-specific evidence and [the documentation index](README.md) to distinguish current references from planning and recovery records.
