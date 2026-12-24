<!-- Remote snapshot: MichaelF/slowlane-intelligence at 1c5eedbfc4bd168bfda6b36ff95016f73e025d9a; pending independent verification. -->

# Intelligence recovery handoff — 2026-10-26

Status: **HOLD for root recovery integration/review gate. Domain incomplete.**
Date uses Australia/Sydney. No new implementation is authorized by this checkpoint.

## Verified remote recovery point

- Repository: https://github.com/f1shyfang/fastlane-proj
- Existing owned branch: `MichaelF/slowlane-intelligence`.
- Full runtime/source candidate SHA: **`e40543c6afbaea16a631cfb6bae289fcd521f485`**.
- Full pre-handoff branch/review SHA: **`cb3d0f70c64ac64817386667d683898c2c1f3086`**. This is a docs-only review commit atop that runtime candidate.
- Full handoff commit SHA: reported by the coordinator after publication and remote-ref verification; it cannot be embedded as its own commit hash before creation.
- Source history recoverable through GitHub: baseline/review `28662a06d4d3ed4a357a789affe26292be5b1267`, first Billing binding draft `74cd78147b144da77eb86dc630f604d3af3ddee4`, Tavily/fence follow-up `e40543c6afbaea16a631cfb6bae289fcd521f485`, blocked independent review `cb3d0f70c64ac64817386667d683898c2c1f3086`.
- Coordinator fetched the branch ref and exact source/review commits through GitHub during this recovery. No inaccessible local commit is represented as pushed.
- This publication changes **only this handoff document**. It does not fix or approve the current source. No force push, branch/worktree removal, archive, replacement chat, or overlapping writer was used.

## Execution and model capacity

The harmless current checkout probe was:

```sh
# Requested workdir: /workspace/scratch/cf376961d333/repo
git status --short --branch
```

It failed **before execution**, with:
`No usable execution environment is available. Wait for an environment to become available before using this tool.`
Earlier `pwd` and the resumed Luna worker's harmless probe failed the same way.
Therefore no current checkout status, local file contents, process state, local HEAD, compiler, test runner, or database is verified. GitHub connector reads/writes work.

No task-usage/quota meter was exposed by tool discovery; current remaining capacity is unknown. A historical Luna quota failure is preserved in conversation context, but no fresh quota rejection occurred in this recovery turn. Fresh requested launches were accepted for `gpt-6-luna` / high (implementation) and `gpt-6.1-sol` / medium (independent review). Backend model/settings are not independently introspectable; these are requested/accepted routes, not measured runtime identities. No substitution or purchase occurred. Planning/review remains Sol medium and implementation remains Luna high after root releases the hold.

## Published scope versus unpublished work

Published source includes concrete same-AppTx Billing Research reserve/settlement factories; immutable fenced settlement evidence; Tavily `include_usage:true`, same-response request correlation and separately stored provider usage units; generation separation for a batch's own corrections; and credential-query stripping in provider URLs. These are **draft source features, not proven working behavior**. Ordinary competitor/audience/evidence/insight CRUD and assigned Brand/Radar UI integration were already present in the earlier baseline.

Canonical migration authority is `apps/web/drizzle/0004_intelligence.sql`; root owns journal/snapshots and upgrade integration. **The current candidate's SQL is malformed/duplicated: do not run it as an approved migration.** Editing this already-used 0004 also does not upgrade an existing database.

The resumed sole implementation worker `/root/luna_resume_access` reports no publication after cb3d0f7 and no in-flight tool operation. At the recovery gate it paused without being interrupted/restarted. Its partial correction draft is only in that child's session store under `modified:<path>` for:

- `apps/web/drizzle/0004_intelligence.sql`
- `apps/web/src/modules/intelligence/infrastructure/worker-runtime.ts`
- `apps/web/src/modules/intelligence/infrastructure/database.integration.test.ts`
- `docs/slowlane/domains/intelligence/implementation-evidence.md`
- `docs/slowlane/domains/intelligence/contract-requests.md`

