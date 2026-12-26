# Social-post generation

## Current production capabilities

`GET /api/creative/social-posts/capabilities?workspaceId=<uuid>` checks
readiness for the signed-in actor and requested workspace. Responses use
`Cache-Control: private, no-store`. Missing authentication returns 401, an
invalid or absent workspace ID returns 400, and Identity preserves its own
access errors. The handler verifies the actor and active workspace and Dataset
binding before running any [owner probe](social-post-ports.md) in the same
transaction.

| Merged owner | Readiness check |
| --- | --- |
| [D · Brand #203](https://github.com/f1shyfang/pitstop/pull/203) | `brand_confirmed_purposes` checks current facts, mandatory rules and separate processing and public-output permissions. |
| [E · Creative #206](https://github.com/f1shyfang/pitstop/pull/206) | `creative_text_runner` checks the configured text model and reads the operation schema for this actor and workspace. |
| [F · Billing #205](https://github.com/f1shyfang/pitstop/pull/205) | `billing_social_actions` requires a current paid account, approved social actions and enough available credit for each action. The pilot has no social meter. |

A 200 response contains `available: true` and only the modes all three owners
support. `brand_only` needs no examples. `rag` additionally requires enabled
Datasets, a configured embedding model and at least two eligible examples
on the attested platform in the bound Dataset workspace. The Dataset query
applies the generation export's source permissions, including external model
use. Missing adapters, probe failures or an empty intersection return 503
with `FOUNDATION_UNAVAILABLE`, `available: false`, `modes: []` and known missing
owner keys. Readiness performs no reservation, provider call or dispatch.
A generation request must independently recheck its exact inputs and rights.

### Deployment prerequisites

Web and worker routes import retrieval directly. The worker also imports
cleanup in its own bundle. Each service validates the job capability in the
same module graph that issued it. Configuration and workspace authorization
are evaluated for every request.
No mode is enabled by default. Apply schema 0061 through the reviewed release
process. Require an active Identity binding, current Social generate and read grants,
owner-attested default platform and Brand subject, and approved prices.

Supply SOCIAL_DEPLOYMENT_ID, SOCIAL_POLICY_VERSION,
SOCIAL_SETTLEMENT_POLICY_VERSION and a positive SOCIAL_HEALTH_MAX_AGE_SECONDS.
Use the approved SOCIAL_GENERATION_MODEL_MANIFEST and matching
SOCIAL_GENERATION_MODEL_EVIDENCE with Gateway credentials. Check the mandatory
input size and validation reserve for each mode. The original
`social-prompts-v1` UTF-8 budget still excludes LinkedIn. To pilot LinkedIn,
review a new manifest version and pin `promptVersion` to `social-prompts-v2`
in **both** the manifest and the matching synthetic evidence. Never reuse
the old version, model evidence or worker health for a changed prompt.
Keep `utf8-bytes-v1`, `social-limits-v1` and `social-schemas-v1`. This
configuration alone grants no access or rollout approval.

For v2, the worker persists `social-prompts-v2:<version>` as the manifest
identity for both platforms. For example, enter `models-2` in the manifest,
evidence and optional embedding configuration and use
`social-prompts-v2:models-2` in settlement history. Allow at most 200
characters including the prefix. Legacy v1 identities stay unchanged.
Wait for fresh worker health before using the new identity.

Only the LinkedIn checker payload changes in v2. It receives the brief's editorial
fields, every fact ID, scope, statement, qualifier and validity window,
the same externally permitted rules and all comparison IDs, authors and
bodies. The server retains the full signed context for authorization and
replay. Each of three separate checks reserves 12,000 bytes for 3,000
normalized code points including JSON escaping. At most 4,000 input bytes
remain for policy, schema, framing and evidence under the 16,000 input cap.
Allow another 6,000 output tokens within the approved model window.
Both platforms check exact context at confirmation and again before
generation. If a context cannot fit, return to review before proceeding.
Never drop mandatory evidence or truncate a draft to make it fit.

The local `linkedin.postgres.test.ts` fixture exercises Brand-only drafting
through export with simulated Clerk and Gateway calls. The SDK tests check
full-length retrieval candidates. Both modes still require separate
[staging evidence and rollback checks](social-generation-runbook.md).

The deployed worker and settlement consumer must pass fresh checks for that
deployment, model, stage plan and settlement policy. Missing, stale and future
evidence blocks admission. Approve each workspace and mode separately.

Before rotating a model or settlement policy, retain the previous approved
receipt settings in server-only `SOCIAL_SETTLEMENT_HISTORY`. Use a JSON array
of up to 32 records. Each record has `platform` (`x` or `linkedin`),
`stagePlanVersion` (`social-text-v1`), `settlementPolicyVersion` and a `manifest`
with `version`, `generationId`, `generationServedId`, `checkerId` and
`checkerServedId`. Include `embeddingId` and `embeddingServedId` for retrieval.
Copy these identities from the approved deployment configuration. Never
populate them from worker observations. Only a unique version match can
verify historical receipts. Keep the entry until outstanding holds settle.
Missing or ambiguous approvals leave holds reserved for reconciliation.
Historical policies cannot dispatch new generation.

For retrieval also approve SOCIAL_GENERATION_EMBEDDING and matching served
identity, Dataset index dimensions, source permissions and call allowance.
Never infer relevance from index readiness. Require two to five reviewed
examples. Disabling retrieval preserves independently eligible text generation.
Test revocation, stop and reconciliation in staging before any rollout.
Keep settlement and cleanup operating when new dispatch is disabled.

## Historical checkpoint

The following record describes the October 2026 implementation. For current
setup and migration guidance, see [local development](development.md) and
[architecture](architecture.md).

Date: 2026-10-29, Australia/Sydney.

Authority: [PRD](https://github.com/f1shyfang/fastlane-proj/issues/16),
[specification v4](https://github.com/f1shyfang/fastlane-proj/issues/16#issuecomment-6494499553),
[recovery contract](https://github.com/f1shyfang/fastlane-proj/issues/16#issuecomment-6495320860),
[implementation plan v2](https://github.com/f1shyfang/fastlane-proj/issues/16#issuecomment-6495415619).

The Identity follow-up is recorded in [Identity foundation integration](identity-foundation-integration.md). It adds the canonical owner runtime, additive migrations and the real workspace bridge; the original inspection below remains provenance, not a claim that those files are still absent on this continuation branch.

## Selected base and scope

Initial inspected base: `main` at
`8b2f446cebab427fd0c94c3a338e7c9c48a4c558`. The implementation was rebased onto
`4990598ebc43ab801340ceb4edf367eb2e28b4f1` after its unrelated Relay UI cleanup
landed; that update does not supply the missing owner foundations.
At that revision, main contained the merged dataset foundation and `users`, but no integrated
Identity, Brand, Creative runner or Billing modules. Historical owner branches
were fetched and inspected, not merged. Existing Clerk authentication and the
dataset pipeline are preserved.

This change implements deterministic social-post policies, the real Vercel AI
SDK adapter and a supplied-transaction dataset export. It does **not** deliver
the complete P0–P12 plan. There is no new persistent social-post repository,
financial ledger, queue, production worker, source mutation consumer or Studio
generation flow. No remote migration or live provider request was run.

In the initial PR #28 increment, the sole new public endpoint was authenticated
`GET /api/creative/social-posts/capabilities`. It returned 503 with
`available: false` pending owner composition. Neither an API
key nor a client flag can enable an unintegrated feature. Test fixtures are never
imported by production composition.

## P0 foundation delivery register

Domain responsibility is tracked in the existing owner issues. Those issues have
no assigned maintainer at this checkpoint; no human owner or completion evidence
is invented. P0's inspection is recorded, but its formal exit remains open for
integration ownership, final lock agreement and migration allocation.

| Item        | Classification on selected main                                                | Concrete prerequisite / evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 Identity | External baseline integration required                                         | [#2](https://github.com/f1shyfang/fastlane-proj/issues/2): canonical actor/workspace, shared AppTx, membership/permission fences, trusted service capability and workspace bridge. Reference `MichaelF/slowlane-identity` at `c302c961427fec38ff9d6ec7c6bf8ffb72294ab7`: `src/lib/auth/actor.ts`, `src/lib/db/index.ts`, `src/modules/identity/application/core.ts` beneath `apps/web`. Identity and workspace-bridge native tests now pass locally; full cross-owner rollback remains pending. See the follow-up record. |
| F2 Brand    | External baseline integration plus extensions required                         | [#3](https://github.com/f1shyfang/fastlane-proj/issues/3): actual profile/product repository before fact attestations, purpose exports and mandatory-rule scope guards. Reference `MichaelF/slowlane-brand` at `91e1190b8a2fba9f8f786edbe67cf6d5ba767f54`, `apps/web/src/modules/brand/application/brand-repository.ts`. Existing context/confirmation semantics are not sufficient for public facts.                                                                                                                     |
| F3 Creative | External baseline integration plus text extensions required                    | [#6](https://github.com/f1shyfang/fastlane-proj/issues/6): actual generation service/runner/outbox, variant persistence and lease authority. Reference `MichaelF/slowlane-creative` at `02b8757b0320bf94a5392846c8d8b42bd92e85c5`, `apps/web/src/modules/creative/application/generation-jobs.ts`. New policies are helpers for that runner, not a replacement dispatcher.                                                                                                                                                |
| F4 Billing  | External baseline integration plus approved action catalog required            | [#10](https://github.com/f1shyfang/fastlane-proj/issues/10): real quote/reserve/settle/lookup and evidence verifier. Reference `MichaelF/slowlane-billing` at `ba8540272340c9b7872eacc66c751f4402b31765`, `apps/web/src/modules/billing/application/consumer-contracts.ts`. No social action prices/allowances or delivery proofs are invented.                                                                                                                                                                           |
| F5 Studio   | UI shell present; integrated Creative client missing                           | [#13](https://github.com/f1shyfang/fastlane-proj/issues/13) and [#6](https://github.com/f1shyfang/fastlane-proj/issues/6): fixture-driven `apps/web/src/components/fastlane/studio.tsx` must be connected after backend composition. Existing UI is not proof of persistent generation.                                                                                                                                                                                                                                   |
| F6 Dataset  | Existing foundation; generation export added, native owner integration pending | [#25](https://github.com/f1shyfang/fastlane-proj/issues/25): current dataset tests pass. `packages/datasets-infrastructure/src/generation.ts` adds external-processing eligibility and query-only supplied-transaction exports. It does not grant membership, acquire owner guards or reserve operational calls; the integrating owner must do those.                                                                                                                                                                     |

### Transaction and migration handoff

Main's journal already uses `0002_wakeful_mongu` for datasets. The historical
Identity branch uses `0002_identity_foundation`; these cannot both be appended
under the same allocation. [#12](https://github.com/f1shyfang/fastlane-proj/issues/12)
tracks integrated migration/schema parity. Reserve fresh additive identifiers
after selecting the owner integrations; the continuation now adds 0003 Identity and 0004 bridge, without rewriting 0000–0002; see the follow-up record.

F1 now exports the actual `AppTx` on the continuation branch (`src/lib/db/index.ts`); the original pre-integration handoff was: Source reads and mutations must share that
transaction and a reviewed cross-owner lock order: current membership and
workspace binding, Brand workspace/brand guards, Creative brief/operation/head
and selection fences, Billing account protocol, and affected source fences.
This is a list of required participants, **not** a newly asserted lock order.
The owner adapters must establish their compatible order before integration.
Model/network work happens after committing submission admission and releasing
locks. The new SQL helper accepts only a query surface and opens no connection
or transaction of its own.

### Environment evidence

Node is 24.19.0 and pnpm 11.25.0 in this executor; the repository requests Node
24.22.1 and pnpm 12.14.0. The existing install runs with engine warnings. The
installed AI SDK is 7.0.153, with its bundled docs consulted; npm reported
7.0.156 as current, within the same supported major. No downgrade was made.

The runtime has Clerk/database bindings but no observed configured AI Gateway
credential. Its enforced outbound policy does not include AI Gateway or the
remote database's TCP destination. No proxy bypass, production connection,
remote migration, paid request or external environment change was attempted.

## Implemented components

All social-post files live below
`apps/web/src/modules/creative/social-posts/`.

| Component                           | Behavior implemented                                                                                                                                                                                       | Integration boundary still open                                                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain/contracts.ts`, `context.ts` | Strict internal schemas; frozen context snapshots/signatures; required brand facts; source/brief/mandatory-rule/version/expiry checks; full/refine output shape; relevance allowlists                      | Real Identity/Brand/Dataset authorization and source export construction under owner guards                                                             |
| `domain/validation.ts`              | Unicode caps, local rules, template markers, URL allowlist; bounded token-copy comparison and scoped exceptions; exact claim spans/support scope; complete rule/originality results; validation signatures | Semantic accuracy and permissions remain the real checker/owner responsibility; no claim of factual verification from schema parsing                    |
| `domain/operations.ts`              | Pure lease/version/deadline/cancel/completion transitions, distinct initial checks, explicit safe recovery budgets and persisted attempt outcome requirements                                              | Existing Creative runner must persist transitions, use real stage receipts and hold its active-operation slot; no in-process queue supplied             |
| `domain/revisions.ts`               | Exact acceptance/copy eligibility; independent sibling edits; identical-text historical recovery with unchanged inspiration; replay/erasure tombstones                                                     | Real storage, head/selection CAS, membership/source guards, atomic receipts and cleanup                                                                 |
| `infrastructure/ai.ts`              | AI SDK `generateText` + `Output.object`, `embed`, privacy-separated prompts, bounded timeouts, `maxRetries: 0`, input/headroom admission, real response observations and unknown-outcome reporting         | Configured Gateway models, verified framing/tokenizer policy, owner-authorized quoted dispatch and Billing evidence verifier                            |
| Dataset `generation.ts`             | Approved/complete/current/canonical source filtering plus external-model rights across every recording; exact embedding model/dimensions, RRF, source permission versions, supplied-transaction reads      | Native shared-AppTx tests, membership/source locks, operational allowance accounting, preference relaxation and final relevance/diversity orchestration |

An SDK response observation is **not** a billable delivery receipt. A valid
structured response containing unsupported claims is not an accepted draft.
Observations retain the requested and reported served model IDs; the eventual
owner composition must bind the served identity to its approved manifest before
publishing results or treating an outcome as delivery evidence.
Only the eventual owner-integrated validator may create a genuine current
validation record; clients cannot submit internal snapshots or acceptance data.

The conservative input budget uses serialized UTF-8 bytes, schema overhead and a
configured framing reserve. A version-bound, independently verified input
budgeter can be supplied for the selected models. Unknown/mismatched budgeting
configuration blocks admission; no average chars-per-token assumption is used.
Long LinkedIn contexts may require the real model's verified tokenizer to fit;
they are never silently truncated.

## Requirements-to-evidence matrix

The numbered rows refer to PRD acceptance scenarios. Evidence here is a
deterministic policy/SDK contract or supplemental SQL test, **not** end-to-end
acceptance. Identity/bridge native evidence now exists on the continuation branch; other owner, browser and permissioned real-model gates remain pending. No P1–P12 integrated exit is marked delivered.

| Scenario                                  | Current evidence                                                     | Remaining consumer gate                                 |
| ----------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| 1 Three grounded alternatives             | Output slot/reference policy and SDK fixture                         | P7–P9 real context/runner, P11/P12 UI/quality           |
| 2 Example results are not Brand facts     | Prompt separation and fact-ID allowlist                              | P9/P12 claim adjudication against permitted corpus      |
| 3 Missing proof/anecdote scope            | Subject/speaker support checks                                       | P2 confirmations, P9/P12 semantic accuracy              |
| 4 Conflicting/expired facts               | Expiry policy; preparation conflict contract                         | P2/P7/P9 owner conflict integration                     |
| 5 Sparse retrieval/brand-only             | Context cardinality and explicit mode tests                          | P7 real retrieval/preview UI                            |
| 6 Ineligible examples                     | Supplemental SQL rights/platform/tenant/state tests                  | P1/P3 native authorized adapter                         |
| 7 Injection/invented references           | Untrusted prompt sections, allowlists, complete checker schemas      | P9/P12 injection/semantic negative suite                |
| 8 Source copying                          | Lexical boundaries and scoped exception tests                        | P9/P12 semantic calibration/evaluation                  |
| 9 Edited/stale revisions                  | Exact signatures, edit/acceptance/copy policy                        | P5/P9 native CAS/race tests                             |
| 10 Mid-call revocation/unknown outcomes   | Source fences, lease/terminal policies, SDK unknown response         | P8/P10 native dispatch/reconciliation                   |
| 11 Length correction                      | Unicode limits; local admission before paid validation               | P9/P11 persistent edits/refinement                      |
| 12 Exact selected export                  | Copy eligibility policy                                              | P9/P11 actual TXT/JSON/clipboard journey                |
| 13 Ancestry and Brand exceptions          | Scoped exception policy                                              | P9 integrated corpus/lineage comparison                 |
| 14 Partial/duplicate/check failure/cancel | Output completeness, operation and SDK failure tests                 | P8/P9 native runner/checker composition                 |
| 15 Independent siblings/selection         | Sibling-edit and old-acceptance rejection tests                      | P5/P9/P11 persistent selection/refinement               |
| 16 Fact confirmation authority            | Public endpoint remains blocked; no caller principal construction    | P1/P2 real permission tests and P11 owner UI            |
| 17 Every model boundary permitted         | Private local-value omission and processing-denial tests             | P1–P3/P8 actual guards and provenance                   |
| 18 Relevant dependency invalidation       | Permitted-fact stale vs inspiration quarantine policy                | P2/P10 source mutation consumers/native races           |
| 19 Explicit paid preparation              | Model adapter performs no hidden retries; no enabled dispatch routes | P4/P7–P9 quotes/reservations, P11 browser behavior      |
| 20 Support vs processing permission       | Unsupported permitted claim checked; denied processing rejected      | P2/P9 current permission exports                        |
| 21 Exact preview and quarantine recovery  | Brief-head/use/source freshness policy                               | P7/P8/P10 native fences/confirmed previews              |
| 22 Mandatory rules/third-party reuse      | Local/semantic mandatory checks and source-copy tests                | P2/P9 integrated ancestry/handler policy                |
| 23 Erasure/history/cancel races           | Replay tombstone and cancel/expiry policy tests                      | P5/P8/P10 actual cleanup and independent-process races  |
| 24 Real claim support/qualifiers          | Valid-ID unsupported verdict and span/subject checks                 | P9/P12 semantic evaluation with independent reviewers   |
| 25 Late validation/policy changes         | Exact revision/context/checker binding and copy rejection tests      | P5/P9 native late-result/acceptance races               |
| v4 Historical recovery after brief edit   | Same-brief identical-text recovery policy, generation-use rejection  | P10 real target-bound preparation/confirmation/adoption |

## Historical verification and dependencies

Run `pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm build`. SDK transport
tests use `ai/test` at the provider boundary; domain fixtures live only in
`testing/`. Dataset export tests use PGlite/pgvector and explicitly do not prove
native PostgreSQL driver serialization or the missing shared owner transaction.
The pre-change baseline was 39 passing tests with lint warnings, no lint errors.

Checkpoint verification: 78 tests pass (8 dataset domain, 6 environment,
18 dataset infrastructure, 46 web); typecheck and production build pass. Lint
passes with the same 85 pre-existing web warnings; the new files pass Biome
without diagnostics. These results cover the available implementation slice,
not the pending native owner or live-model gates.

The original blockers were F1 Identity and the F2–F4 owner integrations.
See [current production capabilities](#current-production-capabilities) for
the merged probes and outstanding deployment prerequisites.
