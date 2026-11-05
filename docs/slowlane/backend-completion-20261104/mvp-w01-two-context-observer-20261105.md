# W01 two-context observer localhost integration — 2026-11-05

**PASS for the bounded local integration only.** Root explicitly released the native lease and authorized this run. No Clerk, app, DB, provider, authentication fixture or production helper edit. Exact fresh contexts, browser and local server were closed in finally; process exited0. Root was notified immediately that resources were closed.

The harness extracts the actual committed W01 caller's launch-argument parser, target/worker observer, request ledger, bounded task tracking, drain and freeze functions in a test-only VM. It does not import/execute helper top level, env loader, signup/session code or lifecycle. Only ledger-file persistence is replaced by a no-op because there are no auth fixtures; filesystem durability was separately pure-tested. Synthetic worker POSTs use the actual observer's supported empty `/api/identity/bootstrap` shape against the harness server; this is not real bootstrap or DB proof.

Exact binary: `/tmp/slowlane-e2e-playwright-20261105/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`; reported Chromium `156.0.8078.4`. Actual `sessionChromiumArgs` retained installed Playwright disabled-feature defaults plus the two previously reviewed internal-UI feature exclusions. No alternate installed browser was used.

| Case | Actual observed result |
| --- | --- |
| Before any navigation | Two blank pages, two different nonempty context IDs, no subtype/worker/unsupported target. Actual registry/startup passed. |
| Dedicated worker in each context | Two server POSTs and two context-ledger entries, exact signup-A/second-B labels; each actual response200 and requestfinished. After actual freeze: workers2/closed2, CDP dedicated2/closed2, observer healthy, losses0, unsupported0, all live inventories0, exact inventory match, two about:blank pages. |
| Nested parent/child in each context | Two more server POSTs and two corresponding context-ledger entries with actual200/finished. Actual CDP saw four simultaneous dedicated targets. After freeze cumulative workers6/closed6 and CDP6/closed6; all other successful freeze invariants unchanged. |
| SharedWorker negative | Server received one synthetic POST; the context ledger did not observe that shared-worker request. Lifetime CDP observed shared_worker, set unsupportedTargetsSeen1 and sticky UNSUPPORTED_TARGET. Actual freeze rejected even after parking removed the target. It never falsely settled or waived that unobserved mutation. |

After both successful freezes, an additional250ms local observation saw no later server request. This is a bounded observation, not an indefinite absence claim; actual zero worker inventories/closure are the relevant structural proof. CDP observation remained healthy across both contexts' navigations. Target snapshots retain only type, per-snapshot context index, presence of context ID and subtype, not URLs/titles/raw IDs or content. Per-snapshot indices are display labels, not stable cross-snapshot identities; actual unmodified observer compares actual IDs internally.

Cleanup recorded `context0=closed, context1=closed, browser=closed, server=closed`. Local-only teardown is unconditional even for the deliberate negative; it does not pretend to meet the production helper's stopped-DB cleanup gate. Pre-cleanup snapshots preserve the intentional shared-worker failure; intentional context closure can then produce observer-loss callbacks, which do not rewrite pre-cleanup results. No existing listener/profile/process was attached or terminated.

Network: own ephemeral127.0.0.1 HTTP server only; fresh contexts route-block any nonowned origin. Zero outside-origin context requests were observed/blocked. Browser default background suppression applies; this is not an OS-wide network packet audit. SharedWorker routing limitations are precisely why unsupported targets remain sticky.

## Artifacts and pins

- Harness `/tmp/mvp-w01-two-context-observer-20261105.mjs`: `bdd1995a349c3302bcf7e103d7f6388e1c29057e6fbe16ebc366e412edb47789`.
- Private0600 JSON `/tmp/mvp-w01-two-context-observer-20261105.json`: `628482ba1d661c1b5f7d76e3c2f2e494ede03e5cb4b991ce14ba4966611b91bd`.
- Actual caller `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs` in recovery checkout: `01589ef396fba4d8149fa3a24c0f2e95a25197dd07a12a4b5e68f34dc76b15c5` (Root's reviewed commit2e5cdb82).
- Exact extracted test-function text: `b4889716da2f748e2f12cd0fd8e71592b493ab401ba480ece3ffc851cbd3e9a7`.

No new source amendments needed from this check. Independent evidence review remains appropriate. This proves real two-context target metadata and dedicated/nested network observation compatibility, not real signup, session revocation propagation, configured organization tasks, local auth proxy traffic, native stopped-state checks or full W01 acceptance. Earlier failed owner runs remain unchanged.