Those drafts are **uncommitted, unpublished, untested and not independently inspected by the coordinator**. Session-store retention is best effort, not durable Git recovery. Proposed changes were: rebuild one canonical SQL tail; commit valid unmetered observations with Billing unknown/no capture or release; narrow terminal completion with authentic claim context and locked persisted operation/fence; expiry without redispatch/release; UUID synthetic reservation fixtures and restored synthetic test capability environment. Do not assume these changes are complete or correct.

Historical checkout/worktree locations are `/workspace/scratch/cf376961d333/repo` and `/workspace/scratch/cf376961d333/identity-integration`. Their existence and interrupted files/processes cannot currently be checked. Do not delete, replace or recreate them speculatively. Earlier local commit mappings and historical worker names exist only in conversation context unless independently matched to GitHub.

## Last independent review and open findings

Full review commit: **`cb3d0f70c64ac64817386667d683898c2c1f3086`**.
Reviewed runtime SHA: **`e40543c6afbaea16a631cfb6bae289fcd521f485`**, including 74cd781.
Reviewer: `/root/sol_binding_review`, requested/accepted Sol6.1 medium.
Artifact: `billing-binding-review.md`.
Verdict: **BLOCKED**, source-only; no checks executed.

- **INT-BIND-01 / P1:** duplicate SQL tail and stray close; repeated table/constraint definitions prevent a fresh migration.
- **INT-BIND-02 / P1:** worker and lifecycle reject missing usage references before committing otherwise valid observations. Add explicit unknown settlement state with no capture/release; do not fabricate metering or redispatch completed work.
- **INT-BIND-03 / P1:** current owner-membership wrapper blocks known terminal outcomes after initiator revocation. New dispatch must still require current membership. Existing settlement needs a narrow domain-owned purpose-capability transaction with exact persisted workspace/job/reservation/provider/lease/fence proof.
- **INT-BIND-04 / P2:** synthetic `test:<jobId>` reservations conflict with the new UUID SQL cast; align all affected fixtures.
- **INT-BIND-05 / P2:** new capability fixture does not set/restore required synthetic token/scope configuration.
- Earlier undefined-variable and self-invalidating generation defects are source-corrected at e40543c, but **unrun**.

Important correction to stale paragraphs in `contract-requests.md` and `implementation-evidence.md`: an invented Identity terminal export is **not** an established dependency. Actual Billing `createResearchUsageBillingPort` resolves membership context for **reserve**, while capture/release/reconcile call settlement directly. The actual blocker is the Intelligence worker membership guard. A narrow Intelligence-owned terminal helper using existing verified capability and persisted proof must be evaluated; do not fork shared auth, fabricate an Actor/service context, or wait for an imagined producer. Root retains local Billing/Publishing composition ownership.

The reviewer has completed and is available for follow-up in this same chat; no replacement or concurrent reviewer writer is required. Its findings and provenance are durable in the committed review. Earlier baseline INT-CODE-01 through INT-CODE-07 were source-closed at `089092772ec8228ff3976797fb5d10d0ed59c05c`; that approval does not extend to the Billing drafts.

## Verification ledger and exact boundaries

**This recovery/resumption executed no tests, typecheck, build, migration, provider call, or live effect.** Current e40543c/cb3d0f7 checks are all unrun. Inspection found failures in source; no failed test execution is invented.

**Root-relayed native evidence only:** full domain SHA `04c8db7f09d8a590d14e3bbec358d55d7609ebca`, full Identity SHA `a6cec994c13408ab3338fe466184fade6928217b` (expanded through GitHub), PostgreSQL18.6, fresh disposable database `slowlane_test_intelligence_04c8db7`. Root reported **2 files / 2 tests passed**: `database.integration.test.ts` and `bound-routes.integration.test.ts`, first competitor POST201, membership/replay/body-conflict/member-denial/audit/worker checks. Owned rows/random schema were cleaned; migration tables remained. Root did not supply the exact shell invocation in the delegated result, so none is reconstructed as an executed command. This closes the earlier first-POST500 concern only at those pins; it verifies neither new Billing proof SQL nor current bindings.

