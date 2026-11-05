# Billing research accounting source slice — 2026-11-05

Implemented in `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`, branch `MichaelF/backend-research-accounting-20261105`, base85e9. Uncommitted for Root review. Only six Billing files authored: pilot-ports, pilot-repository, pilot-runtime, new private pilot-research-scope, and two focused test files. No SQL/schema/journal/composition/Intelligence changes. No native/embedded database, browser, provider or external effects. Admission remains unbound by default.

## Implemented

Exact frozen public research types/signatures from `/tmp/mvp-research-billing-interface-freeze-20261105.md`; generic PilotPorts/reserve signature unchanged. Specialized factory is separate `createPilotResearchRuntime`, defaults to an empty registry and fails before prefix/callback when Intelligence verifier is absent or malformed. Existing default composition is untouched.

Shared reserve helpers extract authorization/grant, normalized intent/replay, usage lock/read, and common insert/hold/arithmetic/audit behavior. Generic reserve retains member authorization, active-grant-before-replay and full-meter exact replay. Research wrapper takes owner/workspace→grant→research usage prefix before invoking callback, binds fixed producer intelligence and exactly one intelligence.research unit, allocates server UUID, returns a locator-only frozen token, then commits with that ID after producer inserts. Reservation/line/usage precede Billing audit. No caller quantity/price/outcome/public UUID knob.

Private per-scope WeakMap binds token identity to immutable record, exact AppTx, workspace/actor/session and callback lifetime. Rejects foreign/copy/escaped/duplicate preparation or commit. Failed persistence poisons scope even if callback catches it; unconsumed preparation rejects outer callback. Concurrent/unawaited operations are tracked and drained before scope completion; closure invalidation plus per-write guards prevent continued persistence after callback exit. Tests exercise unawaited preparation and commit with deterministic gates.

Research commit nonlockingly reloads already-locked policy, owner/membership, grant identity/state/policy and usage. Same-transaction owner/member/grant/policy/quota mutations cannot exploit stale prefix snapshots. Terminal scope similarly refreshes original grant/reservation bindings, policy and usage without reacquiring workspace/grant/usage locks. Revoked original grants remain eligible for no-growth settlement; no current-owner requirement is added to service cleanup.

Shared settlement extracted into prefix and verifier/apply phases. Research producer callback runs between those phases. Registered verifier still runs before reservation/line locks and supplies persisted evidence through unchanged three-identifier settlement command. Specialized verifier wrapper enforces exactly one original research unit, growth0, no still-held final line, and exactly capture1/release0 or capture0/release1. Unknown/growth proofs reject before writes. Service capability checked after workspace wait, after prefix waits, before verifier/apply and guarded research mutations. No provider effects inside these callbacks.

## Existing boundary bug exposed and corrected

Controlled repository terminal execution exposed a pre-existing mismatch: locked DB totals are bigint, but `applyVerifiedPilotSettlementLine` eventually calls `parsePilotUnits`, which accepts decimal strings only. Existing pure tests supplied strings and missed the repository boundary. `/tmp/research-billing-test-5.log` preserves the `invalid_units` failure. Root was notified before the fix. The shared call now converts limit/used/held to decimal strings; arithmetic itself is unchanged. This is controlled-source reproduction, not a claimed native reproduction.

## Verification

- Final exact Billing source: `/tmp/research-billing-test-final-3.log`: **4 files,51/51 passed**,720ms. Includes new scoped lifetime tests, mocked query-executor reservation/terminal tests, existing runtime tests and pure accounting tests.
- Controlled cases include generic and research full-meter replay; producer-prefix/write/audit order; actual prepared UUID insertion; same-tx quota/revoke/owner/member/policy changes; genuine capability disabled during workspace wait; revoked original terminal capture with refreshed totals; unknown/growth proof rejection; foreign/copy/escaped/double token; missing verifier; unawaited scope work draining.
- `tsc --noEmit --incremental false`: exit0 `/tmp/research-billing-types-final-3.log`. Canonical Next typegen needed for this fresh checkout; initial missing DATABASE_URL failure preserved `/tmp/research-billing-typegen.log`. Typegen succeeded with inert `postgresql://typegen@127.0.0.1:1/test_typegen_nonconnecting` config only (`/tmp/research-billing-typegen-2.log`), no connection or server launched. The automatic tracked next-env.d.ts change was restored; subsequent typecheck result retained `/tmp/research-billing-types-final-4.log`.
- Biome final six-file pass and repository followup exit0: `/tmp/research-billing-biome-final-2.log`, `/tmp/research-billing-biome-final-3.log`.16 existing repository warnings retained; no unsafe fixes. Controlled Drizzle awaitable query mock has a scoped explained noThenProperty suppression. Initial expected lint/test/type failures remain in numbered logs.
- `git diff --check` passed. No index/ref/commit writes.

## Remaining gates and limits

No native SQL, concurrency/deferred COMMIT, true rollback or production-reader claim from mocked executors. Required canonical bidirectional producer/reservation guards are Root-owned and absent here. Real Intelligence verifier, manifest/children/delivery/aggregate persistence, authenticated owner/worker/reconciliation integration and composition registration remain unimplemented/unbound in this slice. Caller producer/receipt writes must precede Billing commit/audit; the scoped API cannot police arbitrary trusted application SQL after its audit. Actual complete vertical and native integration must validate that ordering. No feature/MVP acceptance or provider readiness claimed.

## SHA256

- pilot-ports.ts `40714eeab519845d299e51d25e4e0d0e0cd4cde3fc9bc6542908006292489c1d`
- pilot-repository.ts `376a91e23ba3cf96796fed7c8fa96c6dccbbeade254ecc8c6bb115b90528cb02`
- pilot-runtime.ts `06ae1642d3bce539133cc6ffb762827e261f139ce95054cc23fd0f9d9e8d5491`
- pilot-research-scope.ts `d00dcaf3d76e4582653530e58cca9a8537e462b13330d2dab9c328758a5afdd8`
- pilot-research-scope.test.ts `2cb908d308585111d0ace3192214b025dc15780d4341570fcac6398f64dd868b`
- pilot-research-reservation.test.ts `52318fc3e92100e5d2c7b8627fca88fdd34d38d770958deb783d9d839e236e0e`
