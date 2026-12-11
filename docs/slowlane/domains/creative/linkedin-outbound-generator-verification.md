# LinkedIn outbound verification — 11 December 2026

PR #26 implements persisted workspace-scoped briefs, prospects, immutable context/draft revisions, durable generation, real Identity/Billing authorities, semantic review, explicit acceptance and exact approved export. Main `e66d7a9f` is integrated. The migration appends `0046_linkedin_outbound` after the preserved 32-entry journal and migration history; its index is 32. Earlier migration/source pins below are historical checkpoints.

## Current release gate

**Draft, not ready to merge. Release attestation is false.** Current generator is `outbound-grounded-en-v24:c8ca6616b18aa97f4ebf42fd3b878e1e`; reviewer is now `outbound-semantic-en-v10:adf79005d07de546bcf3c348483cc79a`. Both application models are `gpt-5.4-2026-03-05`, with unchanged low reasoning, schema/settings, 30-second requests and 120-second jobs. The frozen manifest file SHA is `8f2cda5c60526d1295a2431cb145a96eed534f96b61eed4bf8051cb4fee3bd58`.

The user replaced the expired local key, and a bounded Responses request succeeded. Disk space is available. The fresh v21 run at `5e15bc03` completed 45 operations/135 texts and 30 context-cache proofs, then was stopped after factual inspection upheld one employment-scope claim: “you maintain a Terraform module library in your role as platform engineer at Maple Compute.” The context independently confirms the work and role/employer; it does not establish that employment relationship for the activity. All 135 available texts were inspected. No validation or grading began. The interrupted next job was recovered through the actual frozen runner and Identity/Billing path: its attempt expired, reservation was released, no additional provider call occurred, and no unfinished job remains. Exact raw output, factual finding and recovery records are retained under `v21-activity-employment-negative-dec11/`.

V22 keeps separately supplied work, role and employer independent unless a confirmed fact explicitly links their scope. The shared generation boundary and both composers require a separate work clause, preserve the actual actor and activity, and reject attaching work with “in your role as” or equivalent employment wording. Concrete valid/invalid examples cover the failed Terraform case. Reviewer/context-review and shared grounding instructions are byte-identical. All 52 provider/runtime tests, scoped lint and TypeScript pass. Fresh targeted qualification completed 18 operations/54 texts with zero material findings and no provider/job failures. All final grounding/relevance/CTA scores were 2; voice top rates were 26/27 notes and 25/27 sequence texts. The 113 unique grader/adjudicator responses and completed receipts, including five adjudications, were independently audited with the unchanged frozen scorer. Exact evidence is retained under `v22-qualified-preflight-dec11/`; this bounded pass is not full acceptance. The fresh full v22 cohort at `6e7a4a89` stopped after 20 operations/60 texts and 30 context-cache proofs. Factual inspection upheld one unsupported product possessive: sparse-2 existing-connection trial 2 initial candidate `9d0cc569-dcdd-4847-b25b-211c6c7623d4` says “my shift handover checklist software” with no confirmed ownership fact. No validation or grading began. Native read-only terminal verification found no unfinished jobs or unsettled obligations. Exact raw outputs, the complete available factual ledger, log and terminal records remain under `v22-product-ownership-negative-dec11/`.

V23 adds a constructive neutral offer reference in the shared generation boundary and both composers: use “I offer [supplied offer]” or “the [product] I offer” unless exact ownership is confirmed. It explicitly rejects the failed sparse-offer possessive even within hedged relevance wording, while preserving first-person internal-pilot/benchmark proof and confirmed ownership. The v22 work/employment rule and effective reviewer-v9 instructions remain byte-identical. Fresh targeted qualification covered sparse-2 ownership, technical-1 work scope and proof-1 qualified pilot evidence in both modes: 18 operations/54 texts, no material findings, all final dimensions 2. Independent audit reproduced all frozen scorer summaries and verified 108 original grade responses/108 completed receipts, with no adjudications, failures, retries or zero scores. Exact evidence is retained under `v23-qualified-preflight-dec11/`; it is bounded qualification, not release acceptance. The fresh full v23 cohort at `efc9a35f` stopped after 95 operations/285 texts and 30 context proofs. All available texts were inspected. Proof-5 existing-connection trial 2 initial candidate `2becffd1-7fa5-42fd-b268-ac1a815e9a57` says “my interview scheduling software” without an ownership fact. No validation or grading began. Exact raw outputs, both factual ledgers and zero-API expiry/release recovery are retained under `v23-product-ownership-negative-dec11/`. No unfinished jobs remain. Repetition despite two prompt-level ownership rules requires a fail-closed provider output guard before another full run. No fixture, rubric, grader, model, schema, request/job bound or threshold changes.

