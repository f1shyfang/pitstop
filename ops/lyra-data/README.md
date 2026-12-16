# Lyra source data and retrieval

The requested destination is the production **Slowlane Supabase** project,
`vzqdvjlhkagxqwmqcwtm`, database `postgres`. This supersedes the earlier Neon
import recorded in `receipt.json`. That historical receipt does not prove a
Supabase import. Production Supabase connection and TLS setup are documented in
`docs/verification/2026-11-05-supabase-rebuild.md` on main.

The source snapshot is `f1shyfang/lyra_hackathon`, commit
`cfd8cd45039d1f5982cb8af0d7569ffc9b12a414`, directory `data/`.
All 21 CSVs contain 458 posts and 18,662 comment rows, representing 9,344
distinct enriched comment records. Different enrichments of one comment remain
distinct. Identical records across source files retain every original location.

## Prepare and import

Requires Python 3 and `psql`. Download into ignored local storage, then validate:

```sh
python3 ops/lyra-data/download.py --destination .dataset-storage/lyra-source
python3 ops/lyra-data/import.py --source-dir .dataset-storage/lyra-source
```

The downloader pins the Git commit and checks each file's Git blob hash and byte
count. The importer validates CSV structure, post identities and comment links.
Source files and connection credentials stay outside Git.

Set `LYRA_DATABASE_URL` securely to an authorized connection for the production
Supabase project, with verified TLS and its public CA as documented in the
production rebuild record. The importing role must be allowed to create the
private `lyra_import` schema. The normal `slowlane_owner` application role has
no database CREATE permission; use the project administrator for this DDL.

```sh
python3 ops/lyra-data/import.py --source-dir .dataset-storage/lyra-source \
  --project-ref vzqdvjlhkagxqwmqcwtm --admit \
  --receipt ops/lyra-data/receipt-supabase.json
```

`--project-ref` rejects a direct or pooled connection to any other database
project before admission. The import uses one transaction and an advisory lock.
It verifies every stored row against the source. Repeating an unchanged import
reuses data; conflicting content aborts instead of being overwritten.

## Tables and access

- `lyra_import.imports`: repository, immutable source commit and import time.
- `lyra_import.files`: original CSV texts, headers, SHA-256 and Git blob hashes.
- `lyra_import.source_rows`: every parsed row with file and data-row number.
- `lyra_import.posts`: post text and all original CSV fields.
- `lyra_import.comments`: distinct enriched comments and all source locations.

Blank values and timezone-free dates stay as supplied. Company follows the
linked post, while each comment's source filename and company remain in
`sources`. Source classifications and risk labels are unverified annotations.

The schema is private, its base tables use RLS, and its views use
`security_invoker`. Browser roles `anon` and `authenticated` receive no access.
The existing `slowlane_owner` backend receives read access only, with explicit
SELECT policies. Existing Clerk and workspace authorization remains in place.
`schema.sql` manages only this separate source schema; it does not modify
application Drizzle tables.

```sql
SELECT company, count(*) FROM lyra_import.posts GROUP BY company;
SELECT company, count(*) FROM lyra_import.comments GROUP BY company;
SELECT p.post_text, c.comment_text, c.source_data->>'sentiment' AS sentiment
FROM lyra_import.posts p
JOIN lyra_import.comments c USING (commit_sha, company, post_url)
WHERE p.company = 'lyra';
```

## Search and Relay

The import is complete in Supabase. The **LinkedIn post library** workspace
`642be554-c513-5799-8c06-50b85f425476` contains all 9,802 observations across
18 bounded corpora, with 9,802 `text-embedding-3-small` vectors. The original
X library and its vectors are retained.

Original CSV archives and immutable normalized JSONL snapshots stay inside
Supabase's private `lyra_import` schema. The server's `databaseCorpusStore`
reconstructs JSONL from those snapshots and checks its exact byte size and
SHA-256 before returning source evidence. Ordinary application uploads retain
the existing storage adapter. Archival database sources are read-only;
physical removal requires an administrator purge after application revocation.

The scoped MCP import used `prepare-mcp.py`, `lyra-mcp-prepare.ts`, and
`lyra-mcp-embed.ts`. Packets, source text, model responses and vectors remain in
ignored `.dataset-storage/lyra-supabase-ops`. Each model batch requires a
pre-reserved request, current administrator authority, eligible revisions and
verified pricing. Actual token usage settles each reservation. Do not rerun
preparation or indexing against an already admitted snapshot without reviewing
the recorded identities and reservations. The shell helpers require an explicit
`LYRA_ENV_FILE` pointing to an existing local environment file; keys are never
copied into this repository.

Search supports LinkedIn filters. Relay selects authorized libraries using
keyword evidence, company topics and explicit source-platform requests.
Follow-ups retain their cited workspace and platform, including when drafting
an X post from LinkedIn evidence. The established primary library remains the
fallback for unrelated questions. CSV classifications are shown as automated,
unverified annotations.

See `receipt-supabase.json` for verified counts, cost settlement and the live
semantic retrieval/cited-answer result. Model processing was explicitly
approved by the user for the posts, comments, authors and source labels.

## Verification

```sh
node --test ops/lyra-data/schema.test.mjs
```

This embedded PostgreSQL check verifies repeatable DDL, backend read access,
read-only backend privileges, RLS, invoker views and denied browser-role reads.
Corpus integration and routing tests cover LinkedIn indexing and citations.
