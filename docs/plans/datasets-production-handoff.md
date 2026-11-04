# Slowlane datasets: production browser verification handoff

## READ THIS FIRST — resume pointer

This is the task-specific handoff for enabling and verifying datasets in deployed Slowlane. It is independent of the historical ten-domain backend program described in `docs/slowlane/handoff.md`; that older document is not the current deployment or test status for this task. Do not resume its obsolete worker orchestration.

**Current state: VERIFIED — production signed-in datasets flow passed on 30 October 2026 (Australia/Sydney).** Browser verification covered registration, permissions, actual video upload, continuous-worker extraction/classification, review approval, hybrid search, authenticated evidence, video playback/seeking, JSONL download and reload persistence. No application code changes or deployment were needed.

**Latest verified production SHA:** `e22c0630faefac42b0124c5dc79bd290d397217c` (READY `dpl_3hUrAREETwwiaDFwtE185xj9WHAi`); see the latest-main retest in section 5.

**Resume pointer:** no browser verification work remains for the tested synthetic happy path. See section 5 for concrete evidence and limits. Preserve the production worker, storage and credentials; do not repeat provisioning or create another token. Re-derive live deployment state before future changes because concurrent chats may deploy other work.

The earlier browser-tool denial was resolved in the resumed session. The user completed Google sign-in, then browser tests ran through the normal authenticated production UI.

Companion artifacts:

- Deployment PR: <https://github.com/f1shyfang/fastlane-proj/pull/43> (MERGED).
- Operations guide: `docs/dataset-pipeline-operations.md`.
- Original specs: `docs/superpowers/specs/2026-10-26-social-post-dataset-prd.md`, `docs/superpowers/specs/2026-10-26-social-post-dataset-tech-spec.md`.
- Original plan: `docs/superpowers/plans/2026-10-26-social-post-dataset-pipeline.md`.
- Original review: `docs/reviews/2026-10-26-social-post-dataset-review.md`.
- Preserved one-off verification programs: `docs/plans/datasets-production-handoff-assets/pipeline-verification.ts` and `evidence-export-verification.ts`.
- This task's worktree: `/Users/mf/.codex/worktrees/clerk-production-domain/fastlane-proj`.

All deployment/database/runtime observations below were gathered on **30 October 2026**. UTC timestamps are written explicitly where available. User timezone is **Australia/Sydney**. Re-derive live facts when resuming; concurrent chats can deploy other app changes.

## 1. Mission and user authorization

The human requested **“enable the datasets feat”** and chose **“add to heroku for storage use cloudflare r2”** when asked where to put the continuously running worker and private storage. They personally activated R2 and accepted its billing/terms. They approved creating an Object Read & Write token limited to `slowlane-datasets` and installing its S3 credentials in Heroku and Vercel production.

When browser control became unavailable, the human created the token and was told to save:

| Cloudflare S3 credential | Server variable in both services |
| --- | --- |
| Access Key ID | `AWS_ACCESS_KEY_ID` |
| Secret Access Key | `AWS_SECRET_ACCESS_KEY` |

They replied **“Saved in both. Continue deploying and verify datasets works in production.”** We verified both variable names exist, completed deployment, and exercised the production pipeline with synthetic content. The subsequent request was **“Computer use is enabled now. Test the signed-in datasets flow in production and fix any issues.”** The tool still denied local browser use. The handoff was then resumed: the user completed sign-in and requested **“Continue testing the datasets flow in production and fix any issues.”** After verification, they requested this results update.

Existing authorization covers completing browser tests, routine fixes, and production deployment for this feature. Do not ask again to create/install the already installed scoped token, start the already running worker, or deploy a demonstrated fix. No permission exists to publish Google OAuth publicly or accept new legal terms on the human's behalf.

## 2. Progress so far

| Task | State | Evidence / limit |
| --- | --- | --- |
| Worker container definition and operations docs | Done | Commits and merged PR below |
| Production database schema | Provisioned earlier | Prior session recorded migrations; current real pipeline queries/inserts succeeded |
| Dataset workspace and administrator membership | Done | Real service authorization passed using existing dataset administrator membership |
| Private Cloudflare bucket and CORS | Done | Wrangler checks earlier; current presigned upload and origin preflight passed |
| Scoped S3 credentials in both providers | Done | Human entered them; Vercel metadata and Heroku name-presence checks passed; actual Heroku storage operations passed |
| Heroku worker deployment | Done | Container deployed, release v8 with config, worker.1 Basic up |
| Vercel feature enable and production release | Done | READY deployment on custom domain below |
| Production backend pipeline with real R2/Neon/OpenAI | Passed | One synthetic recording, extraction, classification, review, embedding, hybrid search |
| Evidence frame, byte-range source stream, JSONL export | Passed | Separate one-off verifier exited 0 |
| Signed-in datasets UI / Vercel authenticated route chain | **Verified** | Actual signed-in production browser journey passed; section 5 records fixture and export evidence |
| UI defects in tested path | No unresolved failure | A stream interrupted during concurrent approval recovered on reload; no code fix or release required |

### Git and implementation commits

Snapshot from `git rev-parse --show-toplevel`, `git branch --show-current`, `git status --short`, `git log -5 --oneline`, and `git branch -vv` on 30 October:

- Worktree: `/Users/mf/.codex/worktrees/clerk-production-domain/fastlane-proj`.
- Work branch before this handoff commit: **`MichaelF/datasets-heroku-r2`**.
- Worktree was clean before handoff documents/assets were added.
- `29b4e1dfce86622bffca9e9e86231a0d70634a02`: added `Dockerfile.dataset-worker`, `.dockerignore`, `heroku.yml`, and Heroku/R2 deployment operations guidance.
- `edfa4b0fd00b10855505442d470c0c440cdb7229`: removed duplicate deployment guide heading. This was worktree HEAD while source citations below were read.
- Base `9693126dc04c62ae2d58114078e7f90b1ee31617`: Brand Kit feature already in main before this task.
- PR43 squash merge: **`61e1b9ad2641e701da7b515c8e729b2a1424d14f`**.
- `gh pr view 43 --json state,mergedAt,mergeCommit,url,statusCheckRollup` confirmed MERGED at `2026-10-30T04:54:21Z`; native-postgres, both quality checks, Vercel, and preview comment check were successful.
- `git ls-remote origin refs/heads/main` during deployment returned merge `61e1b9ad...`. Recheck before deploying again.
- `origin`: `https://github.com/f1shyfang/fastlane-proj.git`.
- `heroku`: `https://git.heroku.com/slowlane-datasets.git`.
- Original checkout `/Users/mf/dev/fastlane-proj` is a sibling checkout used by other work and was previously dirty. Never reset or overwrite it. Other active worktrees include Brand Kit and LinkedIn work; do not alter their branches.

