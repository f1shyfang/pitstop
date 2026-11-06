# Production database migration

Historical export plan. The user subsequently authorized rebuilding production
from JSONL without preserving Neon data. That rebuild and the app/worker
cutover are complete. See the [verified rebuild report](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/rebuild-prod-supabase/docs/verification/2026-11-05-supabase-rebuild.md)
and [PR 105](https://github.com/f1shyfang/fastlane-proj/pull/105). The incomplete
export verdict below describes the superseded approach, not current production.

## Checklist

- [x] Read the Principles section of poteto-mode.
- [x] Phase A. Frame the predicate, scope, blockers and rigor.
- [ ] Phase B. Design the workflow and capture the baseline. Workflow written; source SQL baseline blocked by quota.
- [ ] Phase C. Run each unit as an experiment and verify before continuing.
- [ ] Inventory production web, workers, database, extensions and credentials.
- [x] Establish authenticated access to the supplied Supabase project.
- [ ] Capture source schema, data size, writer inventory and egress baseline.
- [ ] Rehearse a copy and verify data, constraints, sequences and app behavior.
- [ ] Prepare a write freeze, final copy, configuration change and rollback.
- [ ] Cut over every production consumer and verify the deployed product.
- [ ] Phase D. Append decisions and evidence as units complete.
- [ ] Phase E. Check the whole predicate and hand back evidence and gaps.

## Definition of done

Production web and all database workers use Supabase project
`vzqdvjlhkagxqwmqcwtm`. A consistent final copy preserves application schemas,
rows, constraints, sequences and migration history. Production authenticated
reads and writes succeed. Former Neon consumers no longer generate application
traffic. Source data remains available for a rollback whose write-divergence
limits are explicit. No application table becomes publicly accessible through
Supabase's Data API. No credentials or customer data enter Git or the audit log.

## Rigor and workflow

High rigor because this changes the production system of record. Establish
access and inventory first, then baseline and verification harness, rehearsal,
final synchronization with writers stopped, cutover, product verification and
post-cutover observation. No destructive source cleanup is part of this run.

Initial estimate is six operational units spanning the web deployment, workers,
source database, target database, copy verification and rollback. Database size,
access and active writers determine duration. Checkpoint after inventory and
rehearsal preparation, before any long data transfer or production interruption.

## Evidence and decisions

The canonical append-only log is `2026-11-05-supabase-migration.tsv` beside this
document. Production values are summarized without secrets. Verdicts are
VERIFIED, NOT VERIFIED or INCONCLUSIVE.

## Inventory and current verdict

Overall migration is **NOT VERIFIED**. No data copy, production configuration
change, worker scaling, billing change or deployment has occurred.

| Item | Observed value |
| --- | --- |
| Neon production project | `empty-water-40914422`, named `slowlane` |
| Neon production branch | `br-twilight-grass-a78nziti`, named `production` |
| Neon production endpoint | `ep-bold-sky-a7zxnlem.ap-southeast-2.aws.neon.tech` |
| Source version | Project API reports PostgreSQL 18 |
| Source logical size | Branch API reports 136,495,104 bytes |
| Project network transfer | Project API reports 5,771,558,307 bytes during Nov 1 to Dec 1 period |
| Production branch network transfer | Branch API reports 5,733,300,496 bytes |
| Vercel project | `prj_0WTrQdcPXWemKcLCQkbNLtZ6SsIc`, `slowlane`, root `apps/web` |
| Production domain | `https://slowlane.michaelfeng.me` |
| Observed Vercel deployment | `dpl_cDx6BT9aQbRTH8658anJMr4YrA6f`, Ready; recheck before cutover |
| Heroku consumer | `slowlane-datasets`, `worker.1`, Basic, release v8 |
| Target | `vzqdvjlhkagxqwmqcwtm`, `slowlane`, `ap-northeast-1`, ACTIVE_HEALTHY |
| Target version | PostgreSQL 17.11, release `17.11.0.011` |
| Target baseline | No application tables in `public`; initial advisors report no issues |
| Maintenance window | User accepted a brief window in this chat |

The repository `.neon` points to `young-forest-95593920` (`nextgen-tool`), which
is not the live worker's database. Endpoint matching established the correct
production project above. An early user-input request incorrectly named that
local project; the correction was sent in chat. Do not derive production from
the local context file.

The source PostgreSQL connection returns SQLSTATE `53000` and a quota error.
The worker logs repeatedly report failure to claim work. An actual PostgreSQL
18 `pg_dump --format=custom --no-owner --no-privileges` attempt, using verified
TLS with system roots, also failed at connection startup. No usable archive was
created. See `2026-11-05-supabase-source-export.json`.

Neon's snapshot list for the correct project is empty. The only existing dump
found in the repository, Downloads or Desktop is
`.slowlane/backups/test_slowlane_backend_20261025-before-integrated-20261026.dump`.
Its archive header identifies a local PostgreSQL 18.6 test database from
October 26. Its 76 TOC entries cover early Identity tables and migration history;
it is not a production recovery artifact.

The user requested downloading a dump from Neon. The documented portable
export path is `pg_dump` against the unpooled database, which is currently
blocked. The CLI/API exposes snapshot restore within Neon but no portable
snapshot-download operation. No snapshot or branch was created.

## Runtime grounding

The web uses Drizzle with postgres-js in `apps/web/src/lib/db/index.ts` and reads
`DATABASE_URL`. Dataset composition separately selects
`DATABASE_URL_UNPOOLED ?? DATABASE_URL` for its worker. Both use ordinary
PostgreSQL. Both URLs must retain `sslmode=verify-full`. The dataset SQL expects
unqualified vector operators and functions; preserve its extension search path.
Existing code uses transaction-scoped advisory locks; no production LISTEN or
session advisory lock usage was found.

The worker polls every two seconds; hourly maintenance reads complete frame
metadata. Dataset UI polling reloads records every five seconds. These are
candidate transfer drivers from code inspection, not measured attribution.
Moving providers alone does not prove that the repeated transfers are fixed.

Vercel's environment pull returned empty values for sensitive database variables.
It establishes their presence but does not establish the actual web database
endpoint. The retained current deployment and secured Heroku configuration are
rollback inputs; web runtime identity still needs proof before cutover.

## Verification harness

`scripts/database-migration-snapshot.sql` emits JSON lines for explicit schemas
(defaults `public,drizzle`), columns, constraints, indexes, exact table counts,
sorted row-content checksums and sequence state. It uses a read-only repeatable
read transaction and returns no row payloads. The source inventory must confirm
the complete application schema allowlist first. It is a copy-integrity check,
not a complete permissions, policies, triggers, functions or extension audit.

Run it with `psql -Xq -v schemas=public,drizzle -f` and the script path. Supply
connection credentials through protected environment variables or a mode-0600
passfile, never committed files or logged arguments. Capture the source and
target after all writers stop. Compare object records, excluding snapshot
metadata, and explicitly review intentional owner/security differences. Sequence
values are not MVCC snapshots, so stopping writers is required for final parity.

An isolated PostgreSQL 17 fixture verified that the script captures every
listed record kind and detects changed content when row count remains equal.
The final check also verifies failure when a requested schema is absent. An
initial `psql` quit-code approach did not fail the process; it was replaced with
an SQL exception and the negative check then passed. Row security is disabled
for the read transaction so a role subject to RLS fails instead of silently
producing filtered checksums.
Its temporary cluster was stopped and deleted. See
`2026-11-05-supabase-snapshot-check.json`. This does not verify production data.

## Remaining execution gates

1. Restore access to the production Neon database or obtain a consistent
   production archive. No billing change is authorized by the migration itself.
2. Capture all source schemas, extensions, permissions, triggers, functions,
   sequences, constraints and migration history. Confirm the web endpoint and
   every operator/worker; inspect existing and future Vercel deployments.
3. Rehearse the PostgreSQL 18 export on PostgreSQL 17 before any production
   freeze. Use PostgreSQL 18 client tools. Do not ignore restore errors or
   assume downgrade compatibility. If source features require PostgreSQL 18,
   resolve target version support before proceeding.
4. Validate target verified-TLS session pooler connectivity, driver startup
   settings and vector search. The direct database hostname failed local DNS
   resolution; use the discovered session pooler if direct IPv6 is unavailable.
   The discovered endpoint is `aws-0-ap-northeast-1.pooler.supabase.com:5432`.
   System-CA validation failed. Obtain the official CA from Database Settings
   and configure both application and operator clients to trust it; retain
   hostname verification. An attempted public certificate URL returned 404.
   postgres-js 3.4.9 does not load arbitrary `sslrootcert` file paths from its
   URL, so an operator-only libpq configuration does not solve application TLS.
5. Establish a server-only application role and appropriate grants. Prevent
   Data API access to application tables before restoring data, including
   future default grants, views and functions. Enable RLS in exposed schemas
   without replacing the app's existing Clerk authorization model.
6. Stop and drain all writers during the accepted maintenance window. Capture
   a consistent final dump and source manifest, restore with errors fatal, and
   compare copy integrity and security. Preserve Supabase-managed schemas.
7. Update both database variables for Vercel and Heroku. Redeploy the verified
   existing production source rather than the dirty local checkout. Resume
   workers only against the target. Keep original deployments and source data.
8. Prove authenticated workspace reads/writes, vector operations, worker claims
   and deployed runtime database identity. Observe Neon for missed consumers.
   Rollback after target writes requires reverse synchronization; changing URLs
   alone would lose post-cutover writes. No deletion is in scope.

## Documentation consulted

- [Neon portable export](https://neon.com/docs/guides/export-neon-postgres-compatible).
- [Neon network transfer](https://neon.com/docs/introduction/network-transfer).
- [Neon backup and restore](https://neon.com/docs/guides/backup-restore).
- [Supabase migration guide](https://supabase.com/kb/guides/migrate-from-neon).
- [Supabase PostgreSQL connections](https://supabase.com/docs/guides/database/connecting-to-postgres).
- [PostgreSQL 18 pg_dump](https://www.postgresql.org/docs/18/app-pgdump.html).
- Supabase changelog was fetched and reviewed. Installed CLI is v2.122.0;
  the November 4 v3 breaking defaults do not apply to this installed version.

## Independent review

Reviewed by `gpt-6.1-sol`. No code-comment deletions were proposed.

The reviewer identified weak retained evidence for setup and endpoint mapping;
`2026-11-05-supabase-access-inventory.json` now captures selected configuration,
the matching source endpoint, and the target table inventory directly from CLI
JSON output. OAuth success remains a CLI-reported event; direct tool use through
the newly installed MCP was not exposed in this running chat. Authenticated
target reads used the independently authenticated Supabase CLI.

Target connectivity evidence now distinguishes the system-trust certificate
failure from the later missing-certificate file error after a failed download.
The certificate problem remains open; it has not been bypassed.

The fixture check JSON is a summary of assertions executed in this run, not a
self-contained replay harness. The retained SQL is reusable, but a future
reviewer cannot reproduce the fixture solely from that JSON. No chat transcript
read tool was available for the review, so authorization and absence of other
external writes were checked against the parent's briefing and tool results,
not an independent transcript export. These are explicit evidence limitations.

Prove It Works drove the actual dump attempt and the NOT VERIFIED verdict.
Foundational Thinking put copy verification before cutover. Sequence Work into
Verifiable Units keeps source access and rehearsal ahead of production writes.
Never Block on the Human allowed reversible preparation to continue while
maintenance-window and source-access questions were pending.
