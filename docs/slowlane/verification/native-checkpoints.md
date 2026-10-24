# Native PostgreSQL checkpoint evidence

These are pinned draft checks, not domain completion claims. Runtime: local PostgreSQL 18.6, task-owned database test_slowlane_backend_20261025 on localhost. No production database or live provider calls.

## Creative ae1489e6514869552cba7d437c82c1b4443d05fc

Executed the exact pinned creative-postgres.integration.test.ts and 0006_creative.sql in an extracted temporary checkpoint with installed workspace Vitest/postgres dependencies. Used --root pointing at the extraction and the repository Vitest config. Explicit TEST_DATABASE_URL and TEST_DATABASE_URL_UNPOOLED targeted the local test database.

Result: 1 test executed, 1 failed. PostgreSQL error: `could not determine data type of parameter $2`. Initial INSERT uses $1/$3 but supplies workspaceA/workspaceB/actor, leaving $2 untyped. No pass is claimed. Earlier first invocation with the default root matched no tests and was immediately corrected; zero executed tests is not validation.

Root relayed exact failure to Creative coordinator for Luna correction and Sol review. Also requested meaningful competing quote-consumption evidence, because attempting to point at a nonexistent secondJob only demonstrates a foreign-key failure. Final composition, shared envelopes/workspace auth and UI remain in progress on the draft branch. Retest the fixed pinned revision before completion.

## Creative 30e45fe445de40bdaad9a842e6f8e620a52e5a50

Retested the exact fixed test and migration on the same native PostgreSQL18.6 isolated test database. Result: 1 test executed, 1 passed. The revised SQL uses contiguous parameters and attempts competing jobs against one quote with a unique database constraint. This is native migration/constraint evidence only; remaining repositories, services, concurrency, composition and UI still require their own verification and final review. Root relayed the pass and its scope to the Creative coordinator.