The handoff adds only this document and two preserved verification source assets. It does not alter runtime behavior. No partially written app fix exists.

### Completion and future work

The requested datasets production browser verification is complete. No application fix, deployment, or pending test remains for the tested synthetic happy path. Section 8 is retained as the original checklist for future regression testing, not an outstanding work queue.

## 3. Deployment and service inventory

### Vercel web app

- Project name: **slowlane**.
- Project ID: **`prj_0WTrQdcPXWemKcLCQkbNLtZ6SsIc`**.
- CLI scope: **`michaels-projects-1b03955c`**.
- Custom production origin: **`https://slowlane.michaelfeng.me`**.
- Last deployed ID: **`dpl_BhyLPVqGkQEZKYZUmCZHZ4q9cTDS`**.
- Deployment hostname: `slowlane-gynuzn9yv-michaels-projects-1b03955c.vercel.app`.
- Source: **`61e1b9ad2641e701da7b515c8e729b2a1424d14f`**.
- Last verified state: **READY**, target **production**, `aliasError: null`, custom domain attached.
- Evidence: Vercel `get_deployment` for both deployment ID and `slowlane.michaelfeng.me` returned the same ID/source/READY state.
- Public alias `https://slowlane-zeta.vercel.app/datasets` returned **308** to `https://slowlane.michaelfeng.me/datasets` in an HTTP check. Protected deployment aliases can still show Vercel SSO; do not remove protection to test the custom domain.

Production dataset configuration:

```text
DATASETS_ENABLED=true
DATASET_STORAGE=s3
DATASET_S3_BUCKET=slowlane-datasets
DATASET_S3_REGION=auto
DATASET_S3_ENDPOINT=https://654957305fb17044b374c6e891c4e8fe.r2.cloudflarestorage.com
DATASET_VISION_MODEL=gpt-6-luna
DATASET_CLASSIFICATION_MODEL=gpt-6-luna
DATASET_EMBEDDING_MODEL=text-embedding-3-small
DATASET_MAX_AI_CALLS=100
```

Server-only `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `OPENAI_API_KEY`, `DATABASE_URL`, and `DATABASE_URL_UNPOOLED` exist. Do not expose/decrypt/print them merely to inspect configuration. Vercel metadata confirmed AWS variables have target `[production]`, type `sensitive`. Credential equivalence between Vercel and Heroku was **not** verified by reading their values; actual authenticated Vercel-to-R2 behavior subsequently passed through browser upload and evidence/export downloads. Secret values were not read or compared.

Creation call used for this release:

```javascript
vercel_create_deployment({
  forceNew: "1",
  requestBody: {
    name: "slowlane",
    project: "prj_0WTrQdcPXWemKcLCQkbNLtZ6SsIc",
    target: "production",
    gitSource: {
      type: "github",
      repoId: "1430447736",
      ref: "61e1b9ad2641e701da7b515c8e729b2a1424d14f"
    }
  }
})
```

Use current exposed tool schemas. Connector calls worked when `teamId` was omitted; earlier explicit team IDs sometimes produced 403/404. Before a subsequent release, resolve the intended current source rather than blindly redeploying this historical SHA.

### Heroku dataset worker

- Account authenticated by CLI: **michaelf873@icloud.com**.
- App: **`slowlane-datasets`**.
- App ID: **`9cbb8106-cdf9-4ec7-bf2e-addfdd517556`**.
- Region **us**, Cedar generation, **container** stack.
- Worker-only deployment, intentionally no web process.
- Image deployed from source `29b4e1df...` (later commit changed docs only).
- Registry image digest observed earlier: `sha256:b69f3042e596f7e272f95d9c2be966a40c6e95fc768cf5dc10f5e5edd19d3be9`.
- Initial image release v4; credential/config changes reached **release v8**.
- Continuous process **worker.1**, **Basic**, **up**, created `2026-10-30T08:41:09Z`.
- Config includes the same dataset values above, real direct production Neon connection, existing app OpenAI key, AWS credentials, and custom `APP_ORIGIN`.
- Started with `heroku ps:scale worker=1:basic --app slowlane-datasets`.
- Source deploy command used earlier: `git push https://git.heroku.com/slowlane-datasets.git HEAD:main`.

Verify without printing full commands/config values:

```bash
heroku logs --app slowlane-datasets --dyno worker.1 --num 40
```

For process state, capture `heroku ps --app slowlane-datasets --json` and emit only name/state/size/release version. Full JSON for one-off dynos can contain large inline test commands.

### Cloudflare R2

- Account: **michaelf873@icloud.com**.
- Account ID: **`654957305fb17044b374c6e891c4e8fe`**.
- Bucket: **`slowlane-datasets`**, Standard, private.
- Endpoint: `https://654957305fb17044b374c6e891c4e8fe.r2.cloudflarestorage.com`.
- Region: `auto`.
- R2.dev public URL disabled; no public domain required for private evidence.
- CORS: origins only `https://slowlane.michaelfeng.me`; methods PUT; headers `*`; expose `ETag`; max age 3600.
- Scoped Account API token with Object Read & Write was human-created and installed. Token name/expiry were not independently observed after manual creation; do not invent them.
- API tokens page: <https://dash.cloudflare.com/654957305fb17044b374c6e891c4e8fe/r2/api-tokens>.