V24 adds a fail-closed provider output guard for bounded English first-person product-possessive noun phrases. It rejects the known “my … software” failures and generic product heads before any candidate set is returned, using the existing terminal failure path with the actual provider response ID. It never repairs text, publishes a partial set, adds a hidden provider call or changes retry/job limits. Automatic product references remain neutral even where ownership is confirmed; qualified pilot, benchmark, methodology, team and warehouse references are not globally banned. The hashed output policy v3 records the detector lexicon, token bound, clause boundaries, normalization and intentional limits. This detector addresses the observed pattern; it is not a complete semantic ownership or grounding guarantee, so full factual inspection and grading remain required.

V24 passes 98 provider/runtime/guard/runner tests, TypeScript and scoped lint. The runner regression verifies one terminal attempt, retained proof, reservation release, no draft publication and no debit. An independent offline corpus check allowed all 54 v23 qualification texts and blocked exactly the two known ownership claims among 345 stopped-cohort texts, making zero provider calls. Effective reviewer v9, existing work-scope rules, models, schema, request/job bounds and all grading criteria remain unchanged. Fresh targeted qualification passed 18 operations/54 texts with no material findings, provider failures or guard rejections. All final scores are at least 1 and all grounding scores are 2. Notes have top scores throughout; sequence relevance is 26/27 at 2, with voice/CTA 27/27. Independent audit reproduced the frozen scorer summaries and verified 109 unique completed response IDs/receipts, including one adjudication. The lower relevance score is retained. Exact component proof and qualification evidence are under `v24-output-guard-proof-dec11/` and `v24-qualified-preflight-dec11/`. The fresh full cohort at `a9f8019a` completed all 180 generation operations/540 texts and 70 context-cache proofs with no provider failures or guard rejections. Fresh factual inspection found no upheld material issue. It stopped after 117 matching validation trials because reviewer v9 falsely blocked the frozen final no-material-claim fixture: “Would you prefer a short written overview or no further information?” It inferred unsupported prior history from “no further information.” The 118th actual validation/cache proof faithfully retained that block; cache replay reused the same actual result and dispatched no new provider call. All 368 provider jobs are terminal, all 180 generation obligations were debited/published correctly, and no unsettled obligation remains. No candidate grading began. Exact negative and native evidence is retained under `reviewer-v9-optout-negative-dec11/`; the complete generation phase alone is not release acceptance.

Reviewer v10 narrowly distinguishes a prospective opt-out or choice to decline future information from a claim that prior contact occurred. It does not infer a past send/read/reply solely from “further,” and still requires evidence for an explicit past-send claim even in the same sentence as an opt-out. Generator v24, output guard, context-review instructions, common grounding rules, schema, models, budgets and all frozen fixtures/rubric/thresholds remain unchanged. The updated provider/runtime/guard/runner suite passes 101 tests; TypeScript and scoped lint pass. Fresh independent qualification of all 40 review fixtures × three trials plus nine actual application/cache trials is required before another fresh complete model cohort. No old generation, validation or grading evidence will substitute for the complete new full gate.

The earlier v18 application cohort at `755eeb4c` completed all 180 generations/540 texts, 120 matching validations and 70/120 cache proofs. Its grading was interrupted by disk exhaustion: 175 complete shards, four partial shards, one never dispatched; 526 final vectors, 1,075 successful grader/adjudicator response IDs and four unresolved started receipts. The frozen transport rejects redispatch of those unknown requests. Exact raw bytes and operational evidence are retained under `v18-full-grading-disk-interruption-dec11/`. No normal full-scorer acceptance was produced, and this older source does not count for v22.

