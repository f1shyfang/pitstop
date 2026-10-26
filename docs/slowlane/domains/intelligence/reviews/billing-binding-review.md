# Intelligence Billing binding — independent source review

Status: **BLOCKED** at candidate `e40543c6afbaea16a631cfb6bae289fcd521f485`, including parent `74cd78147b144da77eb86dc630f604d3af3ddee4`, against owned baseline `28662a06d4d3ed4a357a789affe26292be5b1267`. No implementation approval or executed-test claim.

## Provenance and scope

Reviewer: `/root/sol_binding_review`. Requested route: Sol6.1, MEDIUM. Accepted task route: this independent reviewer; backend model/settings cannot be independently introspected. Read `apps/web/AGENTS.md`, Intelligence technical specification/contract requests, Planning specification and actual ports/runtime/repository, root program, actual Identity service helper, and Billing producer interfaces. Producer interface inspection pinned root integration `8ebb082`. GitHub source inspection only: terminal unavailable; no tests, build, database, provider request, live effect, or credential access performed.

## Blocking findings

| ID | Priority | Finding and required disposition |
|---|---|---|
| INT-BIND-01 | P1 | `apps/web/drizzle/0004_intelligence.sql` duplicates its tail. Tables first created at lines 67/70/73/76 are created again at 102/105/108/111; constraints at 83–98 repeat at 118–133. Remove accidental duplicate tail and verify fresh migration. Existing databases also require root-approved reset/fresh fixture or forward migration registration; editing an already-applied 0004 does not upgrade them. |
| INT-BIND-02 | P1 | `worker-runtime.ts:331–344` rejects otherwise valid discovery when any result lacks a verified usage reference, before `finishResearchJob`. Meta has no real meter, so its valid observations are discarded. The shared lifecycle also requires usage references for `captureAndCommit`. Add an explicit fenced commit path for valid unmetered observations with truthful unresolved Billing state, no capture/release, retained reservation, and no redispatch. Missing/malformed metering must never become free delivery or a fabricated receipt. Verify metered, unmetered, malformed, stale and cancelled cases. |
| INT-BIND-03 | P1 | Root program requires existing dispatched outcomes to reconcile after initiator revocation. Actual completion at `worker-runtime.ts:346`, failure reconciliation at 427, and expired reconciliation at 260 still enter `withServiceWorkspaceMutation(...,'owner')`; actual Identity `service.ts:112–117` rejects revoked membership/role first. The expired path explicitly leaves records for operator reconciliation. Implement the narrow domain-owned terminal helper with genuine purpose capability and persisted exact operation/workspace/provider/lease/fence/proof; it must create no commands, dispatch, spending, asset attachment or evidence exposure. Keep current membership mandatory for new dispatch. Actual Billing capture/release/reconcile call settlement directly; `resolveServiceContext` is used by reserve, not terminal settlement, and Billing's settlement override verifies persisted proof. A new generic Identity bypass or mandatory Billing owner change is not established by this review. |

## Verification defects and pending acceptance

- **INT-BIND-04 (P2, open):** `database.integration.test.ts:81` still supplies `test:${jobId}`; successful finish now casts the reservation to UUID at repository line 1267. Align fixture reservations to actual UUID shape (including other successful race fixtures), preserving explicit synthetic provenance. Root's earlier correction commit may supply part of this, but this exact owned pin still contains the incompatible fixture.
- **INT-BIND-05 (P2, open):** New changed-evidence resolver fixture calls `serviceCapabilityForCli('intelligence.jobs.run')` at line 948 without setting/restoring required synthetic token and allowlisted scope. Configure isolated test values and restore previous environment; never rely on developer credentials.
- All candidate checks remain **UNRUN/BLOCKED**. Added PostgreSQL fixture does not prove actual Billing ledger capture/rollback, native concurrency, revoked terminal reconciliation, or foreign/forged/stale proof rejection.
- Planning has no actual invalidation consumer export at inspected producer pin: `application/ports.ts`, `infrastructure/identity-runtime.ts`, and `relay-runtime.ts` supply no destination consumer. Keeping `getPrivacyConsumer() === null` and pending outbox acknowledgements is honest; this dependency is open, not a fabricated integration success.
- Billing's strict mandatory providerRequestId/leaseToken/UUID evidence shape also applies to not-dispatched evidence. This candidate does not fabricate those values and returns no non-dispatch proof; verified non-dispatch release remains an explicit gap.

## Earlier finding dispositions and positive source checks

- Prior undefined `billing` identifier in outbox lifecycle is **source-corrected**: worker line 198 uses `billing:null`. Typecheck remains unrun.
- Prior changed-observation generation self-invalidation is **source-corrected**: immutable proof stores captured job generation and separately reads committed generation after its own corrections; resolver compares current generation against committed generation. Added changed-evidence fixture is unrun.
- Tavily now requests `include_usage:true` and accepts a same-response `request_id` plus strict positive bounded integer `usage.credits`. Request ID alone provides no usage proof. Provider units persist separately from approved application-credit cost; no equality of those prices is assumed. Missing usage emits no verified reference.
- Terminal proof is written after the existing live-token/lease/config/target/generation checks and before token clearance, in the supplied transaction; Billing receives the real verified capability and supplied service context. Actual Billing adapter checks immutable operation/quote intent and does not open an independent transaction.
- Provider URL query credential parameters are stripped before reference persistence. No live credential/provider verification occurred.
- No Billing or Planning owner source was edited by the candidate.

## Required follow-up commands and evidence

After source fixes and root merge alignment, from repository root:

```sh
pnpm --filter @repo/web typecheck
pnpm --filter @repo/web exec vitest run src/modules/intelligence/infrastructure/providers/providers.test.ts src/modules/intelligence/application/research-worker.test.ts
pnpm --filter @repo/web exec vitest run src/modules/intelligence/infrastructure/database.integration.test.ts src/modules/intelligence/infrastructure/bound-routes.integration.test.ts
```

The native command requires root's explicitly disposable `TEST_DATABASE_URL` and `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`; test capability fixtures must supply/restore their own synthetic environment. Run fresh-schema and registered existing-schema upgrade paths as appropriate. Add meaningful actual-worker/actual-Billing tests for metered capture plus transaction rollback, unmetered unknown commit, cancellation/stale zero capture, and revoked initiator terminal reconciliation with new dispatch denied. Report exact tested commit and environment; earlier root PostgreSQL passes predate these bindings.