Wrangler had a working limited OAuth session earlier; `pnpm dlx wrangler@4.155.0 r2 bucket cors list slowlane-datasets` and `r2 bucket dev-url get slowlane-datasets` verified CORS/privacy. Its OAuth did NOT have account-token administration permission, and read-only token API probes returned 403. Do not repeat an API-token-creation detour; credentials are already installed and usable.

### Neon database and dataset workspace

- Project **`empty-water-40914422`** (slowlane).
- Production branch **`br-twilight-grass-a78nziti`**.
- Dataset workspace **`90d55698-27d2-4f91-9b00-9925723ad2b6`**, name **Slowlane datasets**.
- Administrator membership was provisioned for the Clerk user corresponding to **moni.fangs873@gmail.com**. Production service calls using its `dataset_memberships.user_id` authorized successfully.
- Dataset memberships use Clerk user IDs. Dataset workspaces are a separate model from the app's main identity workspaces; don't substitute an identity workspace ID.
- Always pass the exact project and branch to Neon tools. No destructive SQL is needed for this handoff.
- If CLI connection credentials are genuinely needed, capture `neon connection-string br-twilight-grass-a78nziti --project-id empty-water-40914422 --ssl verify-full` privately. Never emit its output.

## 4. How the relevant system works

The following citations were read at **worktree commit `edfa4b0fd00b10855505442d470c0c440cdb7229`**, before adding the handoff. Recheck line numbers after changes. The production squash includes equivalent runtime source for these citations.

1. `apps/web/src/app/datasets/page.tsx:5`: server page checks Clerk `auth().userId`, redirects to `/sign-in`, then renders DatasetWorkspace.
2. `apps/web/src/components/datasets/workspace.tsx:59`: browser API wrapper fetches `/api/datasets/...`, parses JSON, reports error messages. `:137` loads workspace membership. `:214` begins actual upload; `:357` registers recording; `:423` presents allowed uses; `:471` uploads selected file and queues processing; `:586` review queue; `:968` export guidance.
3. `apps/web/src/app/api/datasets/[...path]/route.ts:7`: injects service and real Clerk user into handler. Runtime nodejs, force-dynamic.
4. `apps/web/src/modules/datasets/handler.ts:17`: authenticates user; `:24` requires same-origin mutation requests; `:73` returns allowed dataset workspaces. Stream routes use private/no-store headers (`:85`). JSON body limited to 1 MiB; video bytes go directly to R2.
5. `apps/web/src/lib/dataset-composition.ts:13`: checks DATASETS_ENABLED, chooses S3 storage, constructs real OpenAI intelligence and DatasetService. Worker chooses direct DB; web uses configured normal connection. Missing models/key means AI_NOT_CONFIGURED.
6. `packages/datasets-infrastructure/src/service.ts:202`: creates declaration, initial upload state initiated and permission awaiting; `:238` requires administrator-approved internalReview before issuing presigned PUT; `:297` validates stored byte length, copies to a unique finalized key, then queues validate. Stale upload URL cannot overwrite finalized source.
7. `packages/datasets-infrastructure/src/service.ts:609`: administrator permissions with expected version. The three independent fields are `internalReview`, `externalModel`, `downstreamUse`, each unknown/allowed/denied (`packages/datasets/src/index.ts:25`). Unknown does not grant permission.
8. `packages/datasets-infrastructure/src/storage.ts:146`: S3 client, forcePathStyle when custom endpoint exists. Conditional put/copy, private streamed reads, presigned PUT. AWS SDK default credential chain reads server AWS variables.
9. `apps/web/scripts/dataset-worker.ts`: continuous ticks; SQL-backed lease/fencing; hourly maintenance; SIGTERM/SIGINT shutdown. `packages/datasets-infrastructure/src/worker.ts:37` claims jobs, `:133` runs them, `:181` executes stages. Maximum global processing claims 2; lease 120 seconds with heartbeat.
10. `packages/datasets-infrastructure/src/media.ts:42`: streams R2 source into private temp directory; FFprobe validates MP4/MOV, max 30 min/3840x2160; FFmpeg decodes; Python/OpenCV samples timestamped JPEG evidence. Temp data removed.
11. `packages/datasets-infrastructure/src/ai.ts:18`: creates direct OpenAI models. Real vision extraction and structured classification use `gpt-6-luna`; embeddings use `text-embedding-3-small`.
12. `packages/datasets-infrastructure/src/service.ts:486`: review approval checks current revision, finished source processing, patterns and source validity; approved records enqueue embed. `:744` search; `:811` export; `:903` authorization-checked evidence/export streaming with byte ranges and live access checks.
13. `packages/datasets-infrastructure/src/db.ts:24`: Postgres.js adapter; normalized JSONB parameters. `:40` onward eligible SQL excludes unapproved, suspended, duplicate, incomplete, or permission-blocked records.
14. `Dockerfile.dataset-worker:1`: Node24.22.1, pnpm12.14.0, FFmpeg, Python venv, dependencies, non-root node user. `heroku.yml:1` builds only worker image and runs dataset:worker.

```mermaid
flowchart LR
  UI[Signed-in datasets UI] --> API[Clerk-authenticated Vercel routes]
  API --> DB[(Neon dataset tables)]
  API --> URL[Presigned upload URL]
  UI -->|PUT video| R2[(Private R2)]
  API -->|complete queues validate| DB
  W[Heroku worker] -->|claim SQL jobs| DB
  W --> R2
  W --> Media[FFmpeg and OpenCV]
  W --> AI[OpenAI Luna extraction/classification]
  W --> DB
  UI -->|review approve| API
  W --> Embed[Embedding model]
  UI -->|search / evidence / export| API
```

## 5. Findings, deliberate limits, and NOT-bugs

### Latest-main browser retest — PASSED (30 October 2026)

