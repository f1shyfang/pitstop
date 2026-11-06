# Post library and reference drafting

`/datasets?view=library` opens the X post library. Consumers can browse eligible posts without analysis. Curators can correct classifications and exact Unicode code-point source spans, inspect attributed history, and queue missing analysis. Funnel labels describe an interpretation of the text, not verified marketing intent. Observed engagement is displayed without predictions of future engagement.

Search supports keyword, semantic and hybrid ranking, funnel/content types, and the existing hook, topic, audience, tone, narrative, emotion, CTA, format and persuasion fields. Filters persist in the URL. Semantic coverage reports current analysis vectors, legacy fallbacks and missing vectors; hybrid results use reciprocal rank fusion. Corrections invalidate the old vector through the exact content hash. An unclassified or failed-analysis post remains browsable.

“Draft for my company” uses the selected post explicitly. The active company must have an enabled Identity dataset binding, and the actor must have access to both workspaces. Company name, business summary, audience, voice, one product/service and rules come from Brand Kit; users confirm/exclude facts or add draft-specific facts. This does not write Brand Kit. Anecdotes, customer results and metrics require supporting context. Long references require a confirmed condensed structure. Only single X posts, three distinct alternatives, and exact accepted-text export are supported.

Drafts save source, analysis, binding, permission and company revisions. Workers recheck them before every call and delivery. Actual newline, blank-paragraph and list-marker profiles are checked independently of model role labels. Checker receipts bind exact text and policy/model/context versions; editing requires validation and acceptance again. Stale sources block reuse/export but historical user text remains readable. Physical revision erasure removes source copies from draft reference/breakdown and invalidates acceptance. Idempotency receipts retain resource identities rather than reference bodies. Unknown provider outcomes are never automatically retried. Generation admission expires after 25 minutes; reconfirm context by starting a new draft.

## Draft inside Guido chat

Select **X post** in the Home/chat composer and describe the topic, or ask Guido to write an X post. The request searches the authorized post library. Open a cited source and select **Draft this format**. The current complete source and its analysis are fetched again; a changed revision, unavailable source or missing analysis blocks drafting rather than adapting a historical excerpt.

The company confirmation, generation, editing, validation, acceptance and exact-text download controls run inline in that assistant message. The chat topic prefills the brief. Closing drafting or choosing another source asks before discarding a partial context form or unsaved alternative edits. Reopen the source and **Saved drafts** to recover persisted alternatives; the open panel and unsaved form state are not saved as chat messages. This is the same drafting service and worker as the library flow, with the same enabled company/library binding and pilot configuration requirements. The flow ends at text export; it does not publish to X.

## Install and run

Apply the existing migration command from `docs/development.md`. New forward migrations are `0016_post_library_analysis` and `0017_social_post_drafting`; do not modify an already applied migration. Both fresh and upgrade paths are covered by the migration tests.

For a pilot, configure the existing dataset model IDs and credentials on the server, an explicit `DATASET_ANALYSIS_CALL_LIMIT` (default zero), and the dataset worker. Curator “Analyze missing posts” queues resumable per-revision classification and per-model/content-hash indexing jobs. Explicitly repeat that action to resume only known unsubmitted failures after increasing allowance/configuring models. Completed paid work and uncertain attempts are not replayed. This can backfill the existing 233-post corpus without overwriting observations, approvals or creative annotations. No production backfill was run as part of implementation.

Copy the variable names in `apps/web/social-post-drafting.env.example` into the server's existing secret/config system. Drafting requires an enabled flag, explicit workspace UUID allowlist, positive call allowance, generator/checker/embedding models, dimensions, model version and valid context-window/reserve configuration. Defaults disable live calls. Start workers from the repository root:

```sh
pnpm --filter @repo/web dataset:worker
pnpm --filter @repo/web social-post:worker
```

Classification/indexing and drafting use dedicated atomic allowances, never customer Billing credit reservations. One generation normally consumes four draft calls: generator plus three independent checker calls. Editing and revalidation consume another checker call; refinement consumes generation plus checking. Failed or uncertain dispatched attempts still consume allowance. Raising a limit changes the total ceiling; it does not reset used calls. Disable `SOCIAL_POST_DRAFT_ENABLED` or remove the workspace from the allowlist to halt new generation/validation calls. Historical user text remains stored. Keep the pilot disabled until quality gates pass.

## Interfaces and operational signals

Authenticated dataset interfaces add `GET library`, `GET posts/:id/analysis`, `PATCH posts/:id/analysis` with `expectedRevision` and `expectedVersion`, `POST analyses`, and `GET analysis-jobs` beneath `/api/datasets`. The social-post catch-all beneath `/api/creative/social-posts` provides context, capabilities, draft list/detail/create, generation/refinement jobs, slot edits, validation, acceptance and export. Mutations require same-origin requests and a UUID Idempotency-Key. New responses carry `schemaVersion: 1`; existing dataset endpoints and legacy exports retain their contracts.

`post_library_retrieval` structured logs record mode, status, latency and result count without query/source text. `social_post_operation` logs operation, HTTP status and latency, covering acceptance, refinement/regeneration, validation failures, editing and export. Completed generation jobs retain generator/checker model observations, token usage and elapsed time. Standalone checker calls emit `social_post_validation_usage`. Dedicated allowance rows count attempts. Draft slots/revision history support acceptance rate and edit-effort analysis; job status/timestamps support failure/latency tracking. Connect these structured signals to the deployment's log/metrics collector; they do not establish engagement improvement.

## Verification and release status

```sh
pnpm --filter @repo/datasets test
pnpm --filter @repo/datasets-infrastructure test
pnpm --filter @repo/web test -- src/modules/creative/social-posts src/components/datasets src/lib/db/migrations.test.ts
pnpm --filter @repo/web dataset:post-library-evaluate
```

The two browser harness scripts `dataset:post-library-browser` and `dataset:post-drafting-browser` use real React components, HTTP handlers and SQL persistence with synthetic sources, injected fixture identity and deterministic models. Set `CHROMIUM_EXECUTABLE_PATH` and optionally `PLAYWRIGHT_MODULE` to an existing local installation. Artifacts under `apps/web/test-harness/artifacts/` describe their boundaries. They do not establish live Clerk, provider quality or native Postgres concurrency behavior.

See [the evaluation protocol](post-library-evaluations.md) for frozen 80-post, 60-query and 30-brief fixtures, independent annotation/blinded-review packets, scoring and separately capped provider execution. Deterministic checks run in CI. Human labels, real model predictions, blinded reviews and live-environment verification remain required before rollout. Missing artifacts block release; no quality thresholds or engagement improvements have been measured or claimed.
