# Worker embedded fixture regression — reproduced and repaired

Only `apps/web/src/modules/intelligence/infrastructure/worker-runtime.test.ts` in boundary checkout changed. Final SHA256 `75c0e8f42d7c8e44f616210fdba51d2df7ceac5fa151c1b89a8e7ca02545b184`. No production code, SQL migration, expectation weakening, branch operation, commit or push. Embedded PGlite only; no native/external/browser/provider effects.

Red: original focused case reproduced expected succeeded versus actual failed. Retained `/tmp/mvp-worker-runtime-fixture-red-20261105.log`. A temporary test-only spy wrapping and rethrowing actual IntelligenceRepository.finishResearchJob captured the inner PostgreSQL cause:42703, `column "source_class" of relation "intelligence_evidence_revisions" does not exist`. Retained `/tmp/mvp-worker-runtime-fixture-diagnostic-20261105.log`. The spy was removed completely after diagnosis.

Cause: this embedded fixture loads only0000/0001/0002/0004. Current real repository writes source_class for provider observations, while its fixture schema predates canonical0023. The worker correctly records a failure on the SQL error; provider billing usage reference is unrelated. No product defect was reproduced.

Repair: fixture reads actual canonical0023, selects exactly its source_class ADD COLUMN and source-class CHECK constraint statements, asserts two matches, and executes them. It does not duplicate or weaken schema definitions. This intentionally remains the minimal legacy worker fixture; full accounting migrations and guards are covered by the native protocol/admission suites. Existing success, unknown billing, persisted batch/observation, audit and no-settlement assertions remain unchanged. Added readback requires the actual stored revision class competitor_ad.

Green: entire worker-runtime test file11/11 passed. Log `/tmp/mvp-worker-runtime-fixture-green-20261105.log`. Full web TypeScript checking, Biome and whitespace checks passed. Existing PGlite afterAll closes the embedded client and restores env. Independent source review requested before commit/integration. Root owns separate canonical migration statement-breakpoint correction and native lease.
