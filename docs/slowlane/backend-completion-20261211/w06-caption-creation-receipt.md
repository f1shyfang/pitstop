# Recovering a caption draft after attaching a source

A user can create a caption draft through the Publishing API, attach an existing source and submit a dated review. The earlier creation path left no command receipt. After promotion the editor could no longer establish the complete history needed to offer cancellation of that first review. This increment covers that part of Publishing-P03, P04, P05 and P07.

## Creation and replay

The mounted POST now records the placement, original revision-one response and creation audit together under the workspace mutation lock. The digest covers the workspace, actor, key and exact caption. A repeated request checks current membership and the original receipt. It returns the original creation result even after the placement changes. A client needs the current placement read for its latest state.

A different actor, changed body, collision with another edit or inconsistent new receipt cannot change the saved state. The old payload digest still supports an exact read-only replay for the original creator. Replaying it cannot create historical review evidence. A pre-existing draft missing that proof therefore remains outside the initial cancellation path.

## Evidence

The [source manifest](evidence/w06-caption-creation-receipt/source-sha256.json) pins four files at `7fc59c01b7ecb66fe940fc4414f92c7df8d1a5d5` relative to the initial cancellation change `b9f0546081b98516580a71b9bc2776619a777e0d`. The [log manifest](evidence/w06-caption-creation-receipt/log-sha256.json) covers the following runs.

- Nine new route cases failed against the earlier implementation. The filtered failure run skipped sixteen other cases. The full route suite then passed all 25, including rollback and retry after a rejected command insert.
- Route generation, TypeScript and scoped Biome completed. Biome reported two warnings. All 241 portable tests passed in sixteen suites.
- Both native PostgreSQL 17 suites passed all 22 cases with the 44-entry journal. The promotion case waited for two real writers behind the workspace lock. Both got the same draft and one audit. The test attached the source, entered revision three, read cancellation eligibility, cancelled, replayed both commands and checked the financial records. Cleanup returned the owned database to zero other sessions and zero private test schemas.
- Independent review passed 25 route cases, five scope and replay probes and eight promotion cases. Two initial probe assertions expected 422 where the route contract returns 400. Both runs are preserved.

The checks use controlled identity and provider boundaries. They exercise creation through the API and the saved editor read model. They do not assert that an interactive caption creation screen shipped. No migration, backfill, provider action or settlement change is included.
