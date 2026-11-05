# Research persisted-evidence verifier — 2026-11-05

Implemented only the two leased new files in `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`. Confirmed checkout clean at44c86bc, preserved that existing branch and created `MichaelF/backend-research-verifier-20261105` from committed `b42b60768609696b79999887a4b8a6467c39f277` as instructed. No stage/commit/push; no changes to recovery helper checkout, Root's SQL/model work, service authorization, ports, readiness or composition. No database/native/browser/auth/provider/app execution.

Export: `createIntelligencePilotResearchEvidenceVerifier(): PilotProducerEvidenceVerifier` from `apps/web/src/modules/intelligence/infrastructure/pilot-research-evidence.ts`, marked server-only.

The verifier validates exact canonical job/reservation/revision locators and rejects additional caller proof fields. It calls actual `assertServiceCapability(capability,'intelligence.jobs.run')` before reads and after each of three awaited reads. It copies the parsed command before awaits so caller mutation cannot rebind the transaction.

1. Nonlocking exact job+reservation operation lookup derives workspace from persisted operation, never caller workspace. Rejects missing/ambiguous/malformed locator.
2. Calls only reviewed `public.intelligence_research_assert_producer_facts(workspace,job)`; its Identity→grant→usage→operation locks and producer fact/hash validation are the authority. `held` or unexpected/malformed result cannot settle. No `assert_family` call, hash recreation, postsettlement line/evidence/audit dependency, or caller counts.
3. Reloads exact operation+aggregate after those locks, constrained by persisted workspace and all three command locators. Checks protocol, final pointer, decision, monotonic producer version/epoch equality and canonical hash/revision. Shared `parsePilotUnits` bounds producer version to9e15 before exact JS integer conversion and validates nonnegative epoch. The sole returned research line has original held1, approved growth0, still-held0, derived capture1/release0 or capture0/release1; actual aggregate hash/version/revision, job resourceId and revision evidenceId. SQL producer helper remains responsible for verifying historical delivery/finality/plan/hash relationships.

Meaningful controlled tests use actual private-symbol capability minting via `serviceCapabilityForCli` and real current environment scope checks; no capability validator mock. The fake AppTx returns controlled rows and captures actual Drizzle SQL/parameters; it does not execute SQL. Tests prove full capability denial before reads, genuine wrong-purpose/forged rejection, revocation across every awaited read, held rejection without aggregate read, absent/foreign/ambiguous locators, caller-field rejection, database failure propagation, unsafe versions/epoch/hash/protocol/pointer/decision, exact maximum version, exact replay/no writes, command mutation isolation, and query order/actual producer-only function usage. They cannot establish native lock behavior, SQL integrity, aggregate hash correctness or actual Billing settlement.

Validation:

- Focused Vitest from `apps/web`: **53/53 PASS**, one test file.
- `tsc --noEmit --incremental false`: PASS (full app TypeScript, exit0; no generated type/build step).
- Focused Biome check/format: PASS.
- New-file whitespace checks: PASS; only the two leased untracked files in status.
- An initial Vitest invocation from repository root discovered no tests because config include paths are app-relative; corrected cwd invocation above executed all53. No acceptance is based on the empty run.

Frozen SHA256:

| File | SHA256 |
| --- | --- |
| `pilot-research-evidence.ts` | `b6db1e9bacbe365e8674d55ca236c8f78bb04cdf63e42af239b9842832648756` |
| `pilot-research-evidence.test.ts` | `fcac9add22e8c7ea6817dcb94b7023bf760be3721f9d450f1a934241589590a0` |

Both files are under `apps/web/src/modules/intelligence/infrastructure/`. Independent source review remains required. Root must integrate the reviewed SQL function/migration, native producer/Billing terminal evidence and the actual default admission/worker composition; this module alone does not enable research readiness or satisfy full runtime acceptance.
