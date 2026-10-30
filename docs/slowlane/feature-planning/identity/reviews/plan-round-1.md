# Independent implementation-plan and consistency review — round 1

Reviewer: `/root/identity_plan_review`, independent of author `/root`. Inherited/default agent route, no explicit model/effort override; underlying runtime identity is not independently introspectable. Read-only source/document review, no implementation, API, database, provider or browser commands executed.

Exact reviewed SHA-256:

| Artifact | SHA-256 |
|---|---|
| implementation-plan.md | `762afdbfc70ece5f0cd7717f955bee5e78e5294e38edc08642c7feb2ceef9f60` |
| technical-spec.md | `1f3cd41bd7e175d54c8c4c509389f66edf2385954fbdb4a441f82744239555cb` |
| prd.md | `97880eed78f2fce6ace4f69c87089ba15f21b91b737a9e584cada72fd5888d8a` |
| coverage.md | `4bc25d72ccb9cb6000110334104cf94a72cf8d3fdc5dc18a890b6c18c19d7966` |
| backlog-evidence.md | `be61bfcd09266a2968eab416c7125d7f1abeaf6cb4b75b7944e6e29a5346c6af` |

Read the complete actual plan, PRD R1–R13, specification S1–S10, coverage/backlog supplement, prior final PRD/spec reviews, main AGENTS/PRODUCT/package/test configuration, and relevant immutable recovery source (core/preferences/routes/provider/API/test configuration/shared contracts). Main baseline `61486fb99e470f2a72a39458cdc6be040989d7d4`; recovery `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`.

Result: **CHANGES REQUIRED — 3 P2 findings**. No implementation-plan gate closure or final consistency PASS claimed.

## F1 — Explicitly adopt test/runtime configuration prerequisites before using recovery suites (P2)

The plan deliberately starts from main and avoids a wholesale recovery merge, but no slice assigns the required test configuration/dependency changes. Main `apps/web/vitest.config.ts` includes only `src/**/*.test.ts`, lacks the `@` and `server-only` aliases, and has `passWithNoTests:true`. The plan's `api-fetch.test.tsx` and rendered React checks cannot be counted correctly under that configuration; a test-file command can report no matching tests without establishing the claimed check. Main also lacks recovery's `@testing-library/react`, `jsdom`, `tsx`, explicit `server-only` dependency and test shim. Recovery's actual vitest config includes `.test.tsx` and both aliases; these are material prerequisites, not business-domain imports.

Action: assign `apps/web/vitest.config.ts`, `apps/web/src/test/server-only.ts`, the minimal required `apps/web/package.json`/root lockfile changes and any identity test-harness files to an early shared setup step, under root ownership. Inspect/adopt only necessary dependencies (PGlite is supplemental if retained), not all recovery AWS/business packages. Require known nonzero test-file/test counts or disable passWithNoTests for gate commands so missing/skipped suites cannot pass. This preserves the plan's selective-adoption rule while making its verification executable.

## F2 — Slice 1 acceptance depends on modules/routes deferred to later slices (P2)

Slice 1 requires bootstrap, same-AppTx/native tests and a GET `/me` -> settings version -> preference PATCH contract test, but its exact paths omit `modules/identity/infrastructure/schema.ts`, `modules/identity/application/preferences.ts` and `app/api/identity/me/preferences/route.ts`. Schema first appears explicitly in slice 3; preferences/PATCH are assigned again in slices 3/6. Actual recovery `application/core.ts` imports all identity schema exports through the aggregator; the actual PATCH route imports `updateActorPreferences` from application/preferences. Starting from main, slice 1 cannot compile/prove its stated gate unless these dependencies are moved/adopted early. Its route-to-client test also references the client first adopted in slice 2.

Action: explicitly adopt identity schema/defaults and actor-preference backend/PATCH route in slice 1, with focused route/DTO/CAS tests there, and move the actual rendered route-to-settings-client contract check to slice 2 (or otherwise make the prerequisite order concrete). Leave workspace/member notification UI behavior and language work in slice 6. Clarify that later references are refinements, not the first availability of prerequisites. Verify the adoption matrix and slice exits do not rely on modules only scheduled later.

## F3 — Observability design has no implementation/test assignment (P2)

PRD measurable outcomes require tracking bootstrap success/error, authorization denials, conflicts, delivery outcomes and oldest queued attempt. Specification S9 defines safe structured logs, counters/queue age and staging alert baseline. The plan's slices implement audit and delivery status, but none assigns operational instrumentation or its privacy verification; the final evidence step records test commands rather than adding these counters. Recovery route source currently logs unexpected error class/request ID, not the full specified operational signals. Audit events and owner delivery UI are not substitutes for operational metrics.

Action: assign minimal content-free operational instrumentation to concrete identity/shared modules (for example a small identity observability adapter plus API/auth/bootstrap/runner hooks), safe injectable sink/configuration and tests. Define where queue-age measurement and staging baseline/alert evidence are produced. No new paid service or deployment is required; absent external telemetry can be documented explicitly, but specified counters must have an implementable local emission/verification contract. Trace this work to PRD outcomes and S9 in the plan/risk map.

## Cross-document consistency and full review scope

PRD/spec product contracts remain mutually consistent in this review; no new PRD or specification amendment is required for these plan findings. The plan otherwise preserves owner/member behavior, legacy subject separation, GET-me compatibility and explicit inactive-replay change, invitation consent/read visibility/expiry/throttles, durable delivery uncertainty/capability/lease recovery, tenant/read/write fences, request-scope source attribution, preference defaults/CAS/rejoin, safe atomic audit/pagination, native/driver/migration proof, UI ownership, accessibility, current browser blocker, ten-domain and separate Brand Kit/LinkedIn boundaries, exact-source recovery adoption and planning-only stop. Existing external/native/browser/scheduler gates are correctly identified as future release dependencies, not unresolved design findings. Final consistency closure awaits fixing and fully re-reviewing the plan.
