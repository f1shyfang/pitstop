# B · LinkedIn validation budget

Use `MichaelF/content-b` in `../pitstop-tracks/B` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Requested model hint is 6.3 Astra with high effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Read docs/social-post-generation-implementation.md under Deployment prerequisites. Measure serialized checker inputs at the 3,000-code-point boundary. Keep all assertions, qualifiers, rules and comparison text. Reserve 12,000 candidate bytes inside 16,000 with no truncation. Pin a versioned projection and reject mismatched evidence, stale health and oversize contexts. Keep the v1 X path stable. Exercise local Brand-only drafting to export with simulated Clerk and transport, and full-length retrieval checks. Use a disposable PostgreSQL database on 127.0.0.1 with pgvector and TEST_DATABASE_URL_UNPOOLED pointing to test_social_q. Include the environment suite as a separate check.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `apps/web/src/modules/creative/social-posts/infrastructure/ai.test.ts`
- `apps/web/src/modules/creative/social-posts/infrastructure/ai.ts`
- `apps/web/src/modules/creative/social-posts/infrastructure/model-runtime.test.ts`
- `apps/web/src/modules/creative/social-posts/infrastructure/model-runtime.ts`
- `apps/web/src/test/social-posts/linkedin.postgres.test.ts`
- `apps/web/src/test/social-posts/retrieval-runtime.postgres.test.ts`
- `docs/social-post-generation-implementation.md`
- `packages/env/src/social-generation.ts`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2 src/modules/creative/social-posts/infrastructure/ai.test.ts src/modules/creative/social-posts/infrastructure/model-runtime.test.ts src/test/social-posts/linkedin.postgres.test.ts src/test/social-posts/retrieval-runtime.postgres.test.ts
pnpm --filter @repo/env exec vitest run src/social-generation.test.ts
```

Open one draft PR against main with Refs #15 and Refs #16. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `B.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