**Historical cloud evidence**, retained in [implementation-evidence.md](../../domains/intelligence/implementation-evidence.md) and [code-review.md](../../domains/intelligence/reviews/code-review.md): writer focused PGlite19/19; earlier whole app55 passed/6 skipped; later cheap client/idempotency/worker16/16; audit-reset1/1; historical independent domain17/17 and a separate bound POST500; production build exit137. These are overlapping, different snapshots and are not summed. Some exact run/tree mappings are unavailable in the current remote evidence; do not manufacture them. Recorded historical commands include `pnpm run intelligence:worker --limit 1` (all zero/no continuation), `DATABASE_URL=postgres://placeholder:placeholder@127.0.0.1:1/placeholder pnpm typecheck`, `pnpm exec tsc --noEmit`, scoped Biome and `git diff --check`; their prior passes do not apply to e40543c. PGlite evidence is single-session embedded PostgreSQL, not native concurrency proof. Earlier native sandbox setup could not start PostgreSQL under UID0 constraints; do not repeat known-failing setup. Exit137 is not a build pass.

Root's separate overall integration report at `8ebb082bd36b2afc8c05270ae981445c58bdb7a9` (507 passed/one fixture failure/65 skipped, later fixture fix reported separately) is attributed program-level context, not current Intelligence acceptance. No root fixture/schema corrective is duplicated here.

**Required commands after root lifts hold, source corrections and fresh independent review** — currently UNRUN, from `apps/web`:

```sh
pnpm typecheck
pnpm exec biome check src/modules/intelligence
pnpm exec vitest run src/modules/intelligence/infrastructure/providers/providers.test.ts src/modules/intelligence/application/research-worker.test.ts
pnpm exec vitest run src/modules/intelligence/infrastructure/database.integration.test.ts
pnpm exec vitest run src/modules/intelligence/infrastructure/bound-routes.integration.test.ts
```

Database runs remain **root-local, sequential** against a verified disposable target with explicit `TEST_DATABASE_URL` and `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`; bound routes also require `DATABASE_URL` equal to that target and `APP_ORIGIN=https://local.test`. Bound route fixture needs a fresh empty database. Test capabilities must use restored synthetic environment, never developer credentials. Root must resolve corrected fresh-schema application versus registered existing-schema upgrade; root owns journal/snapshot/forward migration work. Add actual-worker/actual-Billing capture/rollback, unmetered unknown, stale/cancel zero capture, revoked terminal/new-dispatch-denied and foreign/forged proof regressions. Record exact tested source/producer pins. Heavy PGlite/native/full builds stay root-local; no cloud resource competition.

## Remaining dependencies and next bounded package

Inspected producer source is root integration `8ebb082bd36b2afc8c05270ae981445c58bdb7a9`.

1. **Hold now.** Root recovery integration/review gate must release further implementation; do not begin another feature phase.
2. On release and execution recovery, recover the existing worker's draft if available; compare with pushed e40543c and root correctives before edits. Otherwise reconstruct only the reviewed correction package with the same requested Luna high route, avoiding duplicate work. Fix INT-BIND-01 through05, then obtain independent Sol medium re-review and root-run meaningful tests.
3. **Planning-owned invalidation consumer remains absent** in actual ports/Identity/Relay/repository source. Needed exact consumer: `IntelligenceInvalidationConsumer.deliver(tx,event) -> {receiptId,appliedGeneration}`, same supplied AppTx, idempotent event ID, correction/redaction revocation and dependent draft cancellation, monotonic generation fence. Pending outbox work is not delivered. Root coordinates producer ownership.
4. **Billing-owned non-dispatch proof shape remains incompatible:** current adapter demands provider request ID and lease for all outcomes, including never-dispatched work. Use a discriminated durable proof contract; no fake provider ID/lease. Unknown must not capture or release. Root owns the producer/composition change.
5. Meta has no verified usage meter; unmetered discovery needs the reviewed unknown-state path. Tavily metering is implemented in draft but not executed. Approved catalog/configuration, Meta rights/version/country/page mappings, provider credentials, synthesis provider, scheduling and real-browser authentication acceptance remain unverified/unconfigured. No live calls, paid effects or fabricated success.
6. Public CRUD/source discovery does not depend on Performance attribution consent. Audience client/API contract is published for Planning; do not edit Strategy or root-owned Billing/Publishing composition.

All ten domains remain required. This recovery artifact is not a completion or deployment approval.