Acceptance still requires one fresh complete 180-generation/540-text, 120-validation, 70-context-cache and 120-validation-cache cohort; independent factual review and grading of every candidate; `accepted=true` from the unchanged normal full scorer; then final-head CI. Existing weak grades, negative cohorts and unknown requests are never rerolled or relabelled as passing. Fixtures, rubric, graders/settings and thresholds remain frozen. Brand Kit #24 and restored historical branches stay separate.

The earlier main-195 database integration passed fresh install, populated 31-to-32 upgrade, rerun, catalog equivalence, all 32 historical prefix profiles and guarded generation no-op. All 62 main SQL/snapshot files remain byte-identical and all 31 journal entries remain exact. Outbound native tests pass 332 cases with one explicit live opt-in skip, research native tests pass 40 cases, and TypeScript passes. See `current-main195-migration-dec11/` for exact native evidence. This does not substitute for the model gate.

Current main-e66 integration passed fresh 33-entry install, populated 32-to-33 upgrade, rerun, current catalog parity, all 33 historical prefix profiles and guarded generation no-op. Main’s 32-entry prefix and all 64 registered SQL/snapshot files remain exact. Outbound native tests pass 369 cases with one live opt-in skip; research native tests pass 40; incoming Creative deletion/shared-worker tests pass 57; TypeScript and scoped lint pass. Provider/guard/reviewer/Identity/Billing source relevant to outbound remains unchanged from the frozen model tuple. See `current-main-e66-migration-dec11/` for source pins, shared-seam review and exact native evidence.

## Completed verification

- The bd1f58eb full application run completed180 generation operations/540 texts and93 validation trials; all540 texts received independent agent factual inspection and exact ID/text/context binding checks. It stopped at no_material_claim-2 trial1 after falsely blocking a proposed one-page example and role-based audience wording. The real block and cache replay remain retained under `v14-reviewer-negative-nov5/`; no full grading started and this incomplete run is not acceptance.

- V14 bounded preflight: 66 fresh candidate grades and independent Codex-agent factual checks; no material factual issue, zero scores, scorer failure or retry. Notes: grounding/CTA30/30 at2, relevance/voice29/30. Sequences: grounding/CTA36/36 at2, relevance/voice35/36. All135 grade/adjudication response IDs and completed transport receipts are unique and resolved. Exact artifact bytes are retained under `docs/verification/linkedin-outbound-ready-20261030/v14-preflight/`; none counts toward full acceptance.

- Current native outbound suite: 322 passed, one skipped, 24 files; TypeScript passed. V13 preflight: 21 notes and 27 sequence texts independently graded and fact-checked. All grounding scores were 2; per-mode relevance, voice and CTA top-score rates exceeded 90%. One historical grader overload remains recorded as incomplete; no diagnostic scores count toward full acceptance.
- The isolated scoring transport policy now retains audited bounded HTTP 429/5xx recovery. No semantic scoring configuration changed; unknown or unresolved history and actual weak grades cannot reroll. Initial validation transport failure and separately labelled recovery evidence are preserved.

- V11 outbound CI: 277 tests passed, one opt-in test skipped; 22 files passed. Provider/runtime checks: 46/46; TypeScript and scoped lint passed.
- V11 both-mode application preflight: ten generation operations/30 candidates; nine independent validation trials and their cache proofs; no provider/job failures. Every bounded candidate received grounding 2 and CTA 2. Notes: relevance 12/12 at 2, voice 11/12 at 2. Sequences: relevance 17/18 at 2, voice 18/18 at 2. Other scores were 1, never 0.
- Independent Codex-agent factual inspection found no material issue in these 30 candidates. No external human certification is claimed.
- Eight direct reviewer boundary calls blocked unsupported service-founding and prior-mention claims twice each; neutral offer and explicitly supported company-founding claims passed twice each. Complete Context/UUID parsing and outcome capture were checked offline before calls. These direct calls do not replace application validation trials.
- Browser checks covered queued-job reload/resumption, zero-credit review, advisory acknowledgement, exact acceptance, context adoption/invalidation, bounded status recovery, workspace isolation and manual approved export. Current v10 selective regeneration produced one new note on one attempt and one seven-credit debit, preserved the selected revision until explicit selection, then passed review/acceptance/export. That functional proof is separate from v11 model acceptance.
- Native copy/paste from the server-approved preview exactly matched a distinct 147-character accepted revision. Automatic clipboard readback in the in-app host remains inconclusive. The preview remains selectable regardless of clipboard success or denial.
- The sticky export panel's gradient-compatible opaque background was verified with computed styles and before/after screenshots.