The human requested another complete signed-in browser test on latest main. The custom production domain initially resolved to READY deployment `dpl_941bZip1bb7zUNa7DdcmBC2Cdr39`, SHA `da68e441be61b427cb624fe2d1c180f9288e8a5c`. A distinct Cedar Workshop fixture (`UI-20261030-B`) passed browser registration, initially-unknown permission gates, upload, extraction/classification, approval, JPEG, source playback/seeking, reload, keyword/hybrid retrieval and JSONL download. Production advanced during that pass, so a second distinct fixture was run from registration through export after reloading the newly serving build.

**Current verified deployment:** `e22c0630faefac42b0124c5dc79bd290d397217c` (main), READY deployment `dpl_3hUrAREETwwiaDFwtE185xj9WHAi`. The custom domain was checked again after the final download and still resolved to this deployment with `aliasError: null`.

**Complete pass on this build:** existing signed-in administrator workspace; local file chooser; synthetic declaration; registration with all permissions unknown/upload disabled; administrator saves all three allowed uses; actual browser upload and queued validation; continuous-worker extraction and populated creative patterns; review approval; full-page reload; hybrid search returning Maple Lab first; authenticated JPEG complete at 1000 × 720; source video readyState 4/duration 3 seconds, played to ended/currentTime 3, native scrubber Home/Right moved to 0.03 seconds; fresh UI-created JSONL ready/download. Parsed four JSONL records and asserted Maple Lab post/revision IDs plus nonempty evidence, provenance and creativePatterns.

| Fixture | Recording | Approved post | Approved revision | Downloaded JSONL export |
| --- | --- | --- | --- | --- |
| Cedar Workshop / UI-20261030-B | `03e3962b-8fbb-44fb-917f-c06626bf24ab` | `145c1bde-f1cc-488c-816b-a9411db104dd` | `399d7de8-9a36-432d-8c31-84bb6944bb9f` | `4fb8d0ab-c5bc-4315-bac7-af8cc6eed16e` (3 records) |
| Maple Lab / UI-20261030-C | `e47045f2-60d4-4c6f-906d-cd775fe30e99` | `fbd9653b-a6cb-4b5c-aa5f-e1335c09fc01` | `3406a57b-ef54-4fc0-9712-974ca16074d4` | `d7595d37-ef93-4f44-936d-4b60f694f20d` (4 records) |

Local final download: `/Users/mf/Downloads/dataset-d7595d37-ef93-4f44-936d-4b60f694f20d.jsonl`. Local temporary screenshots: `/tmp/slowlane-ui-retest/maple-hybrid.png` and `/tmp/slowlane-ui-retest/maple-export-ready.png`. Synthetic source videos are under `/tmp/slowlane-ui-retest/`; production copies remain private in R2.

**Errors/changes/blockers:** no unresolved failure or blocker; no application code, configuration, credentials or deployment changed by the verifier. The prior approval/stream interruption did not recur when media checks completed before approval. Two recent-window Vercel CLI queries for production HTTP 500 requests returned no logs. Cedar's frame navigation exceeded the browser's initial navigation wait but the same tab subsequently showed a completely loaded image without reload. Reload briefly displayed the empty-workspace message while membership loaded, then recovered the administrator workspace; this was transient loading behavior, not lost membership. This retest does not claim concurrency recovery, large-file/MOV, every role/denial/duplicate path, semantic-only search or CSV coverage.

### Production browser verification — PASSED

Verified on **30 October 2026 (Australia/Sydney)** at `https://slowlane.michaelfeng.me/datasets`, after the user completed Google sign-in for the requested account. The UI offered **Slowlane datasets · administrator**. These checks traversed the React UI and authenticated Vercel routes; they are separate from the earlier Heroku direct-service tests.

| Browser check | Observed result |
| --- | --- |
| Existing fixture | Keyword search `calmer marketing routine` returned the previously approved Slowlane Demo post; recording showed validate/sample/extract/classify succeeded |
| New actual UI upload | Selected locally generated fictional MP4 `UI-20261030-A.mp4`, entered its synthetic-content declaration, and registered through the UI |
| Permission gate | Initial internalReview/externalModel/downstreamUse were unknown and upload was disabled; administrator saved all three as allowed for this synthetic fixture |
| Private upload and queue | **Upload selected file and queue processing** completed; UI reported background validation queued and displayed processing status |
| Continuous worker | New Harbor Studio post appeared with complete extracted text, engagement observations and populated creative patterns |
| Review approval | Approved through the UI with a verification reason; approved state and review history persisted after reload |
| Search/index | Hybrid query `weekly idea walk` returned the new approved post after reload; keyword retrieval of the original fixture also passed |
| Evidence frame | Authenticated JPEG displayed the fictional feed; browser image reported complete, 1000 × 720 |
| Source video | After reload, video metadata reported duration 3 seconds and readyState 4; playback reached currentTime 3 / ended true; native scrubber Home/Right moved playback to 0.03 seconds |
| JSONL export | Created a fresh export in the UI, waited for ready, downloaded it through the authenticated link and parsed both JSONL records locally |
| Persistence | Reload recovered the administrator workspace, approved post, creative patterns, review history and searchable result |

Concrete production IDs:

- Recording: `f03947c3-198e-4134-b42a-a56700f44b1d` (`UI-20261030-A.mp4`).
- Post: `91ad8aab-fdfa-450f-bf0a-25d09a293ee0`.
- Approved revision: `0344eb01-5525-4491-b3f9-c59e96fc563c`.
- JSONL export: `ec76da79-4302-4df4-bb79-bcbda4958bda`.
- Downloaded file: `/Users/mf/Downloads/dataset-ec76da79-4302-4df4-bb79-bcbda4958bda.jsonl`. Parsed two records; asserted the new marker/post ID plus nonempty evidence, creativePatterns and provenance.
- Local screenshot: `/tmp/slowlane-ui-verification/approved-review.png` (temporary artifact; shows extracted post and source-video controls).
- Local generated video: `/tmp/slowlane-ui-verification/UI-20261030-A.mp4` (temporary artifact). Production source/evidence remain private in R2.

