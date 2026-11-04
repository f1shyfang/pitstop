# Final recovery caller delta review — 2026-11-05

**Verdict: NEEDS WORK — one confirmed P2: the production App ancestor still remounts the panel during provider refresh.**

Reviewed clean boundary checkout `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105` at `68613f93`, actual delta from1702544e, the Brand remount fix report and the full production ancestor chain. No source/index edits; only this requested report written. No provider/browser/DB/external actions.

## Confirmed P2: App removes/rekeys the entire Brand subtree on transient provider transitions

`apps/web/src/components/fastlane/app.tsx:306–311` renders WorkspaceContent only while Identity status is ready with actor and selected workspace, and gives it `key={`${identity.actor.id}:${identity.selectedWorkspace.id}:${identity.generation}`}`. `WorkspaceContent` renders Brand at `:454`; Brand renders PilotStoragePanel at `brand.tsx:40`. Therefore removing the direct panel key in68613f93 does not preserve the panel instance through the actual application lifecycle. Loading/error removes WorkspaceContent entirely, and a new ready generation changes its key in any case.

Actual provider refresh at `components/providers/workspace-provider.tsx:298–306` sets loading with null actor/workspace and allocates a generation, then at346–363 restores ready or error with another generation. This is the exact transient same-owner/workspace scenario in the prior P2. During that transition App unmounts Brand and PilotStoragePanel. The new panel's `recoveryOperations` ref at `pilot-storage-panel.tsx:74` is empty. If operation A has uncertain delivery and the refreshed summary still shows missing binding, the owner's explicit retry at `:257–260` generates operation B. A can still commit after the read; B then conflicts rather than replaying A's immutable receipt. Same-intent retry identity remains broken in the production path.

The changed test at `pilot-storage-panel.test.tsx:477` now renders actual Brand, which correctly caught the first direct-key issue. It still does not render the actual App/WorkspaceContent ancestor and therefore misses this remaining remount. Source tracing establishes the defect directly; no runtime reproducer or source test edits were made during this read-only review.

Fix direction: keep the small actor/workspace intent state in an appropriate owner that survives the actual App loading/error/generation lifecycle, or otherwise provide intentionally bounded retry retention across those unmounts. Do not indiscriminately remove the global workspace fence/key and destabilize unrelated modules merely to retain this small state. Verify the same-owner retry through the actual App ancestor or an equivalent test that exercises its real unmount/key behavior, including independent actor/workspace operation identities. This is the existing selected same-intent requirement, not a new full-page-reload persistence requirement.

## Other delta checks

- Within a surviving component instance, recovery's actor/workspace operation map, current snapshot/sequence guards, historical receipt suppression of a second mutation, GET-only summary retry and ALREADY_RECOVERED reconciliation remain coherent. No new P1/P2 found in those local branches.
- The new enrollment map at `pilot-storage-panel.tsx:73` is actor/workspace scoped by the tuple at62. An actual different actor/workspace therefore cannot receive the prior enrollment operation ID. Acknowledgments/errors reset in the transition effect at90–121. Pending enrollment scope at70,88,159,188 prevents old-scope pending completion from clearing a new scope's pending state. Enrollment query results are scope tagged and request-sequence fenced; actual useWorkspaceApi additionally validates the live snapshot before dispatch/after resolution and rejects stale context. These protections are sufficient for the proposed stable-panel lifecycle; no confirmed new enrollment leak was found.
- Normal uncertain enrollment retry continues to reuse its tuple operation ID at154–157. Current successful summary reads clear only that tuple's enrollment key at136/174. The tests cover ordinary enrollment and same-generation transport retry; new enrollment scope-transition behavior is source-checked rather than a dedicated test here.

## Independent checks and limits

Node24 command from `apps/web`:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH ./node_modules/.bin/vitest run src/modules/identity/infrastructure/pilot-recovery.test.ts src/modules/brand/client/pilot-storage-panel.test.tsx 'src/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route.test.ts' --maxWorkers=1
```

**3 files /21 tests passed**, duration1.28s. `git diff --check 1702544e 68613f93` passed; worktree clean. Controlled component/API seam tests do not prove live app reachability, native authorization, SQL commit durability, races or migrations. Final Billing/SQL integration and integrated typecheck remain pending elsewhere; no claim is made for them.
