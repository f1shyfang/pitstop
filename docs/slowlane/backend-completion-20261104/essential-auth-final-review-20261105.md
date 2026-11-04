# Essential auth final review — 2026-11-05

Verdict: PASS. No confirmed actionable defect remains in essential commits b06fa3c024b524d8c18079034744f70841207bed, ba6da23fdc56730ddc6103a804f39cf4623dadc6, and 18ad2e9ecf697997cd94b0a18fb09df1023e648e.

## Final type delta

18ad2e9e excludes signOut, signOutFailure and signOutPending from BOTH InternalSnapshot and the publicState return projection in apps/web/src/components/providers/workspace-provider.tsx. This precisely fixes the prior eight TypeScript errors: these methods/flags are supplied by WorkspaceProvider separately from persisted identity snapshot data. Fresh `pnpm --filter @repo/web exec tsc --noEmit --incremental false` exits 0 using Node24. No additional type workaround or invitation dependency is needed.

## Extraction feasibility and requirements

Independently replayed every unified hunk of all three essential commit patches IN MEMORY against origin/main d6633fbc87853bfde0f83873c0adcb25268282dd, in the order b06fa3c0, ba6da23f, 18ad2e9e. Every hunk finds its exact old/context text; resulting settings retains main's membershipActive invitation guard, and shell retains main's initialCreating onboarding path. This is patch-content feasibility evidence, not an actual Git cherry-pick or test of an extracted checkout.

origin/main subsequently advanced to 3ed9d921f78183ca58c285eb4f772a2cd69d0c8c. Verified its entire difference from d6633fbc touches only apps/web/src/app/globals.css, apps/web/src/components/fastlane/relay-usage.test.tsx and relay-usage.tsx. None overlaps the essential patches or their snapshot/API dependencies. Local main is stale at 873d27ed and must not be used as the fresh extraction base.

Extract EXACTLY the three commits in order onto current origin/main, then rerun tests/types in that resulting checkout. Do not copy full files from the invitation branch or merge its ancestry. In particular, settings.tsx on the invitation branch removes main's membershipActive invitation handling; that removal is outside ba6da23f and would be carried by a whole-file copy. None of the essential commit hunks imports invitation-only code, changes invitation delivery/acceptance logic, requires an invitation schema migration, or changes dependencies. b06fa3c0 uses existing ApiFailure and service-route modules; ba6da23f changes the shared provider, its shell/Account callers and focused tests; 18ad2e9e depends only on ba6da23f.

The deferred browser invitation journey/harness changes are separate from these commits. This review does not approve or require that feature or its acceptance changes.

## Independent verification

Executed with PATH=/opt/homebrew/opt/node@24/bin:$PATH, no installs or external provider calls:

- proxy.test.ts, lib/auth/service-route.test.ts, components/providers/workspace-provider.test.tsx, components/fastlane/app.test.tsx, components/fastlane/signout-recovery.integration.test.tsx, modules/identity/client/settings.test.tsx: 6 files PASS, 69 tests PASS.
- components/providers/workspace-fence.test.ts: PASS, 2 tests.
- lib/client/api-fetch.test.tsx: PASS, 23 tests.
- Total: 8 test files, 94 tests PASS.
- TypeScript noEmit incremental=false: PASS.
- Biome check on proxy.ts, proxy.test.ts and workspace-provider.tsx: PASS, no fixes applied.

Initial commands also supplied nonexistent api/client.test.ts, lib/identity/workspace-fence.test.ts and lib/client/use-workspace-api.test.tsx filters. Vitest selected the existing files; the counts above correctly name actual executed files. The actual fence and client API tests were then run separately as recorded.

Read the essential source/test diffs, final provider projections/lifecycle, mounted signout recovery regression, baseline differences, and previous fresh signout/API reviews. Final projection fix closes the only confirmed finding in the prior signout review. Mounted regression still meaningfully proves immediate tenant clear, safe persistent failure after Account unmount, explicit retry, blocked focus refresh, and rejection of an abort-insensitive late bootstrap. Proxy tests still prove real NextRequest/NextResponse 401 envelope and metadata at the mocked Clerk callback boundary.

## Limits

These fresh executions cover integrated pin 18ad2e9e, before extraction. They do not establish extracted-checkout runtime success; that check remains required after cherry-pick. No fresh real Clerk browser session, cookies, provider handshake, CI, full build, full repository suite or coverage collection was run by this reviewer. Parent supplied real-browser evidence is not reclassified here as independently executed. Signout-specific replacement-session and duplicate-attempt races remain source-traced rather than covered by new mounted signout-specific cases; existing provider tests cover general session freshness. Shallow settings failure test resolves its provider mock and proves delegation/no-refresh, while actual rejection proof comes from the mounted integration.

No product source/test/config edits, staging, branches, commits or external writes were made by this reviewer. The observed identity.spec.mjs modification belongs to the parallel harness worker and was preserved. Only this report was written.

