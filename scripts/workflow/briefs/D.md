# D · Brand Kit extraction review

Use `MichaelF/content-d` in `../pitstop-tracks/D` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Requested model hint is 6.2 Sol with medium effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Use synthetic website responses with the existing safe extractor and a trusted selectable-text PDF with local Poppler pdftotext. Trace proposals through review, partial acceptance, correction, provenance, stale saves and the resulting Brand context. Assert no implicit publishing or model permissions. Measure acceptance, changes per accepted profile, omissions and rewrite share per source. Test empty denominators. Describe the limits of fixtures, PDF ingestion and visual extraction separately from user acceptance.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `apps/web/src/modules/brand/application/brand-service.test.ts`
- `apps/web/src/modules/brand/evaluation/extraction-review.test.ts`
- `apps/web/src/modules/brand/evaluation/extraction-review.ts`
- `apps/web/src/modules/brand/evaluation/pdf-fixture.ts`
- `docs/brand-extraction-validation.md`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2 src/modules/brand/application/brand-service.test.ts src/modules/brand/evaluation/extraction-review.test.ts src/modules/brand/infrastructure/safe-website-extractor.test.ts
```

Open one draft PR against main with Refs #15 and Refs #17. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `D.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
