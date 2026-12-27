# A · Studio reference review

Use `MichaelF/content-a` in `../pitstop-tracks/A` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Compare source `4d6dd517654af5eb28603cda97572f1bb3b460af`. Requested model hint is 6.2 Sol with medium effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Compare the closed #109 head with #228 and the current Studio. Inventory library browsing, curator work, pattern selection, source eligibility and manual export in the gap report. Reuse the existing preview, permissions, worker and Billing path. Expose only eligible reference IDs, allow exclusions, invalidate the old preview and require a new quote, consent and confirmation. Keep the two-example minimum. Verify Brand-only, retrieval, revoked access and existing revision recovery. Separate historical X judge scores from current human acceptance.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `apps/web/src/modules/creative/social-posts/application/commands.test.ts`
- `apps/web/src/modules/creative/social-posts/application/commands.ts`
- `apps/web/src/modules/creative/social-posts/client/social-post-api.test.ts`
- `apps/web/src/modules/creative/social-posts/client/social-post-api.ts`
- `apps/web/src/modules/creative/social-posts/client/social-post-editor.test.tsx`
- `apps/web/src/modules/creative/social-posts/client/social-post-editor.tsx`
- `docs/social-library-gap.md`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2 src/modules/creative/social-posts/application/commands.test.ts src/modules/creative/social-posts/client/ src/modules/creative/social-posts/application/rag-preparation.test.ts
```

Open one draft PR against main with Refs #15 and Refs #16. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `A.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
