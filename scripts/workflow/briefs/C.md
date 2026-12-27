# C · Offline quality scorer

Use `MichaelF/content-c` in `../pitstop-tracks/C` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Requested model hint is 6.2 Sol with medium effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Freeze a synthetic holdout of 25 distinct X briefs and 25 LinkedIn briefs before scoring. Pin the model, prompt, corpus and rubric. Evaluate three first-attempt variants under each explicit mode. Two independent readers review relevance, voice, clarity and substantive defects. Adjudicate disagreement. Count only local edits as minor. Include failures and omissions in the denominator, separate platform and mode rates and test a result below 40/50 and one at 40/50. Report negative cases separately, including authorization, copying, injection, provider failure and cancellation. Ship local CLI instructions. Keep model credentials and private outputs out of fixtures.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `apps/web/src/modules/creative/social-posts/evaluation/README.md`
- `apps/web/src/modules/creative/social-posts/evaluation/briefs.json`
- `apps/web/src/modules/creative/social-posts/evaluation/score.test.ts`
- `apps/web/src/modules/creative/social-posts/evaluation/score.ts`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2 src/modules/creative/social-posts/evaluation/score.test.ts
```

Open one draft PR against main with Refs #15 and Refs #16. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `C.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