**Transient stream interruption:** opening evidence while approval was changing the workspace initially showed a server-error page; source media had not loaded. Vercel CLI logs for the affected request at `2026-10-30T09:08:06.72Z` showed `failed to pipe response`, caused by `Access changed during streaming`. The service deliberately checks the live workspace epoch during streaming. After approval settled, the frame reload completed and a full datasets reload restored working video playback/seeking. No persistent failure was reproduced with the dataset unchanged. No code, configuration, or deployment was changed.

**Scope and limits:** this verifies one administrator's synthetic happy path with a small 3-second MP4, keyword/hybrid retrieval and JSONL export. It does not establish large-file/MOV behavior, every permission/role or rejection/duplicate path, semantic-only search, CSV download, or concurrent-change stream recovery without reload. Browser network headers/statuses were not captured for the successful media/upload requests; success is supported by visible UI outcomes, completed media and parsed download. Export links can become stale as documented. Historical deployment/worker metadata below was not independently refreshed during this browser pass.

### Historical browser blocker — resolved

The original handoff recorded `Local browser use is disabled in Work settings`. The resumed session successfully used `mcp__cua_repl` and the in-app browser. Its initial session was signed out; the human completed authentication. Browser handles can become stale between turns; discover current tools and bind the existing tab using current instructions. Do not extract browser profiles, cookies or credentials.

### Verified NOT-bugs / expected gates

- Private R2 has no public URL: intentional; authenticated app streams evidence.
- Registration initially awaits permission: intentional administrator gate before upload.
- External model permission is separate from internal storage permission.
- An extracted post is not searchable/exportable until approved and otherwise eligible.
- Identity workspace and dataset workspace IDs differ: intentional separate data models.
- API without a session may return sign-in HTML via Clerk middleware; an observed HTTP200 was not an authenticated API pass. Both `/datasets` and `/api/datasets/workspaces` returned text/html with sign-in content in unauthenticated HTTP probes.
- No web dyno on Heroku: intentional worker-only app; web runs on Vercel.
- `.env not found. Continuing without it.` in worker startup: expected because remote config supplies values and secrets were excluded from image.
- Missing billing configuration was repaired earlier to produce an unavailable-state503; do not misclassify it as Clerk authentication failure.

## 6. Production data census and proof

These are dated **30 October 2026** fixture observations, not claims about future database totals. Re-query before reuse.

### Fixture IDs

| Entity | ID / state |
| --- | --- |
| Workspace | `90d55698-27d2-4f91-9b00-9925723ad2b6` |
| Synthetic recording | `9390effd-960d-4b65-8b08-c8af2e0d04ab` |
| Extracted post | `4fd661bd-3348-40e8-b7f6-d5ef13255c51` |
| JSONL export | `6a86b323-d062-413d-ba3c-5e8a65fc1d3b` |

The recording filename is **Slowlane synthetic deployment verification.mp4**. It is a generated 3-second video of a fictional X feed, no real personal/source data. One post was extracted from **3 sampled frames**. Its approved body contains:

```text
Synthetic test post — deployment verification
Build a calmer marketing routine.
Start small. Share one useful idea every day.
Choose consistency over noise.
```

Last observed model_versions: vision `gpt-6-luna`, classification `gpt-6-luna`, taxonomy `v1`, prompt `patterns-v1`, extractionPrompt `v1`. The evidence/export verifier created export `6a86b323-d062-413d-ba3c-5e8a65fc1d3b`: ready, JSONL, 1 item, created `2026-10-30T08:45:09.442Z`; its later success log names the same ID. Exports expire after 24h or become stale after workspace epoch changes; a new export may be needed. Do not assume old download remains valid.

Producing queries (run with exact Neon project/branch above):

```sql
SELECT stage,status,attempt,error,result
FROM dataset_jobs
WHERE recording_id='9390effd-960d-4b65-8b08-c8af2e0d04ab'
ORDER BY created_at;
```

Result: validate/sample/extract/classify succeeded, attempt1, error null; extract result `{posts:1,frames:3,offset:0}`.

```sql
SELECT p.id,r.state,r.observed->>'body' AS body,r.model_versions
FROM dataset_posts p
JOIN dataset_revisions r ON r.id=p.current_revision_id
JOIN dataset_evidence e ON e.post_id=p.id
WHERE e.recording_id='9390effd-960d-4b65-8b08-c8af2e0d04ab';
```

Result: post above, state approved, body/model_versions above.

```sql
SELECT id,status,format,jsonb_array_length(items) AS items,created_at
FROM dataset_exports
WHERE workspace_id='90d55698-27d2-4f91-9b00-9925723ad2b6'
ORDER BY created_at DESC LIMIT 3;
```

Result: export above, ready, jsonl, 1 item. A mistaken query to `dataset_vectors` failed harmlessly: the actual table is **`dataset_embeddings`** (`schema.ts:236` at cited commit).

### Runtime test evidence

- Heroku media smoke **worker.1912**: `Media smoke passed: decoded 2000ms, sampled 2 timestamped JPEG frames. No model calls.` Exit0 (`2026-10-30T04:44:34Z`).
- R2 storage smoke **worker.3439**: `R2_STORAGE_SMOKE_PASSED`. Exit0 (`08:40:19Z`). It tested put/head/get/conditional-copy/list/delete with real bucket credentials.
- Pipeline verifier **worker.3048**:
  - `08:43:18.781Z E2E_RECORDING 9390effd-960d-4b65-8b08-c8af2e0d04ab`
  - `08:43:33.517Z E2E_UPLOAD_AND_QUEUE_PASSED`
  - `08:44:36.489Z E2E_EXTRACTION_CLASSIFICATION_REVIEW_PASSED 1`
  - `08:44:54.408Z E2E_HYBRID_SEARCH_PASSED`
  - `08:44:54.408Z DATASET_PRODUCTION_PIPELINE_PASSED`
  - exit0 `08:44:54.456Z`.
- Evidence/export verifier **worker.9394**:
  - `08:45:28.889Z E2E_EVIDENCE_RANGE_EXPORT_PASSED 6a86b323-d062-413d-ba3c-5e8a65fc1d3b`
  - exit0 `08:45:28.935Z`.
