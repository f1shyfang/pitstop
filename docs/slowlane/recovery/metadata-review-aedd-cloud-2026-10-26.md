# Independent metadata source review — aedd follow-up

Reviewer: fresh GPT-6.1 Sol / medium agent `metadata_independent_review`. Exact reviewed delta: `8fc341a5e201aad3605968d10045a4e1b94b5ea8` to `aedd35a49fa60504a95c69b43190c42dfbadb149`, plus complete draft harness. Source inspection only; no edits, installs, generation, database connections, native tests, provider calls or network operations.

Verdict: approve a bounded corrective follow-up. Do not admit the draft for native prefix recovery, registered migration execution, metadata acceptance or integration as a passing harness. Registered commands correctly fail closed.

Line references below identify exact aedd source under `apps/web/scripts/recovery/`.

| Priority | Finding | Required correction |
| --- | --- | --- |
| P1 | `catalog.ts:13–33,201–208` retains `drizzleInfrastructure`; `registered.ts:208,236` compares entire catalogs, so replay's empty infrastructure and registered's three validated objects cannot match. | Separate evidence from an explicit application projection; validate infrastructure independently and reject extras. |
| P1 | `catalog.ts:127–133` joins constraints only through `conindid`; referencing foreign keys also point to the target unique index, duplicating/misattributing ownership. | Restrict owners to p/u/x. Before trusting native inventory, prove referenced uniqueness plus multiple FKs. |
| P1 | `catalog.ts:276–322` and `replay.ts:94,114` cover only Publishing's deferred credential FK from prefix 7. | Include exact `identity_workspaces_owner_membership_fk` from canonical 0002 line144 and check prefixes from 2; ledger and behavioral proofs must cover both. |
| P2 | `catalog.ts:121–122` indexes zero-based `indoption` using one-based ordinality. | Use ordinality minus one with appropriate cast; distinguish included columns; prove mixed order/null-placement natively. |
| P1 smoke readiness | `smoke.ts:53–75` exports only the new table after seeding ten inherited tables, causing interactive removal/rename prompts. | Preserve complete seeded representable schema and add exactly one unambiguous table. Assert retained plus added snapshot; reject error diagnostics and require a real append. |
| P2 | `generate.ts:192–209,224`, `cli.ts:135,146` use fixed checkpoint/config/reconstruction/proposal paths. | Scope all artifacts to a unique attempt, preserving failed attempts. |

Prior findings 1 (positive no-op evidence), 3 (seed verification), 4 (actual paths), 5 (suffix naming), 7 (registered config collision), and 8 (preflight both grants) are mechanically corrected. Prior finding 2 (admission) is safely mitigated by unconditional rejection before grants/environment/database work; full admission remains absent. Prior finding 6 remains incomplete as described above. Installed CLI behavior was not established because the original smoke failed. Author-reported fifteen pure tests were not rerun by this reviewer.

Next permitted scope: isolated harness/tests/method-document corrections and focused pure verification. A credential-free file-only smoke requires fresh review of the corrected fixture. Native prefix recovery additionally requires corrected catalog review, complete unsupported-property coverage, defined prefix snapshot/catalog checks, and a separately issued exact local database grant. Registered execution remains blocked until inherited integrity/UUID chain, field-level parity, deferred behavior and partial-failure/ledger gates are implemented and independently reviewed.

Canonical 0000–0012, inherited metadata, default production configuration and excluded Publishing 0013 remain untouched.
