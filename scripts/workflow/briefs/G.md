# G · Guido prompt suggestions

Use `MichaelF/content-g` in `../pitstop-tracks/G` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Requested model hint is 6.2 Sol with medium effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Follow the opt-in behavior from #122. Choose fixed editable starters using active workspace signals, task and current composer text. Include changelog and technical-buyer examples. Preserve the draft, respect limits, reset on scope changes and do not insert private goal or history text. Show suggestions only on request. Verify the user must explicitly send and that opening or selecting a suggestion causes no provider request.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `apps/web/src/components/fastlane/app.test.tsx`
- `apps/web/src/components/fastlane/app.tsx`
- `apps/web/src/components/fastlane/chat-library.test.tsx`
- `apps/web/src/components/fastlane/chat.tsx`
- `apps/web/src/components/fastlane/guido-suggestions.tsx`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2 src/components/fastlane/app.test.tsx src/components/fastlane/chat-library.test.tsx
```

Open one draft PR against main with Refs #15 and Refs #19. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `G.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
