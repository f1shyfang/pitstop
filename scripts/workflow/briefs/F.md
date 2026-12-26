# F · Industry profile suggestions

Use `MichaelF/content-f` in `../pitstop-tracks/F` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Requested model hint is 6.2 Sol with medium effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Provide editable industry-specific audience and voice defaults and literal lists in a standalone Brand domain module. Review copy locally for claims needing proof, confidential terms, attacks on named competitors and questionable tone. Return reviewable offsets and questions. Do not echo private terms or change enforcement, storage, authorization or publishing. Test workspace isolation, neutral mentions, literal punctuation, Unicode offsets and user edits. This track holds the shared-file reservations. Leave both reserved files unchanged for this implementation.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `apps/web/src/modules/brand/domain/industry-profile.test.ts`
- `apps/web/src/modules/brand/domain/industry-profile.ts`
- `apps/web/src/modules/creative/social-posts/domain/contracts.ts`
- `pnpm-lock.yaml`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2 src/modules/brand/domain/industry-profile.test.ts
```

Open one draft PR against main with Refs #15 and Refs #18. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `F.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
