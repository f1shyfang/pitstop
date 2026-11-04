# Independent integrated product review — 2026-11-05

Verdict: **NEEDS WORK — one confirmed P2 at pinned source b33554ebdb94f79db075f1b9fc3e88c19758a25f.** No confirmed P1, tenant-authority, receipt-confusion or stale-render defect found in this bounded review. This is not whole feature/backend acceptance.

## Confirmed P2: chunk recovery entry inserts below the driver parameter ceiling

Path: `apps/web/src/modules/billing/infrastructure/pilot-repository.ts:4141` (`scan.entries.map` through line 4162); scanner maximum at line 1967.

A supported recovery inventory containing **3,641 or more total competitor rows**, including archived rows, cannot be persisted by the current single bulk INSERT even though the scanner accepts up to 10,000. Each mapped entry binds 18 parameters. The installed production postgres-js 3.4.9 driver (`node_modules/.pnpm/postgres@3.4.9/node_modules/postgres/src/connection.js:186`) rejects a query with `q.parameters.length >= 65534` as `MAX_PARAMETERS_EXCEEDED`. Thus 3,641 entries produce 65,538 parameters. These can all be archived, so the active quota does not make the trigger unreachable. Legacy over-limit inventories are explicitly allowed by the plan.

Independently reproduced without a database using Node24.22.2, `node --conditions=react-server --import tsx --input-type=module`, the actual exported `billingPilotOpeningEntries` schema, `drizzle.mock()`, and the exact 18-field recovery entry shape. `.insert(...).values(...).toSQL()` returned 18 parameters for 1 row, 65,520 for 3,640, and 65,538 for 3,641. At 10,000 rows, the installed Drizzle compiler itself threw `RangeError: Maximum call stack size exceeded` in `mergeQueries` while spreading the parameter list. This is a source/compiler/driver proof, not a full native recovery execution.

The transaction should roll back safely; the impact is an owner recovery that repeatedly fails below its declared inventory bound, leaving competitor accounting unavailable. The raw driver/compiler exception maps to the route's generic 500. Fix direction: insert bounded chunks of entries in the same AppTx, preserving ordinals, complete evidence and deferred atomicity; add a meaningful large archived inventory regression. Reducing the source bound would change the selected 10,000-entry contract.

## Reviewed integrated behavior

Read repository/web AGENTS, development/work-tracking instructions, the focused code-review skill, selected plan with amendments, independent SQL review, root remount delta review, and native contract report. The assigned `/tmp` artifact path overrides the skill's default report destination. No source/index/database/provider/browser/external writes were made. The only written artifact is this report.

- **Command/Identity authority:** actual HTTP route uses mutation/origin and verified actor guards, strict one-field operation UUID body, and no-store responses. Identity owns the outer real transaction and current workspace owner fence; Billing rechecks that owner, locks the actual grant, derives the complete actor/workspace/grant/policy/disclosure identity, and records/verifies the permanent intent on that same AppTx. The outer transaction promise does not resolve before COMMIT. No caller-selected grant or policy is accepted.
- **Replay and admission:** exact intent and matching accepted receipt precede first-acceptance active-grant checks. Different-key already-recovered returns the bounded 409; mismatched intent remains a distinct conflict. Current-owner authorization precedes both paths. Replay returns immutable observation counts, does not rescan, revive a grant, increment usage or synthesize a second acceptance. Existing grant/origin, missing-source zero-baseline/storage eligibility and lineage checks are explicit; ordinary quota does not falsify over-limit observation counts.
- **Scanner/private permit:** frozen WeakMap capability is bound to exact AppTx and scoped workspace/grant/header/operation/source pin; finally removes it. Pages are cloned/frozen, capped at 200, sorted and unique with validated canonical IDs/version/fingerprint/classification/quantity, bounded to 10,000 with deadline and explicit exhaustion. The actual source uses scoped SQL keyset ordering with 201-row lookahead and the SQL fingerprint function. Raw PostgreSQL integer versions, bigint strings and Date/string timestamps are accommodated at the appropriate interfaces. Manifest hash matches exact source bytes. Bounds represented as PilotOpeningScanError become bounded 503; arbitrary source/driver failures remain generic 500 and do not claim acceptance.
- **Integration and current state:** production composition binds the actual pinned reader. Initial v1 header insert explicitly lists legacy columns so the newly nullable recovery field does not break pre-0019/0020 fixture upgrade paths. The prior SQL report's projection/applicable-pointer and archive proof assessment remains a separate bounded PASS; no full SQL re-review was duplicated.
- **Actual UI lifecycle:** inspected `components/fastlane/app.tsx` ready-only subtree and actor/workspace/generation key, Brand's retained generation key, `useWorkspaceApi` abort/current-context fencing, panel and module-level ephemeral intent store. Same actor/workspace uncertain intent survives actual subtree unmount and retries the same UUID. Different actor/workspace keys differ; scope/generation/request sequence checks discard stale completions. Accepted receipts and already-recovered flags suppress another mutation even after failed GET/remount. Historical receipt wording is separate from the independently refreshed latest summary. GET remains read-only. No reload/cross-tab durability is claimed or required here.