- The extra verifiers are completed one-offs. **worker.1 is the only process intended to keep running.** No subagents, dev servers, goals, or automations were started for the deployment work; this handoff's fresh-eyes reviewer is a separate bounded documentation audit.

## 7. Locked decisions and rationale

| Decision | Status / evidence | Rationale |
| --- | --- | --- |
| Heroku worker + Cloudflare R2 | LOCKED by human quoted above | Vercel web app needs independent continuous FFmpeg/Python processing and private durable object storage |
| R2 bucket-limited Object Read & Write | LOCKED by human approval | Enough object operations without bucket/account administration |
| Keep custom app domain | LOCKED by original deployment request | Stable Clerk origin and CORS; public Vercel alias redirects |
| Use Luna6 for generation/classification | LOCKED: human said “make models be luna 6” | Relay and datasets use `gpt-6-luna`; embeddings retain actual embedding model |
| Google OAuth stays Testing/dev-only | LOCKED: “keep it as dev only” | Do not publish OAuth or invent privacy/legal documents; this does not mean replacing production Clerk keys with development keys |
| Credentials can be saved in ignored .env.local | Prior explicit authorization for OpenAI key | Existing approved app key is already installed, no new OpenAI key needed |
| Use synthetic recording for deployment tests | Task implementation choice, already completed | Avoid real private social feed content; test actual media/AI/storage paths |
| No further infrastructure provisioning is expected | Current task scope, subject to evidence | Remaining uncertainty is signed-in production UI; repair missing configuration if a demonstrated failure requires it |

OPEN product decisions: none required to begin verification. Ask only for genuinely missing interactive login/MFA if the available browser session has expired; passwords, codes, and passkeys must stay in provider UI.

## 8. Original browser checklist — completed for the scope in section 5

### A. Establish actual production session

1. Discover enabled browser/computer tools and read their instructions. Use authorized normal UI interaction only.
2. Open <https://slowlane.michaelfeng.me/datasets>. Inspect actual page, not an old tab title/screenshot.
3. If signed out, use normal Clerk sign-in and Google account `moni.fangs873@gmail.com`. User must handle passkey/MFA. Keep credentials out of chat and logs. Existing session may avoid this.
4. Confirm the datasets workspace **Slowlane datasets** is offered. The page should receive JSON from `GET /api/datasets/workspaces` with the dataset membership. If it does not, inspect status/content type and user identity; do not blindly create another workspace/membership.

### B. Read/search/reload the existing fixture

1. Inspect recordings: locate known synthetic filename and ready state; verify stages visible and no error banner.
2. Inspect review detail: body/patterns/evidence should be readable and current revision approved.
3. Search keyword `calmer marketing routine`, then semantic/hybrid if offered. Confirm known fixture appears; a no-result is not automatically a model problem—check eligibility/index state and HTTP error first.
4. Open JPEG evidence and source video; test playback/seek/range behavior and access URLs through Vercel.
5. Reload `/datasets` and verify workspace/data state is recovered from server, not just local React state.
6. Generate a new JSONL or CSV export from UI and download it; assert expected post/provenance in file. Prior export may be expired/stale; that is expected.

### C. Exercise the actual UI upload path

1. Generate a small **new synthetic** MP4 locally with visible fictional social-feed text that differs from the existing fixture (include a unique run marker and different post body). Reusing the old recipe unchanged can create duplicate candidates that require review before approval. The preserved pipeline verifier shows an OpenCV+FFmpeg recipe; adapt to installed tools instead of copying real personal content. This is for selecting through browser UI, not rerunning the entire direct-service test.
2. In Recordings, select file and enter an explicit synthetic-content declaration.
3. Register recording. Confirm intended initial permission state and administrator controls.
4. Review permissions for this synthetic fixture: allow internal storage/review and external model processing; allow downstream reuse only for this synthetic content when testing search/export.
5. Use **Upload selected file and queue processing**. Inspect the presigned PUT and completion request; confirm CORS and actual Vercel credential signing work. A stale selected file versus recording declaration is a possible boundary to inspect, **not a known defect**.
6. Wait for validation/sample/extract/classify; UI must show progress and eventual reviewable post without needing hidden database mutations. Allow up to about six minutes for this small fixture, matching the archived verifier. If not finished by then, inspect the exact recording jobs, attempt/lease/error state, and worker logs before reprocessing; do not keep polling or consuming model calls indefinitely.
7. Review/approve the resulting synthetic post through UI. If an open duplicate candidate exists, inspect both records and resolve it through the UI before approval; the service intentionally returns `DUPLICATE_REVIEW` otherwise (`service.ts:486` review method at cited commit). Wait for embedding, then search for its distinct text and export through UI.
8. Reload and verify persistence. Do not mutate unrelated user content.

### D. Fix only demonstrated failures

- UI/API errors: locate `workspace.tsx:59`, handler auth/origin/result boundaries, and service composition. Capture exact action, status, safe error, and expected/actual behavior before proposing a fix.
- Presigned upload failure: check Vercel variable names/production target, endpoint/region/bucket, CORS, declared byte/type versus selected file. Heroku storage passed; do not assume token invalid everywhere.
- Background failure: inspect specific `dataset_jobs.error` and worker logs; don't repeatedly reprocess unknown jobs or exhaust model budget.
- Auth/session issue: inspect Clerk and middleware on custom domain; do not publish OAuth or swap environments.
- Read `apps/web/AGENTS.md` and relevant installed Next documentation before modifying Next code.
- Commit focused fix on a `MichaelF/` branch; do not reset sibling checkouts. Run meaningful focused tests and required quality checks for the actual diff. Deploy to correct production project and verify READY/custom-domain assignment, then repeat failed flow.

Completion criteria (met for the tested scope in section 5): signed-in page/workspace renders; actual browser upload and permission process succeeds; continuous worker produces a reviewable post; UI approval/search/evidence/export work; reload persists results; no unresolved error in tested path. Report exact tested scope and remaining limitations without substituting backend evidence for UI proof.

