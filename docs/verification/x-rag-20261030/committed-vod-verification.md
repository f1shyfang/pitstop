# Committed Git LFS X recording verification

VERIFIED on a bounded excerpt of the actual committed source on 2026-10-30. This corrects the earlier discovery, which searched for JSONL and tested an unrelated downloaded synthetic export.

## Source

Commit `6d17469c5ad349054c394639ac24e74f3d71d62e` is titled `Add source VODs with Git LFS`. It was authored and committed at 2026-10-29T23:51:40+11:00, yesterday at 11:51 pm in the user's Sydney timezone. PR31 subsequently merged it. `.gitattributes` tracks `vods_to_process/*.mp4` with Git LFS. The three committed assets are `Linkedin.mp4`, `X.mp4` and `X_posts_only.mp4`.

Only `vods_to_process/X_posts_only.mp4` was pulled from LFS. Its hydrated SHA-256 exactly matches the committed pointer: `ced948f17ec97245db21a4ca9c7861444a1742deee0b90af268e4d95c08040fa`. It is 58,156,549 bytes, 462 by 660 pixels, 60 fps and 410.416667 seconds long. Before the pull, the checked-out file was only a 133-byte LFS pointer. The pointer itself is not a JSONL export.

## Test

The extended end-to-end harness accepts `DATASET_VIDEO_FILE` for this specific regression source and verifies its full LFS hash before processing. To bound model spend, it derives only the first second at two frames per second and removes audio. The original recording remains unchanged. This mode uses real OpenAI vision and classification; it does not replay synthetic observations or previously exported JSONL.

The test uploaded the excerpt through the production HTTP handler into isolated local storage/PostgreSQL, validated it with FFprobe, sampled it with OpenCV and processed it through the durable worker. Real vision yielded four observations. Three were classified complete; one clipped post was partial. All initially remained in needs_review and were excluded from search and RAG. Only one complete post, checked against the actual source frame, was explicitly approved. Other observations remained unreviewed.

The approved post passed keyword retrieval, semantic retrieval with a paraphrased query, a hybrid question in the production Relay component and exact post/revision citation validation. An unmatched keyword answer made no provider call. The browser source link opened the excerpt; production CSS was asserted active; desktop and mobile layouts passed. The current source screenshot was inspected directly before approval.

Nine actual provider attempts ran under a ten-call isolated-workspace ceiling: one vision extraction, four classifications, one indexing embedding, one semantic-search embedding, one hybrid-answer embedding and one answer generation. No retries ran. The answer used 342 input and 43 output tokens. This is an attempt count, not a measured dollar bill.

## Evidence and limits

`committed-vod-result.json` retains content-free verification metadata and the source hash. Detailed extracted posts, answer, source frame and desktop/mobile screenshots remain in ignored `apps/web/test-harness/artifacts/vod-source/`; real source content was not copied into new tracked fixtures or published externally. The test used the existing authorized local OpenAI key. No production database, deployment or worker configuration was changed.

This proves one source-excerpt journey. It does not establish full-recording extraction accuracy, complete corpus ingestion, retrieval relevance at scale, native PostgreSQL contention or a live Clerk session. The entire 6-minute-50-second file was deliberately not processed. JSONL replay and synthetic tests remain separately labeled evidence.

## Reproduce

From `apps/web` after hydrating the Git LFS source:

```sh
DATASET_VIDEO_FILE=/Users/mf/dev/fastlane-proj/vods_to_process/X_posts_only.mp4 DATASET_LIVE_SMOKE=true PLAYWRIGHT_MODULE=/absolute/path/to/playwright/package.json pnpm exec tsx --env-file=.env.local test-harness/dataset-relay-e2e.ts
```

Do not rerun the paid smoke merely to inspect saved results. The mode rejects simultaneous JSONL replay, non-live model mode and an unexpected source hash. The standard fixture and JSONL replay paths remain available for model-free regression checks.
