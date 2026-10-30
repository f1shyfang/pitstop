# Advertising conformance and next bounded package — 2026-10-26

Status: planning only. Fresh independent GPT-6.1 Sol medium plan review and root's explicit ownership/source GO are required before GPT-6 Luna high implementation. This document authorizes no source work, tests, native execution, provider access or new chat. Its author inspected files/Git objects and wrote only this document. No dependency installation, database/provider/network call or test occurred.

## Exact source and preserved evidence

Requested integration base: `48f74dcf39e2ceb0bf5cc3a15135900d75423440`. During inspection root advanced to `42268433a503c1c6eb45991c0fd90e5c3e4608b1`; Git comparison found no changes between these pins in `apps/web/src/modules/advertising/`, `apps/web/src/app/api/advertising/` or `docs/slowlane/domains/advertising/`. Root must select/recheck the eventual exact implementation base; this plan does not reserve a successor branch.

Preserved original remote-tracking ref `origin/MichaelF/slowlane-advertising` resolves locally to pushed handoff `d899240c1e76461ba96641498ed2fc594751c7dc`, tree `d33d8bc2d9efdaaa2d9991ab45896383e647cd9d`. Its reported runtime `4c91818fa4bb030c57a3ec597519f3af18354cdb`, tree `0fac5297947f844e6c7bbfd76710665f1b30ff71`, is present and was source-inspected. This is local object/ref verification of preserved pushed evidence, not a fresh remote network check. Original branches remain untouched.

The received handoff records prior source review of `e902f418d01e93e0ae0de5b687dadc672c1f2560` as partial fixes; subsequent `f960b57408e4cc184401139ed9e2c3424bddac9c` and `4c91818...` remain unreviewed/unaccepted wholesale. Current integrated source does not contain all their changes. Do not merge the archived branch to obtain one fix, rewrite canonical0008, or relabel historical test receipts as current execution.

Read PRD and its approval, implementation-plan approval, protocol amendment, received recovery handoff and current operation routes/repository/provider/composition. Approved original PRD pin is `12bbf4c7b4e77070582a15c7876e41092f50f714`; reviewed implementation plan is `19d488dac2e10290e341d797419891fccfa60423`. Historical document status text is preserved; later independent approval records explain those gates. Root owns all shared producer/policy changes.

## Current conformance and concrete gaps

| Requirement | Current source evidence | Disposition |
| --- | --- | --- |
| Persistent tenant-scoped draft hierarchy, expiring immutable review, explicit confirmation/idempotency | Advertising repository, domain operations and durable review/operation/step tables exist. Provider plan validation requires explicit PAUSED creation. | Implemented building blocks; no fresh test or complete UI acceptance inferred. |
| Confirmation is bound to the campaign named by its nested URL | `postAdvertisingConfirm` parses workspace and body review ID but never parses URL campaign ID. `enqueueAdvertisingOperation` has no campaignId argument and finds the review by workspace+reviewId alone. | Confirmed source defect: same owner can submit campaign B's valid review through campaign A's confirmation URL and enqueue B. Workspace/actor isolation still applies; this is a wrong-parent binding defect, not a cross-tenant authorization bypass. |
| Provider budget limits survive review preflight and locked reconstruction | Provider preflight reads minimumDailyMinor/minimumLifetimeMinor/maximumBudgetMinor. Both route `toSnapshot` and `createAdvertisingReview`'s reconstructed account omit them, though composition reads them from capabilities. | Confirmed projection omission; valid configured limits become unavailable at review. A separate package must specify typed, validated limit provenance at both projections and their hash/revision boundary. Missing/malformed limits must stay unavailable; no guessed limits. |
| Ordinary review/dispatch has an agreed financial policy | Current review handler unconditionally adds entitlement_unavailable; production composition binds unavailable Billing and Planning policies. Archived code removes a denial, but historical policy says not to invent generic Advertising credit/entitlement rules. | Central policy/composition gate. This package preserves current denial; it does not decide paid admission or debit credits. |
| Terminal reconciliation survives loss of current dispatch authority | Current server composition wraps work in current-owner service fences and checks current provider/account/asset/planning/Billing prerequisites. Its persisted candidate carries the original initiator. | Separate terminal-authority package needed; no generic membership bypass, no redispatch after revocation. Exact persisted credential/proof and lease constraints need independent review. Do not revive the refuted actor-fallback allegation. |
| Real credentials, immutable private images, provider account provenance | Production credentials are unavailable by default; Creative ready/version checks and media boundaries exist. Archived credentialActorId/schema changes need current producer/security/migration review. | Actual configured credential and immutable byte/Meta image-hash binding remain separate dependencies. Do not invent a `Creative.readImmutable.signal` API or edit Publishing/Creative producers here. |
| Reachable full review/confirm/status/OAuth/activation journey | Integrated API files contain campaign/hierarchy CRUD and creative-assets; archived runtime contains review/launch/status wrappers absent from integrated API tree. Explicit activation/account-lifecycle and complete result UX remain incomplete. | No end-to-end workflow acceptance. Existing module handlers can be tested directly without exposing a new launch endpoint. This package adds no public wrapper or UI. |
| Reporting, Planning handoff and real provider behavior | Performance owns spend truth; Planning/Billing/Identity/Creative/Publishing own their respective contracts. No live execution inspected. | Shared dependencies/live proof remain open. No provider/OAuth/upload/spend test authorized. |

