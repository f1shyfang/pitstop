# Creative recovery multipart uncertainty hold — proposed

GPT-6.1 Sol medium planning inspected720e8d673d5ab3597b59a05597d27560dbfb1083 and docs-only03be02e; Creative tree unchanged. Status: independent PLAN review/root GO required. No implementation/execution implied.

## Exactly two files

apps/web/src/modules/creative/application/media-recovery.ts and apps/web/src/modules/creative/infrastructure/media/media-recovery.test.ts. No storage/public-port/Billing/Identity/schema/UI/BrandKit source changes.

## Defect and proposed contract

Current recoverMultipart→incomplete→expired cleanup→storage.remove→quota.release treats empty/incomplete observations as terminal absence. S3 incomplete includes zero/multiple matches, missing upload IDs/parts and invalid manifests; earlier Create/Complete can still finish later. Abort/List/Delete/HEAD emptiness does not establish no later effect. Revoked creator cleanup can also lack persisted object version.

Every multipart incomplete observation defers, including after expiry. Cleanup without a persisted nonempty storageVersion defers before destructive storage or quota release; exceptions/timeouts grant no absence proof. Preserve original reservation/quota/uncertainty; C2 claim lease/updated_at progress remains. Do not mark work released/complete/failed merely because old. A persisted version alone never grants deletion of committed quota: preserve actual supplied-AppTx committed deletion reconciliation and its hold when no terminal reconciler exists. No new retries/capability/activation/policy.

This intentionally holds abandoned uploads/reservations. It closes recovery paths only, not a general terminal-absence protocol or all late-effect paths. media-service direct finalize-error release and materializer intent cleanup remain separate open reviews; full C3 deadlines need Billing quota latency/cancellation contract.

## Evidence

Actual recovery runner/repository/access with real PGlite predicates and genuine synthetic service capability; label external storage fixtures. Expired incomplete defers with zero remove/release/commit; missing-version cleanup (including revoked creator) defers with unchanged persisted reservation/state. A controlled external Create/Complete resolves late after empty observation: quota stays held/no cleanup success. Reconstruct repository/access/runner and recheck persisted result. Preserve completed-object recovery, committed-quota deletion and no-terminal-reconciler controls. Replace existing expired-incomplete abort/release expectation while retaining that regression fixture. Reject actual outbound calls; native lease competition is separately scheduled.

Independent plan PASS/root exact ownership → isolated Luna high implementation → independent Sol exact-source review → root scheduled focused tests/typecheck/integration. No provider/native execution without later grant. Advertising public readImmutable stays unchanged; no unsupported signal argument. C2/provenance accepted work is preserved.
