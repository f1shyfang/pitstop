# Existing X JSONL replay verification

VERIFIED on 2026-10-30 for the downloaded synthetic export. Subsequent Git LFS inspection found the actual committed X recordings; see committed-vod-verification.md. This JSONL run does not test that original recording.

## Discovery

Searched 192 local and remote-tracking branch refs, fetched origin, checked JSONL/NDJSON filenames across all referenced Git history, and searched the five extant worktrees (including ignored files outside dependencies/build output). The only committed JSONL is the unrelated catalog recovery file. The dataset verification branch contains the committed handoff that identifies the X export.

- Branch: `MichaelF/datasets-verification-handoff`.
- Worktree: `/Users/mf/.codex/worktrees/clerk-production-domain/fastlane-proj`.
- Handoff: `docs/plans/datasets-production-handoff.md`, section 5.
- Export: `/Users/mf/Downloads/dataset-ec76da79-4302-4df4-bb79-bcbda4958bda.jsonl`.
- SHA-256: `8b5e019026c3b9a897c240d8e7064be75290bc5ccbe69a6c959fc8888a0e5471`.
- Two version-1 complete X records. Authors are the fictional Slowlane Demo and Harbor Studio accounts. They are synthetic production-verification posts, not real-account feed data.

The committed handoff also records earlier real production ingestion verification. This run makes no fresh production deployment/health assertion and changes no production records, worker, storage or credentials.

## Workflow and result

The existing end-to-end harness now accepts `DATASET_JSONL_FILE`. A bounded test-only parser validates each exported observation and creative-pattern object, rejects unsupported versions, partial/non-X records, duplicates, oversized files and excess rows, and reports invalid line numbers. It does not import workspace authority, approval state or remote object keys.

The replay adapter supplies the validated observations and existing classifications at the pipeline's extraction/classification port. The harness renders a reconstructed fixture recording from their text, passes it through real upload, FFmpeg/OpenCV and the production worker/HTTP handler, and verifies both observations reach needs_review with exact bodies and metrics. Local evidence references are rebound to the reconstructed recording. Original remote provenance is not presented as newly verified evidence. New isolated workspace/post/revision IDs are allocated.

Before approval, search is empty and a hybrid answer returns insufficient_evidence without a provider call. After explicit normal review, the worker indexes both posts using real OpenAI embeddings. Keyword search finds the idea-walk post. Semantic search ranks it first for a paraphrase about finding stories outside. The production browser UI asks what both named authors recommend; the live model returns two directly supported statements and cites the exact local revisions of both source records. The source link opens its excerpt, and desktop/mobile screenshots pass the production-style and horizontal-overflow checks. A separate unmatched keyword question returns insufficient_evidence without provider spend.

Five real provider attempts ran: two indexing embeddings, one semantic-search query embedding, one hybrid-answer query embedding and one answer generation. There were zero paid vision/classification requests and no retries. The workspace allowance records eight units because the existing worker also accounts for three test replay-adapter invocations. The harness ceiling is ten units. Answer usage was 470 input and 81 output tokens. These are counts, not a measured dollar bill.

Evidence: `jsonl-live/result.json`, `jsonl-live/answer.json`, `jsonl-live/desktop.png`, `jsonl-live/mobile.png`. The original export remains untouched. No export copy or its original remote frame keys were added as a repository fixture.

## Reproduce

From `apps/web`, with Playwright installed in the test environment:

```sh
DATASET_JSONL_FILE=/Users/mf/Downloads/dataset-ec76da79-4302-4df4-bb79-bcbda4958bda.jsonl DATASET_LIVE_SMOKE=true PLAYWRIGHT_MODULE=/absolute/path/to/playwright/package.json pnpm exec tsx --env-file=.env.local test-harness/dataset-relay-e2e.ts
```

Omit `DATASET_LIVE_SMOKE` for deterministic adapters and zero provider calls. The browser harness permits at most two replay posts per run to bound costs. This is a test-only JSONL replay seam, not a deployed JSONL import API or a new claim about image extraction accuracy. The production source format remains recordings. Isolated fixture identity does not verify a live Clerk session or native PostgreSQL lock contention.

Validation: 11 focused web/parser/handler/UI/composition tests, web TypeScript checks and targeted Biome checks pass. Existing dataset behavior is exercised through the end-to-end worker path rather than direct seeding of approved post rows.