## Selected smallest independent package: confirmation campaign-parent binding

Fix only the concrete parent binding defect. It is independently testable without enabling currently blocked review/dispatch or obtaining credentials. Budget propagation is a separate real defect, but combining it would expand snapshot/provider-policy work unnecessarily. Terminal reconciliation and producer binding require their own contracts and are excluded.

Exact mandatory source/test write allowlist:

1. `apps/web/src/modules/advertising/presentation/operation-routes.ts` — only confirmation's campaign-path parsing/forwarding and directly necessary import/type formatting.
2. `apps/web/src/modules/advertising/infrastructure/operations-repository.ts` — required confirmation input `campaignId`, workspace+campaign+review discovery, and locked parent revalidation before replay or mutations.
3. NEW `apps/web/src/modules/advertising/presentation/operation-routes.test.ts` — direct real confirmation-handler boundary tests.
4. NEW `apps/web/src/modules/advertising/infrastructure/operation-confirmation.test.ts` — actual repository confirmation and persisted-effects regressions.

Existing tests may be run as regression targets but are not write targets. No domain/schema/provider/runner/composition/UI/API-wrapper/shared files, migrations, packages or configuration edits. No other source file is needed by the inspected call graph: the confirmation handler is the sole existing caller of enqueueAdvertisingOperation. An unexpected caller or test requiring edits returns for allowlist review first.

### Exact contract and behavior

- Parse campaign ID from the actual request path using existing pathId validation; do not trust a body/query override. Keep the strict existing body unchanged.
- Add required campaignId to the domain-local repository input. Its initial review lookup must match workspaceId, campaignId and reviewId together. An absent/wrong-parent/wrong-workspace review returns existing neutral NOT_FOUND without leaking the review's actual campaign.
- Keep established workspace→connection→account→campaign→review lock order. Preliminary reads grant no authority. Revalidate locked review.campaignId and locked campaign.id against the required URL campaign before idempotent replay return, review consumption, operation/step insertion, lifecycle change or audit. Keep all changes in the existing caller-owned transaction.
- Preserve actor ownership, snapshot hash, expiry, revision/account/connection checks, immutable paused/activation plan validation and request-key conflict behavior. Same correct-parent replay returns the same existing operation with no duplicate steps/audit; presenting that replay through another campaign URL still fails.
- Parent validation applies to both create_paused and activate review kinds without changing either provider plan or enabling activation. No body/schema compatibility change is introduced; only direct server repository callers now supply the missing parent argument.
- Wrong-parent rejection performs zero provider HTTP, no review consumption, operation/step writes, campaign lifecycle change or enqueue audit. No new financial policy, credential lookup, asset read or dispatch side effect is introduced.

### Meaningful verification contract

