# Production rebuild on Supabase

The user authorized a fresh production rebuild from the 233-post JSONL and
switching the app and worker on November 5. Neon data does not need preservation.
This supersedes the earlier dump-and-restore plan and its source-export gate.

## Predicate and checklist

High rigor because this replaces the production database. Completion requires
the production web and worker to use target `vzqdvjlhkagxqwmqcwtm`, all 233
source posts and embeddings to be present, authenticated corpus access and
search to work, and anonymous Data API roles to have no application data access.

- [x] Frame the rebuild scope and preserve unrelated working-tree edits.
- [x] Ground all PostgreSQL consumers and design verified TLS startup trust.
- [x] Start from production source `53ebf58a89e815904c9a847a945dd370862f09cb`.
- [x] Apply all 16 Drizzle migrations to the empty target.
- [x] Import 233 posts and index 233 embeddings in four batches.
- [x] Enable RLS and revoke application object access from Data API roles.
- [x] Verify positive TLS and rejected hostname, missing CA and malformed CA.
- [x] Verify unchanged Heroku image against Supabase and resume the worker.
- [x] Verify the production Vercel runtime and authenticated browser behavior.
- [x] Verify repeat import reuses everything without more embedding requests.
- [x] Capture final evidence and independent review.

## Source and destination

Source JSONL is the byte-identical corpus from Git commit
`10bf1d30e634c2ad13881ac3445f6fd60a22f1b0`, path
`apps/web/.dataset-storage/X_posts_only_complete_distinct.jsonl`.
SHA-256 is `97bb4a8bea699da3714be1bf35d208e5b5e87d1e2bda932b2d3e53c8f38285a9`.
The local copy validated as 233 distinct complete X records, 963,054 bytes.

Target project is `vzqdvjlhkagxqwmqcwtm`, PostgreSQL 17.11, Tokyo. The IPv4
session pooler is `aws-0-ap-northeast-1.pooler.supabase.com:5432`.
Both connection variables use `sslmode=verify-full`. The server-only login is
`slowlane_owner`, which owns application objects and has no superuser or
BYPASSRLS attribute. Table-owner access supports existing Clerk authorization;
no Supabase browser database access was introduced. Clerk and R2 are retained.

The corpus workspace is `9718f998-a08e-45ec-bfcd-92832e4fb7a0`; its source is
`7411e0c0-b8ba-5c65-a5c1-a789233734b6`. The signed-in production Michael Clerk
account is the dataset administrator. No customer users or Neon rows were copied.
An initial bootstrap used the Michael subject from the local development Clerk
instance. After real production bootstrap identified the production subject,
that subject received the membership and the development membership was disabled.
Exactly one active administrator remains. The disabled membership is retained
as an operational record; no development account retains corpus access.

## TLS design and reproduction

Two independent architecture candidates converged on a Node startup preload.
The independent judge selected candidate B, 24/25 versus A's 23/25, for its
explicit CA validation. A's deployed-runtime gates were retained. This keeps
the existing image and all PostgreSQL constructors, including Drizzle tooling.

`ops/database-trust.mjs` is the readable source. Generate `NODE_OPTIONS` using
`node scripts/database-trust-option.mjs`, preserving pre-existing unrelated
flags. Set `DATABASE_SSL_CA` to the official public PEM. Configure both values
before Node starts; the generated data import executes without requiring a
file inside the existing image. It augments process-wide default trust and
retains hostname and certificate verification. Node >=24.5 or >=22.19 is
required. The worker image declares Node 24.22.1.

Official CA was obtained from the download URL used by Supabase's dashboard:
`https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt`.
Its SHA-256 certificate fingerprint is
`80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`.
It expires April 26, 2031. Rotate the CA configuration and restart both consumers
when Supabase changes its trust chain. Never set `NODE_TLS_REJECT_UNAUTHORIZED=0`.

`node --test ops/database-trust.test.mjs` verifies that default root certificate
identities survive and missing/malformed PEM fails before entrypoint execution.
A real postgres-js query to the target succeeded under the preload; the same
client with `servername=wrong-host.invalid` failed with
`ERR_TLS_CERT_ALTNAME_INVALID`.

## Schema and security

The original 16-entry Drizzle journal created 196 application tables.
The management connection created `vector` in `extensions`; the application
role uses `search_path=public,extensions` so vector and pgcrypto functions work.
Temporary database CREATE permission was revoked after migration. Future
Drizzle runs need that operator-managed permission temporarily, even when the
`drizzle` schema already exists.

Run `ops/supabase-security.sql` as the project administrator after migrations.
It enables RLS for application tables, revokes anon/authenticated grants, sets
future default grants, and pins mutable application function search paths.
It preserves existing explicitly configured function search paths. The backend
continues enforcing its existing Clerk and workspace policies. No new browser
RLS policy has been granted. Readiness checks found zero public tables without
RLS and zero application tables accessible to anon or authenticated roles.

