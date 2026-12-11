# Planning runtime integration — 2026-12-11

Workspace: `/Users/mf/.codex/worktrees/backend-mvp-resume-20261211/fastlane-proj`
Merge: current main `2b883ab0` plus reviewed Research→Planning `d7dd756c`; no commit/push performed.

## Resolutions and preserved semantics

- `intelligence/infrastructure/worker-runtime.ts`: retained current main's real `runPilotSourceResearchBatch` import, default execution, Pilot job counts/continuation, and remaining legacy discovery budget. Added reviewed Planning coordinator type/import and explicit private override. Default composition does not bind Planning readiness or delivery. An explicitly bound coordinator receives the live database transaction plus service capability; only Planning destinations are dispatched. The coordinator itself owns apply→verify receipt→ACK→audit in that transaction. Removed the superseded worker-side actor/owner-based invalidation path and its separate audit helper, as required by the reviewed feature. Replaced incoming non-null assertion with a stable narrowed binding without changing semantics.
- `publishing/scheduling-composition.ts`: retained reviewed research prefix/currentness checks and injectable campaign resolver. Retained all current main Pilot post entitlement, admission/release, TikTok/Instagram review, media and provider bindings. Rejected obsolete eagerly-created Billing singleton from the conflicting incoming hunk; current main's lazy consumer acquisition and `hasPilotPostGrant` branch remain intact. Default resolver has no genuine research retention/readiness adapter and therefore remains unavailable for linked research.
- Audited the six other owned auto-merged files. Opportunity routes and audit actions are additive. Planning research mutation is owner-authorized and requires `planning.approve`; campaign/audience paths acquire the Intelligence prefix before Planning work. Audience changes stale the currently selected research use without reviving it if audience selection later returns. Existing main Pilot handlers/workflows, current Brand guards, and deferred Guido/Meta/Billing composition remain unchanged.

## Exact source files with merged changes (relative to main)

1. `apps/web/src/modules/intelligence/infrastructure/worker-runtime.ts` — conflict resolved, stable narrowed coordinator binding.
2. `apps/web/src/modules/intelligence/infrastructure/runtime.ts` — audited incoming opportunity audit registration.
3. `apps/web/src/modules/intelligence/presentation/handlers.ts` — audited incoming private readiness field and opportunity handlers.
4. `apps/web/src/modules/planning/infrastructure/identity-runtime.ts` — audited incoming research dispatch/prefix/resolver composition.
5. `apps/web/src/modules/planning/infrastructure/postgres-repository.ts` — audited incoming audience-change invalidation.
6. `apps/web/src/modules/planning/infrastructure/audit-actions.ts` — audited incoming research audit registration.
7. `apps/web/src/modules/planning/presentation/http.ts` — audited incoming research route/capability registration.
8. `apps/web/src/modules/publishing/scheduling-composition.ts` — conflict resolved preserving both feature/current main bindings.

New behavioral merge regression file:

9. `apps/web/src/modules/intelligence/infrastructure/worker-runtime-composition.test.ts` — default Pilot counts and residual legacy budget, exhausted budget, unbound default outbox, active transaction/capability delivery seam and non-Planning destination exclusion. Mocks all database/provider/service transport dependencies; no database process or provider requests.

Incoming test files reviewed but not edited by this agent:

- `apps/web/src/modules/intelligence/infrastructure/worker-runtime.test.ts` (embedded PGlite fixture additions).
- `apps/web/src/modules/planning/infrastructure/research-prefix-runtime.test.ts` (prefix before audience Planning receipt).

## Validation

- Initial pure Vitest batch: new worker composition test passes 3/3. Prefix and existing Publishing reschedule tests cannot transform while root-owned Planning schema still contains conflict markers; no behavioral result claimed for those yet.
- Biome check of all eight owned source files plus new test: exit 0, no errors/warnings. One preexisting informational `noUselessTernary` in an unchanged main Pilot handler remains.
- Scoped `git diff --check`: passes.
- No DB/browser/provider/install/commit/push operations performed.

## Remaining verification needs

After root resolves schema/migration conflicts:

- Rerun pure worker composition, research-prefix runtime and existing publishing scheduling-reschedule composition suites.
- Focused embedded PGlite worker, planning repository/review-reference, campaign-research and producer suites should establish currentness/invalidation and legacy/Pilot protocol isolation against the combined schema. Coordinate authorization before executing embedded suites.
- Root retains native canonical migration/concurrency proof, full typecheck and any browser/provider verification. Readiness remains unbound until genuine retained-use readiness exists; mocked tests do not establish production readiness.

## Follow-up verification after canonical schema resolution

Root explicitly authorized focused PGlite worker verification after schema conflicts were resolved and the canonical incoming migration was renamed to `0044_research_planning_use.sql` (journal index 31).

- RED before repair: focused batch passed the three pure files (8 tests), while embedded worker-runtime failed in setup with ENOENT for old `drizzle/0024_research_planning_use.sql` (26 skipped).
- Repaired only the canonical filename and adjacent migration-number comment in `apps/web/src/modules/intelligence/infrastructure/worker-runtime.test.ts`. Preserved the existing producer-only DDL selection, exact 18-statement assertion and intentional legacy/Pilot fixture isolation. This is the tenth changed/test-audited path in this agent's scope and the fourth file directly edited by this agent (other three: two conflict resolutions and new regression test).
- GREEN command from web cwd: `/opt/homebrew/opt/node@24/bin/node node_modules/vitest/vitest.mjs run src/modules/intelligence/infrastructure/worker-runtime-composition.test.ts src/modules/planning/infrastructure/research-prefix-runtime.test.ts src/modules/publishing/scheduling-reschedule-composition.test.ts src/modules/intelligence/infrastructure/worker-runtime.test.ts`
- Result: 4 files passed, 34 tests passed (26 embedded worker + 8 pure).
- Final scoped Biome and diff whitespace checks passed.
- Embedded database only, with explicit authorization; no native DB, providers, browser, installation, commit or push operations.

The earlier schema-blocked and unrun embedded-worker caveats are superseded by this focused GREEN result. Broader combined-schema/native/typecheck verification remains with root and the other assigned owners.
