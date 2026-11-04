# Recovery intent across the application remount — 2026-11-05

## Fix

- Commit `73caf947 Retain recovery intents across app remounts` on `MichaelF/backend-mvp-grant-recovery-boundary-20261105`.
- Added `pilot-recovery-intent-store.ts`, a page-runtime-only in-memory map keyed by the exact actor/workspace tuple. It retains the operation ID for uncertain retries, the accepted/replayed receipt after a summary-read failure, and the known already-recovered marker. It performs no local/session storage writes and makes no reload or cross-tab promise. Server rendering never reads or mutates the client map.
- Restored Brand's existing provider-scope key for `PilotStoragePanel`. This preserves the prior panel remount lifecycle; the recovery intent now survives above that subtree. The application-level WorkspaceContent actor/workspace/generation key remains unchanged.
- The panel reads the stored receipt/conflict only for the active actor/workspace. An accepted receipt after remount suppresses another POST and exposes an explicit GET-only “Refresh current status” action while the latest read is still unavailable. Accepted result storage and ALREADY_RECOVERED conflict storage happen only after the existing current actor/workspace/generation/request-sequence fence passes.
- The generation retry regression now explicitly unmounts and mounts the actual Brand caller through the same-owner provider loading/generation transition. Added remount tests for distinct actor/workspace intent and for accepted POST + failed GET followed by a remount.

## Red before fix

At baseline commit `68613f93`, copied the updated tests into a detached temporary worktree and ran:

`pnpm exec vitest run src/modules/brand/client/pilot-storage-panel.test.tsx -t 'reuses a pending recovery intent after same-owner provider generation refresh|keeps an accepted recovery read-only after a summary GET failure and app remount'`

Both tests failed:

- After the same-owner unmount/remount, retry sent operation B instead of A.
- After accepted POST + failed summary GET + remount, the saved receipt/latest-read state was lost and the read-only summary path was absent.

The temporary worktree was removed afterward.

## Green after fix

- `pnpm exec biome check src/components/fastlane/brand.tsx src/modules/brand/client/pilot-storage-panel.tsx src/modules/brand/client/pilot-storage-panel.test.tsx src/modules/brand/client/pilot-recovery-intent-store.ts` — passed.
- `pnpm exec vitest run src/modules/identity/infrastructure/pilot-recovery.test.ts src/modules/brand/client/pilot-storage-panel.test.tsx 'src/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route.test.ts' --maxWorkers=1` — 3 files passed, 22 tests passed.
- `git diff --check` passed; branch is clean at `73caf947`.

## Limits

The tests use controlled React/API fixtures. They reproduce the actual Brand subtree remount and explicit application-style unmount/remount, but do not run a live browser or validate real Clerk/provider timing, native authorization, SQL commit durability, Billing concurrency, or migrations. The client intent store is intentionally ephemeral to the current JavaScript page runtime; a full reload, separate tab, or process restart may discard it. Integrated typecheck and native recovery acceptance remain pending the separate Billing/migration integration.
