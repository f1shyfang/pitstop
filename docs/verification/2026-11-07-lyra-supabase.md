# Lyra data in Slowlane Supabase

Target: `vzqdvjlhkagxqwmqcwtm`, LinkedIn post library
`642be554-c513-5799-8c06-50b85f425476`. See
`ops/lyra-data/receipt-supabase.json` for machine-readable evidence.

The pinned GitHub source contains 21 CSVs and 19,120 rows. The import retains
all original rows and CSV text, admits 458 posts and 9,344 distinct enriched
comments, and links every comment to a parent post. Identical records retain
all source locations. Original automated labels are explicitly unverified.

All 18 immutable corpus snapshots reconstruct byte-for-byte with matching
SHA-256 and byte sizes. All 9,802 current embedding content hashes match
schema-ordered source input. Live semantic retrieval returned five Amazon
comment sources; the production intelligence adapter generated two grounded
statements citing those five sources. Citations and current source eligibility
were checked after generation. The user explicitly approved OpenAI processing
of posts, comments, authors and labels using the existing key.

162 embedding batches plus query and answer requests are settled: 164 requests,
54,146 microUSD charged, zero unsettled. No original X vectors were replaced.

The private schema has RLS and invoker views. Browser roles have no source
access. The application backend has SELECT only, including a policy limiting
normalized snapshots to active permitted database sources. The Supabase advisor
returned no warnings or errors; its informational no-policy finding on the
transport-only file_chunks table is intentional default-deny access.

The source adapter preserves source integrity; Search supports LinkedIn;
Relay routes company topics and retains cited libraries across follow-ups.
The source archive is immutable: physical purge requires an administrator.

Validation after rebase onto production main:
- Application typecheck and production build passed.
- Infrastructure suite: 70 passed, 6 skipped (external Postgres fixtures).
- Focused library routing and Relay UI: 15 passed.
- Embedded PostgreSQL access/RLS test passed.
- Release lint passed after formatting the existing marketing page.
- Full app suite passed under Node 24; see retained operator test output.
- An initial local Node 25 run failed on fixture dependency-closure authority
  and browser localStorage. The Node 24 rerun passed after dependency alignment.
- GitHub Actions jobs could not start because account billing/spending limits
  blocked runners. Local typecheck, lint, build and tests supply the release checks.

Live backend retrieval and model generation were verified; an authenticated
production browser journey has not been exercised by this check.
