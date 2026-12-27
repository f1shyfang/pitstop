# H · Dataset acceptance and rights

Use `MichaelF/content-h` in `../pitstop-tracks/H` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Requested model hint is 6.2 Sol with medium effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Compare docs/plans/datasets-production-handoff.md, X verification receipts and the dataset evaluation spec. Record held-out extraction precision, recall, readable-text accuracy, coverage, measured cost and denominators separately for X and LinkedIn. Require 50 canonical posts plus repeats per platform, distinct from social briefs. Mark missing annotations or charges unknown. Distinguish historical automated counts from ground truth. Document matching, failure treatment, reviewer signoff and per-use data rights. Verify links and local evaluator arithmetic. Keep recordings, identities and billing data private.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `docs/dataset-acceptance.md`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter @repo/datasets exec vitest run src/evaluation.test.ts
```

Open one draft PR against main with Refs #15 and Refs #25. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `H.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
