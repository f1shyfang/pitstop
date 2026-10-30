# Actual committed X JSONL corpus

VERIFIED on 2026-10-30 using the extracted X corpus on `feat/social-post-dataset-pipeline`. This supersedes the earlier synthetic-export discovery as the answer to the user's JSONL location request. The separately verified Git LFS recording remains the source media.

## Branch and files

Direct remote lookup found `refs/heads/feat/social-post-dataset-pipeline` at `10bf1d30e634c2ad13881ac3445f6fd60a22f1b0`. An explicit fetch retrieved that branch without checking it out or changing the dirty workspace. Commit title is `Add extracted X post JSONL datasets`, dated 2026-10-30T20:32:20+11:00.

All ten added files are under `apps/web/.dataset-storage/`. The principal datasets are:

| File | Records | Observed completeness |
| --- | ---: | --- |
| X_posts_only_extracted_review.jsonl | 700 | 327 complete, 373 partial |
| X_posts_only_all_distinct_candidates.jsonl | 514 | 233 complete, 281 partial |
| X_posts_only_complete_distinct.jsonl | 233 | 233 complete |

The branch also includes dedupe mapping files, first sentences, unique candidates, a pre-clean copy and unresolved-no-body observations. All 233 records in the complete-distinct file have `reviewState: needs_review`, non-null patterns and `sourceRecording: X_posts_only.mp4`. This is the actual extracted corpus, not the earlier two-record fictional production-verification export.

## Schema and quality

These are nested extraction-review records with `postId`, `sourceRecording`, `reviewState`, `observed`, `patterns`, `modelVersions`, and `evidence`. They differ from the flattened version-1 export format. The bounded test parser now accepts both shapes, validates every selected file record before choosing an inexpensive test subset, and never imports workspace, review or remote-storage authority. Parsing is capped at 8 MiB and 1,000 records; provider-backed browser replay remains capped at two records.

All 233 complete records passed the existing observation/pattern schemas. This proves structural validity, not extraction accuracy. The source-visible Natalie Sportelli name appears as `Natalie Snortelli` in one extraction. The first quote-post metric labels also merit source review. Original records were preserved; no automatic correction or production approval was applied.

## End-to-end check

The exact complete-distinct Git blob is `3cad27afcefc3e815f8c893a2e60d09bbe09223c`. Its bytes were materialized in ignored harness storage and hashed to SHA-256 `97bb4a8bea699da3714be1bf35d208e5b5e87d1e2bda932b2d3e53c8f38285a9`.

The test validates the whole 233-record file, then explicitly selects indices 0 and 7, original IDs `e35bb0ac-0795-4f11-a9fd-422c8dc39028` and `a3f625c3-201a-4dd1-9e76-89605623ef0f`. These are Romain Huet's Codex-on-iPhone post and Chris Yoo's cloud-deployment post. Previously extracted text and patterns are replayed at the worker adapter seam, without paying to re-extract/reclassify them. Bodies and metrics must remain exact, while new isolated post/revision IDs and local replay evidence are allocated.

The normal HTTP/worker ingestion flow, unreviewed exclusion, explicit isolated review, real embedding/indexing, keyword search and semantic search all passed. The paraphrased agricultural-cloud query ranked the expected Chris Yoo post first. The production Relay UI asked about the two authors and returned separate supported statements citing both exact local revisions. Unmatched and unreviewed retrieval made no provider call. Desktop/mobile browser checks and source inspection passed.

Five actual provider attempts ran: two indexing embeddings, one semantic-search embedding, one hybrid-answer embedding and one answer generation. Worker accounting records eight units because three replay-adapter invocations are also metered by the existing stage runner. The isolated test ceiling was ten. The answer used 449 input and 85 output tokens. No retries, live vision or classification calls ran.

Content-free evidence is `branch-jsonl-result.json`. Detailed answer and screenshots remain in ignored `apps/web/test-harness/artifacts/committed-jsonl/live/`. This test does not ingest or approve all 233 posts in production, establish full-corpus relevance or bypass the pending human review state.

## Reproduce

From `apps/web`, materialize the exact Git blob in ignored test storage, then use the existing harness with:

```sh
DATASET_LIVE_SMOKE=true DATASET_JSONL_FILE=/absolute/path/to/X_posts_only_complete_distinct.jsonl DATASET_JSONL_INDICES=0,7 DATASET_INPUT_REF=10bf1d30e634c2ad13881ac3445f6fd60a22f1b0 DATASET_KEYWORD_QUERY='strawberry picking' DATASET_SEMANTIC_QUERY='Running an agricultural AI model remotely in the cloud' DATASET_EXPECTED_SEMANTIC_POST_ID=a3f625c3-201a-4dd1-9e76-89605623ef0f DATASET_ANSWER_TERMS=codex,strawberry PLAYWRIGHT_MODULE=/absolute/path/to/playwright/package.json pnpm exec tsx --env-file=.env.local test-harness/dataset-relay-e2e.ts
```

Full-file schema validation is free of model calls. Do not rerun the live check merely to inspect saved evidence. The parser's four regression tests, related UI/HTTP tests, TypeScript and targeted formatting checks pass.