## 9. Cross-cutting environment, tools, and commands

- Every new Git branch on this Mac must start **`MichaelF/`**, per explicit user-provided AGENTS instructions. There is no tracked root AGENTS.md in this checkout; `apps/web/AGENTS.md` exists.
- Node **24.22.1**, pnpm **12.14.0** are repository pins (`package.json`). Local runtime may differ; check before installing/building.
- Focused commands available:

```bash
pnpm --filter @repo/datasets test
pnpm --filter @repo/datasets-infrastructure test
pnpm --filter @repo/datasets-infrastructure typecheck
pnpm --filter @repo/web typecheck
pnpm --filter @repo/web lint
pnpm --filter @repo/web build
```

- Do not run database migrations/reset with whatever .env happens to load. Existing local env may point to production. Production schema already supports this feature; no new migration was needed in deployment work.
- Full repo dependencies had been removed earlier to recover disk space; do not assume local node_modules exists. Disk snapshot at handoff preparation: 11Gi available; recheck before large installs.
- Docker daemon was not running during deployment work; Heroku remote built the image successfully. Local Docker is not necessary to resume browser verification.
- Prefer connected Vercel/Neon tools for supported operations; Heroku CLI/REST for worker management. Follow current schemas and authorization, not guessed IDs/fields.
- Heroku REST config endpoint: `PATCH https://api.heroku.com/apps/slowlane-datasets/config-vars`, Accept `application/vnd.heroku+json; version=3`. Existing `heroku auth:token` can be captured privately, never printed. Do not emit returned config JSON.
- Use Vercel metadata with `decrypt:false` to inspect variable existence. Never print secrets or cat .env files. Do not add `NEXT_PUBLIC_` to server credentials.
- No Slack/email/other-chat messages are authorized by this task. Do not revive historical program workers.

## 10. Testing assets and reproducibility

Preserved assets were copied from `/tmp` into the handoff assets directory so they survive session cleanup:

1. `pipeline-verification.ts`: generated a 1000x720 fictional X feed using Python OpenCV, encoded a 3s MP4 via FFmpeg, used real service authorization under existing administrator, registered recording, allowed synthetic-only permissions, checked CORS OPTIONS, PUT to presigned R2 URL, completed upload, waited on continuous worker, approved result, waited on embedding, and asserted hybrid search includes the post.
2. `evidence-export-verification.ts`: waits for the **existing fixture ID**, reads JPEG frame through service streaming, reads source bytes0–127 and asserts128 bytes, queues JSONL export, waits for ready, streams/parses file and asserts post ID.

These scripts use hard-coded `/app/...` imports because they ran in the deployed Heroku worker container. They are **archived verification sources, not regular local tests**. The first creates production rows, grants permissions to its synthetic fixture, consumes billed model calls, and approves that generated fixture. The second references fixed existing IDs. Do not rerun merely to reconfirm already passed backend checks; the browser journey has now also passed (section 5). If rerun becomes necessary, update IDs/scope deliberately and preserve evidence.

The pipeline verifier calls `process.exit(0)` inside its try block, so its test-level finally cleanup does not execute on success. The one-off dyno disposal removes that ephemeral directory; do not claim successful explicit cleanup by the verifier. This is separate from the application media helper, which cleans its own per-operation temporary files.

They were delivered to a one-off dyno via compressed base64, written under `/app/apps/web/scripts/`, and executed by `pnpm exec tsx`. Template (replace FILE/DEST deliberately; do not include secrets):

```python
import base64, zlib, shlex, subprocess
payload = base64.b64encode(zlib.compress(open(FILE, 'rb').read())).decode()
code = ('import base64,zlib,os;'
        'open("/app/apps/web/scripts/' + DEST + '","wb").write('
        'zlib.decompress(base64.b64decode("' + payload + '")));'
        'os.chdir("/app/apps/web");'
        'os.execvp("pnpm",["pnpm","exec","tsx","scripts/' + DEST + '"])')
result = subprocess.run([
    'heroku','run:detached','--app','slowlane-datasets','--type','worker',
    'python3 -c ' + shlex.quote(code)
], capture_output=True, text=True)
print(result.stdout)  # dyno handle; avoid stderr echoing large inline command
```

Use `--type worker` for all one-offs: only worker image was built. Do not use plain `heroku run` and misinterpret a missing web image or hung attachment as a test result. Inspect completed one-off logs and exit status.

No secrets are embedded in the preserved programs. They read runtime-injected configuration. They do not preserve the temp source video outside Heroku; it remains in private R2 under the recording. The fixture-generation recipe is preserved in the program.

## 11. Trap catalog

- Do not claim browser tests passed because direct-service tests passed; the completed browser evidence is recorded separately in section 5.
- Do not create another R2 token: human created and installed it, real R2 access passed.
- Do not try to fix unavailable browser tooling by extracting profiles, cookies, passwords, or raw browser channels.
- Do not keep using stale native Firefox coordinates/AX IDs when screenshots and page state disagree.
- Do not assume `setupBrowserRuntime` defines global agent; retain its returned object.
- Do not deploy an old worktree merely because it is current cwd. Resolve latest intended main/production state first; concurrent tasks can change it.
- Do not guess commit SHAs. An earlier failed PR merge attempt used a guessed SHA; actual `git rev-parse` corrected it before successful merge.
- Do not use an uncompressed giant shell command for Heroku: initial verifier **worker.2216** got `command parsing error`, exit139, before it ran. Compressed single Python launcher worked.
- Do not misread storage smoke arithmetic as a storage failure: first test **worker.4087** expected28 bytes for a29-byte string, failed its assertion after successful put/head. Corrected test used Buffer.length and passed as worker.3439. A harmless first smoke object may remain under `deployment-smoke/<timestamp>/source`; no broad cleanup was run. Do not delete arbitrary bucket objects.
- Do not query `dataset_vectors`; actual table is dataset_embeddings.
- Do not assume HTTP200 means authenticated JSON. Unauthenticated probes got sign-in HTML from middleware.
- Do not mistake hourly cleanup/workspace epoch/export staleness for data loss; use current state and create a fresh export when required.
- Do not treat max100 model calls as a dollar budget. It is a configured call allowance, not unlimited usage or cost estimation.
- Do not alter Google OAuth from Testing to public; human explicitly chose dev-only Google app.
- Never emit `heroku config`, decrypted Vercel values, key file contents, signed URLs, or auth tokens into chat/logs.

