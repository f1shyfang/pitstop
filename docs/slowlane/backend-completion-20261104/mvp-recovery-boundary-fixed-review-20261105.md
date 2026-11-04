# Independent recovery boundary fix review — 2026-11-05

**Verdict: NEEDS WORK — one confirmed P2 remains through the production caller remount.** The local accepted-POST/failed-summary and ALREADY_RECOVERED fixes are sound. This is not acceptance of the pending Billing/SQL integration or complete recovery workflow.

Reviewed clean `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105` at `1702544e`, specifically the actual panel/test diff from `f75e7ace`. Read the earlier two-P2 review, fix report, selected plan and composition amendment. Traced the actual WorkspaceProvider transitions/current snapshot API and useWorkspaceApi request/error fencing. Source and index remained untouched; the only authored artifact is this report.

## Confirmed finding

### P2: Brand remounts the panel on provider generation/status changes, discarding the retained intent map

`apps/web/src/components/fastlane/brand.tsx:44` renders `<PilotStoragePanel key={workspaceScopeKey(workspace)} />`. The actual key helper in `apps/web/src/modules/creative/client/workspace-scope.ts:19` includes status, actor, workspace and generation. The actual creative workspace adapter at `workspace-client.tsx:27` forwards Identity generation and maps provider status. Thus a provider refresh unmounts the old panel and mounts a new instance; the new map at `pilot-storage-panel.tsx:70` is empty. This is not the out-of-scope full browser reload case: it is the exact same-owner provider generation/loading transition that the earlier P2 required fixing.

Concrete sequence: owner submits operation A and its transport outcome is uncertain; normal provider refresh enters loading and returns the same owner/workspace with a new generation; Brand changes the React key and resets the panel's refs/state. If the summary still shows missing binding, acknowledgement plus retry at `pilot-storage-panel.tsx:243` creates operation B. A may still commit after that summary. The new map would retain A only if the component instance survived; this actual caller prevents that. It violates the agreed same-intent retry contract and can produce a different-key already_recovered response instead of A's immutable receipt.

Verified by reading the actual Brand caller, actual scope-key helper, adapter and provider refresh at `workspace-provider.tsx:298–306,346–363`. The new test at `pilot-storage-panel.test.tsx:447` rerenders bare `<PilotStoragePanel />`, so its green assertion does not exercise this caller key. The separate Brand visibility test does not drive generation transitions. No runtime reproducer was added in this read-only review; this is a direct React key/remount consequence, not a report-only suspicion.

Fix direction: preserve the recovery state above the generation-keyed remount, or revise the panel caller's lifecycle so the panel survives transient provider transitions while its existing snapshot guards retain isolation. Add the retry regression through actual `<Brand>` with a pending operation, loading/error/generation transition, same-owner/workspace return and retry; assert identical operation IDs and stale completion isolation. Preserve independent intent behavior for an actual actor/workspace switch.

## Other source-based disposition

- **Local retention logic is correct only within one mounted panel; the production remount finding above prevents closing the earlier P2.** `apps/web/src/modules/brand/client/pilot-storage-panel.tsx:70` retains a map of operation IDs. Its key at195 is the JSON actor/workspace tuple;243–246 reuse the key without generation, and no generation/loading/error transition deletes it. Provider refresh actually clears actor/workspace during loading/error and allocates new generations; those temporary empty tuples cannot discard the original map entry. Within that same instance, a return to the same ready actor/workspace therefore resumes its existing intent. A different actor/workspace obtains an independent entry and can start a new attempt when its summary is eligible.
- **Old completions cannot control the newer attempt.** The recovery handler checks the live ready snapshot before submission at222–232 and again after asynchronous results via233–241. Both generation and sequence must match. The effect advances sequence even when disabled at86, and `finally` only clears the pending attempt with its own sequence at286–289. Thus an old actor/workspace or old-generation success/error cannot install a receipt, launch a summary followup, show an error or clear the newer pending attempt. Actual useWorkspaceApi also aborts/rejects stale snapshots. The map itself is intentionally retained for a later same-intent retry.
- **Earlier P2, accepted POST then failed summary read exposing a new mutation: fixed.** At259–260 a current accepted/replayed response installs an actor/workspace-scoped historical receipt without deleting its operation key. Eligibility at207–211 suppresses recovery while that receipt is known, even if the retained summary still says missing binding. The subsequent GET failure at269–273 offers the separate Refresh status handler, which contains only a summary GET at123 and never issues a recovery POST. The historical receipt and latest-read wording at402–415 and461–480 do not claim the saved counts are a fresh observation.
- **ALREADY_RECOVERED is now a known read reconciliation path.** The bounded status409/code check at50–54 matches the actual ApiError fields. At275–280 it records the current intent conflict and invokes the GET-only refresh; it does not synthesize a receipt or rotate/create another intent. The conflict suppresses further recovery at209–211, including if that GET fails. Conflict copy at459–463 is distinct from saved receipt copy. The existing transport-error path at281–284 retains the same map key for retry.

## Independent validation

Ran under Node24 from this checkout's `apps/web`:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH ./node_modules/.bin/vitest run src/modules/identity/infrastructure/pilot-recovery.test.ts src/modules/brand/client/pilot-storage-panel.test.tsx 'src/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route.test.ts' --maxWorkers=1
```

**3 files /21 tests passed**, duration1.32s. `git diff --check f75e7ace 1702544e` passed and worktree remained clean.

The new tests materially cover key reuse across same-owner generation/loading recovery within one bare panel instance, stale completion after the replacement replay, stale actor/workspace completion isolation, accepted POST/failed GET followed by GET-only refresh, and ALREADY_RECOVERED successful summary reconciliation without another mutation. The existing uncertain transport test asserts identical operation IDs across retries. These are controlled transport/component seams. The actor/workspace-switch test itself uses an already-active new view rather than submitting a second eligible recovery; independent source tracing establishes that the distinct tuple and pending scope allow the new attempt. Error-status restoration and ALREADY_RECOVERED followed by GET failure are source-checked rather than dedicated new cases. No coverage percentage was measured.

## Remaining limits

No live browser, native SQL, provider, DB mutation or external-write verification was performed. No integrated typecheck was claimed: the shared Billing command/receipt types and canonical migration dependencies are still being implemented in another worktree, with final typecheck and native transaction/commit/race/migration checks belonging to integration. This review does not re-open the previously sound Identity/route architecture or broaden the selected plan. Full reload persistence is outside this bounded review; ordinary provider refresh remount is within scope and is the confirmed finding above.