## Extracted branch follow-up — exact pin 83658715

Verdict: PASS for read-only extracted diff and harness review at 83658715 (`MichaelF/backend-mvp-auth-20261105`). Essential commits are now d939c467, 86e4f93f and 393786a3, followed by harness commits a8314b61, 0da3157d, 2ce72ce1 and 83658715.

The ACTUAL common ancestor with fresh origin/main is 6825373be35d1f5a26d9c8c2bc45eb0de125787f, which already contains the Sydney Vercel function-region change (#89). Comparing against older requested base 3ed9d921 shows that inherited vercel.json change; comparing against the actual base 6825373b excludes it. It is not introduced by this auth branch.

Verified extracted settings.tsx retains the exact main invitation membershipActive typed response and failure guard, and its only product delta is Account signout delegation. Verified shell retains main's `/home/new` actor path and initialCreating onboarding. No delta exists in identity application/infrastructure/transport or shared DB directories relative to 6825373b. No deferred invitation product change was extracted.

Harness review: no confirmed unsafe weakening found within the user's retained MVP scope. The invitation journey has an explicit unconditional skip with a clear MVP deferral reason; it must be reported as skipped, never passed. Its newly retained replay assertion is also skipped and provides no executed acceptance evidence. Other actor isolation, lifecycle, scoped read, billing diagnostics and pageerror/5xx assertions remain. Changed headings and pilot-unavailable assertions match the existing pilot UI; old supplier-503 exception was removed, so unexpected local 5xx responses now remain failures. New setup/integrations route request observer fails on any matching local provisioning/order/supplier/payment/checkout API request, rather than requiring the old supplier request. This observer is intentionally limited to the listed setup routes and same-origin requests; it is not proof of zero commercial network requests across the entire application or external hosts. Signout waits for actual home navigation before checking a direct API navigation returns 401, avoiding the old pre-settlement request race. This assertion checks status only; JSON envelope and response metadata are covered by unit tests and the parent's separate real-browser boundary evidence.

Harness isolation is strengthened: shared target binds loopback host/port/name/OID; startup queries actual database identity before launch; attestation and token reconstruction validate the same target. External Clerk env-file loading allowlists only the two Clerk keys and retains pk_test_/sk_test_ checks. Default env-file behavior remains preexisting; supplier credentials and invitation delivery stay explicitly disabled in startup. Screenshots-on-failure remain private harness artifacts and are not upload authorization.

Fresh cheap isolated follow-up execution at extracted pin: `node --test scripts/runner-target.test.mjs scripts/env-loader.test.mjs` PASS, 4 tests; `node --check tests/identity.spec.mjs` PASS, using Node24. These tests use synthetic env input and no provider/DB connection. No concurrent product tests, server mutation or browser actions were run by this reviewer. Root owns extracted product test/type/browser execution; the earlier 94-test/type pass above remains evidence from pre-extraction pin, not relabeled as fresh extracted execution.

## Final tiny harness delta — exact head 23583632

PASS, no findings. Reviewed commit 23583632e997dbb8f09fbf5d0f7bb488b6b48e46 against the actual MetaConnectionPanel reached by `/settings/integrations/ad-account`. Its two added assertions match existing product behavior: configuration=unavailable sets the exact displayed safe notice (meta-connection-panel.tsx:282–287 and 297–302), canStart requires visibleStatus=ready (line614), and the owner Connect Meta account button disables when !canStart (line718). The old static copy expectation was stale. This change strengthens unavailable-state checking by also asserting the connection action is disabled; it changes no product/provider behavior and removes no other journey assertions. Existing component regression separately checks server-configuration unavailability.

No tests, providers, browser, source edits or app mutations were executed for this tiny follow-up. Parent owns the full retained browser rerun at this final head. Prior extracted-branch scope/isolation conclusions remain applicable.

## Final test mock compatibility — exact head 30c35e18

PASS, no findings at 30c35e18e19d9660e5dc8c1c71b19ee555cfd16e. Independently inspected the complete diff since 23583632: exactly one inserted line, in apps/web/src/modules/intelligence/presentation/client.integration.test.tsx:25, supplying `useClerk: () => ({ signOut: async () => {} })` at the already-mocked external Clerk hook boundary. This completes the mock shape required by the real WorkspaceProvider's new useClerk dependency. The suite mounts the actual provider; no assertions, test bodies, runtime modules, browser tests or harness files changed. The successful stub does not represent signout behavior coverage; signout failure behavior remains covered by the dedicated mounted recovery regression.

Independent fresh Node24 execution: `pnpm --filter @repo/web exec vitest run src/modules/intelligence/presentation/client.integration.test.tsx` PASS, 1 file / 14 tests, exit0. No runtime or browser changes have occurred since the previously attested 23583632. No provider calls or product edits by this reviewer. Parent owns broad CI status and prior retained browser evidence; those are not claimed as independently rerun here.