## 12. Earlier completed app work to preserve

These are historical context from earlier conversation, not fresh browser verification in this turn:

- Production Clerk sign-in originally failed due incomplete Google OAuth connection. Google Cloud project **slowlane-513200**, owner **moni.fangs873@gmail.com**, production Google client configured in Clerk. User personally accepted Google terms/passkey prompts. Google app remains **Testing**; only allowlisted account(s) can log in. No published privacy policy; draft intentionally unpublished. Do not publish one just to test datasets.
- Clerk hostname: `clerk.slowlane.michaelfeng.me`. Production `CLERK_DISABLE_AUTO_PROXY=true`, APP_ORIGIN custom domain, correct production Neon URLs. Prior PR37 redirect fix squash `357f09bf...`; PR39 missing-billing unavailable response squash `b0e38363...`. Short historical SHAs are not suitable deployment targets—resolve real refs if relevant.
- Custom domain and public Vercel redirect were already repaired and the redirect was rechecked during current deployment.
- Relay chat was enabled with approved OpenAI app key, then model changed to **`gpt-6-luna`** by explicit human request. Earlier real production reply: “Find your glow at Moonbeam.” Prior two-turn persistence/reload also passed. Preserve CHAT_MODEL and shared OPENAI_API_KEY when changing dataset variables.
- Existing OpenAI key was named **Codex_relay_mac_recreation**, project **proj_Ntsduz4j0eZMpMKEgpzKmkwY**, org **org-UZ3mX2noRhfDETUMxbfqGfLY**. Earlier key creation metadata specified expiry **6 November 2026** (604800 seconds). Re-derive if future AI calls begin failing; do not disclose the key or create another one without need. Key resides in ignored root `.env.local` (mode600) and production provider variables. Current pipeline real calls passed on 30 October.
- Main identity workspace `hello` and Relay test chat IDs are not dataset workspace IDs. Other app areas may show concurrent synthetic Brand Kit work; don't edit unrelated content to make this test fit.

## 13. File index

All line references below are at `edfa4b0fd00b10855505442d470c0c440cdb7229`, unless marked as new handoff files. Re-read at actual source before editing.

| File | Starting point / reason |
| --- | --- |
| `apps/web/src/app/datasets/page.tsx:5` | Server auth and UI entry |
| `apps/web/src/components/datasets/workspace.tsx:59` | API helper; workspace loading:137; upload:214; declaration registration:357; permission form:423; upload action:471; review queue:586; exports:968 |
| `apps/web/src/components/datasets/workspace.module.css` | UI styles if a reproduced display issue requires it |
| `apps/web/src/app/api/datasets/[...path]/route.ts:7` | Clerk-to-handler composition |
| `apps/web/src/modules/datasets/handler.ts:17` | Authentication, origin, route dispatch, streams |
| `apps/web/src/lib/dataset-composition.ts:13` | Feature flag, storage/AI/DB composition |
| `apps/web/scripts/dataset-worker.ts:1` | Continuous loop |
| `apps/web/scripts/dataset-media-smoke.ts:1` | Media dependency smoke |
| `packages/datasets/src/index.ts:25` | Permissions; uploadSchema:141; searchSchema:170 |
| `packages/datasets-infrastructure/src/service.ts:202` | Recording and service operations; review:486; permissions:609; search:744; export:811; stream:903 |
| `packages/datasets-infrastructure/src/storage.ts:146` | S3 adapter |
| `packages/datasets-infrastructure/src/db.ts:24` | Database adapter and eligibility SQL |
| `packages/datasets-infrastructure/src/worker.ts:37` | Claim/lease; tick:133; execute:181 |
| `packages/datasets-infrastructure/src/media.ts:42` | Private media processing |
| `packages/datasets-infrastructure/src/media.py` | OpenCV frame sampler |
| `packages/datasets-infrastructure/src/ai.ts:18` | Real model adapters |
| `packages/datasets-infrastructure/src/schema.ts:22` | Workspaces/membership/recording/jobs; embeddings:236 |
| `packages/env/src/datasets.ts` | Dataset env parser |
| `Dockerfile.dataset-worker:1` | Heroku container dependencies |
| `heroku.yml:1` | Worker-only build/run |
| `.dockerignore` | Secrets/dependencies excluded from context |
| `docs/dataset-pipeline-operations.md` | Deployment/runbook |
| `apps/web/AGENTS.md` | Read installed Next docs before Next changes |
| `docs/plans/datasets-production-handoff-assets/*` | New preserved verification sources; not regular tests |

## 14. Glossary and background work

- **Slowlane:** deployed product; repository is named fastlane-proj.
- **Dataset workspace:** dataset-specific membership/security scope, separate from normal app identity workspace.
- **Recording:** uploaded MP4/MOV plus declaration/permission/version/state, private evidence and queued processing.
- **Post/revision:** model-extracted observation and reusable creative patterns, then reviewed record eligible for search/export.
- **Evidence:** timestamped private JPEG frames and original recording, authenticated streamed access.
- **Epoch:** dataset workspace change counter used to invalidate stale access/export snapshots.
- **Luna6:** API model ID `gpt-6-luna`; embeddings are a different model family.
- **Continuous worker:** Heroku worker.1, must remain running; one-off verifier dynos have completed.
- **Signed-in verification:** real browser UI → Clerk session → Vercel API → R2/Neon → background worker → displayed result. This passed for the synthetic happy path in section 5.

No new product design, model selection, hosting decision, token approval, or OAuth publishing decision is needed. No application code fix is half-written. The real UI test is complete for the scope in section 5; preserve its evidence and report future regressions separately.