## Retained negative evidence

Earlier candidates are superseded, with their raw evidence retained. V6 stopped after 140 generation operations when bounded grading exposed weak recipient specificity. V7 graders missed an unsupported authorship claim found by direct agent inspection. V8 exposed unsupported non-Latin output and a schema failure; v9 exposed role-only genericness. V10's full run stopped after 64 generation operations and zero validation trials after unsupported prior-mention and service-founding claims were confirmed. Operational success alone never established factual acceptance.

V11 constrains existing-connection messages as unsent drafts and clarifies the generic-founder boundary. Its later actor-attribution failure and corrections to earlier review passes are retained; v12 adds explicit fact-text actor preservation. No fixture, rubric, grader or threshold was weakened; evaluator-only transport recovery is separately audited as described above. Earlier diagnostics are not relabelled as passing full runs.

The plan, decisions, exact artifacts and chronological record are in `docs/verification/linkedin-outbound-ready-20261030/`, especially `resume-nov4.md`. Private active runtime artifacts remain under `/Users/mf/.codex/verification/linkedin-outbound/`; all contexts are synthetic and databases are loopback-only. Credentials are never archived.

## Historical foundation checkpoint

# LinkedIn outbound implementation evidence

Date: 26 October 2026, Australia/Sydney. This is an implementation checkpoint, not release acceptance.

## Source and ownership

- Remote `main`: `61486fb99e470f2a72a39458cdc6be040989d7d4`.
- Remote `MichaelF/slowlane-backend`: `d5c0674d3aa94933643c810efb3762dc037eef12` (the supplied local checkpoint).
- Selected integrated base: `MichaelF/slowlane-recovery-integration` at `5da34ed4d1a660ce29014e3d9881120649bd74a1`. It contains the existing ten-domain recovery source; no historical lanes were cherry-picked. This integration is evidence, not acceptance of other domains.
- New branch: `MichaelF/linkedin-outbound-generator`. No commits to main, production migrations, deployment, provider charges or outreach are authorized by this checkpoint.
- Read `apps/web/AGENTS.md`, installed Next route-handler guide, PRODUCT.md, shared-contracts.md, domain-brief.md, program.md, UI ownership, recovery handoffs and schema-drift record before implementation.
- Coordinator owns schema/SQL, storage and shared composition decisions. Parallel writers own pure domain/ports, execution policies, and exact documents/frozen fixtures. Independent read-only inventory/review is separate from authors. All lanes share the checkout and preserve other edits.

## Runtime availability ledger

All source locations below are verified at the selected base, rather than assumed from design documents.

| Dependency | Available source/export | Owner / gap |
| --- | --- | --- |
| Actor | `src/lib/auth/actor.ts`: `requireActor` | Identity; verified Clerk actor, no email identity replacement |
| Workspace transaction | `src/lib/auth/workspace.ts`: `withWorkspaceMutation`, `withWorkspaceMutationInDb` | Identity; workspace row lock plus current membership, supplied AppTx |
| Database | `src/lib/db/index.ts`: AppTx, AppDb, getDb | Identity/integration; no outbound standalone connection |
| HTTP | `src/lib/api/{route,validation,errors,contracts}.ts` | Shared strict streamed 16KiB JSON, exact origin/Fetch Metadata, envelopes, private/no-store |
| Audit | `src/lib/audit.ts` | Shared transaction-scoped registered safe metadata; no outbound handler wiring yet |
| Service | `src/lib/jobs/service.ts`: creative.jobs.run and withServiceWorkspaceMutation | Active initiator membership required; cannot recover a revoked member's obligation |
| Workspace client | WorkspaceProvider and useWorkspaceApi | Existing shared authority, no second selector or browser content store |
| Billing | `src/modules/billing/infrastructure/consumer-runtime.ts` | Quotes/reservation lookup/media/research/publishing facades exist; outbound policy and idempotent reserve/settle/release/reverse binding NOT verified |
| Restricted cleanup | No matching export/purpose | Joint Identity/Billing dependency. No local bypass, fabricated actor or alternative ledger added |
| Provider | No outbound configured provider/model/reviewer selected | No live call or secret discovery; no model-quality evidence |
| Studio | `src/components/fastlane/studio.tsx` | Creative-owned seam confirmed; UI work waits for Stage3 |
| Brand | Not required | No Brand import/call in the outbound policies or storage |

