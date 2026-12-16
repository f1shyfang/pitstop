# W04 account pagination implementation handoff

Worktree: `/Users/mf/.codex/worktrees/account-list-pagination-20261211/fastlane-proj`; integrated rootHEAD0edb32b1/current35. Owned production/portable source frozen in `/tmp/backend-w04-pagination-implementation-source-hashes-20261211.json` (11 files). No migrations/schema/native fixtures/CI/docs edited by this author; root/C changes visible in shared tree have separate ownership. No commit/push or native/database server/provider/browser effects by this author. Portable mounted tests use isolated PGlite.

## Resulting contract

Every mounted GET accounts returns standard success data `{items:AccountSummary[],nextCursor:string|null}`; no-query default25, limit1..100, strict version1 canonical base64url cursor bound to workspace/provider/exact microsecond created_at/id. Tuple ORDER BY and SQL predicate are identical ascending immutable columns. Reads use supplied real Identity membership/workspace transaction, exact existing credential joins and unchanged redacted capability projection. Query LIMIT is limit+1, emitted items are at mostlimit and next cursor comes from last emitted row. No legacy full-array default, status filtering, new provider configuration or secret/signature authority.

Separate page method preserves the original uncapped internal repository.listAccounts used by scheduling. Disabled/reconnect-required historical account identities remain in collection results; restore preserves original UUID. No quota/account/vault/audit mutation is introduced by listing.

ConnectionsClient and its mounted ExistingAccountSetup consumer now consume the page together. Explicit bounded Load more appends/deduplicates UUIDs, retains failed cursor for retry, synchronously serializes repeated clicks, hides non-exhaustive empty labels, and resets after account mutations. A keyed workspace/actor/status/generation boundary immediately discards old page state. Current authoritative workspace checks and abort/version fencing prevent old success/error/finally callbacks/actions from updating a later scope or redirecting/notifying after session invalidation. Actual WorkspaceProvider already maps same-user session replacement to fresh authorization generation; no shared authentication behavior changed.

## RED and repair evidence

- `/tmp/backend-w04-pagination-portable-red-20261211.log`: actual mounted GET200 returns old array/noitems despite default26history and limit1;2FAIL/4focusedskips2.40s. Initial root-cwd invocation had an alias-resolution error and is not behavioral evidence; the retained successful web-cwd execution is the actual RED.
- `/tmp/backend-w04-pagination-client-red-20261211.log`: mounted client receives required Page and fails old accounts.filter;1FAIL/6focusedskips1.51s. An initial pre-test insertion command used an incorrect relative path and produced no new test; it is not evidence. The retained later run contains the actual new test.
- C owns genuine current35 nativeRED and subsequent native matrix. C reports52PASS48.30s including actual OAuth-created history, restoreUUID, SQL lookahead bound, exact microseconds, authority and existing regression suites. See `/tmp/backend-w04-pagination-native-verification-20261211.md`; this author did not execute those native effects. C adapted the existing Inbox test's old array consumer only after its actual RED.
- Independent reviewer A identified existing platform-request catch notifying shared UI after stale AbortError. `/tmp/backend-w04-pagination-stale-action-red-20261211.log`: actual pending mounted submit→generationchange→AbortError produces stale notify,1FAIL/12focusedskips854ms. The narrow client repair adds current checks at action/callback/redirect/history/notification/finally boundaries while preserving original command keys and server authority.

## Final portable/source checks

`/tmp/backend-w04-pagination-portable-final-20261211.log`:6files71PASS,12.39s after final source repair/format. Exact invocation from apps/web cwd with Node24:

```
node node_modules/vitest/vitest.mjs run \
  src/modules/publishing/application/account-list.test.ts \
  src/modules/publishing/infrastructure/account-summary-routes.integration.test.ts \
  src/modules/publishing/infrastructure/bound-routes.integration.test.ts \
  src/modules/publishing/client/connections-client.test.tsx \
  src/modules/provisioning/client/existing-account-setup.test.tsx \
  src/components/providers/workspace-provider.test.tsx \
  --no-file-parallelism
```

New parser tests exercise strict/foreign/noncanonical queries. Actual mounted handler/PGlite tests exercise default cap, continuation under renamed display names/exact microseconds, status history, tenant/member denial and redacted/no-write projection. New pagination UI tests mock Workspace/API and prove continuation, failure/retry, dedup/doubleclick, workspace/generation/signout stale response handling, disconnect reset and stale action notification. Existing unchanged WorkspaceProvider session tests run in the same invocation and cover actual same-user session replacement/retained callbacks/A→B→A; they are not a new Clerk→pagination integration test. Neither this aggregate nor C's native source-consumer fixtures claim current real-browser/live-OAuth proof. Earlier56/70passes are prior subsets/repeats, not additional distinct acceptance.

Final full direct `tsc --noEmit` PASS, includes C's three new/updated native files; `/tmp/backend-w04-pagination-types-final-20261211.log` empty with exit0. Final Biome check11ownedfiles exit0,2preexisting warnings only (bound-route nonnull assertion and repository BigInt min/max suggestion); `/tmp/backend-w04-pagination-biome-final-20261211.log`. Introduced nonnull warning removed. Git diff check PASS. Root performed Nexttypegen/build separately before final client-only source repair; no final build claim is made here.

## Limits

This intentionally coordinates a response-shape change for all known actual browser collection consumers. Any external/untracked array client must migrate; no hidden truncation compatibility branch is claimed. Cursor is a validated locator, not an authorization token or cross-request snapshot. Concurrent new identities may require reload; existing identity/name refresh does not move its immutable page tuple. No speculative index or migration was added. Original W04 full browser/provider/all-clause acceptance remains separate, and W03 retention/W06 linked-draft gaps and existing deferrals stay open.

Unchanged verification input: apps/web/src/components/providers/workspace-provider.test.tsx SHA256 56e985bd9a9cb06d4c99433e6eeafb2a5928d769b04516bfc2acf2beab7f18fb.