## Independent controlled execution

Node24.22.2, with DATABASE_URL, DATABASE_URL_UNPOOLED and TEST_DATABASE_URL_UNPOOLED removed, ran focused Vitest suites for Identity recovery wrapper, recovery route, pilot panel/remounts, pinned source manifest and pilot runtime: **5 files / 30 tests passed**. No DB environment/native suite was enabled. These tests materially cover boundary behavior but do not exercise the large entry insert; existing native success controls use small inventories. No coverage percentage was generated.

At initial inspection HEAD was exactly b335 and clean. By final inspection the core worker had modified only `pilot-competitor-recovery.postgres.integration.test.ts`; source hashes below are computed from `git show b335:<path>` and remain pinned. That later native-test delta is not certified by this report.

## Remaining gates, separate from the confirmed defect

The supplied native contract report provides independent migration/forgery/COMMIT evidence; author/root reports additionally describe both grant origins, real route/default reader, replay/no-growth, revoked exact replay, former-owner denial, over-limit11 and ordinary create/edit/archive/storage capture. Those are relevant evidence, not independently rerun native outcomes here. Before complete acceptance retain explicit proof of same-recovered-grant original generated-output terminal settlement and storage release (including after revoke), first-revoked/nonowner/foreign cases, actual observed lock-barrier races, real owner browser recovery, and current-head CI. Do not mark these as product bugs solely because verification is pending. No payment/provider/invitation scope or whole backend completion is claimed.

## Exact pinned SHA256

- `18c5bb82c3f0dd2a8cd18b95f0e7407427a2abf00693911cb41dddaf4e4a3f30` — `apps/web/src/modules/billing/infrastructure/pilot-repository.ts`
- `e819087bc19bfae95a410b685d6e03335e0f2d92b7b8cd10a1f0febbdbdb1bd4` — `apps/web/src/modules/billing/application/pilot-ports.ts`
- `d84992b96d2cc3b1be92b49fe5f4eb543c6179e49292c968536099ffe25dc7dc` — `apps/web/src/modules/billing/infrastructure/pilot-runtime.ts`
- `037d6712595a005fd0b91406e09742733b3cb4b51094acdf26cdfe61aaee5a03` — `apps/web/src/lib/pilot-storage-composition.ts`
- `7a93525764f1be99f1168594deb68c63bb7b0719cfe5b384a21e41cb92bf36d3` — `apps/web/src/modules/identity/application/pilot-recovery.ts`
- `f3aba45bd66a32679bdcd210e81be094ac7835d4e044d767f4090603cf94d33f` — `apps/web/src/modules/identity/infrastructure/pilot-recovery.ts`
- `90b710516889ea398551e6e1bf872b33201ef88a1967c1c81412d6c04e4c1039` — `apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route.ts`
- `cfaf27ff339c57ada720dd6eddce2ec4fb665b3dada5e9354f283f230558a029` — `apps/web/src/modules/intelligence/infrastructure/pilot-competitor-recovery-source.ts`
- `a92deea0ff2f285fc8a377aed000f2a8a97ec4de46ab46023d32afbb30e4a17e` — `apps/web/src/modules/intelligence/infrastructure/pilot-competitor-recovery-source.json`
- `c8f273611ee7367646ee27a56e21237eb0f4301b62a2f4e4ba3e8f997c07ec9a` — `apps/web/src/modules/brand/client/pilot-recovery-intent-store.ts`
- `67d49e1773633c0faae2b693124db9bc402e30b89fc0f026dd4c2f1ca6a32df2` — `apps/web/src/modules/brand/client/pilot-storage-panel.tsx`
- `a7ad9d46780f7f19ee49d86ff4820dc38b6130a869b032a9698d6e11a69fc83c` — `apps/web/src/components/fastlane/app.tsx`
- `eae5ab005affde67c55424186e74d231b1f433de76d0a3febf16462e808d9e0d` — `apps/web/src/components/fastlane/brand.tsx`
- `e7f9666f17778ad9f66316831160175db4e8398df0695cb93ec5db67166d895b` — `apps/web/drizzle/0022_pilot_competitor_recovery.sql`