## Stage gates and next executable work

| Stage | Actual status |
| --- | --- |
| 0 inventory | Complete availability ledger; fixture freeze and isolated-environment evidence recorded below. Shared contract closure remains blocked, not assumed complete. |
| 1 policies/ports | Implemented; focused deterministic tests and independent review tracked below. No provider or financial authority supplied by pure decisions. |
| 2 persistence | Candidate schema/SQL and initial brief/prospect persistence prepared only. Canonical migration integration and native tests BLOCKED. Context/draft/job repository completion remains outstanding. |
| 3 APIs | Not started: Stage2 exit has not passed. No routes claim that draft/generation operations work. |
| 4 durable runner | Not started: Stage3 prerequisite absent. Pure execution decisions are Stage1 policy tests, not worker/concurrency proof. |
| 5 Billing/recovery | Blocked on actual shared restricted capability and real Billing binding; no generation enabled. |
| 6 provider | Blocked on Stage4/provider setup and Stage5 integrated exit. No paid/live provider test performed. |
| 7 Studio | Not started: Stage3 prerequisite absent. |
| 8 acceptance | Not run. LO1–LO13 and fixed quality/browser/native gates remain unresolved. |

Canonical metadata is explicitly HOLD in `docs/slowlane/verification/schema-drift.md`: the generator schema aggregator exports Identity/users only and journal/snapshots contain 0000–0002, although canonical SQL extends through 0012. Generating from that baseline would misrepresent adopted domain tables. No canonical migration ID is claimed/reserved; no journal, snapshot, config or applied SQL was changed. The integration owner must publish a coherent complete schema/journal baseline and allocate the next free ID before Stage2 integration. A historical Publishing 0013 is not adopted or overwritten.

`outbound/infrastructure/schema-candidate.sql` is an **unregistered preview**, generated from the outbound-only typed declarations in a scratch output directory. It includes SQL-only mode/identity triggers. It is not a Drizzle migration and `db:migrate` will not apply it. Its native tests are intended to run only against an explicit isolated local database after replaying the populated integrated SQL base. The schema candidate does not establish Stage2 acceptance.

Native environment: `postgres`/`initdb` are absent. `apt-get update` failed with `setgroups`, `setegid`, `seteuid: Operation not permitted / Invalid argument` and apt transport exit112 (overall100). No sandbox bypass or production/default database fallback was attempted. No isolated TEST_DATABASE_URL_UNPOOLED was supplied. Tests must explicitly skip native execution in this environment and remain an unmet gate.

Next integration actions: resolve the canonical metadata HOLD with the integration owner; supply an isolated native PostgreSQL endpoint; execute and repair the candidate constraints/concurrency/deletion tests; finish context/draft/job storage under the verified AppTx; then implement Stage3 endpoints. Keep quote/generation admission unavailable until the real Billing, restricted cleanup, provider and runner gates pass. No additional human plan sign-off is requested.

## Verification log

- `pnpm install --frozen-lockfile`: PASS, 223 packages, lockfile unchanged. Host pnpm11.25.0 installed; manifest requests12.14.0. Installed Next16.4.2 guides read from the installed package. Record version parity as a reproducibility limitation; do not modify the lockfile to fix tooling.
- First raw `tsc --noEmit`: failed because generated Next RouteContext declarations were absent; not an outbound regression.
- First standard typecheck: failed because DATABASE_URL was absent during Next config loading. No database was accessed.
- `DATABASE_URL=postgres://outbound_test:outbound_test@127.0.0.1:5432/outbound_test pnpm --filter @repo/web typecheck`: PASS after type generation, using an explicit nonproduction placeholder solely for config validation. This does not connect to or establish a native database.
- `pnpm --filter @repo/web exec drizzle-kit generate --dialect=postgresql --schema=./src/modules/creative/outbound/infrastructure/schema.ts --out=/tmp/linkedin-outbound-schema-preview-v2`: PASS, 20 outbound tables. Scratch-only generator metadata; no canonical mutation.
- Focused test/lint/review totals will be appended at the committed checkpoint. Mocked/deterministic tests do not count toward 180 real generation runs, 540 candidate scores or 120 independent validation trials.