Use controlled auth boundaries in direct-handler tests, call the actual postAdvertisingConfirm and capture its repository input to prove the path campaign reaches the repository unchanged. Include malformed campaign path, absent actor, foreign workspace and denied owner. Do not mock away path parsing, body validation or the handler itself. These are handler-boundary fixtures, not live Clerk or full API route acceptance.

The repository regression must call actual enqueueAdvertisingOperation inside actual database transactions and inspect persisted results. Reuse installed PGlite and existing canonical fixture conventions, explicitly documenting its adapter type cast as embedded evidence rather than a genuine postgres-js AppTx/native-concurrency claim. Apply canonical0000–0002 and0008 to the isolated embedded fixture for real Identity/workspace/audit constraints. Use real workspace authorization with trusted Actor fixture provisioning, not an arbitrary authorization-success callback. Seed compact valid immutable reviews using existing review/hash/paused-plan builders; seed-only review admission does not prove production preflight/Creative readiness. No provider transport is needed; a rejecting fetch stub makes accidental network visible.

Required cases:

1. Baseline counterexample: valid review for B submitted through A would enqueue B in old code; record an actual pre-fix failure later, never claim it was run during planning.
2. Same-workspace wrong parent and foreign-workspace review return NOT_FOUND, with before/after equality of review consumption, operations, steps, both campaign lifecycles and relevant audit rows.
3. Correct-parent confirmation succeeds once with expected review/campaign/actor/workspace and prepared PAUSED steps. Exact replay returns the same operation with no duplicated steps/audit.
4. After successful B confirmation, submitting its exact review/request key/hash through A still returns NOT_FOUND; replay must not bypass parent binding.
5. Same request key with a different valid review remains conflict; stale/expired/invalidated review, changed campaign/account/connection revision and foreign actor remain rejected as before.
6. Malformed path and body campaign override fail at the handler boundary without repository mutation. Missing/denied actor still fails existing Identity authorization.
7. An activate-kind wrong-parent fixture fails before activation evidence/provider work. No activation capability or success is claimed by that negative case.

After source GO/resource coordination, proposed focused command from repository root:

```text
pnpm --filter @repo/web exec vitest run src/modules/advertising/presentation/operation-routes.test.ts src/modules/advertising/infrastructure/operation-confirmation.test.ts src/modules/advertising/application/operations.test.ts src/modules/advertising/infrastructure/operations-repository.test.ts --maxWorkers=1
```

Require all four intended files discovered, nonzero executed tests, no failures and no skipped substitute for required controls. Root schedules PGlite execution sequentially; no competing embedded/native/heavy work is authorized by the plan. Scope Biome to the four allowed files. Root separately schedules proper typecheck/broader regressions; do not install dependencies or broaden suites on a worker's initiative. No native DB reservation or environment/provider configuration is needed for this package.

## Blocked next gates and review sequence

Independent Sol medium reviews this plan, root grants exact ownership/GO, Luna high implements only the four files, and fresh Sol medium reviews the immutable implementation pin. Root records actual focused tests/typecheck evidence and alone publishes/integrates. This document is not its own independent PASS.

Budget propagation, removal of generic Billing denial, terminal-only reconciliation, credential-owner persistence, canonical0008 compatibility, account/OAuth lifecycle routes, complete UI/activation, real image storage and Performance consumers remain explicitly separate. Their absence does not block this parent-binding correction, and this correction does not clear them. Root Billing/Provisioning producer and Intelligence paths remain exclusively owned elsewhere; no API, SQL or helper changes to those domains are proposed.

No Advertising completion or live acceptance follows from an accepted parent-binding patch. Original archived workers/branches and all existing metadata/history remain preserved.


## Root bounded source GO

Fresh independent Sol medium PLAN PASS at blob80bacb606e50147ff837bf26cc92d7a19ac156b1. Root grants exactly the four-file campaign-parent correction to Luna high in isolated MichaelF/slowlane-advertising-confirm-parent-cloud-20261026 from4226843. No provider/shared/Billing activation; exact-source review and scheduled embedded verification precede integration.