## Operational notes

Neon is untouched. The source quota block no longer gates this rebuild. Older
Neon-only settings, chats and operational history are intentionally discarded.
The new application database retains the existing owner identity provider.

Production web is Vercel project `prj_0WTrQdcPXWemKcLCQkbNLtZ6SsIc`.
Worker is Heroku `slowlane-datasets`. Both database variables and TLS startup
configuration were updated. The existing image reported Node 24.22.1 and read
233 posts as `slowlane_owner` in detached probe `worker.2946`, which exited zero.
The long-running worker resumed at 00:52:29 UTC and remained up. Target query
statistics recorded increasing worker claim counts, 50 to 121, while no new
claim errors appeared in its logs. No artificial paid ingestion job was created.

Early one-offs failed because the container app has no web process image and a
complex shell command failed parsing. A detached worker-image probe with a
direct Node entrypoint resolved those probe issues. A local CLI upload was
canceled before deployment when it included source video assets. The initial
production switch instead redeployed existing Git-linked production source.

Vercel's CLI env-update command attempted to send the unchanged key for sensitive
variables and was rejected. Updating only `value` through the authenticated
project environment API succeeded, preserving the original sensitive type and
production target. Secret values remain only in protected temporary files and
hosting configuration, never these artifacts.

Rolling back to Neon would reinstate its quota outage and omit new Supabase
writes. Keep Supabase as the system of record; fix a failed deployment using
the same target rather than treating a URL reversal as a safe data rollback.

## Pricing initialization discovered during browser verification

The first semantic search failed closed with `AI_PRICING_UNVERIFIED`. The fresh
database had no current receipt, and the public documentation had changed its
reviewed modifier section. Direct comparison of all four current official
sources found unchanged Luna details, Luna prices, embedding prices and
embedding limits. Only two modifier sentences differed: the date prefix for
the already-active FedRAMP uplift was removed, and an unrelated GPT-5.6 Sol
promotion was extended to November 30.

The source change updates only the reviewed modifier fingerprint and two
fixture sentences. An independent reviewer recomputed the fingerprint and
checked the live documents. All rate ceilings, model selections, dollar limits,
receipt expiry and refusal rules remain unchanged. The live normal refresh
function verified those sources and recorded a 72-hour receipt. It did not
seed a synthetic approval or modify spending balances. Seventeen pricing and
spending tests passed. Dataset infrastructure typecheck passed.

The repaired web deployment was built from a staged copy of the exact
production source plus the reviewed changes, excluding recording media and
ignored local data. Deployment `dpl_EyiqLjsmptmGnCWxMPs9HhxksPW2` reached READY
and was promoted to the production domain. This avoids deploying the unrelated
dirty original checkout. The initial configuration-only cutover was deployment
`dpl_13PhCKJ1C6ABKRH7MjUSWWry3RRU`.

## Product and copy verification

- Repeat admission reused all 233 posts and performed zero new embedding batches.
- The signed-in owner created the Slowlane workspace through the normal UI;
  its saved row was corroborated in Supabase.
- The library displayed 233 imported, 233 available and 233 indexed posts.
- Keyword search for strawberry picking returned the expected Chris Yoo post.
- Semantic search for an agricultural model running in the cloud returned
  that same post as the first result.
- Ask Relay returned a live `gpt-6-luna` answer about the cloud example with
  878 input and 78 output tokens. Read source 1 opened the expected text
  and immutable post/revision identifiers.
- Security advisors reported no issues after application hardening.

Retained evidence lives in `supabase-rebuild-20261105/` beside this report.
It includes import/reimport receipts, TLS controls, security output, worker
logs and counters, pricing refresh and the real production citation screenshot.
No cookies, API keys, database passwords or session tokens are retained there.

The local trust tests now use the separately supplied public Supabase CA and
assert its fingerprint is added. The original test used an already trusted
root, so a no-op preload could pass; independent review caught that weak
observation and the test was corrected. Three trust tests pass, and focused
Biome checks pass. No broad application refactor is part of this rebuild.

## Independent review and limits

Reviewed by `gpt-6.1-sol`. No blocking correctness or secret-retention issue was
found. Its earlier findings led to the corrected CA test, retained membership
correction and clearer failed-attempt evidence.

Worker proof covers its existing image, target connection and continued claim
polling. New recording extraction was not tested. Semantic search and the
cited answer passed before the final pricing-source deployment was promoted;
the final promoted release was reloaded and checked for counts and keyword
search. Those other journeys were not all repeated after promotion. No
independent transcript-export tool was available; the review checked retained
artifacts and the observed tool results.

Prove It Works required the real signed-in search and citation checks.
Foundational Thinking put schema and corpus verification before cutover.
Sequence Work into Verifiable Units isolated trust, schema, import and runtime
gates. Fix Root Causes led to reviewing the stale pricing fingerprint rather
than weakening the pricing gate or inventing an approval receipt.