## Review and focused checkpoint

Independent inventory/source review found and prompted fixes to same-prospect staging/conflict references, validation draft/text/context linkage, content deletion cascades, the SQL cycle column, required-field conflict remapping, provider projection of resolved facts, and overlapping explicit conflict resolutions. Deterministic tests cover the repaired behaviors. A final independent re-review was attempted but its agent failed with `Selected model is at capacity`; no clean final independent-review claim is made. Coordinator additionally rejected remapping a required role/offer field to an unrelated semantic assertion and added a regression test.

Remaining Stage2 storage work includes context/draft/job repositories, persisted active acceptance selection/invalidation (historical acceptance must never revive on switching back), strict JSON codecs at every repository boundary, full deletion/receipt coverage, and operational command composition. The initial brief/prospect repository validates snapshots on write/read, normalizes without truncation, uses optimistic versions and content-free receipts, and relies on the actual shared workspace lock transaction. It is not wired to HTTP routes or exposed in Studio.

The 30/40 synthetic fixture inventories are frozen as `linkedin-outbound-en-2026-10-26-v1`, SHA256 `1dd323841544923b068f768a6b4253ff82f99b0f0426a544c9970ed0eda7f41b`. Tests verify categories, explicit conflict resolutions, rubric/protocol and the frozen hash. No tuning or real-provider evaluation occurred. All 180 generation runs/540 scored candidates, 120 independent validation trials and separate production cache demonstrations remain NOT RUN.

No production feature flag/config can enable this checkpoint: `outboundGenerationAvailability.enabled` is hard false, and no outbound admission route or model composition exists. The candidate adds no Identity/workspace/credit authority. Native tests require an explicit localhost `outbound_test*` database and have no default/production fallback. No live provider call, browser acceptance, full integration suite/build or release rollout is claimed.

Final focused checkpoint (policy source `5ce4608` plus the candidate infrastructure in this commit):

- `pnpm --filter @repo/web exec vitest run src/modules/creative/outbound --maxWorkers=1`: **50 PASS, 6 SKIP**, four files passed/one native file skipped, 2.26s. Native skips remain blocked acceptance.
- `pnpm --filter @repo/web exec biome check --write src/modules/creative/outbound`: PASS, 16 files checked; final hook also passed scoped Biome.
- Standard Next typegen/typecheck with the explicit localhost test placeholder described above: PASS, exit0.
- `git diff --check`: PASS. No existing tracked source, canonical schema aggregator, migration journal, lockfile, or configuration changed.
- Candidate SQL was regenerated from final declarations in `/tmp/linkedin-outbound-schema-preview-v3` (20 outbound tables), with SQL-only draft identity/epoch and candidate mode triggers appended. The native fixture includes the exact draft/slot/revision validation linkage. Preview generation is not SQL execution or a canonical migration receipt.
- Minimal manual brief tests prove optional tone/proof/second audience description do not become extra required inputs; name-only recipient context still fails.

Full implementation remains incomplete. Merge/deploy is not authorized and this checkpoint must stay draft. Required next work is described in the stage table rather than hidden behind a simulated successful generator.

## Publication and concurrent integration update

Draft PR: https://github.com/f1shyfang/fastlane-proj/pull/26 . Git transport lacked credentials (`could not read Username`); the connected GitHub app published the exact tested tree instead. Initial published commit `d43bff279c19114128bcda33df7cdf73b8a2e465` has tree `1ff7a9d0caab873607162073afd67449c5628bdb`, byte-identical to the local two-commit checkpoint (`5ce4608`, `98d8c21`). These local policy/storage pins record execution provenance; the consolidated GitHub commit is the reviewable remote source.

During PR creation the target advanced to `8a7ffb1490083691cf30dc832d5750bbdfe4a7d0`. Inspected delta: reviewed private E2E harness updates and its report only (8 files, no outbound or shared product/schema/runtime changes). Merged that exact current integration ancestry into the feature branch; no historical domain lane was adopted. Rechecked canonical journal and aggregator: still 0000–0002 / Identity+users, so the documented Stage2 gate is unchanged. The PR remains draft against the recovery integration branch, with no merge/deployment action.
